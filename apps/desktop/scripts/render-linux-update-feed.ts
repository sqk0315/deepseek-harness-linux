/** Render the electron-updater feed metadata of one built Ubuntu package for the repository's release feed. */

import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { promisify } from 'node:util'
import { debReleaseTag } from '../src/linux-deb-update.ts'
import { LINUX_RELEASES_URL, linuxFeedVersion } from './linux-package-settings.mjs'

const execute = promisify(execFile)

/** Metadata of one built package that names the feed entry the updater compares against. */
export interface LinuxUpdateFeedInput {
  /** Desktop build version the packaged application reports. */
  readonly version: string
  /** Archive file name on the release page. */
  readonly fileName: string
  /** Absolute URL that downloads the archive. */
  readonly url: string
  /** SHA-512 of the archive, base64-encoded as electron-updater verifies it. */
  readonly sha512: string
  /** Archive size in bytes. */
  readonly size: number
  /** Moment the archive was built. */
  readonly releaseDate: Date
}

/**
 * Render the feed document of one package, in the shape electron-updater's generic provider reads:
 * the build version it compares semantically, and the one archive that installs it.
 * @param input - Version, archive identity, digest, size, and build moment.
 * @returns YAML document of one feed entry.
 */
export function renderLinuxUpdateFeed(input: LinuxUpdateFeedInput): string {
  return [
    `version: ${input.version}`,
    `releaseDate: '${input.releaseDate.toISOString()}'`,
    `path: ${input.fileName}`,
    'files:',
    `  - url: ${input.url}`,
    `    sha512: ${input.sha512}`,
    `    size: ${input.size}`,
    '',
  ].join('\n')
}

/**
 * Download base of the release that publishes one build version; the feed names each archive under it.
 * The application opens the release of the same tag, so the release must carry it.
 * @param releasesUrl - Release page of the repository.
 * @param version - Desktop build version.
 * @returns Base URL without a trailing slash.
 */
export function releaseAssetBase(releasesUrl: string, version: string): string {
  return `${releasesUrl.replace(/\/+$/u, '')}/download/${debReleaseTag(version)}`
}

/** Hash one archive the way electron-updater verifies it: SHA-512 over the whole file, base64-encoded. */
export function hashArchive(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512')
    const stream = createReadStream(path)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('base64')))
    stream.on('error', reject)
  })
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  const { values, positionals } = parseArgs({
    options: {
      'asset-base': { type: 'string', default: '' },
      out: { type: 'string', default: '' },
    },
    allowPositionals: true,
  })
  const archive = positionals[0]
  if (archive === undefined || positionals.length !== 1) {
    console.error('usage: tsx scripts/render-linux-update-feed.ts <package.deb> [--asset-base <url>] [--out <file>]')
    process.exit(2)
  }
  const debianVersion = (await execute('dpkg-deb', ['--field', archive, 'Version'])).stdout.trim()
  const version = linuxFeedVersion(debianVersion)
  const details = await stat(archive)
  const assetBase = values['asset-base'] === '' ? releaseAssetBase(LINUX_RELEASES_URL, version) : values['asset-base']
  const document = renderLinuxUpdateFeed({
    version,
    fileName: basename(archive),
    url: `${assetBase.replace(/\/+$/u, '')}/${basename(archive)}`,
    sha512: await hashArchive(archive),
    size: details.size,
    // The moment of the archive itself keeps a repeated rendering byte-identical.
    releaseDate: details.mtime,
  })
  if (values.out === '') process.stdout.write(document)
  else {
    await mkdir(dirname(values.out), { recursive: true })
    await writeFile(values.out, document)
  }
}
