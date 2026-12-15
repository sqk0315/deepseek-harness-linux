import { describe, expect, it } from 'vitest'
import { LINUX_MAINTAINER_ENV, debianPackageVersion, linuxPackageFilename, resolveLinuxPackageMaintainer } from '../scripts/linux-package-settings.mjs'

describe('Ubuntu package settings', () => {
  it('names a local package after the local build and accepts a named maintainer', () => {
    expect(resolveLinuxPackageMaintainer({}, { unsigned: true })).toBe('DSH Local Build <noreply@invalid>')
    expect(resolveLinuxPackageMaintainer({ [LINUX_MAINTAINER_ENV]: ' Zhang San <zhang@example.com>' }, { unsigned: true }))
      .toBe('Zhang San <zhang@example.com>')
  })

  it('requires an official package to name its maintainer', () => {
    for (const value of [undefined, '', '   ']) {
      expect(() => { resolveLinuxPackageMaintainer({ [LINUX_MAINTAINER_ENV]: value }) }).toThrow(LINUX_MAINTAINER_ENV)
    }
    expect(resolveLinuxPackageMaintainer({ [LINUX_MAINTAINER_ENV]: 'Release Team <release@example.com>' }))
      .toBe('Release Team <release@example.com>')
  })

  it.each(['Release Team', '<release@example.com>', 'Release <team release@example.com>', 'Release Team <release@example.com> extra',
    'Release Team <>', 'Release Team <release@@example.com>'])('rejects the malformed maintainer %j in every mode', (value) => {
    for (const options of [{}, { unsigned: true }]) {
      expect(() => { resolveLinuxPackageMaintainer({ [LINUX_MAINTAINER_ENV]: value }, options) }).toThrow('"Name <email>"')
    }
  })

  it('turns each hyphen of a build version into a tilde, which Debian sorts below the release', () => {
    expect(debianPackageVersion('0.3.0-rc.2')).toBe('0.3.0~rc.2')
    expect(debianPackageVersion('0.3.0-rc.2.20261214.1')).toBe('0.3.0~rc.2.20261214.1')
    expect(debianPackageVersion('0.3.0-test.20260916.1')).toBe('0.3.0~test.20260916.1')
    expect(debianPackageVersion('0.3.0')).toBe('0.3.0')
  })

  it.each(['', 'v1.0.0', '1.0.0-rc_1', '1.0.0 rc', '1.0.0\nDepends: evil'])('rejects %j, which Debian cannot read as a version', (version) => {
    expect(() => { debianPackageVersion(version) }).toThrow('Debian package version')
  })

  it('names the archive beside the other artifacts of the build', () => {
    expect(linuxPackageFilename('0.3.0-rc.2', '-unsigned')).toBe('deepseek-harness-0.3.0-rc.2-linux-x86_64-unsigned.deb')
    expect(linuxPackageFilename('0.3.0', '')).toBe('deepseek-harness-0.3.0-linux-x86_64.deb')
  })
})
