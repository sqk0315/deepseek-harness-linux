/** Update hand-off of the Ubuntu package: its release page replaces the in-place download that no package installation can perform. */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Marker the Ubuntu package installs into `resources/`, naming where its newer packages are published. */
export const DEB_INSTALLATION_FILE = 'deb-installation.json'

/** Installation facts the marker records. */
export interface DebInstallation {
  /** Page that lists the releases of this package: an https URL without a trailing slash, query, or fragment. */
  readonly releasesUrl: string
}

/** Number without a leading zero. */
const NUMBER = '(?:0|[1-9]\\d*)'
/** Dot-separated identifiers of letters, digits, and hyphens. */
const IDENTIFIERS = '[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*'
/** Desktop build version: three numbers with optional prerelease and build identifiers, and nothing a URL path could escape through. */
const BUILD_VERSION = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-${IDENTIFIERS})?(?:\\+${IDENTIFIERS})?$`, 'u')

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether one value is an https page URL that carries no credentials, query, or fragment. */
function isReleasePageUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.username === '' && url.password === '' && url.search === '' && url.hash === ''
  } catch {
    return false
  }
}

/**
 * Read the installation marker of the Ubuntu package.
 * @param resourcesPath - Resources directory of the packaged application.
 * @param platform - Host OS identifier, defaulting to process.platform.
 * @returns The marker of a package installation on Linux, and undefined for every other installation or an unreadable marker.
 */
export function readDebInstallation(resourcesPath: string, platform: NodeJS.Platform = process.platform): DebInstallation | undefined {
  if (platform !== 'linux') return undefined
  let document: unknown
  try {
    document = JSON.parse(readFileSync(join(resourcesPath, DEB_INSTALLATION_FILE), 'utf8'))
  } catch {
    return undefined
  }
  const releasesUrl = isRecord(document) ? document.releasesUrl : undefined
  return isReleasePageUrl(releasesUrl) ? { releasesUrl: releasesUrl.replace(/\/+$/u, '') } : undefined
}

/**
 * Tag of the release that publishes one Desktop build version; the feed of that release names the same tag.
 * @param version - Desktop build version.
 * @returns Tag name.
 */
export function debReleaseTag(version: string): string {
  return `v${version}`
}

/**
 * Resolve the page that offers the package of the version the feed announced.
 * @param installation - Marker of the running package.
 * @param version - Version the feed announced, when the main process holds a valid one.
 * @returns Page of that release, or the list of releases when the version cannot name one.
 */
export function debReleasePageUrl(installation: DebInstallation, version: string | undefined): string {
  const releases = installation.releasesUrl.replace(/\/+$/u, '')
  return version !== undefined && BUILD_VERSION.test(version)
    ? `${releases}/tag/${debReleaseTag(version)}`
    : releases
}
