/** Prepare Desktop resources and publish their versions after every preparation stage succeeds. */

import { execFileSync } from 'node:child_process'
import { chmodSync, closeSync, cpSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { downloadArtifact } from '@electron/get'
import extractZip from 'extract-zip'
import { readPrimaryRuntime } from '../../../packages/skill/tool-workspace-dependencies/src/index.ts'
import { isFocusPatchSupported, patchElectronDistribution } from '../packaging/electron-focus-patch/patch.ts'
import { desktopTargetPlatform, preparedElectronExecutable, resolveDesktopBuildTarget, resolveDesktopTargetBuildPaths } from './desktop-build-paths.mjs'
import { packagingStep } from './packaging-step.mjs'
import { resolveSuppliedElectronDirectory, readSuppliedElectronVersion } from './electron-distribution.mjs'
import { matchingArchitecture } from './native-package-builds.mjs'
import { desktopNodeEnvironment } from '../src/node-environment.ts'
import { preparePrimaryRuntime } from './prepare-primary-runtime.ts'
import { prepareDesktopCli } from './prepare-cli.ts'
import { prepareCommandLink } from './prepare-command-link.ts'

const BUILD_PATHS = resolveDesktopTargetBuildPaths()
const RUNTIME_ROOT = BUILD_PATHS.runtime

type DesktopTarget = ReturnType<typeof desktopTargetPlatform>

function readExecutableHeader(path: string): Buffer {
  const descriptor = openSync(path, 'r')
  try {
    const header = Buffer.alloc(64)
    readSync(descriptor, header, 0, header.byteLength, 0)
    return header
  } finally { closeSync(descriptor) }
}

/** Require a supplied RISC-V Electron executable to carry the target's ELF machine. */
function assertSuppliedElectronTarget(directory: string, target: DesktopTarget): void {
  const executable = preparedElectronExecutable(directory, target.platform)
  let details
  try {
    details = statSync(executable)
  } catch {
    throw new Error(`desktop runtime: supplied Electron directory ${directory} has no ${target.platform} executable`)
  }
  if (!details.isFile()) {
    throw new Error(`desktop runtime: supplied Electron executable ${executable} is not a regular file`)
  }
  if (!matchingArchitecture(readExecutableHeader(executable), target)) {
    throw new Error(`desktop runtime: supplied Electron executable ${executable} is not ${target.platform}-${target.arch}`)
  }
}

/**
 * Read the Node release embedded in an Electron executable so a cross-architecture build can label it
 * without executing target code. Electron embeds its Node version in the headers archive URL.
 * @param executable - Electron executable of the target distribution.
 * @returns Node version string such as `24.24.0`, or undefined when the binary carries no such marker.
 */
function embeddedNodeVersion(executable: string): string | undefined {
  const binary = readFileSync(executable)
  const marker = Buffer.from('node-v', 'ascii')
  const suffix = Buffer.from('-headers.tar.gz', 'ascii')
  let offset = 0
  while (offset < binary.length) {
    const start = binary.indexOf(marker, offset)
    if (start < 0) return undefined
    const versionStart = start + marker.length
    const end = binary.indexOf(suffix, versionStart)
    if (end > versionStart) {
      const version = binary.subarray(versionStart, end).toString('ascii')
      if (/^\d+\.\d+\.\d+$/u.test(version)) return version
    }
    offset = versionStart
  }
  return undefined
}

function probeNodeVersion(probe: string, target: DesktopTarget): string {
  if (target.arch !== 'riscv64') {
    return execFileSync(probe, ['-p', 'process.versions.node'], {
      encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    }).trim()
  }
  const run = (): string => execFileSync(probe, ['--no-sparkplug', '--no-maglev', '-p', 'process.versions.node'], {
    encoding: 'utf8', env: desktopNodeEnvironment(probe, undefined, process.env), stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
  if (process.arch === 'riscv64') return run()
  // Cross-building on Linux x64 cannot execute the target binary. A Linux kernel without the target
  // interpreter returns ENOEXEC, while glibc's execvp may fall back to /bin/sh and fail parsing the ELF.
  try {
    return run()
  } catch (error) {
    const embedded = embeddedNodeVersion(probe)
    if (embedded !== undefined) return embedded
    throw error
  }
}

/** Extract the target Electron distribution and return its embedded Node version. */
async function prepareElectron(target: DesktopTarget): Promise<string> {
  const { platform, arch } = target
  if (arch === 'riscv64') {
    const supplied = resolveSuppliedElectronDirectory(process.env)
    const version = readSuppliedElectronVersion(supplied)
    assertSuppliedElectronTarget(supplied, target)
    if (resolve(supplied) !== resolve(BUILD_PATHS.electron)) {
      rmSync(BUILD_PATHS.electron, { recursive: true, force: true })
      await packagingStep(process.env.DSH_DESKTOP_PACKAGING_RUN_DIR, 'prepare:electron',
        async () => { cpSync(supplied, BUILD_PATHS.electron, { recursive: true, verbatimSymlinks: true }) })
    }
    console.log(`desktop runtime: using supplied Electron ${version} from ${supplied}`)
    return probeNodeVersion(preparedElectronExecutable(BUILD_PATHS.electron, platform), target)
  }
  const require = createRequire(import.meta.url)
  const { version } = require('electron/package.json') as { version: string }
  const archive = await packagingStep(process.env.DSH_DESKTOP_PACKAGING_RUN_DIR, 'download:electron',
    () => downloadArtifact({ version, platform, arch, artifactName: 'electron', cacheRoot: BUILD_PATHS.downloads }))
  rmSync(BUILD_PATHS.electron, { recursive: true, force: true })
  await packagingStep(process.env.DSH_DESKTOP_PACKAGING_RUN_DIR, 'extract:electron', () => extractZip(archive, { dir: BUILD_PATHS.electron }))
  if (isFocusPatchSupported(platform, arch)) {
    await packagingStep(process.env.DSH_DESKTOP_PACKAGING_RUN_DIR, 'patch:electron-focus',
      async () => {
        patchElectronDistribution(BUILD_PATHS.electron, platform, arch)
        // The Node smoke loads the modified framework before electron-builder signs the final app.
        if (platform === 'darwin') {
          execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', join(BUILD_PATHS.electron, 'Electron.app')], { stdio: 'pipe' })
        }
      })
  }
  const executable = preparedElectronExecutable(BUILD_PATHS.electron, platform)
  // A Windows host may not run the target CPU. The workspace Electron is the same release and embeds the same Node.
  const probe = platform === 'win32' ? require('electron') as string : executable
  return probeNodeVersion(probe, target)
}

function prepareCli({ platform, arch }: DesktopTarget): void {
  cpSync(join(import.meta.dirname, 'node-bin'), join(RUNTIME_ROOT, 'bin'), { recursive: true })
  chmodSync(join(RUNTIME_ROOT, 'bin', 'node'), 0o755)
  const cli = join(RUNTIME_ROOT, 'cli')
  prepareDesktopCli(cli, platform)
  if (platform === 'darwin') {
    const minimumVersion = execFileSync('/usr/libexec/PlistBuddy', [
      '-c', 'Print LSMinimumSystemVersion', join(BUILD_PATHS.electron, 'Electron.app', 'Contents', 'Info.plist'),
    ], { encoding: 'utf8' }).trim()
    prepareCommandLink(cli, arch, minimumVersion)
  }
  cpSync(join(import.meta.dirname, '..', 'lib', 'command-manager-entry.js'), join(cli, 'command-manager.js'))
  cpSync(join(import.meta.dirname, 'command-path.ps1'), join(cli, 'command-path.ps1'))
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { 'defer-primary-runtime-smoke': { type: 'boolean', default: false } } })
  const target = desktopTargetPlatform(resolveDesktopBuildTarget())
  rmSync(RUNTIME_ROOT, { recursive: true, force: true })
  mkdirSync(RUNTIME_ROOT, { recursive: true })
  const preparePrimary = () => packagingStep(process.env.DSH_DESKTOP_PACKAGING_RUN_DIR, 'prepare:primary-runtime',
    () => preparePrimaryRuntime({ deferSmoke: values['defer-primary-runtime-smoke'] }))
  let nodeVersion: string
  if (target.platform === 'win32') {
    const [electron, primary] = await Promise.allSettled([prepareElectron(target), preparePrimary()])
    if (electron.status === 'rejected') throw electron.reason
    if (primary.status === 'rejected') throw primary.reason
    nodeVersion = electron.value
  } else {
    nodeVersion = await prepareElectron(target)
    await preparePrimary()
  }
  const { pnpm } = await readPrimaryRuntime(join(RUNTIME_ROOT, 'primary-runtime'))
  if (pnpm === undefined) throw new Error('desktop runtime: primary-runtime manifest has no pnpm version')
  await packagingStep(process.env.DSH_DESKTOP_PACKAGING_RUN_DIR, 'prepare:cli', async () => { prepareCli(target) })
  writeFileSync(join(RUNTIME_ROOT, 'versions.json'), `${JSON.stringify({
    schemaVersion: 1,
    node: nodeVersion,
    pnpm,
  }, undefined, 2)}\n`)
}

await main()
