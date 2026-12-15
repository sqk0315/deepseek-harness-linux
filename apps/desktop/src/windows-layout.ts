/** Shared geometry and platform scope of the main-window caption that the page paints. */

/** Caption height in device-independent pixels. */
export const WINDOWS_TITLEBAR_HEIGHT = 40

/**
 * Whether the main window hides the system title bar and the page paints its caption.
 * Electron's Linux title bar and menu bar take the system GTK theme rather than the application
 * theme, so Linux shares the Windows caption: the page paints the strip and the window controls
 * overlay it with the colors that Windows and Linux pass.
 * @param platform - Platform hosting the window.
 * @returns Whether the page owns the caption strip.
 */
export function hasPageCaption(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' || platform === 'linux'
}
