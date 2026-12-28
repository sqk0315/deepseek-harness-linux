/** The Ubuntu package carries the ELF-derived dependencies, desktop integration, and permissions it declares. */

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { AppAdapter } from 'electron-updater/out/AppAdapter.js'
import { AppImageUpdater, DebUpdater } from 'electron-updater'
import {
  LINUX_INSTALL_DIRECTORY,
  assertControlFields,
  assertLinuxPackageEntries,
  assertMaintenanceScripts,
  linuxPackageDependencies,
  linuxSystemLibraries,
  packageLinuxDeb,
  readElfLibraries,
  renderAppUpdateYaml,
  renderControlFile,
  renderCopyright,
  renderDebInstallation,
  renderDesktopEntry,
  renderMaintenanceScript,
  renderPackageType,
  targetsOtherLibc,
} from '../scripts/package-linux-deb.ts'
import { LINUX_RELEASES_URL, resolveLinuxUpdateFeedUrl } from '../scripts/linux-package-settings.mjs'

const dpkg = process.platform === 'linux' && spawnSync('dpkg-deb', ['--version']).status === 0
const ICON_SIZES = [16, 32, 48, 64, 128, 256, 512] as const

/** Minimal little-endian ELF image whose program headers cover the file and whose dynamic section links `needed`. */
function elfImage(needed: readonly string[], options: { elfClass?: number; machine?: number; dynamic?: boolean } = {}): Buffer {
  const strings = Buffer.from(['', ...needed].join('\0') + '\0', 'latin1')
  const programs = options.dynamic === false ? 1 : 2
  const tableOffset = 64 + 56 * programs
  const tableBytes = 16 * (needed.length + 3)
  const stringsOffset = tableOffset + tableBytes
  const base = 0x400000
  const image = Buffer.alloc(stringsOffset + strings.byteLength)
  image.set([0x7f, 0x45, 0x4c, 0x46, options.elfClass ?? 2, 1, 1, 0])
  image.writeUInt16LE(options.machine ?? 62, 0x12)
  image.writeBigUInt64LE(64n, 0x20)
  image.writeUInt16LE(56, 0x36)
  image.writeUInt16LE(programs, 0x38)
  const program = (index: number, type: number, offset: number, bytes: number): void => {
    const entry = 64 + index * 56
    image.writeUInt32LE(type, entry)
    image.writeBigUInt64LE(BigInt(offset), entry + 8)
    image.writeBigUInt64LE(BigInt(base + offset), entry + 16)
    image.writeBigUInt64LE(BigInt(bytes), entry + 32)
  }
  program(0, 1, 0, image.byteLength)
  if (options.dynamic !== false) program(1, 2, tableOffset, tableBytes)
  const entry = (index: number, tag: number, value: bigint): void => {
    image.writeBigUInt64LE(BigInt(tag), tableOffset + index * 16)
    image.writeBigUInt64LE(value, tableOffset + index * 16 + 8)
  }
  let stringOffset = 1
  needed.forEach((name, index) => {
    entry(index, 1, BigInt(stringOffset))
    stringOffset += name.length + 1
  })
  entry(needed.length, 5, BigInt(base + stringsOffset))
  entry(needed.length + 1, 10, BigInt(strings.byteLength))
  entry(needed.length + 2, 0, 0n)
  image.set(strings, stringsOffset)
  return image
}

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-linux-deb-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

function archiveListing(): string[] {
  const line = (permissions: string, entry: string): string => `${permissions} root/root       123 1970-01-01 00:00 ./${entry}`
  return [
    line('-rwxr-xr-x', 'opt/deepseek-harness/deepseek-harness'),
    line('-rwsr-xr-x', 'opt/deepseek-harness/chrome-sandbox'),
    line('-rw-r--r--', 'opt/deepseek-harness/resources/package-type'),
    line('-rw-r--r--', 'opt/deepseek-harness/resources/app-update.yml'),
    line('-rw-r--r--', 'opt/deepseek-harness/resources/deb-installation.json'),
    'lrwxrwxrwx root/root         0 1970-01-01 00:00 ./usr/bin/deepseek-harness -> /opt/deepseek-harness/deepseek-harness',
    line('-rw-r--r--', 'usr/share/applications/deepseek-harness.desktop'),
    line('-rw-r--r--', 'usr/share/doc/deepseek-harness/copyright'),
    ...ICON_SIZES.map(size => line('-rw-r--r--', `usr/share/icons/hicolor/${size}x${size}/apps/deepseek-harness.png`)),
  ]
}

