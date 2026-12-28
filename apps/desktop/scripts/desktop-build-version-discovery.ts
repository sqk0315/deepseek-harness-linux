/**
 * Suggest the next build version for a product version, so the sequence number
 * is derived rather than remembered.
 *
 * `apps/desktop/packaging/README.md#release-versions` gives the form as `<product version>.<date>.<index>`
 * for a prerelease base and `<product version>-test.<date>.<index>` for a
 * stable one. What makes an index correct is which ones are taken, and that is
 * recorded where the builds went: the update bucket for an uploaded build, the
 * local output directory for one that was only handed over. Asking the bucket
 * first is what keeps a test feed's numbering unique across machines, and a
 * fresh CI checkout has no local artifacts to fall back on.
 *
 * Reusing an index would overwrite a published installer and invalidate the
 * checksum in the feed that already points at it, so a bucket that answers
 * must answer completely: the listing follows its pages, and a query that
 * cannot finish within the deadline falls back to the local scan rather than
 * numbering against a partial answer.
 *
 * Linux packages are handed over rather than uploaded, so there is no bucket
 * to ask and the output directory is all there is. A cleared directory or
 * another machine would restart that count below the package already
 * installed, so a Linux index starts at the second of the day the build runs
 * and rises from there; the clock is the only thing such a version depends on.
 */

import { readdir } from 'node:fs/promises'
import { parse } from 'semver'
import { desktopBuildVersionPrefix, validateDesktopBuildVersion } from './desktop-build-version.mjs'
import { DESKTOP_AUTO_UPDATE_ENV, resolveDesktopUploadConfig } from '@deepseek-ai/dsh-desktop-publisher/desktop-auto-update-environment.mjs'
import { createDesktopCos, DESKTOP_COS_REGION } from '@deepseek-ai/dsh-desktop-publisher/desktop-cos.ts'
import { desktopTargetPlatform } from './desktop-build-paths.mjs'
import type { DesktopPackageTargetName } from './package-target.ts'

/** How long the whole bucket listing may take before the suggestion falls back to local artifacts. */
const LISTING_DEADLINE_MS = 8_000

/** Objects one listing page may return. */
const LISTING_PAGE_SIZE = 1000

/** Artifact name electron-builder writes for one build, on any platform; unsigned and unnotarized builds add a suffix. */
const ARTIFACT = new RegExp(
  '(?:^|/)deepseek-harness-(?<version>.+)-(?<platform>mac|win|linux)'
  + '-(?<arch>arm64|x64|x86_64|riscv64)(?:-unsigned|-unnotarized)?\.(?:exe|dmg|zip|deb|AppImage)$', 'u')

/** Platform token of the artifacts a target writes. */
const ARTIFACT_PLATFORM = {
  'win-x64': 'win', 'win-arm64': 'win', 'mac-arm64': 'mac', 'mac-x64': 'mac', 'linux-x64': 'linux', 'linux-riscv64': 'linux',
} as const

/** Architecture tokens electron-builder and the Ubuntu package write for each target. */
const ARTIFACT_ARCH = {
  'win-x64': ['x64'], 'win-arm64': ['arm64'], 'mac-arm64': ['arm64'], 'mac-x64': ['x64'],
  'linux-x64': ['x64', 'x86_64'], 'linux-riscv64': ['riscv64'],
} as const

/** Whether an artifact's platform and CPU tokens belong to one build target. */
function artifactMatches(target: DesktopPackageTargetName, platform: string | undefined, arch: string | undefined): boolean {
  return platform === ARTIFACT_PLATFORM[target] && ARTIFACT_ARCH[target].some(candidate => candidate === arch)
}

/** Inputs that decide which versions are already taken. */
export interface DesktopBuildVersionSuggestionOptions {
  readonly productVersion: string
  readonly target: DesktopPackageTargetName
  readonly environment: NodeJS.ProcessEnv
  /** Date segment to number within; defaults to the day of `clock`. */
  readonly date?: string
  /** Time of the build, which numbers Linux packages; defaults to now where the build runs. */
  readonly clock?: Date
  /** Directory electron-builder writes installers into for this build. */
  readonly artifactsRoot: string
}

/**
 * Format a date as the convention's segment.
 * @param date - Date to format.
 * @returns The date as `YYYYMMDD` in the build host's own time zone.
 */
