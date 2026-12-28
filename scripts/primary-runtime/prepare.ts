/** Prepare pinned, relocatable script interpreters without installing into the build host. */

import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { cp } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import extractZip from 'extract-zip'
import { x as extractTar } from 'tar'
import { copyPrimaryRuntime, parsePrimaryRuntime, workspaceDependencyPaths, type PrimaryRuntimeManifest } from '@deepseek-ai/dsh-tool-workspace-dependencies'
import { acceptsNpmPlatform } from '../npm-platform.ts'
import lock from './lock.json' with { type: 'json' }
import { prunePrimaryRuntimePythonTests } from './prune-python-tests.ts'

/** One locked wheel archive, supplied by a release URL or a local archive resolved from this directory. */
export type PrimaryRuntimeWheel =
  | { readonly url: string; readonly sha256: string }
  | { readonly path: string; readonly sha256: string }

/** Directory containing the lock file and repository-local wheel archives. */
const PRIMARY_RUNTIME_DIRECTORY = dirname(fileURLToPath(import.meta.url))

/** A locked interpreter and wheel target. */
export type PrimaryRuntimeTarget = keyof typeof lock.targets

/** Locked interpreter and wheel inputs for one runtime target. */
export interface PrimaryRuntimeTargetLock {
  /** Node archive basename under the target's distribution base URL. */
  readonly nodeArchive: string
  /** Node release base URL when the target is not published on nodejs.org. */
  readonly nodeBaseUrl?: string
  /** Expected SHA-256 of the Node archive. */
  readonly nodeSha256: string
  /** python-build-standalone target triple. */
  readonly pythonTarget: string
  /** Expected SHA-256 of the Python archive. */
  readonly pythonSha256: string
  /** Target-specific wheels appended before shared wheels. */
  readonly wheels: readonly PrimaryRuntimeWheel[]
}

/** Complete pinned runtime lock consumed by preparation and payload identity. */
export interface PrimaryRuntimeLock {
  /** Pinned Node.js version. */
  readonly nodeVersion: string
  /** Pinned Python version. */
  readonly pythonVersion: string
  /** python-build-standalone release identifier. */
  readonly pythonRelease: string
  /** Locked target artifacts. */
  readonly targets: Readonly<Record<PrimaryRuntimeTarget, PrimaryRuntimeTargetLock>>
  /** Wheels shared by every target. */
  readonly wheels: readonly PrimaryRuntimeWheel[]
  /** Locked Python distribution versions. */
  readonly pythonPackages: Readonly<Record<string, string>>
}

/**
 * Locate a local archive path, optionally resolving a relative path from a base directory.
 * @param source - Locked archive location.
 * @param baseDirectory - Directory that bounds a relative path; omit to require a file URL or absolute path.
 * @returns Absolute local path, or undefined when the source is relative and no base directory is given.
 * @throws When a file URL is malformed or a relative path leaves the base directory.
 */
function localPrimaryRuntimeFile(source: string, baseDirectory?: string): string | undefined {
  if (/^file:/iu.test(source)) {
    try {
      return fileURLToPath(source)
    } catch (error) {
      throw new Error(`primary runtime: invalid local archive file URL ${source}: ${(error as Error).message}`, { cause: error })
    }
  }
  if (isAbsolute(source)) return source
  if (baseDirectory === undefined) return undefined
  const local = resolve(baseDirectory, source)
  const inside = relative(baseDirectory, local)
  if (inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error(`primary runtime: local archive path must stay inside ${baseDirectory}: ${source}`)
  }
  return local
}

/**
 * Resolve the single archive source from a locked wheel record.
 * @param wheel - Wheel lock entry.
 * @returns Remote URL or local archive path.
 * @throws When the record does not define exactly one of url or path.
 */
export function primaryRuntimeWheelSource(wheel: PrimaryRuntimeWheel): string {
  if ('url' in wheel && 'path' in wheel) throw new Error('primary runtime: locked wheel must define exactly one of url or path')
  if ('url' in wheel) return wheel.url
  if ('path' in wheel) return wheel.path
  throw new Error('primary runtime: locked wheel must define exactly one of url or path')
}

