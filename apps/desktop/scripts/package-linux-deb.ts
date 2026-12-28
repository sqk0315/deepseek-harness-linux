/** Assemble the Ubuntu package from the unpacked application that the runtime smoke checked. */

import { execFile } from 'node:child_process'
import { closeSync, existsSync, openSync, readFileSync, readSync, readlinkSync } from 'node:fs'
import { chmod, cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { DEB_INSTALLATION_FILE } from '../src/linux-deb-update.ts'
import { desktopArtifactOutput, resolveDesktopBuildTarget, resolveDesktopTargetBuildPaths, unpackedDesktopPaths } from './desktop-build-paths.mjs'
import { resolveDesktopBuildVersion } from './desktop-build-version.mjs'
import { debianPackageVersion, LINUX_RELEASES_URL, linuxPackageFilename, resolveLinuxPackageMaintainer, resolveLinuxUpdateFeedUrl } from './linux-package-settings.mjs'
import { packagingStep } from './packaging-step.mjs'

const execute = promisify(execFile)
const APP_ROOT = resolve(import.meta.dirname, '..')
const REPOSITORY_ROOT = resolve(APP_ROOT, '..', '..')
/** Largest archive listing that verification parses. */
const LISTING_BYTES = 256 * 1024 * 1024

/** Debian binary package name, which is also the executable, command, desktop-entry and icon name. */
export const LINUX_PACKAGE_NAME = 'deepseek-harness'
/** Absolute directory the package installs the application into. */
export const LINUX_INSTALL_DIRECTORY = `/opt/${LINUX_PACKAGE_NAME}`
/** Product name of the desktop entry, equal to `productName` in the electron-builder configuration. */
const PRODUCT_NAME = 'DeepSeek Harness'
/**
 * Window class that associates a running window with the desktop entry. Electron derives it from
 * `desktopName` of `package.json`, which the repository registers; when that field is absent it falls
 * back to the package name (`deepseek-ai-dsh-desktop`); measured as `WM_CLASS` under X11 and as the
 * app-id under Wayland.
 */
const WINDOW_CLASS = (JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8')) as { desktopName?: string })
  .desktopName?.replace(/\.desktop$/u, '') ?? 'deepseek-ai-dsh-desktop'
/** Debian architecture of each supported Linux target. */
const DEBIAN_ARCHITECTURE = { x64: 'amd64', riscv64: 'riscv64' } as const

/** CPU architecture of a Linux package target. */
export type LinuxPackageArchitecture = keyof typeof DEBIAN_ARCHITECTURE
/** Edge length in pixels of each icon installed into the hicolor icon theme. */
const ICON_SIZES = [16, 32, 48, 64, 128, 256, 512] as const
/** Icon the AppImage carries on Linux; every installed size derives from it. */
const ICON_SOURCE = join(APP_ROOT, 'resources', 'icon-windows.png')
/** Chromium helper that isolates renderer processes where user namespaces are unavailable; it needs the setuid bit. */
const SANDBOX_HELPER = 'chrome-sandbox'
/** File electron-updater reads to select its Linux updater, which the deb target of electron-builder writes as well. */
const PACKAGE_TYPE_FILE = 'package-type'
/** Directory of the package documentation, which Debian policy fixes below `/usr/share/doc`. */
const DOCUMENTATION = `usr/share/doc/${LINUX_PACKAGE_NAME}`
/** Prefix of the staging directory that packaging creates beside the directory that receives the archive. */
const STAGING_PREFIX = 'linux-deb-'
/** Commands the application runs; Electron opens links in the desktop's default browser through `xdg-open`. */
const COMMAND_DEPENDENCIES: readonly string[] = ['xdg-utils']

/**
 * Ubuntu 22.04 package that provides each shared library the application links from the system.
 * `linuxSystemLibraries` reports the sonames a tree needs, so a library that the tree starts
 * linking without an entry here stops packaging instead of producing a package that cannot start.
 */
const UBUNTU_PACKAGES: Readonly<Record<string, string>> = {
  'ld-linux-x86-64.so.2': 'libc6',
  'libasound.so.2': 'libasound2',
  'libatk-1.0.so.0': 'libatk1.0-0',
  'libatk-bridge-2.0.so.0': 'libatk-bridge2.0-0',
  'libatspi.so.0': 'libatspi2.0-0',
  'libcairo.so.2': 'libcairo2',
  'libc.so.6': 'libc6',
  'libcrypt.so.1': 'libcrypt1',
  'libcups.so.2': 'libcups2',
  'libdbus-1.so.3': 'libdbus-1-3',
  'libdl.so.2': 'libc6',
  'libexpat.so.1': 'libexpat1',
  'libgbm.so.1': 'libgbm1',
  'libgcc_s.so.1': 'libgcc-s1',
  'libgio-2.0.so.0': 'libglib2.0-0',
  'libglib-2.0.so.0': 'libglib2.0-0',
  'libgobject-2.0.so.0': 'libglib2.0-0',
  'libgtk-3.so.0': 'libgtk-3-0',
  'libm.so.6': 'libc6',
  'libnspr4.so': 'libnspr4',
  'libnss3.so': 'libnss3',
  'libnssutil3.so': 'libnss3',
  'libpango-1.0.so.0': 'libpango-1.0-0',
  'libpthread.so.0': 'libc6',
  'libresolv.so.2': 'libc6',
  'librt.so.1': 'libc6',
  'libsmime3.so': 'libnss3',
  'libstdc++.so.6': 'libstdc++6',
  'libudev.so.1': 'libudev1',
  'libutil.so.1': 'libc6',
  'libX11.so.6': 'libx11-6',
  'libXcomposite.so.1': 'libxcomposite1',
  'libXdamage.so.1': 'libxdamage1',
  'libXext.so.6': 'libxext6',
  'libXfixes.so.3': 'libxfixes3',
  'libXrandr.so.2': 'libxrandr2',
  'libxcb.so.1': 'libxcb1',
  'libxkbcommon.so.0': 'libxkbcommon0',
  'libz.so.1': 'zlib1g',
  'ld-linux-riscv64-lp64d.so.1': 'libc6',
  // Linux RISC-V primary-runtime source wheels and Node link these system libraries.
  'libopenblas.so.0': 'libopenblas0-pthread',
  'libtiff.so.6': 'libtiff6',
  'libjpeg.so.8': 'libjpeg-turbo8',
  'libfreetype.so.6': 'libfreetype6',
  'libwebp.so.7': 'libwebp7',
  'libwebpmux.so.3': 'libwebpmux3',
  'libwebpdemux.so.2': 'libwebpdemux2',
}

/**
 * Packages of the libraries Electron opens while it runs. The application starts without each
 * one and loses the feature it names; a package manager installs them unless the user opts out.
 */
const RECOMMENDED_PACKAGES: readonly string[] = [
  // Graphics output; without it Chromium renders in software.
  'libegl1', 'libgl1', 'libgles2',
  // Desktop notifications, and the keyring that stores saved secrets.
  'libnotify4', 'libsecret-1-0',
  // Application menus of desktops that follow the primary selection, and audio.
  'libdbusmenu-glib4', 'libpulse0',
  // Screen saver state and pointer input emulation.
  'libxss1', 'libxtst6',
  // Tools and the base icon theme that the maintainer scripts refresh.
  'desktop-file-utils', 'hicolor-icon-theme',
]

const ELF_CLASS_64 = 2
const ELF_LITTLE_ENDIAN = 1
const X86_64 = 62
const RISCV64 = 243
const PROGRAM_HEADER_BYTES = 56
const LOADABLE_SEGMENT = 1
const DYNAMIC_SEGMENT = 2
const DYNAMIC_ENTRY_BYTES = 16
const END_OF_DYNAMIC = 0
const NEEDED_LIBRARY = 1
const STRING_TABLE_ADDRESS = 5
const STRING_TABLE_BYTES = 10

/** Returns the bytes of an ELF image at one file offset; a shorter result ends the file. */
export type ElfReader = (offset: number, length: number) => Uint8Array

/** Direct shared-library links of one little-endian ELF64 image. */
export interface ElfLibraries {
  /** Sonames listed in `DT_NEEDED`, in link order. */
  readonly needed: readonly string[]
}

/**
 * Read the direct shared-library links of a little-endian x86-64 or RISC-V ELF64 image.
 * @param read - Bytes of the image at a file offset.
 * @returns The linked sonames, an empty list for an image without shared-library links, or undefined for any other file.
 */
export function readElfLibraries(read: ElfReader): ElfLibraries | undefined {
  const identification = read(0, 6)
  if (identification.byteLength < 6) return undefined
  // Little-endian unsigned integers below 2^53, which covers every file offset.
  const integer = (offset: number, length: number): number | undefined => {
    const bytes = read(offset, length)
    if (bytes.byteLength < length) return undefined
    let value = 0
    for (let index = length - 1; index >= 0; index -= 1) value = value * 256 + (bytes[index] ?? 0)
    return value
  }
  const machine = integer(0x12, 2)
  if (identification[0] !== 0x7f || identification[1] !== 0x45 || identification[2] !== 0x4c || identification[3] !== 0x46
    || identification[4] !== ELF_CLASS_64 || identification[5] !== ELF_LITTLE_ENDIAN
    || (machine !== X86_64 && machine !== RISCV64)) {
    return undefined
  }
  const table = integer(0x20, 8)
  const entryBytes = integer(0x36, 2)
  const entries = integer(0x38, 2)
  if (table === undefined || entryBytes === undefined || entries === undefined || entryBytes < PROGRAM_HEADER_BYTES) return undefined
  const loadable: { offset: number; address: number; bytes: number }[] = []
  let dynamic: { offset: number; bytes: number } | undefined
  for (let index = 0; index < entries; index += 1) {
    const entry = table + index * entryBytes
    const type = integer(entry, 4)
    const offset = integer(entry + 8, 8)
    const address = integer(entry + 16, 8)
    const bytes = integer(entry + 32, 8)
    if (type === undefined || offset === undefined || address === undefined || bytes === undefined) return undefined
    if (type === LOADABLE_SEGMENT) loadable.push({ offset, address, bytes })
    else if (type === DYNAMIC_SEGMENT) dynamic = { offset, bytes }
  }
  if (dynamic === undefined) return { needed: [] }
  const offsets: number[] = []
  let stringAddress: number | undefined
  let stringBytes = 0
  for (let offset = dynamic.offset; offset + DYNAMIC_ENTRY_BYTES <= dynamic.offset + dynamic.bytes; offset += DYNAMIC_ENTRY_BYTES) {
    const tag = integer(offset, 8)
    const value = integer(offset + 8, 8)
    if (tag === undefined || value === undefined) return { needed: [] }
    if (tag === END_OF_DYNAMIC) break
    if (tag === NEEDED_LIBRARY) offsets.push(value)
    else if (tag === STRING_TABLE_ADDRESS) stringAddress = value
    else if (tag === STRING_TABLE_BYTES) stringBytes = value
  }
  const segment = loadable.find(candidate => stringAddress !== undefined
    && stringAddress >= candidate.address && stringAddress < candidate.address + candidate.bytes)
  if (stringAddress === undefined || segment === undefined) return { needed: [] }
  const strings = read(segment.offset + stringAddress - segment.address, stringBytes)
  return { needed: offsets.map(offset => readString(strings, offset)) }
}

/** Read the NUL-terminated string of a string table at one offset; an offset past the table yields an empty name. */
function readString(table: Uint8Array, offset: number): string {
  if (offset >= table.byteLength) return ''
  // A string without a terminator ends with the table.
  const end = table.indexOf(0, offset)
  return Buffer.from(table.subarray(offset, end < 0 ? table.byteLength : end)).toString('latin1')
}

/** Read the shared-library links of the ELF64 image at one path, or undefined for any other file. */
function elfFileLibraries(path: string): ElfLibraries | undefined {
  const descriptor = openSync(path, 'r')
  try {
    return readElfLibraries((offset, length) => {
      const buffer = Buffer.allocUnsafe(length)
      return buffer.subarray(0, readSync(descriptor, buffer, 0, length, offset))
    })
  } finally { closeSync(descriptor) }
}

/**
 * Whether an ELF image links a C library other than glibc, which marks a build for another C library that this
 * target never loads; the tree carries such builds beside the glibc ones.
 * @param libraries - Shared-library links of one ELF image.
 * @returns True for an image that names a libc other than `libc.so.6`.
 */
export function targetsOtherLibc(libraries: ElfLibraries): boolean {
  const libc = libraries.needed.filter(name => name.startsWith('libc.'))
  return libc.length > 0 && !libc.includes('libc.so.6')
}

/**
 * Collect the shared libraries that the glibc ELF images of a directory tree link without the tree carrying
 * them. A soname that the tree holds as a regular file anywhere is bundled, and so is a link the dynamic linker
 * resolves through `$ORIGIN` to a file of the tree; every other one comes from the system.
 * @param root - Directory that becomes the package payload.
 * @returns Sonames mapped to one linking file, relative to `root`.
 */
export async function linuxSystemLibraries(root: string): Promise<ReadonlyMap<string, string>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const carried = new Set(entries.filter(entry => entry.isFile()).map(entry => resolve(entry.parentPath, entry.name)))
  const names = new Set([...carried].map(path => basename(path)))
  const system = new Map<string, string>()
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    const libraries = elfFileLibraries(path)
    if (libraries === undefined || targetsOtherLibc(libraries)) continue
    for (const soname of libraries.needed) {
      // The dynamic linker expands `$ORIGIN` in a link to the directory of the linking image.
      const linked = soname.includes('$ORIGIN')
        ? resolve(dirname(path), soname.replaceAll('${ORIGIN}', '.').replaceAll('$ORIGIN', '.')) : undefined
      if ((linked === undefined || !carried.has(linked)) && !names.has(soname) && !system.has(soname)) {
        system.set(soname, relative(root, path))
      }
    }
  }
  return system
}

