/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { parse } from 'yaml';
import { stageRelease } from '../.github/scripts/npm-version.mjs';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const packageName = '@fsyyft-ai/dsh-feishu-bridge';
const pluginName = 'dsh-feishu-bridge';
const publishedResources = [
  'LICENSE',
  'README.md',
  'assets/icon.svg',
  'cordis.patch.yml',
  'docs/feishu-bot-setup.md',
  'docs/feishu-send.md',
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

test('published compatibility sets a DSH minimum and no upper bound', async () => {
  const manifest = JSON.parse(await readFile(join(workspace, 'package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(join(workspace, 'package-lock.json'), 'utf8'));
  assert.equal(lock.packages[''].engines.dsh, manifest.engines.dsh);
  const accepts = version => semver.satisfies(version, manifest.engines.dsh, { includePrerelease: true });
  assert.equal(accepts('0.2.2-rc.4'), false);
  for (const version of ['0.2.2-rc.5', '0.2.3-alpha.4', '0.3.0-alpha.1', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0', '0.4.0', '1.0.0']) {
    assert.equal(accepts(version), true, version);
  }
  assert.equal(manifest.engines.dsh, '>=0.2.2-rc.5');
});

test('npm tarball has the expected files and works in an offline consumer', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-feishu-bridge-pack-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));

  // Use the invoking npm CLI when available (also avoids a .cmd shell on Windows).
  const npmCli = process.env.npm_execpath;
  const npm = (args, cwd) => run(npmCli ? process.execPath : 'npm', [
    ...(npmCli ? [npmCli] : []),
    ...args,
    '--userconfig', join(scratch, 'user.npmrc'),
    '--globalconfig', join(scratch, 'global.npmrc'),
    '--registry', 'https://registry.npmjs.org/',
    '--cache', join(scratch, 'npm-cache'),
  ], cwd);

  const project = JSON.parse(await readFile(join(workspace, 'package.json'), 'utf8'));
  const version = `${project.version}-pre.r001`;
  const localReleaseId = 'f4ac1227-b38d-4bfe-9418-b398be47c159';
  const projectLock = JSON.parse(await readFile(join(workspace, 'package-lock.json'), 'utf8'));

  // Use the same staging and prepack steps as both release entry points.
  const release = join(scratch, 'release');
  await stageRelease(workspace, release, project, { version, tag: 'pre' }, { localId: localReleaseId });
  const packs = JSON.parse(npm(['pack', release, '--json', '--offline'], scratch));
  assert.equal(packs.length, 1);
  const [packed] = packs;
  assert.equal(packed.name, packageName);
  assert.equal(packed.version, version);
  const compiled = await readdir(join(workspace, 'dist'), { recursive: true, withFileTypes: true });
  const compiledFiles = compiled.filter(entry => entry.isFile()).map(entry =>
    join(entry.parentPath.slice(workspace.length), entry.name).replaceAll('\\', '/'));
  assert.ok(compiledFiles.includes('dist/index.js'));
  assert.ok(compiledFiles.includes('dist/index.d.ts'));
  assert.ok(compiledFiles.includes('dist/client.js'));
  assert.ok(compiledFiles.every(path => /(?:\.d\.ts|\.js)$/.test(path)));
  assert.deepEqual(packed.files.map(({ path }) => path).sort(), [...publishedResources, ...compiledFiles].sort());

  const consumer = join(scratch, 'consumer');
  await mkdir(consumer);
  const archive = `file:../${packed.filename}`;
  const consumerManifest = { name: 'smoke-consumer', version: '0.0.0', private: true, dependencies: { [packageName]: archive } };
  const runtimeDependencies = Object.fromEntries(Object.entries(projectLock.packages)
    .filter(([path, dependency]) => path && !dependency.dev));
  const consumerLock = {
    name: consumerManifest.name,
    version: consumerManifest.version,
    lockfileVersion: projectLock.lockfileVersion,
    requires: true,
    packages: {
      '': consumerManifest,
      [`node_modules/${packageName}`]: {
        version,
        resolved: archive,
        integrity: packed.integrity,
        dependencies: project.dependencies,
        engines: project.engines,
      },
      ...runtimeDependencies,
    },
  };
  await writeFile(join(consumer, 'package.json'), JSON.stringify(consumerManifest));
  await writeFile(join(consumer, 'package-lock.json'), JSON.stringify(consumerLock));
  const install = ['ci', '--ignore-scripts', '--no-audit', '--no-fund'];
  // Prime the locked tarballs even when the invoking npm cache starts empty.
  npm([...install, '--prefer-offline'], consumer);
  // npm ci removes node_modules before reinstalling from the cache.
  npm([...install, '--offline'], consumer);

  const installed = join(consumer, 'node_modules', packageName);
  for (const path of compiledFiles) {
    const original = await readFile(join(workspace, path));
    const packaged = await readFile(join(installed, path));
    if (path.endsWith('.d.ts')) {
      assert.deepEqual(packaged, original, path);
    } else {
      const mainScripts = ['dist/index.js', 'dist/client.js', 'dist/bridge.js'];
      assert.ok(mainScripts.includes(path) ? packaged.length < original.length : packaged.length <= original.length, path);
      const code = packaged.toString('utf8');
      assert.match(code, /Copyright \(c\) 2027 fsyyft-ai/, path);
      assert.match(code, /Licensed under the MIT License\./, path);
      assert.match(code, /SPDX-License-Identifier: MIT/, path);
    }
  }
  const manifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
  assert.equal(manifest.name, packageName);
  assert.equal(manifest.version, version);
  assert.deepEqual(manifest.engines, project.engines);
  assert.equal(manifest.localReleaseId, localReleaseId);
  assert.equal(manifest.githubActionsRunId, undefined);
  assert.equal(manifest.license, 'MIT');
  assert.equal(manifest.type, 'module');
  assert.equal(manifest.exports['.'].types, './dist/index.d.ts');
  assert.equal(manifest.exports['.'].default, './dist/index.js');
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(manifest.exports['./client'], './dist/client.js');
  assert.equal(manifest.dsh.client.platform, 'web');
  assert.equal(manifest.dsh.client.immediately, true);
  const patch = parse(await readFile(join(installed, manifest.dsh.bundle.patch), 'utf8'));
  assert.deepEqual(patch, [{ insert: [{ id: pluginName, name: packageName, config: { injectSender: true } }] }]);

  const probe = join(consumer, 'probe.mjs');
  await writeFile(probe, String.raw`
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { name, apply, Config, inject } from ${JSON.stringify(packageName)};

assert.equal(name, ${JSON.stringify(pluginName)});
assert.equal(typeof apply, 'function');
assert.equal(typeof Config, 'function');
assert.ok(inject.includes('sessionController'));
assert.ok(inject.includes('credentials'));
const clientModules = [];
runInNewContext(exportedFile('client', 'dist/client.js'), {
  window: { __ModuleLoader__: { load: module => clientModules.push(module) } },
});
assert.equal(clientModules.length, 1);
assert.equal(clientModules[0].id, ${JSON.stringify(packageName)});
assert.equal(typeof clientModules[0].factory, 'function');

function exportedFile(subpath, expectedPath) {
  const resolved = import.meta.resolve(${JSON.stringify(`${packageName}/`)} + subpath);
  assert.equal(resolved, new URL(${JSON.stringify(`./node_modules/${packageName}/`)} + expectedPath, import.meta.url).href);
  return readFileSync(new URL(resolved), 'utf8');
}

for (const locale of ['en', 'zh']) {
  const subpath = 'locale/' + locale + '.json';
  const { meta } = JSON.parse(exportedFile(subpath, subpath));
  assert.ok(meta.title.trim());
  assert.ok(meta.description.trim());
}
assert.match(exportedFile('icon', 'assets/icon.svg'), /<svg(?:\s|>)/i);
const readme = readFileSync(new URL(${JSON.stringify(`./node_modules/${packageName}/README.md`)}, import.meta.url), 'utf8');
for (const [guidePath, title] of [
  ['docs/feishu-bot-setup.md', /^# 飞书机器人创建与权限配置$/m],
  ['docs/feishu-send.md', /^# 通过飞书会话桥发送消息和附件$/m],
]) {
  assert.match(exportedFile(guidePath, guidePath), title);
  assert.ok(readme.includes('](' + guidePath + ')'), guidePath);
}
`);
  run(process.execPath, [probe], consumer);

  const typesProbe = join(consumer, 'probe.mts');
  await writeFile(typesProbe, `
import { name, apply, type HostContext } from ${JSON.stringify(packageName)};
const pluginName: ${JSON.stringify(pluginName)} = name;
declare const host: HostContext;
const dispose: () => Promise<void> = apply(host, { appId: 'demo' });
`);
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
  run(process.execPath, [
    tsc, '--noEmit', '--strict', '--module', 'NodeNext', '--target', 'ES2024',
    '--typeRoots', join(workspace, 'node_modules', '@types'), typesProbe,
  ], consumer);
});
