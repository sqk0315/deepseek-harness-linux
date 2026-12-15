/**
 * Access to the GTK setting behind the native surfaces Electron paints on Linux.
 *
 * Chromium colors popup menus and message boxes from the toolkit theme rather than from
 * `nativeTheme.themeSource`, and reads the same toolkit state to decide what "system" looks
 * like. `gtk-application-prefer-dark-theme` is the one input the application can change while
 * it runs. Values go through `GValue`, so no variadic `g_object_get` call is needed.
 */

import { createRequire } from 'node:module'

/** The toolkit's theme preference as this process sees it. */
export interface GtkDarkPreference {
  /** @returns Whether the toolkit currently prefers a dark theme. */
  read(): boolean
  /** @param dark - Whether popup menus and dialogs should use the dark theme. */
  write(dark: boolean): void
}

/** The part of the FFI binding this module uses. */
interface ForeignFunctionInterface {
  load(path: string): { func(prototype: string): (...args: never[]) => unknown }
  alloc(type: string, length: number): unknown
}

/**
 * Bind to the GTK settings of this process.
 * @returns Read and write access to the dark theme preference, or `undefined` when the process
 * has no GTK 3, no FFI binding, or no initialized toolkit to talk to.
 */
export function loadGtkDarkPreference(): GtkDarkPreference | undefined {
  try {
    const ffi = createRequire(import.meta.url)('koffi') as ForeignFunctionInterface
    const gtk = ffi.load('libgtk-3.so.0')
    const gobject = ffi.load('libgobject-2.0.so.0')
    const getSettings = gtk.func('void *gtk_settings_get_default()') as () => unknown
    const settings = getSettings()
    // Null until the toolkit has opened a display, which Chromium does during startup.
    if (settings === null || settings === undefined) return undefined
    const getType = gobject.func('size_t g_type_from_name(const char *name)') as (name: string) => bigint
    const booleanType = getType('gboolean')
    const valueInit = gobject.func('void *g_value_init(void *value, size_t g_type)') as (value: unknown, type: bigint) => unknown
    const valueUnset = gobject.func('void g_value_unset(void *value)') as (value: unknown) => void
    const getProperty = gobject.func('void g_object_get_property(void *object, const char *property_name, void *value)') as (
      object: unknown,
      name: string,
      value: unknown,
    ) => void
    const getBoolean = gobject.func('int g_value_get_boolean(void *value)') as (value: unknown) => number
    // g_object_set is variadic: (object, name, gboolean, NULL). A fixed prototype passes integer
    // and pointer arguments identically on x86-64 and aarch64.
    const setProperty = gobject.func('int g_object_set(void *object, const char *name, int value, void *end)') as (
      object: unknown,
      name: string,
      value: number,
      end: null,
    ) => number
    return {
      read: () => {
        // A GValue is three pointers wide and must arrive zeroed, which this allocator guarantees.
        const value = ffi.alloc('uint8', 32)
        valueInit(value, booleanType)
        try {
          getProperty(settings, 'gtk-application-prefer-dark-theme', value)
          return getBoolean(value) !== 0
        } finally {
          valueUnset(value)
        }
      },
      write: (dark) => {
        setProperty(settings, 'gtk-application-prefer-dark-theme', dark ? 1 : 0, null)
      },
    }
  } catch {
    return undefined
  }
}