/** Debian control fields that depend on the packaged tree. */
export interface LinuxPackageDependencies {
  /** Packages of the shared libraries and commands the application needs to start. */
  readonly depends: readonly string[]
  /** Packages the application runs without, each named with the feature it adds. */
  readonly recommends: readonly string[]
}

/**
 * Map the system libraries of the application tree to Ubuntu 22.04 packages.
 * @param libraries - Sonames from `linuxSystemLibraries`, each mapped to a linking file.
 * @returns Sorted package lists.
 */
export function linuxPackageDependencies(libraries: ReadonlyMap<string, string>): LinuxPackageDependencies {
  const unknown = [...libraries].filter(([soname]) => !Object.hasOwn(UBUNTU_PACKAGES, soname))
  if (unknown.length > 0) {
    const detail = unknown.map(([soname, file]) => `${soname} (linked by ${file})`).join(', ')
    throw new Error(`desktop package: Ubuntu 22.04 has no recorded package for ${detail}; extend UBUNTU_PACKAGES in package-linux-deb.ts`)
  }
  const depends = new Set<string>(COMMAND_DEPENDENCIES)
  for (const soname of libraries.keys()) depends.add(UBUNTU_PACKAGES[soname] as string)
  return { depends: [...depends].sort(), recommends: RECOMMENDED_PACKAGES }
}

