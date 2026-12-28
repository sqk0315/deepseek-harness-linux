import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'

const directories: string[] = []
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

async function electronDistribution(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-riscv-electron-'))
  directories.push(directory)
  await writeFile(join(directory, 'version'), '44.13.3\n')
  return directory
}

function riscvEnvironment(directory: string): NodeJS.ProcessEnv {
  return {
    DSH_DESKTOP_APP_ID: 'com.deepseek.harness',
    DSH_DESKTOP_UNSIGNED: '1',
    DSH_DESKTOP_TARGET_PLATFORM: 'linux',
    DSH_DESKTOP_TARGET_ARCH: 'riscv64',
    DSH_DESKTOP_ELECTRON_DIST: directory,
  }
}

it('configures the RISC-V target as a local directory build with the supplied Electron release', async () => {
  const { createElectronBuilderConfig } = await import('../scripts/electron-builder-config.mjs')
  const { desktopTargetBuildPaths } = await import('../scripts/desktop-build-paths.mjs')
  const directory = await electronDistribution()
  const environment = riscvEnvironment(directory)
  const config = createElectronBuilderConfig(environment, 'linux', 'riscv64')
  expect(config).toMatchObject({
    electronDist: desktopTargetBuildPaths('linux-riscv64', environment).electron,
    electronVersion: '44.13.3',
    npmRebuild: false,
    publish: null,
    linux: { executableName: 'deepseek-harness', target: ['dir'] },
  })
  expect(config).not.toHaveProperty('toolsets')
  expect(config.asarUnpack).toContain('**/@deepseek-ai/node-addon-system-linux-riscv64/bin/landlock-run')
  expect(config.asarUnpack).not.toContain('**/@deepseek-ai/node-addon-system-linux-x64/bin/landlock-run')
})

it('rejects a signed RISC-V package configuration and any other target architecture', async () => {
  const { createElectronBuilderConfig } = await import('../scripts/electron-builder-config.mjs')
  const directory = await electronDistribution()
  expect(() => createElectronBuilderConfig({ ...riscvEnvironment(directory), DSH_DESKTOP_UNSIGNED: '0' }, 'linux', 'riscv64'))
    .toThrow('local unsigned builds only')
  const config = createElectronBuilderConfig({
    DSH_DESKTOP_APP_ID: 'com.deepseek.harness', DSH_DESKTOP_UNSIGNED: '1',
  }, 'linux', 'x64')
  expect(config).not.toHaveProperty('electronVersion')
  expect(config).toMatchObject({ toolsets: { appimage: '1.0.3' }, linux: { target: ['AppImage'] } })
})
