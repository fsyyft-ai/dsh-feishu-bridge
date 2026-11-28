/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const packageName = '@fsyyft-ai/dsh-feishu-bridge';
const pluginName = 'dsh-feishu-bridge';
const publishedFiles = [
  'LICENSE',
  'README.md',
  'assets/icon.svg',
  'cordis.patch.yml',
  'dist/index.d.ts',
  'dist/index.js',
  'docs/feishu-bot-setup.md',
  'locale/en.json',
  'locale/zh.json',
  'package.json',
];

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 60_000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, [
    `${command} ${args.join(' ')} failed (status ${result.status}, signal ${result.signal})`,
    result.stdout,
    result.stderr,
  ].join('\n'));
  return result.stdout;
}

test('npm tarball has the expected files and works in an offline consumer', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-feishu-bridge-pack-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));

  // Use the invoking npm CLI when available (also avoids a .cmd shell on Windows).
  const npmCli = process.env.npm_execpath;
  const npm = (args, cwd) => run(npmCli ? process.execPath : 'npm', [
    ...(npmCli ? [npmCli] : []),
    ...args,
    '--cache', join(scratch, 'cache'),
    '--userconfig', join(scratch, 'user.npmrc'),
    '--globalconfig', join(scratch, 'global.npmrc'),
    '--offline',
    '--ignore-scripts',
  ], cwd);

  const { version } = JSON.parse(await readFile(join(workspace, 'package.json'), 'utf8'));

  // npm test builds before invoking this suite. Pack from outside the workspace
  // so npm writes the tarball to scratch, not into the project.
  const packs = JSON.parse(npm(['pack', workspace, '--json'], scratch));
  assert.equal(packs.length, 1);
  const [packed] = packs;
  assert.equal(packed.name, packageName);
  assert.equal(packed.version, version);
  assert.deepEqual(packed.files.map(({ path }) => path).sort(), publishedFiles);

  const consumer = join(scratch, 'consumer');
  await mkdir(consumer);
  await writeFile(join(consumer, 'package.json'), JSON.stringify({ name: 'smoke-consumer', private: true }));
  npm(['install', join(scratch, packed.filename), '--no-audit', '--no-fund', '--no-package-lock'], consumer);

  const installed = join(consumer, 'node_modules', packageName);
  const manifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
  assert.equal(manifest.name, packageName);
  assert.equal(manifest.version, version);
  assert.equal(manifest.license, 'MIT');
  assert.equal(manifest.type, 'module');
  assert.equal(manifest.exports['.'].types, './dist/index.d.ts');
  assert.equal(manifest.exports['.'].default, './dist/index.js');
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml');
  const patch = parse(await readFile(join(installed, manifest.dsh.bundle.patch), 'utf8'));
  assert.deepEqual(patch, [{ insert: [{ id: pluginName, name: packageName, config: {} }] }]);

  const probe = join(consumer, 'probe.mjs');
  await writeFile(probe, String.raw`
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { name, apply } from ${JSON.stringify(packageName)};

assert.equal(name, ${JSON.stringify(pluginName)});
assert.equal(typeof apply, 'function');
const untouched = new Proxy({}, {
  get() { assert.fail('The placeholder apply accessed its context'); },
  set() { assert.fail('The placeholder apply mutated its context'); },
});
assert.equal(apply(untouched), undefined);

function exportedFile(subpath, expectedPath) {
  const resolved = import.meta.resolve(${JSON.stringify(`${packageName}/`)} + subpath);
  assert.equal(resolved, new URL(${JSON.stringify(`./node_modules/${packageName}/`)} + expectedPath, import.meta.url).href);
  return readFileSync(new URL(resolved), 'utf8');
}

for (const locale of ['en', 'zh']) {
  const subpath = 'locale/' + locale + '.json';
  const { meta } = JSON.parse(exportedFile(subpath, subpath));
  assert.equal(meta.title, name);
  assert.ok(meta.description.trim());
}
assert.match(exportedFile('icon', 'assets/icon.svg'), /<svg(?:\s|>)/i);
const guidePath = 'docs/feishu-bot-setup.md';
assert.match(exportedFile(guidePath, guidePath), /^# 飞书机器人创建与权限配置$/m);
assert.ok(readFileSync(new URL(${JSON.stringify(`./node_modules/${packageName}/README.md`)}, import.meta.url), 'utf8').includes('](' + guidePath + ')'));
`);
  run(process.execPath, [probe], consumer);

  const typesProbe = join(consumer, 'probe.mts');
  await writeFile(typesProbe, `
import { name, apply } from ${JSON.stringify(packageName)};
const pluginName: ${JSON.stringify(pluginName)} = name;
const activate: () => void = apply;
activate();
`);
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
  run(process.execPath, [
    tsc, '--noEmit', '--strict', '--module', 'NodeNext', '--target', 'ES2024', typesProbe,
  ], consumer);
});