/**
 * Application menu entry that also handles `dsh:` links.
 * @param architecture - Target CPU; Linux RISC-V disables the crashing Sparkplug and Maglev JIT tiers for the Electron shell.
 * @returns Desktop entry text.
 */
export function renderDesktopEntry(architecture: LinuxPackageArchitecture = 'x64'): string {
  const flags = architecture === 'riscv64' ? ' --js-flags="--no-sparkplug --no-maglev"' : ''
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${PRODUCT_NAME}`,
    'Comment=Open-source agent harness developed by DeepSeek AI',
    `Exec=${LINUX_INSTALL_DIRECTORY}/${LINUX_PACKAGE_NAME}${flags} %U`,
    `Icon=${LINUX_PACKAGE_NAME}`,
    'Terminal=false',
    'Categories=Development;',
    `StartupWMClass=${WINDOW_CLASS}`,
    'MimeType=x-scheme-handler/dsh;',
    '',
  ].join('\n')
}

/** Values of the control file of one package. */
export interface LinuxPackageMetadata {
  /** Debian version, such as `0.3.0~rc.2`. */
  readonly version: string
  /** Maintainer in the `Name <email>` form. */
  readonly maintainer: string
  /** Project home page. */
  readonly homepage: string
  /** Packages of the shared libraries and commands the application links. */
  readonly depends: readonly string[]
  /** Packages the application runs without. */
  readonly recommends: readonly string[]
  /** Bytes of the regular files the package installs. */
  readonly installedBytes: number
  /** Debian architecture of the package; defaults to amd64 for the linux-x64 target. */
  readonly architecture?: 'amd64' | 'riscv64'
}

/**
 * Render the control file of the package.
 * @param metadata - Values of the control fields.
 * @returns Control file contents.
 */
export function renderControlFile(metadata: LinuxPackageMetadata): string {
  return [
    `Package: ${LINUX_PACKAGE_NAME}`,
    `Version: ${metadata.version}`,
    `Architecture: ${metadata.architecture ?? 'amd64'}`,
    `Maintainer: ${metadata.maintainer}`,
    `Installed-Size: ${Math.ceil(metadata.installedBytes / 1024)}`,
    `Depends: ${metadata.depends.join(', ')}`,
    `Recommends: ${metadata.recommends.join(', ')}`,
    'Section: devel',
    'Priority: optional',
    `Homepage: ${metadata.homepage}`,
    'License: MIT',
    `Description: ${PRODUCT_NAME} desktop application`,
    ` ${PRODUCT_NAME} (dsh) is an open-source agent harness developed by DeepSeek AI.`,
    ' This package installs the desktop application with its bundled runtime and registers the dsh:// link scheme.',
    '',
  ].join('\n')
}

/**
 * Render the machine-readable copyright file of the package.
 * Bundled components keep their own licenses in their package directories.
 * @param license - MIT license text of the application.
 * @param homepage - Project home page that the file names as its source.
 * @returns Copyright file contents in the DEP-5 format.
 */
export function renderCopyright(license: string, homepage: string): string {
  return [
    'Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/',
    `Upstream-Name: ${PRODUCT_NAME}`,
    `Source: ${homepage}`,
    '',
    'Files: *',
    'License: MIT',
    ...license.trimEnd().split('\n').map(line => line === '' ? ' .' : ` ${line}`),
    '',
  ].join('\n')
}

/** Render the maintainer script that refreshes the desktop entry and icon caches; `postinst` and `postrm` share it. */
export function renderMaintenanceScript(): string {
  return [
    '#!/bin/sh',
    'set -e',
    '',
    '# The caches are advisory: a desktop without these tools resolves entries and icons without them.',
    'if command -v update-desktop-database >/dev/null 2>&1; then',
    '  update-desktop-database >/dev/null 2>&1 || true',
    'fi',
    'if [ -d /usr/share/icons/hicolor ] && command -v gtk-update-icon-cache >/dev/null 2>&1; then',
    '  gtk-update-icon-cache -f -t /usr/share/icons/hicolor >/dev/null 2>&1 || true',
    'fi',
    '',
  ].join('\n')
}

/** Project home page that the control and copyright files name. */
const PROJECT_HOMEPAGE = 'https://github.com/deepseek-ai/deepseek-harness'

/**
 * Check the control fields of a built archive.
 * @param fields - Output of `dpkg-deb --field`.
 * @param version - Debian version the archive must carry.
 * @param architecture - Debian architecture the archive must carry; defaults to the linux-x64 architecture.
 */
export function assertControlFields(fields: string, version: string, architecture: 'amd64' | 'riscv64' = 'amd64'): void {
  const values = new Map<string, string>()
  for (const line of fields.split('\n')) {
    const colon = line.indexOf(': ')
    if (colon >= 0) values.set(line.slice(0, colon), line.slice(colon + 2))
  }
  for (const [field, expected] of [['Package', LINUX_PACKAGE_NAME], ['Version', version], ['Architecture', architecture]] as const) {
    const found = values.get(field)
    if (found !== expected) throw new Error(`desktop package: the control field ${field} is ${JSON.stringify(found)} instead of ${expected}`)
  }
}

/**
 * Check an archive listing for the entries the desktop depends on.
 * @param contents - Lines of `dpkg-deb --contents`.
 * @param architecture - Debian architecture that selects the update hand-off; the RISC-V package carries no update feed.
 */
export function assertLinuxPackageEntries(contents: readonly string[], architecture: 'amd64' | 'riscv64' = 'amd64'): void {
  const entries = new Map<string, string>()
  for (const line of contents) {
    const at = line.indexOf(' ./')
    if (at >= 0) entries.set(line.slice(at + 3), line.slice(0, at))
  }
  const require = (entry: string, permissions: string): void => {
    const found = entries.get(entry)
    if (found === undefined || !found.startsWith(`${permissions} root/root `)) {
      throw new Error(`desktop package: ${entry} is ${found === undefined ? 'missing' : `"${found.trim()}"`} instead of ${permissions} root/root`)
    }
  }
  const payload = `opt/${LINUX_PACKAGE_NAME}`
  require(`${payload}/${LINUX_PACKAGE_NAME}`, '-rwxr-xr-x')
  // The setuid bit reaches the installed file with the archive, so the helper needs no script to enable it.
  require(`${payload}/${SANDBOX_HELPER}`, '-rwsr-xr-x')
  // An archive records the permission bits of a symbolic link as 777; the link itself carries none.
  require(`usr/bin/${LINUX_PACKAGE_NAME} -> ${LINUX_INSTALL_DIRECTORY}/${LINUX_PACKAGE_NAME}`, 'lrwxrwxrwx')
  require(`usr/share/applications/${LINUX_PACKAGE_NAME}.desktop`, '-rw-r--r--')
  require(`${DOCUMENTATION}/copyright`, '-rw-r--r--')
  // The package identity selects the updater that checks outside an AppImage, the feed enables the check, and the
  // marker names the installation a package manager owns. Linux RISC-V is delivered locally, so it has no update feed.
  require(`${payload}/resources/${PACKAGE_TYPE_FILE}`, '-rw-r--r--')
  if (architecture === 'riscv64') {
    if (entries.has(`${payload}/resources/app-update.yml`)) {
      throw new Error('desktop package: the linux-riscv64 package must not carry an update feed')
    }
  } else {
    require(`${payload}/resources/app-update.yml`, '-rw-r--r--')
  }
  require(`${payload}/resources/${DEB_INSTALLATION_FILE}`, '-rw-r--r--')
  for (const size of ICON_SIZES) require(`usr/share/icons/hicolor/${size}x${size}/apps/${LINUX_PACKAGE_NAME}.png`, '-rw-r--r--')
}

/**
 * Check the archive information for executable maintainer scripts.
 * @param info - Output of `dpkg-deb --info`, which lists each control member and marks executables with an asterisk.
 */
export function assertMaintenanceScripts(info: string): void {
  for (const name of ['postinst', 'postrm']) {
    if (!new RegExp(`\\*\\s+${name}\\s+#!/bin/sh\\s*$`, 'mu').test(info)) {
      throw new Error(`desktop package: the control archive holds no executable ${name} script`)
    }
  }
}