export function desktopBuildDateSegment(date: Date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${String(date.getFullYear())}${month}${String(date.getDate()).padStart(2, '0')}`
}

/**
 * The smallest index a Linux build may take: the second of the day it runs.
 * @param date - Time of the build.
 * @returns Seconds since local midnight, which is never below an earlier build's index that day.
 */
function desktopBuildSecondOfDay(date: Date): number {
  return date.getHours() * 3_600 + date.getMinutes() * 60 + date.getSeconds()
}

/**
 * Read the sequence numbers already used for one product version and date.
 * @param versions - Versions found in a bucket or directory.
 * @param prefix - Everything a numbered build carries before its index.
 * @returns Every index present, unordered.
 */
function sequenceNumbers(versions: Iterable<string>, prefix: string): number[] {
  const numbers: number[] = []
  for (const version of versions) {
    if (!version.startsWith(prefix)) continue
    const index = version.slice(prefix.length)
    if (/^\d+$/u.test(index)) numbers.push(Number(index))
  }
  return numbers
}

/**
 * Read the versions one output directory already holds for a target.
 * @param target - Target whose artifacts count.
 * @param artifactsRoot - Directory electron-builder wrote installers into.
 * @returns Versions parsed from the artifact names of that target's platform.
 */
async function localVersions(target: DesktopPackageTargetName, artifactsRoot: string): Promise<string[]> {
  const entries = await readdir(artifactsRoot).catch(() => [])
  return entries.map(entry => ARTIFACT.exec(entry))
    .filter(match => artifactMatches(target, match?.groups?.platform, match?.groups?.arch))
    .map(match => match?.groups?.version)
    .filter((version): version is string => version !== undefined && parse(version) !== null)
}

/**
 * Read every version one update bucket publishes for a target.
 * @param options - Product version, target, and environment naming the bucket.
 * @returns Versions parsed from object names, or undefined when the bucket cannot be listed completely in time.
 */
async function remoteVersions(options: DesktopBuildVersionSuggestionOptions): Promise<string[] | undefined> {
  // No Linux build is uploaded from here, so no bucket holds its versions.
  if (ARTIFACT_PLATFORM[options.target] === 'linux') return undefined
  const { platform, arch } = desktopTargetPlatform(options.target)
  // An unconfigured destination has nothing to be unique against; an invalid one must not be mistaken for it.
  if (options.environment[DESKTOP_AUTO_UPDATE_ENV] === undefined
    && options.environment.DOWNLOAD_TEST_ORIGIN === undefined) return undefined
  const update = resolveDesktopUploadConfig(options.environment, platform, arch)
  const secretId = options.environment[update.secretIdEnvName]?.trim()
  const secretKey = options.environment[update.secretKeyEnvName]?.trim()
  if (secretId === undefined || secretId === '' || secretKey === undefined || secretKey === '') return undefined
  // The SDK has no per-request abort, so its own timeout is what releases an unanswered socket.
  const cos = createDesktopCos({ secretId, secretKey }, LISTING_DEADLINE_MS)
  const deadline = Date.now() + LISTING_DEADLINE_MS
  const versions: string[] = []
  let marker: string | undefined
  try {
    do {
      const page = await Promise.race([
        new Promise<{ keys: string[]; next: string | undefined }>((resolveListing, rejectListing) => {
          cos.getBucket({
            Bucket: update.bucket, Region: DESKTOP_COS_REGION, MaxKeys: LISTING_PAGE_SIZE,
            Prefix: `${update.binaryKeyPrefix}/deepseek-harness-`, ...marker === undefined ? {} : { Marker: marker },
          }, (error, data) => {
            if (error !== null && error !== undefined) rejectListing(error instanceof Error ? error : new Error(String(error)))
            else {
              resolveListing({
                keys: (data?.Contents ?? []).map(object => object.Key),
                next: data?.IsTruncated === 'true' ? data.NextMarker ?? data.Contents?.at(-1)?.Key : undefined,
              })
            }
          })
        }),
        new Promise<never>((_resolveDeadline, rejectDeadline) => {
          setTimeout(() => rejectDeadline(new Error('listing deadline')), Math.max(0, deadline - Date.now())).unref()
        }),
      ])
      for (const key of page.keys) {
        const groups = ARTIFACT.exec(key)?.groups
        const version = artifactMatches(options.target, groups?.platform, groups?.arch) ? groups?.version : undefined
        if (version !== undefined && parse(version) !== null) versions.push(version)
      }
      marker = page.next
    } while (marker !== undefined)
  }
  catch (unfinished) {
    // Numbering against a partial listing could reuse a published index, so an unfinished query yields nothing.
    process.stdout.write(`desktop package: the update bucket did not answer completely (${
      unfinished instanceof Error ? unfinished.message : String(unfinished)}); numbering from local artifacts\n`)
    return undefined
  }
  return versions
}

/**
 * Suggest the next build version for today, numbering after what is already taken.
 * @param options - Product version, target, and environment to search.
 * @returns A validated build version whose index is free.
 */
export async function suggestDesktopBuildVersion(options: DesktopBuildVersionSuggestionOptions): Promise<string> {
  const clock = options.clock ?? new Date()
  const prefix = `${desktopBuildVersionPrefix(options.productVersion)}${options.date ?? desktopBuildDateSegment(clock)}.`
  const published = await remoteVersions(options)
  const taken = published ?? await localVersions(options.target, options.artifactsRoot)
  const used = sequenceNumbers(taken, prefix)
  const first = used.length === 0 ? 1 : Math.max(...used) + 1
  const next = ARTIFACT_PLATFORM[options.target] === 'linux' ? Math.max(first, desktopBuildSecondOfDay(clock)) : first
  const suggestion = validateDesktopBuildVersion(`${prefix}${String(next)}`, options.productVersion)
  process.stdout.write(`desktop package: numbering ${suggestion} after ${String(used.length)} ${
    published === undefined ? 'local artifact' : 'published build'}${used.length === 1 ? '' : 's'} for ${prefix}*${
    next > first ? ` and the build time ${String(desktopBuildSecondOfDay(clock))}` : ''}\n`)
  return suggestion
}
