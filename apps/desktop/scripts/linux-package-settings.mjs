/** Resolve the maintainer, update feed, and Debian version of the Ubuntu package. */

/** Environment variable naming the package maintainer in the `Name <email>` form Debian requires. */
export const LINUX_MAINTAINER_ENV = 'DSH_DESKTOP_LINUX_MAINTAINER'

/** Environment variable naming the base URL of the update feed baked into the package. */
export const LINUX_UPDATE_FEED_ENV = 'DSH_DESKTOP_LINUX_UPDATE_FEED_URL'

/** Maintainer recorded by a local package, which has no release owner of its own. */
const LOCAL_MAINTAINER = 'DSH Local Build <noreply@invalid>'

/** Update feed of this repository's own releases, where a local package checks for newer builds. */
const LOCAL_UPDATE_FEED = 'https://raw.githubusercontent.com/sqk0315/deepseek-harness-linux/linux/update-feed/'

/** Release page of this repository, where a local package publishes its archives and opens the release that updates it. */
export const LINUX_RELEASES_URL = 'https://github.com/sqk0315/deepseek-harness-linux/releases'

/**
 * Read the base URL of the update feed the installed package consults, without a trailing slash.
 * electron-updater appends `<channel>-linux.yml` to this base. An official package names the feed
 * in the Linux configuration file, like its other release settings; a local unsigned package
 * defaults to this repository's own feed unless the environment names another one.
 * @param {NodeJS.ProcessEnv} environment Loaded packaging settings and inherited build environment.
 * @param {{ unsigned?: boolean }} options Packaging mode; a local package defaults the feed.
 * @returns {string} Feed base URL ending in one slash.
 */
export function resolveLinuxUpdateFeedUrl(environment, options = {}) {
  const value = environment[LINUX_UPDATE_FEED_ENV]?.trim()
  const feed = value === undefined || value === ''
    ? (options.unsigned ? LOCAL_UPDATE_FEED : undefined)
    : value
  if (feed === undefined) {
    throw new Error(`desktop package: ${LINUX_UPDATE_FEED_ENV} must name the update feed base URL; set it in the Linux configuration file`)
  }
  let url
  try {
    url = new URL(feed)
  } catch {
    throw new Error(`desktop package: ${LINUX_UPDATE_FEED_ENV} is not a valid URL: ${feed}`)
  }
  if (url.protocol !== 'https:') throw new Error(`desktop package: ${LINUX_UPDATE_FEED_ENV} must use https: ${feed}`)
  // electron-updater copies the query of the base onto every channel file request and resolves a fragment away.
  if (url.search !== '' || url.hash !== '') {
    throw new Error(`desktop package: ${LINUX_UPDATE_FEED_ENV} must carry neither a query nor a fragment: ${feed}`)
  }
  return url.href.endsWith('/') ? url.href : `${url.href}/`
}

/**
 * Convert a Debian package version back into the Desktop build version it packages, the inverse of
 * `debianPackageVersion`: each tilde becomes a hyphen again, so `0.3.0~rc.4` names `0.3.0-rc.4`,
 * the version the packaged application reports and the feed metadata must carry.
 * @param {string} debianVersion Version of the built package.
 * @returns {string} Desktop build version of the same build.
 */
export function linuxFeedVersion(debianVersion) {
  const build = debianVersion.replaceAll('~', '-')
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)*(?:\+[0-9A-Za-z.]+)?$/u.test(build)) {
    throw new Error(`desktop package: ${debianVersion} does not name a Desktop build version for feed metadata`)
  }
  return build
}

/**
 * Read the maintainer of the Ubuntu package.
 * An official package names its maintainer in the Linux configuration file, like its other
 * release settings. A local unsigned package records the local-build identity unless the
 * environment names a maintainer.
 * @param {NodeJS.ProcessEnv} environment Loaded packaging settings and inherited build environment.
 * @param {{ unsigned?: boolean }} options Packaging mode; a local package defaults its maintainer.
 * @returns {string} Maintainer in the `Name <email>` form.
 */
export function resolveLinuxPackageMaintainer(environment, options = {}) {
  const value = environment[LINUX_MAINTAINER_ENV]?.trim()
  if (value === undefined || value === '') {
    if (options.unsigned) return LOCAL_MAINTAINER
    throw new Error(`desktop package: ${LINUX_MAINTAINER_ENV} must name the Ubuntu package maintainer; set it in the Linux configuration file`)
  }
  if (!/^[^\s<>][^<>]* <[^<>\s@]+@[^<>\s@]+>$/u.test(value)) {
    throw new Error(`desktop package: ${LINUX_MAINTAINER_ENV} must be a name and an address in the form "Name <email>"`)
  }
  return value
}

/**
 * Convert a Desktop build version into a Debian package version.
 * Debian policy admits a hyphen in an upstream version only ahead of a Debian revision, and
 * sorts `~` below every other character, so each hyphen becomes a tilde, as in electron-builder's
 * `deb` and `rpm` targets: `0.3.0-rc.2` becomes `0.3.0~rc.2`, which upgrades to `0.3.0`.
 * @param {string} version Desktop build version.
 * @returns {string} Debian version of the same build.
 */
export function debianPackageVersion(version) {
  const debian = version.replaceAll('-', '~')
  if (!/^[0-9][0-9A-Za-z.+:~]*$/u.test(debian)) {
    throw new Error(`desktop package: ${version} is not a valid Debian package version`)
  }
  return debian
}

/**
 * Name the Ubuntu package archive of one build, beside the other artifacts of the same build.
 * @param {string} version Desktop build version that names the artifacts.
 * @param {string} suffix Filename marker of the packaging mode.
 * @param {'x64' | 'riscv64'} arch Target CPU; defaults to the linux-x64 target.
 * @returns {string} Archive file name.
 */
export function linuxPackageFilename(version, suffix, arch = 'x64') {
  if (arch !== 'x64' && arch !== 'riscv64') {
    throw new Error(`desktop package: no Ubuntu package name for architecture ${String(arch)}`)
  }
  const token = arch === 'x64' ? 'x86_64' : arch
  return `deepseek-harness-${version}-linux-${token}${suffix}.deb`
}
