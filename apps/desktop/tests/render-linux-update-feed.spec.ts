/** The release feed names one archive with the digest electron-updater verifies and the version it compares. */

import { describe, expect, it } from 'vitest'
import { LINUX_RELEASES_URL } from '../scripts/linux-package-settings.mjs'
import { releaseAssetBase, renderLinuxUpdateFeed } from '../scripts/render-linux-update-feed.ts'

describe('Linux update feed', () => {
  it('publishes the archive under the release of the tag the application opens', () => {
    const version = '0.3.0-rc.4.20261219.63387'
    expect(releaseAssetBase(LINUX_RELEASES_URL, version)).toBe(`${LINUX_RELEASES_URL}/download/v${version}`)
    expect(releaseAssetBase('https://example.com/releases/', '0.3.0')).toBe('https://example.com/releases/download/v0.3.0')
  })

  it('renders the generic-provider document of one archive', () => {
    const document = renderLinuxUpdateFeed({
      version: '0.3.0-rc.4.20261219.63387',
      fileName: 'deepseek-harness-0.3.0-rc.4.20261219.63387-linux-x86_64-unsigned.deb',
      url: 'https://github.com/sqk0315/deepseek-harness-linux/releases/download/v0.3.0-rc.4.20261219.63387/deepseek-harness-0.3.0-rc.4.20261219.63387-linux-x86_64-unsigned.deb',
      sha512: '3q2+7wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
      size: 334144908,
      releaseDate: new Date('2026-12-19T09:47:00.000Z'),
    })
    expect(document).toBe([
      'version: 0.3.0-rc.4.20261219.63387',
      "releaseDate: '2026-12-19T09:47:00.000Z'",
      'path: deepseek-harness-0.3.0-rc.4.20261219.63387-linux-x86_64-unsigned.deb',
      'files:',
      '  - url: https://github.com/sqk0315/deepseek-harness-linux/releases/download/v0.3.0-rc.4.20261219.63387/deepseek-harness-0.3.0-rc.4.20261219.63387-linux-x86_64-unsigned.deb',
      '    sha512: 3q2+7wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
      '    size: 334144908',
      '',
    ].join('\n'))
  })
})
