/** Narrow a Desktop packaging target to the subset the publisher and upload pipeline supports. */

import type { DesktopAutoUpdateTarget } from '@deepseek-ai/dsh-desktop-publisher/desktop-auto-update-environment.mjs'
import type { DesktopPackageTargetName } from './package-target.ts'

/**
 * Reject packaging targets that only exist as local unsigned packages.
 * @param target - Desktop packaging target selected by the caller.
 * @returns The target as one the publication helpers can name.
 */
export function desktopPublishTarget(target: DesktopPackageTargetName): DesktopAutoUpdateTarget {
  if (target === 'linux-riscv64') {
    throw new Error('desktop publish: linux-riscv64 supports local unsigned packages only and cannot be published')
  }
  return target
}