describe('ELF shared-library links', () => {
  it('reads the links of an x86-64 image in link order', () => {
    const image = elfImage(['libgtk-3.so.0', 'libc.so.6', '$ORIGIN/../lib/libpython3.12.so.1.0'])
    expect(readElfLibraries((offset, length) => image.subarray(offset, offset + length))).toEqual({
      needed: ['libgtk-3.so.0', 'libc.so.6', '$ORIGIN/../lib/libpython3.12.so.1.0'],
    })
  })

  it('reads the links of a RISC-V image as well as an x86-64 one', () => {
    const image = elfImage(['ld-linux-riscv64-lp64d.so.1', 'libc.so.6'], { machine: 243 })
    expect(readElfLibraries((offset, length) => image.subarray(offset, offset + length))).toEqual({
      needed: ['ld-linux-riscv64-lp64d.so.1', 'libc.so.6'],
    })
  })

  it('reads an image without a dynamic section as linking nothing', () => {
    const image = elfImage([], { dynamic: false })
    expect(readElfLibraries((offset, length) => image.subarray(offset, offset + length))).toEqual({ needed: [] })
  })

  it('ignores files that are not little-endian x86-64 ELF images', () => {
    for (const image of [Buffer.from('plain text that is long enough to hold an ELF header'), elfImage(['libc.so.6'], { elfClass: 1 }),
      elfImage(['libc.so.6'], { machine: 183 })]) {
      expect(readElfLibraries((offset, length) => image.subarray(offset, offset + length))).toBeUndefined()
    }
    const image = elfImage(['libc.so.6'])
    expect(readElfLibraries((offset, length) => image.subarray(offset, Math.min(offset + length, 32)))).toBeUndefined()
  })
})

describe('Ubuntu package dependencies', () => {
  it('reports the libraries a tree links from the system and none that the tree carries', async () => {
    const root = await fixture()
    await mkdir(join(root, 'bin'))
    await mkdir(join(root, 'lib'))
    await mkdir(join(root, 'elsewhere'))
    await writeFile(join(root, 'bin', 'app'), elfImage(['libgtk-3.so.0', 'libffmpeg.so', '$ORIGIN/../lib/libpython3.12.so.1.0']))
    await writeFile(join(root, 'bin', 'libffmpeg.so'), 'carried beside its linking image')
    await writeFile(join(root, 'lib', 'libpython3.12.so.1.0'), 'carried where $ORIGIN resolves')
    await writeFile(join(root, 'elsewhere', 'leaf.node'), elfImage(['libz.so.1']))
    await writeFile(join(root, 'lib', 'libz.so.1'), 'carried under another directory')
    await writeFile(join(root, 'elsewhere', 'notes.txt'), 'not an ELF image')
    expect([...await linuxSystemLibraries(root)]).toEqual([['libgtk-3.so.0', 'bin/app']])
  })

  it('ignores the builds for another C library that the tree carries beside the glibc ones', async () => {
    expect(targetsOtherLibc({ needed: ['libc.so'] })).toBe(true)
    expect(targetsOtherLibc({ needed: ['libc.musl-x86_64.so.1', 'libstdc++.so.6'] })).toBe(true)
    expect(targetsOtherLibc({ needed: ['libc.so.6'] })).toBe(false)
    expect(targetsOtherLibc({ needed: [] })).toBe(false)
    const root = await fixture()
    await mkdir(join(root, 'glibc'))
    await mkdir(join(root, 'musl'))
    await writeFile(join(root, 'glibc', 'system.node'), elfImage(['libc.so.6']))
    await writeFile(join(root, 'musl', 'system.node'), elfImage(['libc.so']))
    await writeFile(join(root, 'musl', 'koffi.node'), elfImage(['libc.musl-x86_64.so.1']))
    expect([...await linuxSystemLibraries(root)]).toEqual([['libc.so.6', 'glibc/system.node']])
  })

  it('maps sonames to one package each and adds the commands the application runs', () => {
    const { depends, recommends } = linuxPackageDependencies(new Map([
      ['libglib-2.0.so.0', 'a'], ['libgtk-3.so.0', 'a'], ['libgobject-2.0.so.0', 'b'], ['libc.so.6', 'c'], ['libdl.so.2', 'c'],
      ['ld-linux-riscv64-lp64d.so.1', 'd'],
    ]))
    expect(depends).toEqual(['libc6', 'libglib2.0-0', 'libgtk-3-0', 'xdg-utils'])
    expect(recommends).toContain('libnotify4')
    expect(depends).toEqual([...new Set(depends)])
  })

  it('stops at a soname that has no recorded Ubuntu package', () => {
    expect(() => {
      linuxPackageDependencies(new Map([['libgtk-3.so.0', 'deepseek-harness'], ['libmystery.so.9', 'lib/x.node']]))
    }).toThrow('libmystery.so.9 (linked by lib/x.node)')
  })
})

