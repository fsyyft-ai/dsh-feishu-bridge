/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os, { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBridge } from '../../dist/bridge.js';

test('default plugin startup resumes legacy state and writes new activity under its package directory', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-feishu-bridge-home-'));
  const key = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const previous = process.env[key];
  process.env[key] = home;
  t.after(async () => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
    await rm(home, { recursive: true, force: true });
  });

  const legacy = join(home, '.dsh', 'feishu-bridge');
  const current = join(home, '.dsh', 'fsyyft-ai', 'dsh-feishu-bridge');
  await mkdir(legacy, { recursive: true });
  const oldState = JSON.stringify({ seen: ['already-seen'] });
  await writeFile(join(legacy, 'state.json'), oldState);
  const replies = [];
  const client = { im: { v1: { message: { reply: async request => { replies.push(request); return { code: 0 }; } } } } };
  const bridge = createBridge({
    get() {},
    logger: { info() {}, error() {} },
    workspaceRegistry: { list: () => [] },
    sessionController: { list: async () => ({ items: [] }) },
  }, { appId: 'app', appSecret: 'secret', allowOpenIds: 'operator', enableFeishuCard: false }, {
    connectFeishu: async () => ({ client, stop: async () => {}, getConnectionStatus: () => ({ state: 'open', online: true }) }),
  });
  try {
    await bridge.start();
    const message = { chatId: 'chat', openId: 'operator', messageType: 'text', content: { text: '/help' } };
    await bridge.receive({ ...message, messageId: 'already-seen' });
    await bridge.receive({ ...message, messageId: 'fresh' });
    await bridge.idle();
    assert.deepEqual(replies.map(reply => reply.path.message_id), ['fresh']);
    const read = async name => readFile(join(current, name), 'utf8');
    assert.deepEqual(JSON.parse(await read('state.json')).seen, ['already-seen', 'fresh']);
    assert.match(await read('activity.log'), /"kind":"inbound"/);
    assert.equal(JSON.parse(await read('connection.json')).connected, true);
    assert.equal(JSON.parse(await read('diagnostics.json')).lastEvent, 'reply');
    assert.equal(await readFile(join(legacy, 'state.json'), 'utf8'), oldState);
  } finally {
    await bridge.stop();
  }
});

test('reports an unreadable migration source without exposing its path', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-bridge-migration-failure-'));
  const mock = t.mock.method(os, 'homedir', () => home);
  syncBuiltinESMExports();
  t.after(async () => {
    mock.mock.restore();
    syncBuiltinESMExports();
    await rm(home, { recursive: true, force: true });
  });
  await mkdir(join(home, '.dsh'));
  await writeFile(join(home, '.dsh', 'feishu-bridge'), 'unexpected file');
  const warnings = [];
  const bridge = createBridge({ get() {}, logger: { warn: text => warnings.push(text) } }, {});
  await assert.rejects(bridge.start(), { code: 'ENOTDIR' });
  await bridge.stop();
  assert.deepEqual(warnings, ['[feishu-bridge] STATE_MIGRATION_FAILED']);
});
