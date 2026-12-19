/** The Ubuntu package hands an update to its release page: a marker identifies the installation and names the releases. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { DEB_INSTALLATION_FILE, debReleasePageUrl, debReleaseTag, readDebInstallation } from '../src/linux-deb-update.ts'

const RELEASES = 'https://github.com/sqk0315/deepseek-harness-linux/releases'

async function fixture(marker?: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-deb-installation-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  if (marker !== undefined) await writeFile(join(directory, DEB_INSTALLATION_FILE), marker)
  return directory
}

describe('Ubuntu package installation marker', () => {
  it.skipIf(process.platform !== 'linux')('reads the release page of the marker of a package installation', async () => {
    expect(readDebInstallation(await fixture(`{"releasesUrl":"${RELEASES}"}\n`))).toEqual({ releasesUrl: RELEASES })
    // Only the package carries the marker, so its absence leaves every other installation untouched.
    expect(readDebInstallation(await fixture())).toBeUndefined()
  })

  it.skipIf(process.platform !== 'linux')('drops the trailing slashes of the release page', async () => {
    expect(readDebInstallation(await fixture(`{"releasesUrl":"${RELEASES}/"}`))).toEqual({ releasesUrl: RELEASES })
  })

  it.skipIf(process.platform !== 'linux')('ignores a marker that is malformed or names an unsafe page', async () => {
    for (const marker of ['', 'not json', 'null', '[]', '"https://example.com/releases"', '{}', '{"releasesUrl":42}',
      '{"releasesUrl":"http://example.com/releases"}', '{"releasesUrl":"ftp://example.com/releases"}',
      '{"releasesUrl":"https://user:pw@example.com/releases"}', '{"releasesUrl":"https://example.com/releases?page=1"}',
      '{"releasesUrl":"https://example.com/releases#latest"}']) {
      expect(readDebInstallation(await fixture(marker)), marker).toBeUndefined()
    }
  })

  it('reads no marker on any platform but Linux', async () => {
    const directory = await fixture(`{"releasesUrl":"${RELEASES}"}`)
    for (const platform of ['darwin', 'win32'] as const) expect(readDebInstallation(directory, platform)).toBeUndefined()
  })
})

describe('Ubuntu package release page', () => {
  const installation = { releasesUrl: RELEASES }

  it('names the release of the version the feed announced', () => {
    expect(debReleaseTag('0.3.0-rc.4.20261219.63387')).toBe('v0.3.0-rc.4.20261219.63387')
    expect(debReleasePageUrl(installation, '0.3.0-rc.4.20261219.63387')).toBe(`${RELEASES}/tag/v0.3.0-rc.4.20261219.63387`)
    expect(debReleasePageUrl(installation, '0.3.0')).toBe(`${RELEASES}/tag/v0.3.0`)
    expect(debReleasePageUrl({ releasesUrl: `${RELEASES}//` }, '0.3.0')).toBe(`${RELEASES}/tag/v0.3.0`)
  })

  it.each([undefined, '', 'latest', '../other/repositories', '0.3.0\n', '0.3.0 tag', 'v0.3.0', '0.3.0?x=1', '0.3.0#tag', '0.3.0/../x'])
  ('opens the list of releases for the version %j, which cannot name a release', (version) => {
    expect(debReleasePageUrl(installation, version)).toBe(RELEASES)
  })
})