/**
 * Resolve a locked wheel to a remote URL or an absolute local archive path.
 * @param wheel - Wheel lock entry.
 * @returns Remote URL, absolute local path, or file URL target.
 * @throws When the entry defines both url and path or a relative path leaves this directory.
 */
export function primaryRuntimeWheelArchiveSource(wheel: PrimaryRuntimeWheel): string {
  const source = primaryRuntimeWheelSource(wheel)
  if ('url' in wheel) return source
  const local = localPrimaryRuntimeFile(source, PRIMARY_RUNTIME_DIRECTORY)
  if (local === undefined) {
    throw new Error(`primary runtime: local wheel path must be absolute, a file URL, or inside ${PRIMARY_RUNTIME_DIRECTORY}: ${source}`)
  }
  return local
}

function normalizeDistributionName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/gu, '-')
}

function wheelDistributionName(wheel: PrimaryRuntimeWheel): string {
  const source = primaryRuntimeWheelArchiveSource(wheel)
  const filename = 'path' in wheel ? basename(source) : basename(new URL(source).pathname)
  return normalizeDistributionName(filename.split('-')[0] ?? '')
}

/**
 * Verify that every locked Python distribution has a wheel for the target.
 * @param target - Runtime target whose wheels and shared wheels are selected.
 * @param runtimeLock - Pinned runtime lock to validate.
 * @throws When a distribution declared in pythonPackages has no target or shared wheel.
 */
export function assertPrimaryRuntimeWheelCoverage(target: PrimaryRuntimeTarget, runtimeLock: PrimaryRuntimeLock): void {
  const wheels = [...runtimeLock.targets[target].wheels, ...runtimeLock.wheels]
  const available = new Set(wheels.map(wheelDistributionName))
  const missing = Object.keys(runtimeLock.pythonPackages)
    .filter(name => !available.has(normalizeDistributionName(name)))
  if (missing.length > 0) {
    throw new Error(`primary runtime: missing locked wheels for ${target}: ${missing.join(', ')}`)
  }
}

/**
 * Download or reuse an archive only when its bytes match the release lock.
 * Remote URLs are fetched; local archives may be absolute paths or file URLs.
 * @param source - Locked archive URL or local archive location.
 * @param sha256 - Expected hexadecimal digest for the selected algorithm.
 * @param cache - Download cache directory.
 * @param algorithm - Digest algorithm; npm archives use SHA-512.
 * @returns Verified local archive path.
 */
export async function downloadPrimaryRuntimeAsset(source: string, sha256: string, cache: string, algorithm: 'sha256' | 'sha512' = 'sha256'): Promise<string> {
  mkdirSync(cache, { recursive: true })
  const destination = join(cache, sha256)
  let bytes: Buffer
  let cached = true
  try { bytes = readFileSync(destination) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    cached = false
    const local = localPrimaryRuntimeFile(source)
    if (local !== undefined) {
      try { bytes = readFileSync(local) } catch (readError) {
        const detail = readError instanceof Error ? readError.message : String(readError)
        throw new Error(`primary runtime download: cannot read local archive ${local}: ${detail}`, { cause: readError })
      }
    } else {
      if (!/^https?:\/\//iu.test(source)) {
        throw new Error(`primary runtime download: source must be an HTTP(S) URL or absolute local path: ${source}`)
      }
      const timeout = Number(process.env.DSH_RESOURCE_DOWNLOAD_TIMEOUT_MS ?? '300000')
      if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) throw new Error('DSH_RESOURCE_DOWNLOAD_TIMEOUT_MS must be an integer from 1 to 2147483647')
      const response = await fetch(source, { signal: AbortSignal.timeout(timeout) })
      if (!response.ok) throw new Error(`primary runtime download: ${String(response.status)} ${source}`)
      bytes = Buffer.from(await response.arrayBuffer())
    }
  }
  if (createHash(algorithm).update(bytes).digest('hex') !== sha256) {
    rmSync(destination, { force: true })
    throw new Error(`primary runtime download: checksum mismatch for ${source}`)
  }
  if (cached) return destination
  const temporary = join(cache, `.${randomUUID()}`)
  try {
    writeFileSync(temporary, bytes)
    renameSync(temporary, destination)
  } finally {
    rmSync(temporary, { force: true })
  }
  return destination
}