/** One directory, regular file, or symbolic link of a staged tree. */
interface StagedEntry {
  /** Absolute path. */
  readonly path: string
  readonly directory: boolean
  readonly link: boolean
  /** Whether any executable bit is set. */
  readonly executable: boolean
  /** Size of a regular file in bytes. */
  readonly bytes: number
}

async function collectTree(root: string): Promise<StagedEntry[]> {
  const tree: StagedEntry[] = []
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name)
    const details = await lstat(path)
    tree.push({ path, directory: details.isDirectory(), link: details.isSymbolicLink(),
      executable: (details.mode & 0o111) !== 0, bytes: details.size })
  }
  return tree
}

/**
 * Reject the entries a package cannot carry, such as a pipe. Copying waits on a pipe that has no writer, so the
 * tree is checked before anything is staged.
 * @param root - Directory that becomes the package payload.
 */
async function assertPackageableTree(root: string): Promise<void> {
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() && !entry.isDirectory() && !entry.isSymbolicLink()) {
      throw new Error(`desktop package: ${relative(root, join(entry.parentPath, entry.name))} is neither a file, a directory, nor a symbolic link`)
    }
  }
}

/**
 * Give the staged tree the permissions of a system package: directories and executables 0755, other files 0644,
 * and the Chromium sandbox helper setuid root.
 * @param tree - Entries of the staged tree.
 * @param sandboxHelper - Path of the sandbox helper inside the staged application.
 */
