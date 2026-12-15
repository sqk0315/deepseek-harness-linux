/** Environment variable naming the package maintainer in the `Name <email>` form Debian requires. */
export const LINUX_MAINTAINER_ENV: 'DSH_DESKTOP_LINUX_MAINTAINER'

/**
 * Read the maintainer of the Ubuntu package before packaging starts.
 * An official package requires its maintainer; a local unsigned package defaults to the local-build identity.
 * @param environment Loaded packaging settings and inherited build environment.
 * @param options Packaging mode; a local package defaults its maintainer.
 * @returns Maintainer in the `Name <email>` form. A missing or malformed official maintainer throws.
 */
export function resolveLinuxPackageMaintainer(environment: NodeJS.ProcessEnv, options?: { unsigned?: boolean }): string

/**
 * Convert a Desktop build version into a Debian package version.
 * @param version Desktop build version.
 * @returns Debian version in which each hyphen is a tilde. A version that is still invalid throws.
 */
export function debianPackageVersion(version: string): string

/**
 * Name the Ubuntu package archive of one build.
 * @param version Desktop build version that names the artifacts.
 * @param suffix Filename marker of the packaging mode.
 * @returns Archive file name.
 */
export function linuxPackageFilename(version: string, suffix: string): string
