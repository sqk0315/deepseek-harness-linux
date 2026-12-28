import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { zipSync } from 'fflate'
import { create as createTar } from 'tar'
import { expect, it } from 'vitest'
import {
  assertPrimaryRuntimeWheelCoverage, downloadPrimaryRuntimeAsset, extractTarXz, primaryRuntimePayloadDigest,
  primaryRuntimeWheelArchiveSource, primaryRuntimeWheelSource, prunePnpmForeignNativePackages, smokePrimaryRuntime,
  unpackPrimaryRuntimeWheel,
} from './prepare.ts'
import lock from './lock.json' with { type: 'json' }

it('mirrors every SDK platform target and adds the Desktop-only Windows ARM64 runtime', () => {
  const platforms = JSON.parse(readFileSync(new URL('../../python/sdk-runtime/platforms.json', import.meta.url), 'utf8')) as Record<string, unknown>
  const sdk = Object.keys(platforms).map(target => target.replace('macos-', 'mac-'))
  expect(Object.keys(lock.targets).sort()).toEqual([...sdk, 'win-arm64'].sort())
})

it('selects Windows ARM64 builds of Node, Python and native wheels', () => {
  const runtime = lock.targets['win-arm64']
  expect(runtime.nodeArchive).toBe('win-arm64.zip')
  expect(runtime.pythonTarget).toBe('aarch64-pc-windows-msvc')
  for (const wheel of runtime.wheels) expect(wheel.url).toMatch(/-win_arm64\.whl$/u)
})

it('locks the Linux RISC-V 64 build inputs', () => {
  const runtime = lock.targets['linux-riscv64']
  expect(runtime.nodeArchive).toBe('linux-riscv64.tar.xz')
  expect(runtime.nodeBaseUrl).toBe('https://unofficial-builds.nodejs.org/download/release')
  expect(runtime.pythonTarget).toBe('riscv64-unknown-linux-gnu')
  expect(runtime.nodeSha256).toBe('1171bf8e0522e896ddddb7bc5e616eb24a6d81e682a2c7d5dd0d4150f23f34ca')
  expect(runtime.pythonSha256).toBe('624b1a5cce7440d159d827eab51fe82415fc7f920a99fc251f6dd39a95b09252')
  const lxml = runtime.wheels.find(wheel => primaryRuntimeWheelSource(wheel).endsWith('.whl'))
  expect(lxml).toBeDefined()
  expect(primaryRuntimeWheelSource(lxml!)).toBe(
    'https://files.pythonhosted.org/packages/1a/a4/230eb28be5d412152ffc3c679b51fe1aeede5a53f3a8eb6e9748f2f4754f/lxml-6.1.3-cp312-cp312-manylinux_2_38_riscv64.manylinux_2_39_riscv64.whl',
  )
  expect(lxml!.sha256).toBe('21402998e4b78e7cce237d2788841aaa21ac9a4d1574d04dc2d12ee41ae807b5')
  for (const [target, artifact] of Object.entries(lock.targets)) {
    if (target !== 'linux-riscv64') expect('nodeBaseUrl' in artifact).toBe(false)
  }
})

const libraryWheel = Buffer.from('UEsDBAoAAAAAAASeLl0sYMPjDAAAAAwAAAAJAAAAc2FtcGxlLnB5c2FtcGxlID0gNDIKUEsBAh4DCgAAAAAABJ4uXSxgw+MMAAAADAAAAAkAAAAAAAAAAQAAAKSBAAAAAHNhbXBsZS5weVBLBQYAAAAAAQABADcAAAAzAAAAAAA=', 'base64')
const relocatedWheel = Buffer.from('UEsDBAoAAAAAAASeLl3x0Nj9FAAAABQAAAAeAAAAc2FtcGxlLTEuMC5kYXRhL3NjcmlwdHMvc2FtcGxlcmVxdWlyZXMgcmVsb2NhdGlvbgpQSwECHgMKAAAAAAAEni5d8dDY/RQAAAAUAAAAHgAAAAAAAAABAAAApIEAAAAAc2FtcGxlLTEuMC5kYXRhL3NjcmlwdHMvc2FtcGxlUEsFBgAAAAABAAEATAAAAFAAAAAAAA==', 'base64')
const externalLibraryWheel = Buffer.from('UEsDBBQAAAAAAAAAIVyBOE8OHAAAABwAAAAhAAAAc2FtcGxlLTEuMC5kYXRhL3B1cmVsaWIvc2FtcGxlLnB5cmVxdWlyZXMgbGlicmFyeSByZWxvY2F0aW9uClBLAQIUAxQAAAAAAAAAIVyBOE8OHAAAABwAAAAhAAAAAAAAAAAAAACAAQAAAABzYW1wbGUtMS4wLmRhdGEvcHVyZWxpYi9zYW1wbGUucHlQSwUGAAAAAAEAAQBPAAAAWwAAAAAA', 'base64')