async function normalizeModes(tree: readonly StagedEntry[], sandboxHelper: string): Promise<void> {
  for (const entry of tree) {
    if (entry.link) continue
    await chmod(entry.path, entry.directory || entry.executable ? 0o755 : 0o644)
  }
  await chmod(sandboxHelper, 0o4755)
}

/**
 * Reject the symbolic links that break outside the build tree: a relative link may not leave the package, and an
 * absolute link may name neither the staging directory nor the unpacked application directory.
 * @param tree - Entries of the staged tree.
 * @param stage - Staging root that becomes the root directory of the package.
 * @param application - Unpacked application directory on the build machine.
 */
function assertContainedLinks(tree: readonly StagedEntry[], stage: string, application: string): void {
  for (const entry of tree) {
    if (!entry.link) continue
    const target = readlinkSync(entry.path)
    const destination = resolve(dirname(entry.path), target)
    const insideStage = destination.startsWith(stage + sep)
    const namesBuildTree = isAbsolute(target) && (insideStage || destination.startsWith(application + sep))
    if (namesBuildTree || (!isAbsolute(target) && !insideStage)) {
      throw new Error(`desktop package: ${relative(stage, entry.path)} links to ${target}, which breaks outside the build tree`)
    }
  }
}

/**
 * electron-updater feed configuration the installed package consults: a generic provider whose base
 * URL the updater appends `<channel>-linux.yml` to.
 * @param feedUrl - Feed base URL ending in one slash.
 * @returns Contents of the packaged `app-update.yml`.
 */
