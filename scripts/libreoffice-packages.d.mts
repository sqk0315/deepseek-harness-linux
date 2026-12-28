/** Target engine and transitive installed packages for Office process sidecars. */

/** Pinned portable LibreOffice engine downloaded for Linux RISC-V. */
export const LIBREOFFICE_WASM_ARCHIVE: {
  readonly name: '@deepseek-ai/libreoffice-kit-wasm'
  readonly version: '0.2.4'
  readonly url: string
  readonly integrity: string
}

/**
 * Require the declared native engine for the target. Linux targets select the glibc engine for their CPU;
 * Linux RISC-V selects the portable WASM engine.
 * @param manifest - Installed kit manifest.
 * @param target - Distribution platform and CPU.
 * @returns Engine package suffix.
 * @throws {Error} When the kit manifest does not declare a native engine for the target.
 */
export function selectOfficeEngine(manifest: { optionalDependencies?: Record<string, string> }, target: { platform: string; arch: string }): string

/**
 * Return absolute package directories inside the installed project, rejecting an incomplete closure.
 * @param staging - Symlink-free installed Node project.
 * @param target - Distribution platform and CPU.
 * @returns Installed package directories.
 */
export function officePackageDirectories(staging: string, target: { platform: string; arch: string }): Promise<string[]>
