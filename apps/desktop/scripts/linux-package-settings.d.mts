/** Environment variable naming the package maintainer in the `Name <email>` form Debian requires. */
export const LINUX_MAINTAINER_ENV: 'DSH_DESKTOP_LINUX_MAINTAINER'

/** Environment variable naming the base URL of the update feed baked into the package. */
export const LINUX_UPDATE_FEED_ENV: 'DSH_DESKTOP_LINUX_UPDATE_FEED_URL'

/** Release page of this repository, where a local package publishes its archives and opens the release that updates it. */
export const LINUX_RELEASES_URL: 'https://github.com/sqk0315/deepseek-harness-linux/releases'

/**
 * Read the maintainer of the Ubuntu package before packaging starts.
 * An official package requires its maintainer; a local unsigned package defaults to the local-build identity.
 * @param environment Loaded packaging settings and inherited build environment.
 * @param options Packaging mode; a local package defaults its maintainer.
 * @returns Maintainer in the `Name <email>` form. A missing or malformed official maintainer throws.
 */
export function resolveLinuxPackageMaintainer(environment: NodeJS.ProcessEnv, options?: { unsigned?: boolean }): string

/**
 * Read the base URL of the update feed the installed package consults.
 * electron-updater appends `<channel>-linux.yml` to this base. An official package requires its
 * feed in the Linux configuration file; a local unsigned package defaults to this repository's own feed.
 * @param environment Loaded packaging settings and inherited build environment.
 * @param options Packaging mode; a local package defaults the feed.
 * @returns Feed base URL ending in one slash. A missing official feed or a non-https URL throws.
 */
export function resolveLinuxUpdateFeedUrl(environment: NodeJS.ProcessEnv, options?: { unsigned?: boolean }): string

/**
 * Convert a Debian package version back into the Desktop build version it packages.
 * @param debianVersion Version of the built package.
 * @returns Desktop build version in which each tilde is a hyphen again. A version outside the build shape throws.
 */
export function linuxFeedVersion(debianVersion: string): string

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
 * @param arch Target CPU; defaults to the linux-x64 target.
 * @returns Archive file name.
 */
export function linuxPackageFilename(version: string, suffix: string, arch?: 'x64' | 'riscv64'): string