export function renderAppUpdateYaml(feedUrl: string): string {
  return ['provider: generic', `url: ${feedUrl}`, ''].join('\n')
}

/**
 * Installation marker the application reads at runtime: it tells the update hand-off that a package manager owns
 * this installation and names the releases that offer the newer package.
 * @param releasesUrl - Release page of this repository.
 * @returns Contents of the packaged `deb-installation.json`.
 */
export function renderDebInstallation(releasesUrl: string): string {
  return `${JSON.stringify({ releasesUrl })}\n`
}

/**
 * Package identity electron-updater reads when it selects its Linux updater. Without it the library assumes an AppImage
 * and its updater refuses to check outside one; `deb` selects the updater that checks every packaged installation.
 * @returns Contents of the packaged `package-type`.
 */
export function renderPackageType(): string {
  return 'deb\n'
}

/**
 * Add the files that integrate the application into the desktop: a command link, the application menu entry, icons,
 * license documents, the update feed, the installation marker, the package identity, and the maintainer scripts.
 * @param stage - Staging root that becomes the root directory of the package.
 * @param homepage - Project home page that the copyright file names as its source.
 * @param feedUrl - Base URL of the update feed the package carries; omitted for Linux RISC-V.
 * @param architecture - Target CPU.
 */
async function writeDesktopIntegration(
  stage: string, homepage: string, feedUrl: string | undefined, architecture: LinuxPackageArchitecture,
): Promise<void> {
  const write = async (path: string, content: string, mode = 0o644): Promise<void> => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content, { mode })
  }
  await mkdir(join(stage, 'usr', 'bin'), { recursive: true })
  await symlink(`${LINUX_INSTALL_DIRECTORY}/${LINUX_PACKAGE_NAME}`, join(stage, 'usr', 'bin', LINUX_PACKAGE_NAME))
  await write(join(stage, 'usr', 'share', 'applications', `${LINUX_PACKAGE_NAME}.desktop`), renderDesktopEntry(architecture))
  if (feedUrl !== undefined) await write(join(stage, 'opt', LINUX_PACKAGE_NAME, 'resources', 'app-update.yml'), renderAppUpdateYaml(feedUrl))
  await write(join(stage, 'opt', LINUX_PACKAGE_NAME, 'resources', DEB_INSTALLATION_FILE), renderDebInstallation(LINUX_RELEASES_URL))
  await write(join(stage, 'opt', LINUX_PACKAGE_NAME, 'resources', PACKAGE_TYPE_FILE), renderPackageType())
  for (const size of ICON_SIZES) {
    const icon = join(stage, 'usr', 'share', 'icons', 'hicolor', `${size}x${size}`, 'apps', `${LINUX_PACKAGE_NAME}.png`)
    await mkdir(dirname(icon), { recursive: true })
    await sharp(ICON_SOURCE).resize(size, size).png().toFile(icon)
  }
  await write(join(stage, DOCUMENTATION, 'copyright'), renderCopyright(await readFile(join(REPOSITORY_ROOT, 'LICENSE'), 'utf8'), homepage))
  await write(join(stage, DOCUMENTATION, 'ThirdPartyNotices.md'), await readFile(join(REPOSITORY_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8'))
  const script = renderMaintenanceScript()
  await write(join(stage, 'DEBIAN', 'postinst'), script, 0o755)
  await write(join(stage, 'DEBIAN', 'postrm'), script, 0o755)
}

/**
 * Copy the application, add its desktop integration, and measure the result.
 * @param stage - Staging root that becomes the root directory of the package.
 * @param application - Unpacked application directory.
 * @param homepage - Project home page for the copyright file.
 * @param feedUrl - Base URL of the update feed the package carries; omitted for Linux RISC-V.
 * @param architecture - Target CPU.
 * @returns Bytes of the regular files the package installs.
 */
async function stagePackage(
  stage: string, application: string, homepage: string, feedUrl: string | undefined,
  architecture: LinuxPackageArchitecture,
): Promise<number> {
  await assertPackageableTree(application)
  const payload = join(stage, 'opt', LINUX_PACKAGE_NAME)
  await cp(application, payload, { recursive: true, verbatimSymlinks: true })
  // The unpacked tree carries the feed of the AppImage. A package manager owns this installation, so the package
  // carries its own feed, whose newer package the application offers from its release page, and names itself a Debian
  // package, which selects the updater that checks outside an AppImage.
  await rm(join(payload, 'resources', 'app-update.yml'), { force: true })
  await writeDesktopIntegration(stage, homepage, feedUrl, architecture)
  const tree = await collectTree(stage)
  await normalizeModes(tree, join(payload, SANDBOX_HELPER))
  assertContainedLinks(tree, stage, application)
  await chmod(stage, 0o755)
  return tree.filter(entry => !entry.directory && !entry.link).reduce((sum, entry) => sum + entry.bytes, 0)
}

/**
 * End one process and the processes it started. `dpkg-deb` compresses in a child of its own, which
 * outlives a termination of its parent.
 * @param pid - Process to end, if it started.
 * @param signal - Signal that every process of the tree receives.
 */
function terminateTree(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid === undefined) return
  // Linux lists the direct children of one process in this file; it is gone once the process has exited.
  if (existsSync(`/proc/${pid}/task/${pid}/children`)) {
    for (const child of readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').match(/[0-9]+/gu) ?? []) {
      terminateTree(Number(child), signal)
    }
  }
  try { process.kill(pid, signal) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
}

/**
 * Run one packaging tool and return its standard output.
 * @param file - Tool on `PATH`.
 * @param args - Arguments of the tool.
 * @param signal - Signal that ends an interrupted build; it also ends the tool and its children.
 * @param environment - Environment of the tool; the packaging environment reaches `dpkg-deb` unchanged.
 * @returns Standard output of the tool.
 */
async function run(file: string, args: readonly string[], signal: AbortSignal, environment?: NodeJS.ProcessEnv): Promise<string> {
  const tool = execute(file, args, { encoding: 'utf8', maxBuffer: LISTING_BYTES, env: environment })
  const ended = (): void => terminateTree(tool.child?.pid, 'SIGTERM')
  if (signal.aborted) ended()
  else signal.addEventListener('abort', ended, { once: true })
  try {
    const { stdout } = await tool
    return String(stdout)
  } catch (error) {
    // The tool ends by a signal after an interrupt; the interrupt is the failure worth reporting.
    if (signal.aborted) throw signal.reason
    throw error
  } finally { signal.removeEventListener('abort', ended) }
}

/**
 * Remove the staging directories and unfinished archives of an earlier build that never ended: a packaging
 * supervisor stops a stage with SIGKILL, which runs no cleanup.
 * @param artifactsRoot - Directory that receives the finished package and holds its unfinished archives.
 */
async function removeInterruptedBuilds(artifactsRoot: string): Promise<void> {
  for (const entry of await readdir(dirname(artifactsRoot), { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith(STAGING_PREFIX)) {
      await rm(join(entry.parentPath, entry.name), { recursive: true, force: true })
    }
  }
  for (const entry of await readdir(artifactsRoot)) {
    if (entry.endsWith('.deb.tmp')) await rm(join(artifactsRoot, entry), { force: true })
  }
}

/**
 * Check a built archive before it replaces an earlier package.
 * @param file - Archive that `dpkg-deb` wrote.
 * @param version - Debian version the control file must carry.
 * @param architecture - Debian architecture the archive must carry.
 * @param signal - Signal that ends an interrupted build; it also terminates the tool.
 */
async function verifyPackage(file: string, version: string, architecture: 'amd64' | 'riscv64', signal: AbortSignal): Promise<void> {
  assertControlFields(await run('dpkg-deb', ['--field', file], signal), version, architecture)
  assertLinuxPackageEntries((await run('dpkg-deb', ['--contents', file], signal)).split('\n'), architecture)
  assertMaintenanceScripts(await run('dpkg-deb', ['--info', file], signal))
}

/** One Ubuntu package build from an already assembled application directory. */
export interface LinuxDebRequest {
  /** Version that names the artifacts, such as `0.3.0-rc.2` or `0.3.0-rc.2.20261214.1`. */
  readonly version: string
  /** Unpacked application directory that electron-builder wrote and the runtime smoke checked. */
  readonly application: string
  /** Directory that receives the finished package. */
  readonly artifactsRoot: string
  /** Filename marker of the packaging mode: `-unsigned`, or empty for an official package. */
  readonly suffix: string
  /** Packaging environment, which names the maintainer and may set `SOURCE_DATE_EPOCH`. */
  readonly environment: NodeJS.ProcessEnv
  /** Target CPU architecture; defaults to the linux-x64 target. */
  readonly architecture?: LinuxPackageArchitecture
}

/**
 * Assemble the Ubuntu package of one unpacked application directory and verify the archive.
 * A call that ends leaves neither a staging directory nor an unfinished archive behind, and removes what an
 * interrupted earlier call left.
 * @param request - Application directory, version, destination, and packaging environment.
 * @returns Absolute path of the finished package.
 */
export async function packageLinuxDeb(request: LinuxDebRequest): Promise<string> {
  const { application, environment } = request
  const architecture = request.architecture ?? 'x64'
  const journal = process.env.DSH_DESKTOP_PACKAGING_RUN_DIR
  const unpacked = join(application, LINUX_PACKAGE_NAME)
  if (!(await stat(unpacked).then(details => details.isFile(), (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return false
    throw error
  }))) throw new Error(`desktop package: ${application} holds no ${LINUX_PACKAGE_NAME} executable`)
  const { dependencies, ...identity } = await packagingStep(journal, 'linux:deb:dependencies', async () => ({
    version: debianPackageVersion(request.version),
    maintainer: resolveLinuxPackageMaintainer(environment, { unsigned: request.suffix === '-unsigned' }),
    feedUrl: architecture === 'riscv64'
      ? undefined
      : resolveLinuxUpdateFeedUrl(environment, { unsigned: request.suffix === '-unsigned' }),
    homepage: PROJECT_HOMEPAGE,
    dependencies: linuxPackageDependencies(await linuxSystemLibraries(application)),
  }))
  await removeInterruptedBuilds(request.artifactsRoot)
  const stage = await mkdtemp(join(dirname(request.artifactsRoot), STAGING_PREFIX))
  const file = join(request.artifactsRoot, linuxPackageFilename(request.version, request.suffix, architecture))
  const pending = `${file}.tmp`
  // An interrupt from the keyboard reaches this process and the tool alike; a supervisor may signal this process
  // alone, so the interrupt also ends the tool and lets the cleanup below run.
  const controller = new AbortController()
  const interrupted = (): void => controller.abort()
  process.once('SIGINT', interrupted)
  process.once('SIGTERM', interrupted)
  try {
    const installedBytes = await packagingStep(journal, 'linux:deb:stage', () => stagePackage(stage, application, identity.homepage, identity.feedUrl, architecture))
    await mkdir(join(stage, 'DEBIAN'), { recursive: true })
    await writeFile(join(stage, 'DEBIAN', 'control'), renderControlFile({ ...identity, ...dependencies, installedBytes, architecture: DEBIAN_ARCHITECTURE[architecture] }))
    await packagingStep(journal, 'linux:deb:build',
      () => run('dpkg-deb', ['--root-owner-group', '--build', stage, pending], controller.signal, environment))
    await packagingStep(journal, 'linux:deb:verify', () => verifyPackage(pending, identity.version, DEBIAN_ARCHITECTURE[architecture], controller.signal))
    await rename(pending, file)
    return file
  } finally {
    process.removeListener('SIGINT', interrupted)
    process.removeListener('SIGTERM', interrupted)
    await rm(stage, { recursive: true, force: true })
    await rm(pending, { force: true })
  }
}

/** Package the assembled application of the selected target; the packaging entry runs this as its last stage. */
async function main(): Promise<void> {
  const { values } = parseArgs({ options: { unsigned: { type: 'boolean', default: false } }, allowPositionals: false })
  const target = resolveDesktopBuildTarget()
  if (target !== 'linux-x64' && target !== 'linux-riscv64') {
    throw new Error('desktop package: the Ubuntu package requires a Linux target (linux-x64 or linux-riscv64)')
  }
  if (target === 'linux-riscv64' && !values.unsigned) {
    throw new Error('desktop package: linux-riscv64 supports local unsigned builds only; pass --unsigned')
  }
  const output = desktopArtifactOutput(resolveDesktopTargetBuildPaths(), { unsigned: values.unsigned, skipNotarization: false })
  const { executable } = unpackedDesktopPaths(output.directory, target)
  const { version } = JSON.parse(await readFile(join(APP_ROOT, 'package.json'), 'utf8')) as { version: string }
  const file = await packageLinuxDeb({
    version: resolveDesktopBuildVersion(process.env, version), application: dirname(executable),
    artifactsRoot: output.directory, suffix: output.suffix, environment: process.env,
    architecture: target === 'linux-riscv64' ? 'riscv64' : 'x64',
  })
  console.log(`DEB: ${file}`)
}

if (import.meta.main) await main()
