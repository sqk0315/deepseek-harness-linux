import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installGtkThemeSync } from '../src/gtk-theme.ts'
import { loadGtkDarkPreference } from '../src/gtk-settings.ts'

/** A toolkit whose backend can re-apply a system value, as GTK's settings backend does. */
function fakeToolkit() {
  let value = false
  const writes: boolean[] = []
  return {
    writes,
    /** Let the backend re-apply the system value. */
    backend(dark: boolean): void { value = dark },
    preference: {
      read: () => value,
      write: (dark: boolean) => { writes.push(dark); value = dark },
    },
  }
}

/** Let a scheduled restoration run. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => { setImmediate(resolve) })
}

describe('GTK theme synchronization', () => {
  const theme = new EventEmitter()
  afterEach(() => { theme.removeAllListeners(); vi.restoreAllMocks() })

  it('writes the application theme and restores the system value when the application follows the system again', () => {
    const gtk = fakeToolkit()
    const sync = installGtkThemeSync(theme, () => gtk.preference)
    sync.set('system')
    sync.set('dark')
    sync.set('light')
    sync.set('system')
    sync.set('system')
    expect(gtk.writes).toEqual([true, false, false])
    expect(gtk.preference.read()).toBe(false)
  })

  it('puts the preference back after the backend re-applies the system value', async () => {
    const gtk = fakeToolkit()
    installGtkThemeSync(theme, () => gtk.preference).set('dark')
    gtk.backend(false)
    expect(gtk.preference.read()).toBe(false)
    theme.emit('updated')
    await settle()
    expect(gtk.writes).toEqual([true, true])
    expect(gtk.preference.read()).toBe(true)
    // An update that leaves our value alone, such as the one our own write causes, changes nothing.
    theme.emit('updated')
    await settle()
    expect(gtk.writes).toEqual([true, true])
  })

  it('restores the system value the backend showed while the application overrode it', async () => {
    const gtk = fakeToolkit()
    const sync = installGtkThemeSync(theme, () => gtk.preference)
    sync.set('light')
    // The desktop turns dark behind the light override.
    gtk.backend(true)
    theme.emit('updated')
    await settle()
    expect(gtk.writes).toEqual([false, false])
    sync.set('system')
    expect(gtk.writes).toEqual([false, false, true])
    expect(gtk.preference.read()).toBe(true)
  })

  it('samples the system value at the first write, not at installation', () => {
    const gtk = fakeToolkit()
    const sync = installGtkThemeSync(theme, () => gtk.preference)
    sync.set('system')
    gtk.backend(true)
    theme.emit('updated')
    sync.set('dark')
    sync.set('system')
    expect(gtk.writes).toEqual([true, true])
  })

  it('stops restoring after a backend that keeps replacing the preference', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const gtk = fakeToolkit()
    const sync = installGtkThemeSync(theme, () => gtk.preference)
    sync.set('dark')
    for (let round = 0; round < 12; round++) {
      gtk.backend(false)
      theme.emit('updated')
      await settle()
    }
    expect(gtk.writes).toHaveLength(9)
    expect(gtk.preference.read()).toBe(false)
    expect(warn).toHaveBeenCalledOnce()
    // A new preference starts over.
    sync.set('light')
    sync.set('dark')
    gtk.backend(false)
    theme.emit('updated')
    await settle()
    expect(gtk.writes.slice(9)).toEqual([false, true, true])
  })

  it('waits for a toolkit that is not available yet', () => {
    const gtk = fakeToolkit()
    let available = false
    const sync = installGtkThemeSync(theme, () => available ? gtk.preference : undefined)
    sync.set('dark')
    expect(gtk.writes).toEqual([])
    available = true
    sync.set('dark')
    expect(gtk.writes).toEqual([true])
    sync.set('system')
    expect(gtk.writes).toEqual([true, false])
  })

  it('gives up binding after a few attempts and tolerates a binding that throws', () => {
    const load = vi.fn(() => { throw new Error('no toolkit') })
    const sync = installGtkThemeSync(theme, load)
    for (const preference of ['dark', 'light', 'dark', 'light', 'dark'] as const) sync.set(preference)
    expect(load).toHaveBeenCalledTimes(4)
  })

  it('contains a toolkit that rejects reads and writes', () => {
    const fail = (): never => { throw new Error('settings gone') }
    const sync = installGtkThemeSync(theme, () => ({ read: fail, write: fail }))
    expect(() => { sync.set('dark'); sync.set('system') }).not.toThrow()
  })

  it('stops listening when disposed', async () => {
    const gtk = fakeToolkit()
    const sync = installGtkThemeSync(theme, () => gtk.preference)
    sync.set('dark')
    gtk.backend(false)
    theme.emit('updated')
    sync.dispose()
    await settle()
    expect(gtk.writes).toEqual([true])
    expect(theme.listenerCount('updated')).toBe(0)
  })

  it('binds nothing outside a process with an initialized toolkit', () => {
    expect(loadGtkDarkPreference()).toBeUndefined()
  })
})