/** Pinned npm tarball, without dependency resolution or lifecycle scripts. */
export interface RuntimeNpmArchive {
  /** Exact published package name. */
  readonly name: string
  /** Exact published version. */
  readonly version: string
  /** Registry tarball URL. */
  readonly url: string
  /** npm SHA-512 integrity. */
  readonly integrity: string
}

/**
 * Download and unpack one locked npm package without running its scripts.
 * @param artifact - Published tarball identity and integrity.
 * @param destination - Empty package directory.
 * @param cache - Verified archive cache.
 * @returns Resolves after package identity validation.
 */
export async function downloadRuntimeNpmPackage(artifact: RuntimeNpmArchive, destination: string, cache: string): Promise<void> {
  if (!/^sha512-[A-Za-z0-9+/]+={0,2}$/u.test(artifact.integrity)) throw new Error(`runtime download: invalid integrity for ${artifact.name}`)
  const checksum = Buffer.from(artifact.integrity.slice(7), 'base64').toString('hex')
  const archive = await downloadPrimaryRuntimeAsset(artifact.url, checksum, cache, 'sha512')
  mkdirSync(destination, { recursive: true })
  await extractTar({ file: archive, cwd: destination, strip: 1 })
  const installed = JSON.parse(readFileSync(join(destination, 'package.json'), 'utf8')) as { name?: string; version?: string }
  if (installed.name !== artifact.name || installed.version !== artifact.version) throw new Error(`runtime download: package identity mismatch for ${artifact.name}`)
}

/**
 * Decompress an xz-compressed tarball by streaming it through the host xz executable.
 * @param archive - Verified .tar.xz archive path.
 * @param cwd - Directory receiving extracted archive entries.
 * @returns Resolves after both decompression and extraction succeed.
 * @throws When xz is unavailable or fails, or when tar extraction fails.
 */
export async function extractTarXz(archive: string, cwd: string): Promise<void> {
  const decompressor = spawn('xz', ['-dc', archive], { stdio: ['ignore', 'pipe', 'inherit'] })
  let spawnError: Error | undefined
  decompressor.once('error', (error) => { spawnError = error })
  const exit = new Promise<void>((resolve, reject) => {
    decompressor.once('error', reject)
    decompressor.once('close', (code, signal) => {
      if (code === 0) {
        resolve()
        return
      }
      const detail = signal === null ? `exit status ${String(code)}` : `signal ${signal}`
      reject(new Error(`primary runtime: xz failed to extract ${archive} (${detail})`))
    })
  })
  try {
    const [extraction, decompression] = await Promise.allSettled([pipeline(decompressor.stdout, extractTar({ cwd })), exit])
    const reason = extraction.status === 'rejected' ? extraction.reason : decompression.status === 'rejected' ? decompression.reason : undefined
    if (reason !== undefined) {
      if (spawnError !== undefined) {
        throw new Error(`primary runtime: xz is required to extract ${archive}: ${spawnError.message}`, { cause: spawnError })
      }
      throw reason
    }
  } catch (error) {
    decompressor.kill()
    throw error
  }
}

/**
 * Prepare the locked standalone Node independently of Python and pnpm.
 * @param target - Target interpreter platform.
 * @param destination - Directory receiving bin/node and LICENSE.
 * @param cache - Verified archive cache.
 * @returns Resolves after extracting the interpreter.
 */