it.each(Object.entries(lock.targets))('records every locked wheel distribution and version for %s', (_target, artifact) => {
  const normalize = (name: string): string => name.toLowerCase().replace(/[-_.]+/gu, '-')
  const distributions = [...artifact.wheels, ...lock.wheels].map((wheel) => {
    const source = primaryRuntimeWheelSource(wheel)
    const filename = 'path' in wheel
      ? basename(source.startsWith('file:') ? fileURLToPath(source) : source)
      : basename(new URL(source).pathname)
    const [name, version] = filename.split('-')
    return [normalize(name!), version] as const
  })
  const declared = Object.entries(lock.pythonPackages).map(([name, version]) => [normalize(name), version] as const)
  expect(new Set(distributions.map(([name]) => name)).size).toBe(distributions.length)
  expect(new Set(declared.map(([name]) => name)).size).toBe(declared.length)
  const recorded = new Map(distributions)
  const missing = declared.map(([name]) => name).filter(name => !recorded.has(name))
  expect(missing).toEqual([])
  expect(Object.fromEntries(distributions)).toEqual(Object.fromEntries(declared.filter(([name]) => recorded.has(name))))
})

it('requires every locked Python distribution to have a target or shared wheel', () => {
  expect(() => { assertPrimaryRuntimeWheelCoverage('win-x64', lock) }).not.toThrow()
  const missingTargetWheel = structuredClone(lock)
  missingTargetWheel.targets['win-x64'].wheels = missingTargetWheel.targets['win-x64'].wheels
    .filter(wheel => !primaryRuntimeWheelSource(wheel).endsWith('/numpy-2.3.5-cp312-cp312-win_amd64.whl'))
  expect(() => { assertPrimaryRuntimeWheelCoverage('win-x64', missingTargetWheel) }).toThrow('missing locked wheels for win-x64: numpy')
  const missingSharedWheel = structuredClone(lock)
  missingSharedWheel.wheels = missingSharedWheel.wheels
    .filter(wheel => !primaryRuntimeWheelSource(wheel).endsWith('/python_docx-1.2.0-py3-none-any.whl'))
  expect(() => { assertPrimaryRuntimeWheelCoverage('win-x64', missingSharedWheel) }).toThrow('missing locked wheels for win-x64: python-docx')
})

it('loads committed Linux RISC-V wheels from repository-relative lock paths', () => {
  const directory = dirname(fileURLToPath(import.meta.url))
  const wheels = lock.targets['linux-riscv64'].wheels
    .filter((wheel): wheel is { readonly path: string; readonly sha256: string } => 'path' in wheel)
  expect(wheels.map(wheel => wheel.path)).toEqual([
    'wheels/numpy-2.3.5-cp312-cp312-linux_riscv64.whl',
    'wheels/pandas-3.0.1-cp312-cp312-linux_riscv64.whl',
    'wheels/pillow-12.3.0-cp312-cp312-linux_riscv64.whl',
  ])
  for (const wheel of wheels) {
    const source = primaryRuntimeWheelArchiveSource(wheel)
    expect(source).toBe(join(directory, wheel.path))
    expect(existsSync(source)).toBe(true)
    expect(createHash('sha256').update(readFileSync(source)).digest('hex')).toBe(wheel.sha256)
  }
  expect(() => primaryRuntimeWheelArchiveSource({ path: '../outside.whl', sha256: wheels[0]!.sha256 }))
    .toThrow('local archive path must stay inside')
})