describe('Ubuntu package files', () => {
  it('agrees with the electron-builder configuration of the Linux target', async () => {
    const { createElectronBuilderConfig } = await import('../scripts/electron-builder-config.mjs')
    const config = createElectronBuilderConfig({ DSH_DESKTOP_APP_ID: 'com.deepseek.harness', DSH_DESKTOP_UNSIGNED: '1' }, 'linux', 'x64')
    const entry = renderDesktopEntry()
    expect(entry).toContain(`Name=${config.productName}\n`)
    expect(entry).toContain(`Exec=${LINUX_INSTALL_DIRECTORY}/${config.linux.executableName} %U\n`)
    expect(entry).toContain(`Categories=${config.linux.category};\n`)
    for (const scheme of config.protocols[0].schemes) expect(entry).toContain(`x-scheme-handler/${scheme};`)
    expect(config.linux.icon).toBe(resolve(import.meta.dirname, '..', 'resources', 'icon-windows.png'))
    // Electron derives the window class from the `desktopName` of package.json, which the repository
    // registers; the entry matches it. After a rename, measure it again with `xprop WM_CLASS` under X11
    // and `WAYLAND_DEBUG=1` under Wayland.
    const metadata = JSON.parse(await readFile(join(import.meta.dirname, '..', 'package.json'), 'utf8')) as { name: string; desktopName?: string }
    expect(metadata.desktopName).toBe('deepseek-harness.desktop')
    expect(metadata.name).toBe('@deepseek-ai/dsh-desktop')
    expect(entry).toContain('StartupWMClass=deepseek-harness\n')
    expect(renderAppUpdateYaml('https://example.com/feeds/')).toBe('provider: generic\nurl: https://example.com/feeds/\n')
    expect(renderPackageType()).toBe('deb\n')
    expect(renderDesktopEntry('riscv64')).toContain(
      `Exec=${LINUX_INSTALL_DIRECTORY}/${config.linux.executableName} --js-flags="--no-sparkplug --no-maglev" %U\n`,
    )
  })

  it('writes a control file whose fields Debian tools accept', () => {
    const control = renderControlFile({ version: '0.3.0~rc.2', maintainer: 'Release Team <release@example.com>',
      homepage: 'https://example.com/deepseek-harness', depends: ['libc6', 'xdg-utils'], recommends: ['libnotify4'], installedBytes: 2049 })
    expect(control.split('\n')).toEqual(expect.arrayContaining([
      'Package: deepseek-harness', 'Version: 0.3.0~rc.2', 'Architecture: amd64', 'Maintainer: Release Team <release@example.com>',
      'Installed-Size: 3', 'Depends: libc6, xdg-utils', 'Recommends: libnotify4', 'Section: devel', 'Priority: optional',
      'Homepage: https://example.com/deepseek-harness', 'License: MIT',
    ]))
    expect(control.endsWith('\n')).toBe(true)
    expect(renderControlFile({ version: '0.3.0~rc.2', maintainer: 'Release Team <release@example.com>',
      homepage: 'https://example.com/deepseek-harness', depends: ['libc6', 'xdg-utils'], recommends: ['libnotify4'], installedBytes: 2049,
      architecture: 'riscv64' })).toContain('Architecture: riscv64\n')
  })

  it('formats the license as a DEP-5 copyright file with blank lines marked by a dot', () => {
    expect(renderCopyright('MIT License\n\nPermission is hereby granted.\n', 'https://example.com/deepseek-harness')).toBe([
      'Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/',
      'Upstream-Name: DeepSeek Harness',
      'Source: https://example.com/deepseek-harness',
      '',
      'Files: *',
      'License: MIT',
      ' MIT License',
      ' .',
      ' Permission is hereby granted.',
      '',
    ].join('\n'))
  })

  it.skipIf(process.platform === 'win32')('runs the maintainer script as plain shell', async () => {
    const script = renderMaintenanceScript()
    const path = join(await fixture(), 'postinst')
    await writeFile(path, script)
    expect(script.startsWith('#!/bin/sh\n')).toBe(true)
    expect(spawnSync('sh', ['-n', path]).status).toBe(0)
  })

  it('accepts the fields, listing, and information of a complete archive', () => {
    expect(() => { assertLinuxPackageEntries(archiveListing()) }).not.toThrow()
    expect(() => { assertControlFields('Package: deepseek-harness\nVersion: 0.3.0~rc.2\nArchitecture: amd64\n', '0.3.0~rc.2') }).not.toThrow()
    expect(() => { assertControlFields('Package: deepseek-harness\nVersion: 0.3.0~rc.2\nArchitecture: riscv64\n', '0.3.0~rc.2', 'riscv64') }).not.toThrow()
    expect(() => {
      assertMaintenanceScripts('     486 bytes,    10 lines      control\n     234 bytes,     8 lines   *  postinst             #!/bin/sh\n     120 bytes,     4 lines   *  postrm               #!/bin/sh\n')
    }).not.toThrow()
  })

  it('rejects a sandbox helper without the setuid bit, a missing icon, and a wrong owner', () => {
    const sandbox = '-rwsr-xr-x root/root       123 1970-01-01 00:00 ./opt/deepseek-harness/chrome-sandbox'
    expect(() => { assertLinuxPackageEntries(archiveListing().map(line => line === sandbox ? line.replace('-rwsr-xr-x', '-rwxr-xr-x') : line)) })
      .toThrow('chrome-sandbox')
    expect(() => { assertLinuxPackageEntries(archiveListing().slice(0, -1)) }).toThrow('512x512/apps/deepseek-harness.png')
    expect(() => { assertLinuxPackageEntries(archiveListing().map(line => line.replace('root/root', '1000/1000'))) })
      .toThrow('1000/1000')
  })

  it('rejects an update feed in the local Linux RISC-V package', () => {
    expect(() => { assertLinuxPackageEntries(archiveListing(), 'riscv64') }).toThrow('must not carry an update feed')
  })

  it('rejects an archive without the package identity, update feed, or installation marker that the update hand-off reads', () => {
    for (const entry of ['package-type', 'app-update.yml', 'deb-installation.json']) {
      expect(() => { assertLinuxPackageEntries(archiveListing().filter(line => !line.includes(entry))) }, entry).toThrow(entry)
    }
  })

  it('rejects a wrong control field and an archive without executable maintainer scripts', () => {
    const fields = 'Package: deepseek-harness\nVersion: 0.3.0~rc.2\nArchitecture: i386\n'
    expect(() => { assertControlFields(fields, '0.3.0~rc.2') }).toThrow('"i386" instead of amd64')
    expect(() => { assertControlFields(fields.replace('0.3.0~rc.2', '0.3.0-rc.2'), '0.3.0~rc.2') }).toThrow('Version')
    expect(() => { assertMaintenanceScripts('     486 bytes,    10 lines      control\n') }).toThrow('postinst')
    expect(() => { assertMaintenanceScripts('     234 bytes,     8 lines      postinst             #!/bin/sh\n') }).toThrow('postinst')
  })
})

