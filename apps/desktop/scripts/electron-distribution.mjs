/** Locate the explicitly supplied Electron distribution for an architecture Electron cannot download. */

import { readFileSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

/** Environment variable naming an already-extracted Electron distribution directory. */
export const ELECTRON_DIST_ENV = 'DSH_DESKTOP_ELECTRON_DIST'

/**
 * Read the directory that supplies a target Electron distribution.
 * @param {NodeJS.ProcessEnv} environment - Packaging environment.
 * @returns {string} Absolute path of the supplied Electron distribution directory.
 */
export function resolveSuppliedElectronDirectory(environment = process.env) {
  const value = environment[ELECTRON_DIST_ENV]
  if (value === undefined || value.trim() === '') {
    throw new Error(`desktop electron: ${ELECTRON_DIST_ENV} must name an extracted Electron distribution directory`)
  }
  if (!isAbsolute(value) || value.includes('\0')) {
    throw new Error(`desktop electron: ${ELECTRON_DIST_ENV} must be an absolute directory: ${value}`)
  }
  let details
  try {
    details = statSync(value)
  }
  catch {
    throw new Error(`desktop electron: ${ELECTRON_DIST_ENV} names a missing directory: ${value}`)
  }
  if (!details.isDirectory()) {
    throw new Error(`desktop electron: ${ELECTRON_DIST_ENV} must name an extracted Electron distribution directory, not a file: ${value}`)
  }
  return value
}

/**
 * Read the Electron version recorded by a supplied distribution.
 * @param {string} directory - Extracted Electron distribution directory.
 * @returns {string} Electron version from its `version` file.
 */
export function readSuppliedElectronVersion(directory) {
  let version
  try {
    version = readFileSync(join(directory, 'version'), 'utf8').trim()
  }
  catch {
    throw new Error(`desktop electron: ${directory} has no readable version file`)
  }
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) {
    throw new Error(`desktop electron: ${directory}/version does not name an Electron release: ${JSON.stringify(version)}`)
  }
  return version
}