it('resolves exactly one source for each locked wheel', () => {
  const sha256 = 'a'.repeat(64)
  expect(primaryRuntimeWheelSource({ url: 'https://example.invalid/sample.whl', sha256 })).toBe('https://example.invalid/sample.whl')
  expect(primaryRuntimeWheelSource({ path: '/tmp/sample.whl', sha256 })).toBe('/tmp/sample.whl')
  const both = { url: 'https://example.invalid/sample.whl', path: '/tmp/sample.whl', sha256 }
  expect(() => primaryRuntimeWheelSource(both)).toThrow('exactly one of url or path')
  const neither = { sha256 }
  // @ts-expect-error a wheel must define url or path
  expect(() => primaryRuntimeWheelSource(neither)).toThrow('exactly one of url or path')
})

it('keeps a target payload identity independent of other target archives', () => {
  const changed = structuredClone(lock)
  changed.targets['win-x64'].wheels[0]!.sha256 = 'a'.repeat(64)
  expect(primaryRuntimePayloadDigest('mac-arm64', changed, '11.7.0')).toBe(primaryRuntimePayloadDigest('mac-arm64', lock, '11.7.0'))
  expect(primaryRuntimePayloadDigest('win-x64', changed, '11.7.0')).not.toBe(primaryRuntimePayloadDigest('win-x64', lock, '11.7.0'))
})

it('invalidates payload identity for shared wheels, package versions and package-manager changes', () => {
  const wheel = structuredClone(lock), distribution = structuredClone(lock)
  wheel.wheels[0]!.sha256 = 'a'.repeat(64)
  distribution.pythonPackages['python-docx'] = '1.2.1'
  const original = primaryRuntimePayloadDigest('mac-arm64', lock, '11.7.0')
  expect(primaryRuntimePayloadDigest('mac-arm64', wheel, '11.7.0')).not.toBe(original)
  expect(primaryRuntimePayloadDigest('mac-arm64', distribution, '11.7.0')).not.toBe(original)
  expect(primaryRuntimePayloadDigest('mac-arm64', lock, '11.7.1')).not.toBe(original)
})

it('reports missing distribution metadata before trying to execute a stale native payload', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-stale-runtime-'))
  try {
    await writeFile(join(root, 'runtime.json'), JSON.stringify({ desktopVersion: '1.0.0', platform: process.platform, arch: process.arch,
      components: { python: '3.12.14', numpy: '2.3.5', pandas: '3.0.1' } }))
    expect(() => { smokePrimaryRuntime(root) }).toThrow('missing Python distribution versions; prepare the payload')
  } finally { await rm(root, { recursive: true, force: true }) }
})