describe('Updater selection', () => {
  /** What electron-updater asks its host for: a packaged installation that no AppImage environment identifies. */
  const installation = { isPackaged: true, version: '0.3.0-rc.2', whenReady: async () => {} } as unknown as AppAdapter

  it('keeps checking for updates where the AppImage updater refuses', async () => {
    const image = process.env.APPIMAGE
    delete process.env.APPIMAGE
    onTestFinished(() => { if (image !== undefined) process.env.APPIMAGE = image })
    const appImage = new AppImageUpdater(undefined, installation)
    appImage.logger = null
    // An installation without the package identity reports this null as a failed check; no request is ever made.
    expect(await appImage.checkForUpdates()).toBeNull()
    const result = { isUpdateAvailable: false }
    const deb = new DebUpdater(undefined, installation)
    vi.spyOn(deb as unknown as { doCheckForUpdates(): Promise<unknown> }, 'doCheckForUpdates').mockResolvedValue(result)
    expect(await deb.checkForUpdates()).toBe(result)
  })
})

describe.skipIf(!dpkg)('Ubuntu package build', () => {
  /** An unpacked application directory holding one linking image and a contained link. */
  async function application(root: string): Promise<string> {
    const unpacked = join(root, 'artifacts', 'linux-unpacked')
    await mkdir(join(unpacked, 'resources'), { recursive: true })
    await writeFile(join(unpacked, 'deepseek-harness'), elfImage(['libglib-2.0.so.0']), { mode: 0o755 })
    await writeFile(join(unpacked, 'chrome-sandbox'), 'sandbox helper', { mode: 0o644 })
    await writeFile(join(unpacked, 'resources', 'app.asar'), 'archive')
    // An official application carries the AppImage update feed, which a package installation cannot use.
    await writeFile(join(unpacked, 'resources', 'app-update.yml'), 'provider: generic\n')
    await symlink('python3.12', join(unpacked, 'resources', 'python'))
    return unpacked
  }

  it('packages an application directory, verifies the archive, and leaves only the archive behind', async () => {
    const root = await fixture()
    const file = await packageLinuxDeb({ version: '0.3.0-rc.2', application: await application(root),
      artifactsRoot: join(root, 'artifacts'), suffix: '-unsigned', environment: process.env })
    expect(file).toBe(join(root, 'artifacts', 'deepseek-harness-0.3.0-rc.2-linux-x86_64-unsigned.deb'))
    const field = (name: string): string => execFileSync('dpkg-deb', ['--field', file, name], { encoding: 'utf8' }).trim()
    expect(field('Package')).toBe('deepseek-harness')
    expect(field('Version')).toBe('0.3.0~rc.2')
    expect(field('Maintainer')).toBe('DSH Local Build <noreply@invalid>')
    expect(field('Depends')).toBe('libglib2.0-0, xdg-utils')
    // The staged tree gains system permissions, the sandbox helper the setuid bit, and the command its link.
    const contents = execFileSync('dpkg-deb', ['--contents', file], { encoding: 'utf8' })
    expect(contents).toContain('-rwxr-xr-x root/root')
    expect(contents).toContain('-rwsr-xr-x root/root')
    expect(contents).toContain('./usr/bin/deepseek-harness -> /opt/deepseek-harness/deepseek-harness')
    expect(contents).toContain('./opt/deepseek-harness/resources/python -> python3.12')
    // Staging replaces the AppImage feed of the unpacked tree with the package's own feed.
    expect(contents).toContain('./opt/deepseek-harness/resources/app-update.yml')
    const archive = (area: 'ctrl' | 'fsys'): Buffer => execFileSync('dpkg-deb', [`--${area}-tarfile`, file], { maxBuffer: 64 * 1024 * 1024 })
    const member = (area: 'ctrl' | 'fsys', path: string): string => execFileSync('tar', ['-xOf', '-', `./${path}`], { input: archive(area), encoding: 'utf8' })
    expect(member('fsys', 'usr/share/applications/deepseek-harness.desktop')).toBe(renderDesktopEntry())
    // The packaged feed names this repository's releases, which a local build checks for newer packages.
    expect(member('fsys', 'opt/deepseek-harness/resources/app-update.yml'))
      .toBe(renderAppUpdateYaml(resolveLinuxUpdateFeedUrl({}, { unsigned: true })))
    // The marker tells the application that a package manager owns the installation and where the newer package is published.
    expect(member('fsys', 'opt/deepseek-harness/resources/deb-installation.json')).toBe(renderDebInstallation(LINUX_RELEASES_URL))
    // electron-updater trims the identity and matches `deb`, which selects its updater for packaged Debian installations.
    expect(member('fsys', 'opt/deepseek-harness/resources/package-type')).toBe(renderPackageType())
    expect(member('fsys', 'usr/share/doc/deepseek-harness/copyright')).toContain('License: MIT')
    expect(member('ctrl', 'postinst')).toBe(renderMaintenanceScript())
    const control = execFileSync('tar', ['-tvf', '-'], { input: archive('ctrl'), encoding: 'utf8' })
    expect(control).toMatch(/^-rwxr-xr-x root\/root\s+\d+\s+[\d-]+\s+[\d:]+\s+\.\/postinst$/mu)
    expect(control).toMatch(/^-rwxr-xr-x root\/root\s+\d+\s+[\d-]+\s+[\d:]+\s+\.\/postrm$/mu)
    expect((await readdir(join(root, 'artifacts'))).sort())
      .toEqual(['deepseek-harness-0.3.0-rc.2-linux-x86_64-unsigned.deb', 'linux-unpacked'])
    expect(await readdir(root)).toEqual(['artifacts'])
  }, 60_000)

  it('rejects a link that leaves the application tree and keeps no archive', async () => {
    const root = await fixture()
    const unpacked = await application(root)
    await symlink('../../../../etc', join(unpacked, 'resources', 'escape'))
    await expect(packageLinuxDeb({ version: '0.3.0-rc.2', application: unpacked,
      artifactsRoot: join(root, 'artifacts'), suffix: '-unsigned', environment: process.env })).rejects.toThrow('breaks outside the build tree')
    expect((await readdir(join(root, 'artifacts'))).sort()).toEqual(['linux-unpacked'])
  }, 60_000)

  it.skipIf(!dpkg)('packages a RISC-V application with its own architecture and library mapping', async () => {
    const root = await fixture()
    const unpacked = join(root, 'artifacts', 'linux-unpacked')
    await mkdir(join(unpacked, 'resources'), { recursive: true })
    await writeFile(join(unpacked, 'deepseek-harness'), elfImage(['ld-linux-riscv64-lp64d.so.1', 'libc.so.6'], { machine: 243 }), { mode: 0o755 })
    await writeFile(join(unpacked, 'chrome-sandbox'), 'sandbox helper', { mode: 0o644 })
    await writeFile(join(unpacked, 'resources', 'app.asar'), 'archive')
    const file = await packageLinuxDeb({ version: '0.3.0-rc.2', application: unpacked, artifactsRoot: join(root, 'artifacts'),
      suffix: '-unsigned', architecture: 'riscv64', environment: process.env })
    expect(file).toBe(join(root, 'artifacts', 'deepseek-harness-0.3.0-rc.2-linux-riscv64-unsigned.deb'))
    expect(execFileSync('dpkg-deb', ['--field', file, 'Architecture'], { encoding: 'utf8' }).trim()).toBe('riscv64')
    expect(execFileSync('dpkg-deb', ['--field', file, 'Depends'], { encoding: 'utf8' }).trim()).toBe('libc6, xdg-utils')
    expect(execFileSync('dpkg-deb', ['--contents', file], { encoding: 'utf8' })).not.toContain('app-update.yml')
  }, 60_000)

  it('names the maintainer of the environment and refuses a directory without the application executable', async () => {
    const root = await fixture()
    const unpacked = await application(root)
    const file = await packageLinuxDeb({ version: '0.3.0-rc.2', application: unpacked, artifactsRoot: join(root, 'artifacts'),
      suffix: '-unsigned', environment: { ...process.env, DSH_DESKTOP_LINUX_MAINTAINER: 'Zhang San <zhang@example.com>' } })
    expect(execFileSync('dpkg-deb', ['--field', file, 'Maintainer'], { encoding: 'utf8' }).trim()).toBe('Zhang San <zhang@example.com>')
    await expect(packageLinuxDeb({ version: '0.3.0-rc.2', application: join(root, 'artifacts'), artifactsRoot: join(root, 'artifacts'),
      suffix: '', environment: process.env })).rejects.toThrow('holds no deepseek-harness executable')
    // Staging copies the application: the setuid bit never reaches the unpacked tree.
    expect((await stat(join(unpacked, 'chrome-sandbox'))).mode & 0o777).toBe(0o644)
  }, 60_000)

  /** Poll until a path exists; the timeout of the test bounds the wait. */
  async function present(path: string): Promise<void> {
    while (!existsSync(path)) await delay(10)
  }

  /** Whether one process still runs. */
  function alive(pid: number): boolean {
    try { process.kill(pid, 0) } catch { return false }
    return true
  }

  it('ends the tool and its children and releases the staging directory when the build is interrupted', async () => {
    const root = await fixture()
    const tools = join(root, 'tools')
    await mkdir(tools)
    // The tool announces that it holds the archive open from a child of its own, as dpkg-deb's compressor does.
    await writeFile(join(tools, 'dpkg-deb'),
      '#!/bin/sh\ndir="$(dirname "$0")"\nsleep 60 &\nchild=$!\necho "$child" > "$dir/child"\n: > "$dir/started"\nwait "$child"\n', { mode: 0o755 })
    const packaging = packageLinuxDeb({ version: '0.3.0-rc.2', application: await application(root), artifactsRoot: join(root, 'artifacts'),
      suffix: '-unsigned', environment: { ...process.env, PATH: `${tools}:${process.env.PATH ?? ''}` } })
    await Promise.race([
      present(join(tools, 'started')),
      packaging.then(() => { throw new Error('the packaging ended before its tool ran') }, (error: unknown) => { throw error }),
    ])
    process.emit('SIGINT', 'SIGINT')
    // A child that outlives the tool keeps its output open, and the build never ends.
    await expect(Promise.race([
      packaging,
      delay(5_000).then(() => { throw new Error('the interrupted build did not end: its tool left a child running') }),
    ])).rejects.toThrow(/aborted/iu)
    expect((await readdir(join(root, 'artifacts'))).sort()).toEqual(['linux-unpacked'])
    expect((await readdir(root)).sort()).toEqual(['artifacts', 'tools'])
    // Ending the tool alone would leave its child running.
    const child = Number((await readFile(join(tools, 'child'), 'utf8')).trim())
    let running = true
    for (const deadline = Date.now() + 5_000; running && Date.now() < deadline;) {
      running = alive(child)
      if (running) await delay(10)
    }
    expect(running).toBe(false)
  }, 60_000)

  it('removes the staging tree and the unfinished archive that an interrupted build left', async () => {
    const root = await fixture()
    const artifacts = join(root, 'artifacts')
    // A packaging supervisor stops a stage with SIGKILL, which runs no cleanup.
    await application(root)
    await mkdir(join(root, 'linux-deb-stale', 'opt'), { recursive: true })
    await writeFile(join(root, 'linux-deb-stale', 'opt', 'leftover'), '')
    await writeFile(join(artifacts, 'deepseek-harness-0.3.0-rc.2-linux-x86_64.deb.tmp'), 'unfinished')
    const file = await packageLinuxDeb({ version: '0.3.0-rc.2', application: join(artifacts, 'linux-unpacked'),
      artifactsRoot: artifacts, suffix: '-unsigned', environment: process.env })
    expect((await readdir(root)).sort()).toEqual(['artifacts'])
    expect((await readdir(artifacts)).sort()).toEqual([basename(file), 'linux-unpacked'])
  }, 60_000)

  it('refuses a pipe in the application tree before staging it', async () => {
    const root = await fixture()
    const unpacked = await application(root)
    // Copying a pipe waits for a writer that never comes.
    execFileSync('mkfifo', [join(unpacked, 'resources', 'pipe')])
    await expect(packageLinuxDeb({ version: '0.3.0-rc.2', application: unpacked, artifactsRoot: join(root, 'artifacts'),
      suffix: '-unsigned', environment: process.env })).rejects.toThrow('resources/pipe is neither a file')
    expect((await readdir(join(root, 'artifacts'))).sort()).toEqual(['linux-unpacked'])
    expect((await readdir(root)).sort()).toEqual(['artifacts'])
  }, 60_000)
})