export async function downloadNodeRuntime(target: PrimaryRuntimeTarget, destination: string, cache: string): Promise<void> {
  const artifact = lock.targets[target]
  const filename = `node-v${lock.nodeVersion}-${artifact.nodeArchive}`
  const baseUrl = ('nodeBaseUrl' in artifact ? artifact.nodeBaseUrl : 'https://nodejs.org/dist').replace(/\/+$/u, '')
  const archive = await downloadPrimaryRuntimeAsset(`${baseUrl}/v${lock.nodeVersion}/${filename}`, artifact.nodeSha256, cache)
  const staging = mkdtempSync(join(tmpdir(), 'dsh-node-'))
  try {
    if (target.startsWith('win-')) await extractZip(archive, { dir: staging })
    else if (artifact.nodeArchive.endsWith('.tar.xz')) await extractTarXz(archive, staging)
    else await extractTar({ file: archive, cwd: staging })
    const source = join(staging, filename.replace(/\.(?:zip|tar\.gz|tar\.xz)$/u, ''))
    mkdirSync(join(destination, 'bin'), { recursive: true })
    const node = join(destination, 'bin', target.startsWith('win-') ? 'node.exe' : 'node')
    cpSync(join(source, ...(target.startsWith('win-') ? ['node.exe'] : ['bin', 'node'])), node)
    if (target === 'linux-riscv64') {
      // Node 24.22.3's V8 crashes in Sparkplug and Maglev on riscv64; V8 flags are not
      // accepted in NODE_OPTIONS, so the launcher always selects the stable tiers.
      const actual = join(destination, 'bin', 'node.bin')
      renameSync(node, actual)
      writeFileSync(node, '#!/bin/sh\nexec "$(dirname "$0")/node.bin" --no-sparkplug --no-maglev "$@"\n', { mode: 0o755 })
      chmodSync(node, 0o755)
    }
    cpSync(join(source, 'LICENSE'), join(destination, 'LICENSE'))
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

async function pythonArchive(target: PrimaryRuntimeTarget, cache: string): Promise<string> {
  const artifact = lock.targets[target]
  const filename = `cpython-${lock.pythonVersion}+${lock.pythonRelease}-${artifact.pythonTarget}-install_only_stripped.tar.gz`
  return downloadPrimaryRuntimeAsset(`https://github.com/astral-sh/python-build-standalone/releases/download/${lock.pythonRelease}/${encodeURIComponent(filename)}`, artifact.pythonSha256, cache)
}

/**
 * Identify the inputs that assemble one target's payload, excluding unrelated target locks.
 * @param target - Runtime target whose archives are installed.
 * @param runtimeLock - Locked interpreter and wheel inputs.
 * @param pnpmVersion - Package-manager version copied into the payload.
 * @returns SHA-256 payload identity for installation reuse.
 */
export function primaryRuntimePayloadDigest(
  target: PrimaryRuntimeTarget, runtimeLock: PrimaryRuntimeLock, pnpmVersion: string | undefined,
): string {
  const { pythonVersion, pythonRelease, nodeVersion, wheels, pythonPackages } = runtimeLock
  // Identity preserves key order within the selected target, wheel records and distribution map, plus wheel-entry order.
  // Bump format when extraction or assembly changes payload bytes without changing locked inputs.
  return createHash('sha256').update(JSON.stringify({
    format: 9, target, pythonVersion, pythonRelease, nodeVersion: pnpmVersion === undefined ? undefined : nodeVersion,
    artifact: runtimeLock.targets[target], wheels, pythonPackages, pnpm: pnpmVersion,
  })).digest('hex')
}

/**
 * Unpack a locked library wheel, retaining auxiliary scripts in its distribution data directory.
 * @param archive - Hash-verified wheel archive.
 * @param destination - Absolute site-packages directory.
 * @returns Resolves after extraction without command wrappers; rejects other wheel installation schemes.
 */
export async function unpackPrimaryRuntimeWheel(archive: string, destination: string): Promise<void> {
  await extractZip(archive, {
    dir: destination,
    onEntry: (entry) => {
      const [directory, scheme] = entry.fileName.split('/')
      if (directory?.endsWith('.data') && scheme !== '' && scheme !== 'scripts') {
        throw new Error(`primary runtime: wheel requires unsupported installation paths: ${entry.fileName}`)
      }
    },
  })
}

/**
 * Remove packages bundled directly under pnpm's dist/node_modules whose npm `os`/`cpu` fields exclude the target.
 * The pnpm tarball carries every platform's optional native packages, such as `@reflink/reflink-darwin-x64`.
 * Nested node_modules and the `libc` field are not inspected; pnpm 11 bundles neither nested native packages nor Linux variants.
 * @param pnpm - Unpacked pnpm package directory.
 * @param platform - Target Node.js platform.
 * @param arch - Target Node.js architecture.
 * @throws When a bundled package manifest is missing or has invalid `os`/`cpu` fields.
 */
export function prunePnpmForeignNativePackages(pnpm: string, platform: NodeJS.Platform, arch: NodeJS.Architecture): void {
  const modules = join(pnpm, 'dist', 'node_modules')
  const directories = (parent: string): string[] => readdirSync(parent, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name !== '.bin').map(entry => join(parent, entry.name))
  for (const directory of directories(modules).flatMap(entry => basename(entry).startsWith('@') ? directories(entry) : [entry])) {
    const { os, cpu } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { os?: unknown; cpu?: unknown }
    let admitted: boolean
    try { admitted = acceptsNpmPlatform(os, platform) && acceptsNpmPlatform(cpu, arch) } catch (error) {
      throw new Error(`primary runtime: ${directory}/package.json: ${(error as Error).message}`, { cause: error })
    }
    if (!admitted) rmSync(directory, { recursive: true })
  }
}

/** Resource preparation inputs shared by builds and explicit SDK downloads. */
export interface PreparePrimaryRuntimeOptions {
  /** Target whose archives and wheels are downloaded. */
  readonly target: PrimaryRuntimeTarget
  /** Resource directory receiving primary-runtime/. */
  readonly output: string
  /** SHA-256-addressed archive cache. */
  readonly cache: string
  /** Carrier release recorded in the legacy desktopVersion manifest field. */
  readonly version: string
  /** Locked npm pnpm tarball for installed carriers; build hosts otherwise copy their installed pnpm. */
  readonly pnpmArchive?: RuntimeNpmArchive
  /** Omit Node.js and pnpm for carriers providing only Python. */
  readonly pythonOnly?: boolean
}

/**
 * Materialize locked interpreters and libraries without executing target code.
 * @param options - Explicit target and carrier-owned output locations.
 * @returns Resolves after the complete payload has been copied to the output directory.
 */
export async function preparePrimaryRuntime(options: PreparePrimaryRuntimeOptions): Promise<void> {
  const { target } = options
  assertPrimaryRuntimeWheelCoverage(target, lock)
  const paths = { runtime: resolve(options.output), downloads: resolve(options.cache) }
  mkdirSync(paths.runtime, { recursive: true })
  mkdirSync(paths.downloads, { recursive: true })
  const staging = mkdtempSync(join(tmpdir(), 'dsh-primary-'))
  try {
    const output = join(staging, 'payload')
    const dependencies = join(output, 'dependencies')
    mkdirSync(dependencies, { recursive: true })
    let platform: NodeJS.Platform = 'darwin'
    if (target.startsWith('win-')) platform = 'win32'
    else if (target.startsWith('linux-')) platform = 'linux'
    const [, arch] = target.split('-')
    if (arch !== 'x64' && arch !== 'arm64' && arch !== 'riscv64') throw new Error(`primary runtime: unsupported architecture for ${target}`)
    let pnpmVersion: string | undefined
    if (!options.pythonOnly) {
      const node = join(dependencies, 'node')
      await downloadNodeRuntime(target, node, paths.downloads)
      mkdirSync(join(node, 'node_modules'))
      writeFileSync(join(node, 'node_modules', 'README.txt'), 'Reserved for bundled Node packages. pnpm uses its default installation directories.\n')
      if (options.pnpmArchive !== undefined) {
        pnpmVersion = options.pnpmArchive.version
        await downloadRuntimeNpmPackage(options.pnpmArchive, join(dependencies, 'pnpm'), paths.downloads)
      } else {
        const pnpmManifest = createRequire(import.meta.url).resolve('pnpm')
        pnpmVersion = (JSON.parse(readFileSync(pnpmManifest, 'utf8')) as { version: string }).version
        await cp(dirname(pnpmManifest), join(dependencies, 'pnpm'), { recursive: true, dereference: true })
      }
      prunePnpmForeignNativePackages(join(dependencies, 'pnpm'), platform, arch)
    }
    await extractTar({ file: await pythonArchive(target, paths.downloads), cwd: dependencies })
    const manifest: PrimaryRuntimeManifest = {
      desktopVersion: options.version,
      platform,
      arch,
      payloadDigest: primaryRuntimePayloadDigest(target, lock, pnpmVersion),
      python: lock.pythonVersion,
      ...(pnpmVersion === undefined ? {} : { node: lock.nodeVersion, pnpm: pnpmVersion }),
      pythonPackages: lock.pythonPackages,
    }
    const entries = workspaceDependencyPaths(output, manifest)
    for (const wheel of [...lock.targets[target].wheels, ...lock.wheels]) {
      const archive = await downloadPrimaryRuntimeAsset(
        primaryRuntimeWheelArchiveSource(wheel), wheel.sha256, paths.downloads,
      )
      await unpackPrimaryRuntimeWheel(archive, entries.pythonPackages)
    }
    prunePrimaryRuntimePythonTests(entries.pythonPackages)
    writeFileSync(join(output, 'runtime.json'), `${JSON.stringify(manifest, undefined, 2)}\n`)
    const destination = join(paths.runtime, 'primary-runtime')
    rmSync(destination, { recursive: true, force: true })
    await copyPrimaryRuntime(output, destination, manifest)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

/**
 * Execute the native payload's interpreters, package manager and Python libraries.
 * @param root - Final payload directory, including any platform signatures.
 * @param environment - Scrubbed subprocess environment; defaults to excluding credential-shaped names.
 */
export function smokePrimaryRuntime(root: string, environment: NodeJS.ProcessEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/(?:KEY|SECRET|TOKEN|PASSWORD)/iu.test(name)),
)): void {
  const manifest = parsePrimaryRuntime(JSON.parse(readFileSync(join(root, 'runtime.json'), 'utf8')))
  if (manifest.platform !== process.platform || manifest.arch !== process.arch) return
  if (Object.keys(manifest.pythonPackages).length === 0) throw new Error('primary runtime: missing Python distribution versions; prepare the payload before running its smoke checks.')
  const entries = workspaceDependencyPaths(root, manifest)
  if (manifest.platform !== 'win32') {
    const interpreter = `python${manifest.python.split('.').slice(0, 2).join('.')}`
    for (const name of ['python', 'python3']) {
      const path = join(dirname(entries.python), name)
      if (!lstatSync(path).isSymbolicLink() || readlinkSync(path) !== interpreter) {
        throw new Error(`primary runtime: Python commands must be relative aliases of ${interpreter}`)
      }
    }
    if (!lstatSync(join(dirname(entries.python), interpreter)).isFile()) throw new Error('primary runtime: versioned Python must be a regular file')
  }
  const options = { stdio: 'inherit', timeout: 120_000, env: environment } as const
  execFileSync(entries.python, ['-I', '-B', '-c', 'import decimal, xml.parsers.expat, lzma, uuid, numpy, pandas; assert numpy.arange(4).sum() == 6; assert pandas.DataFrame({"n": [1, 2]}).n.sum() == 3'], options)
  execFileSync(entries.python, ['-I', '-B', join(import.meta.dirname, 'smoke.py'), JSON.stringify(manifest.pythonPackages),
    manifest.python], options)
  execFileSync(entries.python, ['-I', '-B', '-m', 'pip', 'check'], options)
  // The riscv64 Node build crashes in Sparkplug and Maglev; keep TurboFan and WebAssembly.
  const nodeFlags = manifest.arch === 'riscv64' ? ['--no-sparkplug', '--no-maglev'] : []
  if (entries.node !== undefined) execFileSync(entries.node, [...nodeFlags, '-e', `if (process.versions.node !== ${JSON.stringify(manifest.node)}) process.exit(1)`], options)
  if (entries.pnpm !== undefined && entries.node !== undefined) execFileSync(entries.node, [...nodeFlags, entries.pnpm, '--version'], options)
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    target: { type: 'string' }, output: { type: 'string' }, cache: { type: 'string' },
    'python-only': { type: 'boolean', default: false },
  } })
  if (!values.target || !Object.hasOwn(lock.targets, values.target) || !values.output) {
    throw new Error(`Usage: pnpm run prepare:primary-runtime --target <${Object.keys(lock.targets).join('|')}> --output <directory> [--cache <directory>] [--python-only]`)
  }
  const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }
  const output = resolve(values.output)
  await preparePrimaryRuntime({
    target: values.target as PrimaryRuntimeTarget, output,
    cache: values.cache ?? join(tmpdir(), 'dsh-primary-runtime-downloads'), version,
    pythonOnly: values['python-only'],
  })
  smokePrimaryRuntime(join(output, 'primary-runtime'))
}
