/** Resolve the maintainer and Debian version of the Ubuntu package. */

/** Environment variable naming the package maintainer in the `Name <email>` form Debian requires. */
export const LINUX_MAINTAINER_ENV = 'DSH_DESKTOP_LINUX_MAINTAINER'

/** Maintainer recorded by a local package, which has no release owner of its own. */
const LOCAL_MAINTAINER = 'DSH Local Build <noreply@invalid>'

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
 * @returns {string} Archive file name.
 */
export function linuxPackageFilename(version, suffix) {
  return `deepseek-harness-${version}-linux-x86_64${suffix}.deb`
}
