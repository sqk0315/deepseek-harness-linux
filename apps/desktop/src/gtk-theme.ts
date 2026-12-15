/**
 * Keep the GTK theme preference in step with the application theme on Linux.
 *
 * Electron paints popup menus and message boxes from the system toolkit theme and ignores
 * `nativeTheme.themeSource` for them, so an application in dark mode on a light desktop shows
 * light menus. The toolkit's dark preference is the one lever: this module writes it whenever the
 * application forces a theme.
 *
 * Two properties of the toolkit drive the design. Its backend re-applies the system value after
 * the first write and whenever the desktop theme changes, so the preference is put back on each
 * Chromium theme update that reveals a foreign value. Chromium also derives the `system`
 * appearance from the same setting, so the value seen before the first write is remembered and
 * restored when the application returns to `system`.
 */

import type { GtkDarkPreference } from './gtk-settings.ts'

/** Theme preference of the application, as the renderer publishes it. */
export type ThemePreference = 'system' | 'light' | 'dark'

/** The events and state of Electron's theme bridge this module consumes. */
export interface ThemeEvents {
  /** Notified whenever Chromium re-reads the native theme. */
  on(event: 'updated', listener: () => void): unknown
  /** @returns Removes a listener added by {@link ThemeEvents.on}. */
  removeListener(event: 'updated', listener: () => void): unknown
}

/** Toolkit theme synchronization for one application run. */
export interface GtkThemeSync {
  /**
   * Carry the application's theme preference into the toolkit.
   * @param preference - The theme the application now uses.
   */
  set(preference: ThemePreference): void
  /** Stop restoring the preference; the toolkit keeps its current value. */
  dispose(): void
}

/** Binding attempts: the toolkit is normally ready on the first call, later ones only cover a late display. */
const BIND_ATTEMPTS = 4
/** Restorations per preference; the backend overrides once, so more means a desktop that keeps rewriting it. */
const MAX_RESTORATIONS = 8

/**
 * Synchronize the toolkit theme preference with the application theme.
 * @param theme - Electron's theme bridge, for the native theme updates that reveal backend writes.
 * @param load - Binds to the toolkit settings; returns `undefined` while that is impossible.
 * @returns The synchronization handle.
 */
export function installGtkThemeSync(theme: ThemeEvents, load: () => GtkDarkPreference | undefined): GtkThemeSync {
  let preference: ThemePreference | undefined
  let gtk: GtkDarkPreference | undefined
  let attempts = 0
  let written = false
  let systemDark = false
  let restorations = 0
  let pending: { clear(): void } | undefined

  const bind = (): GtkDarkPreference | undefined => {
    if (gtk === undefined && attempts < BIND_ATTEMPTS) {
      attempts++
      try {
        gtk = load()
      } catch {
        gtk = undefined
      }
    }
    return gtk
  }
  const write = (dark: boolean): void => {
    try {
      gtk?.write(dark)
    } catch {
      // A settings object that stopped accepting writes leaves the menus in their current theme.
    }
  }
  /** Put the application's preference back after the backend re-applied the system value. */
  const restore = (): void => {
    pending = undefined
    const settings = bind()
    if (settings === undefined || preference === undefined || preference === 'system') return
    const dark = preference === 'dark'
    let current: boolean
    try {
      current = settings.read()
    } catch {
      return
    }
    if (current === dark) return
    systemDark = current
    if (restorations >= MAX_RESTORATIONS) {
      if (restorations === MAX_RESTORATIONS) {
        restorations++
        console.warn('dsh desktop: the toolkit keeps replacing the application theme; native menus follow the system theme')
      }
      return
    }
    restorations++
    write(dark)
  }
  const updated = (): void => {
    pending ??= defer(restore)
  }

  theme.on('updated', updated)
  return {
    set(next) {
      preference = next
      restorations = 0
      const settings = bind()
      if (settings === undefined) return
      if (next === 'system') {
        // Without a write of ours in effect the toolkit already holds the system value.
        if (written) {
          write(systemDark)
          written = false
        }
        return
      }
      const dark = next === 'dark'
      if (!written) {
        try {
          systemDark = settings.read()
        } catch {
          // Keep the last known system value.
        }
      }
      write(dark)
      written = true
    },
    dispose() {
      theme.removeListener('updated', updated)
      pending?.clear()
      pending = undefined
    },
  }
}

/** Run `task` after the current theme notification has returned. */
function defer(task: () => void): { clear(): void } {
  const handle = setImmediate(task)
  return { clear: () => { clearImmediate(handle) } }
}