// Native Windows payloads require python.exe rather than POSIX interpreter aliases.
it.skipIf(process.platform === 'win32')('rejects expanded interpreter aliases in the native payload smoke', async () => {
  const root = await mkdtemp(join(tmpdir(), 'primary-expanded-aliases-'))
  try {
    await writeFile(join(root, 'runtime.json'), JSON.stringify({ desktopVersion: '1', platform: process.platform, arch: process.arch,
      python: '3.12.14', pythonPackages: { numpy: '2.3.5' } }))
    await mkdir(join(root, 'dependencies/python/bin'), { recursive: true })
    for (const name of ['python', 'python3', 'python3.12']) await writeFile(join(root, 'dependencies/python/bin', name), 'interpreter')
    expect(() => { smokePrimaryRuntime(root) }).toThrow('Python commands must be relative aliases')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('extracts a hash-verified cached library without a Python installer or network request', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-wheel-'))
  try {
    const hash = createHash('sha256').update(libraryWheel).digest('hex')
    const archive = join(root, hash)
    await writeFile(archive, libraryWheel)
    const original = await stat(archive)
    expect(await downloadPrimaryRuntimeAsset('https://unused.invalid/library.whl', hash, root)).toBe(archive)
    const reused = await stat(archive)
    expect(reused.ino).toBe(original.ino)
    expect(reused.mtimeMs).toBe(original.mtimeMs)
    await unpackPrimaryRuntimeWheel(archive, join(root, 'site-packages'))
    expect(await readFile(join(root, 'site-packages/sample.py'), 'utf8')).toBe('sample = 42\n')
    await writeFile(archive, 'corrupt archive')
    await expect(downloadPrimaryRuntimeAsset('https://unused.invalid/library.whl', hash, root)).rejects.toThrow('checksum mismatch')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('loads a checksum-verified local wheel from an absolute path or file URL', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-local-wheel-'))
  try {
    const source = join(root, 'sample-1.0-py3-none-any.whl')
    const hash = createHash('sha256').update(libraryWheel).digest('hex')
    await writeFile(source, libraryWheel)
    for (const location of [source, pathToFileURL(source).href]) {
      const cache = join(root, `cache-${location === source ? 'path' : 'url'}`)
      expect(await downloadPrimaryRuntimeAsset(location, hash, cache)).toBe(join(cache, hash))
      expect(await readFile(join(cache, hash))).toEqual(libraryWheel)
    }
    const cache = join(root, 'cache-failure')
    await expect(downloadPrimaryRuntimeAsset(join(root, 'missing.whl'), hash, cache)).rejects.toThrow('cannot read local archive')
    await expect(downloadPrimaryRuntimeAsset(source, '0'.repeat(64), cache)).rejects.toThrow('checksum mismatch')
    await expect(downloadPrimaryRuntimeAsset('relative/sample.whl', hash, cache)).rejects.toThrow('source must be an HTTP(S) URL or absolute local path')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

const hostHasXz = spawnSync('xz', ['--version'], { stdio: 'ignore' }).status === 0

it.skipIf(!hostHasXz)('extracts a cached Node.js tar.xz archive with the host xz decompressor', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-node-xz-'))
  try {
    const nodeDirectory = `node-v${lock.nodeVersion}-linux-riscv64`
    const source = join(root, 'source')
    await mkdir(join(source, nodeDirectory, 'bin'), { recursive: true })
    await writeFile(join(source, nodeDirectory, 'bin', 'node'), 'node executable')
    await writeFile(join(source, nodeDirectory, 'LICENSE'), 'license')
    const tarball = join(root, 'node.tar')
    await createTar({ file: tarball, cwd: source, portable: true }, [nodeDirectory])
    const compressed = join(root, 'node.tar.xz')
    const xzBytes = execFileSync('xz', ['-c', tarball])
    await writeFile(compressed, xzBytes)
    const destination = join(root, 'destination')
    await mkdir(destination)
    await extractTarXz(compressed, destination)
    expect(await readFile(join(destination, nodeDirectory, 'bin', 'node'), 'utf8')).toBe('node executable')
    expect(await readFile(join(destination, nodeDirectory, 'LICENSE'), 'utf8')).toBe('license')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')('reports the host xz prerequisite clearly when xz is unavailable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-node-xz-missing-'))
  try {
    const archive = join(root, 'node.tar.xz')
    await writeFile(archive, 'placeholder')
    const path = process.env.PATH
    process.env.PATH = ''
    try {
      await expect(extractTarXz(archive, root)).rejects.toThrow('xz is required to extract')
    } finally {
      if (path === undefined) delete process.env.PATH
      else process.env.PATH = path
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('fully extracts a large deflate-compressed wheel entry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-large-wheel-'))
  try {
    const expected = Buffer.alloc(1024 * 1024)
    // Seeded xorshift bytes keep the compressed entry larger than the stream buffers.
    let state = 26
    for (let index = 0; index < expected.length; index++) {
      state ^= state << 13
      state ^= state >>> 17
      state ^= state << 5
      expected[index] = state & 255
    }
    const archive = join(root, 'large.whl')
    await writeFile(archive, zipSync({ 'large.bin': expected }, { level: 6 }))
    await unpackPrimaryRuntimeWheel(archive, root)
    // Native byte equality avoids a per-byte matcher traversal for this 1 MiB expected output.
    expect((await readFile(join(root, 'large.bin'))).equals(expected)).toBe(true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('retains auxiliary wheel scripts without generating command wrappers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-wheel-'))
  try {
    const archive = join(root, 'relocated.whl')
    await writeFile(archive, relocatedWheel)
    await unpackPrimaryRuntimeWheel(archive, join(root, 'site-packages'))
    expect(await readFile(join(root, 'site-packages/sample-1.0.data/scripts/sample'), 'utf8')).toBe('requires relocation\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rejects library files requiring an unsupported installation scheme', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-wheel-'))
  try {
    const archive = join(root, 'relocated.whl')
    await writeFile(archive, externalLibraryWheel)
    await expect(unpackPrimaryRuntimeWheel(archive, join(root, 'site-packages'))).rejects.toThrow('unsupported installation paths')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('gives Python-only payloads a distinct identity', () => {
  expect(primaryRuntimePayloadDigest('linux-x64', lock, undefined)).not.toBe(primaryRuntimePayloadDigest('linux-x64', lock, '11.7.0'))
})

it('keeps carrier pnpm versions aligned with the shared payload build', () => {
  const root = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
    packageManager: string
    devDependencies: { pnpm: string }
  }
  const desktop = JSON.parse(readFileSync(new URL('../../apps/desktop/package.json', import.meta.url), 'utf8')) as {
    devDependencies: { pnpm: string }
  }
  expect(desktop.devDependencies.pnpm).toBe(root.devDependencies.pnpm)
  expect(root.packageManager).toBe(`pnpm@${root.devDependencies.pnpm}`)
})

it.each([
  ['darwin', 'arm64', ['reflink', 'reflink-darwin-arm64'], ['.bin', '@reflink', 'any-cpu', 'not-windows', 'semver']],
  ['darwin', 'x64', ['reflink', 'reflink-darwin-x64'], ['.bin', '@reflink', 'any-cpu', 'not-windows', 'semver']],
  ['win32', 'arm64', ['reflink', 'reflink-win32-arm64-msvc'], ['.bin', '@reflink', 'any-cpu', 'not-darwin', 'semver']],
  ['win32', 'x64', ['reflink', 'reflink-win32-x64-msvc'], ['.bin', '@reflink', 'any-cpu', 'not-darwin', 'semver']],
] as const)('keeps only pnpm-bundled packages that %s/%s admits', async (platform, arch, reflink, top) => {
  const root = await mkdtemp(join(tmpdir(), 'primary-pnpm-natives-'))
  try {
    const modules = join(root, 'dist', 'node_modules')
    const packages: Record<string, { os?: string[]; cpu?: string[] }> = {
      'semver': {}, '@reflink/reflink': {}, 'any-cpu': { cpu: ['any'] },
      '@reflink/reflink-darwin-arm64': { os: ['darwin'], cpu: ['arm64'] },
      '@reflink/reflink-darwin-x64': { os: ['darwin'], cpu: ['x64'] },
      '@reflink/reflink-win32-arm64-msvc': { os: ['win32'], cpu: ['arm64'] },
      '@reflink/reflink-win32-x64-msvc': { os: ['win32'], cpu: ['x64'] },
      'not-windows': { os: ['!win32'] },
      'not-darwin': { os: ['!darwin'] },
      'contradictory': { os: ['darwin', 'win32', '!darwin', '!win32'] },
    }
    for (const [name, fields] of Object.entries(packages)) {
      await mkdir(join(modules, name), { recursive: true })
      await writeFile(join(modules, name, 'package.json'), JSON.stringify({ name, ...fields }))
    }
    await mkdir(join(modules, '.bin'))
    await writeFile(join(modules, '.modules.yaml'), '')
    prunePnpmForeignNativePackages(root, platform, arch)
    expect((await readdir(modules)).filter(name => name !== '.modules.yaml').sort()).toEqual(top)
    expect((await readdir(join(modules, '@reflink'))).sort()).toEqual(reflink)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('names the bundled manifest whose platform field is invalid', async () => {
  const root = await mkdtemp(join(tmpdir(), 'primary-pnpm-invalid-'))
  try {
    await mkdir(join(root, 'dist', 'node_modules', 'invalid'), { recursive: true })
    await writeFile(join(root, 'dist', 'node_modules', 'invalid', 'package.json'), JSON.stringify({ os: 'darwin' }))
    expect(() => { prunePnpmForeignNativePackages(root, 'darwin', 'arm64') }).toThrow(/invalid.package\.json: npm platform constraints must be arrays of strings/u)
  } finally { await rm(root, { recursive: true, force: true }) }
})
