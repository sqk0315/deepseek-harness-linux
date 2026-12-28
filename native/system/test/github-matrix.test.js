import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { platformDirs, readJson, root } from '../scripts/repo.mjs';

const matrixScript = fileURLToPath(new URL('../scripts/github-matrix.mjs', import.meta.url));
const hostedPlatforms = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'];

function matrix(target) {
  const result = spawnSync(process.execPath, [matrixScript, target], { encoding: 'utf8' });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('GitHub matrices omit local-only linux-riscv64 while retaining every hosted platform', () => {
  const riscvDir = path.join('packages', 'linux-riscv64');
  assert.ok(platformDirs().includes(riscvDir), 'the package matrix must still declare linux-riscv64');
  assert.equal(readJson(path.join(root, riscvDir, 'prebuilds.json')).platform, 'linux-riscv64');

  const ci = matrix('ci').include;
  assert.deepEqual(ci.map(({ platform }) => platform), hostedPlatforms);

  const release = matrix('release-prebuild').include;
  assert.deepEqual(release.map(({ platform }) => platform), hostedPlatforms);
  assert.deepEqual(release.map(({ package: name }) => name), hostedPlatforms);

  const compatibility = matrix('compatibility');
  assert.equal(compatibility.length, hostedPlatforms.length * 4);
  assert.deepEqual([...new Set(compatibility.map(({ platform }) => platform))], hostedPlatforms);
  assert.deepEqual([...new Set(compatibility.map(({ node }) => node))], [20, 22, 24, 26]);

  for (const rows of [ci, release, compatibility]) {
    assert.ok(rows.every(({ platform }) => platform !== 'linux-riscv64'));
  }
});
