/** Supplied Electron distribution helpers for architectures Electron cannot download. */

/** Environment variable naming an already-extracted Electron distribution directory. */
export const ELECTRON_DIST_ENV: 'DSH_DESKTOP_ELECTRON_DIST'

/**
 * Read the directory that supplies a target Electron distribution.
 * @param environment - Packaging environment.
 * @returns Absolute path of the supplied Electron distribution directory.
 */
export function resolveSuppliedElectronDirectory(environment?: NodeJS.ProcessEnv): string

/**
 * Read the Electron version recorded by a supplied distribution.
 * @param directory - Extracted Electron distribution directory.
 * @returns Electron version from its `version` file.
 */
export function readSuppliedElectronVersion(directory: string): string
