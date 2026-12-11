/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBridge } from '../dist/bridge.js';
import { activateHost, SECRET_REF } from '../dist/index.js';

const ok = (data = {}) => ({ code: 0, data });
const message = (messageId, text, openId = 'ou_owner') => ({
  messageId, chatId: 'chat', chatType: 'p2p', openId, senderType: 'user', messageType: 'text', content: { text },
});

async function setup(t, { config = {}, services = {}, bind = false, reply, connect, disconnect } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-bridge-configuration-'));
  const statePath = join(dir, 'state.json');
  t.after(() => rm(dir, { recursive: true, force: true }));
  if (bind) await writeFile(statePath, JSON.stringify({ chats: { chat: { workspaceId: 'w', sessionId: 's' } } }));
  const live = { appId: 'app', appSecret: 'test-secret', allowOpenIds: 'ou_owner', startupNotification: false, ...config };
  const connections = [];
  const lifecycle = [];
  const replies = [];
  const warnings = [];
  const context = {
    get: key => services[key],
    logger: { info() {}, warn: text => warnings.push(text) },
    workspaceRegistry: { list: () => [{ id: 'w', title: 'Workspace', path: '/workspace', sessionIds: ['s'] }] },
    ...services,
  };
  const connectFeishu = async callbacks => {
    const number = connections.length + 1;
    connections.push(callbacks);
    lifecycle.push(['connect', number, callbacks.appId, callbacks.domain]);
    await connect?.(number);
    return {
      getConnectionStatus: () => ({ state: 'open', online: true }),
      async stop() {
        lifecycle.push(['stop', number]);
        await disconnect?.(number);
      },
      client: { im: {
        message: { async reply(request) {
          const id = `reply-${replies.length + 1}`;
          replies.push({ number, id, request });
          return await reply?.(request) ?? ok({ message_id: id });
        } },
        file: { create: async () => ok({ file_key: 'file-key' }) },
      } },
    };
  };
  return { dir, live, connections, lifecycle, replies, warnings, context, options: { statePath, connectFeishu } };
}

function findHelpAction(card) {
  const buttons = card.body.elements.flatMap(row => row.columns ?? []).flatMap(column => column.elements);
  const value = buttons.flatMap(button => button.behaviors ?? [])
    .find(behavior => behavior.type === 'callback' && behavior.value.action === 'help-open' && behavior.value.id === 'sessions')?.value;
  assert.ok(value, 'help card provides a sessions button');
  return value;
}

test('[CONFIG-06] experience edits keep the socket and independent App ID and platform edits retire it', async t => {
  const firstClosing = Promise.withResolvers();
  const finishClosing = Promise.withResolvers();
  const fixture = await setup(t, {
    async connect(number) {
      if (number === 3) throw new Error('controlled connection failure');
    },
    async disconnect(number) {
      if (number === 1) {
        firstClosing.resolve();
        await finishClosing.promise;
      }
    },
  });
  const { live, lifecycle, replies, connections, warnings } = fixture;
  const bridge = createBridge(fixture.context, live, fixture.options);
  try {
    await bridge.start();
    const menu = async (socket, messageId) => {
      await socket.onMessage(message(messageId, '/help'));
      const { id, request } = replies.at(-1);
      assert.equal(request.path.message_id, messageId);
      return { messageId: id, chatId: 'chat', openId: 'ou_owner', value: findHelpAction(JSON.parse(request.data.content)) };
    };
    const first = await menu(connections[0], 'initial-menu');
    live.logLevel = 'DEBUG';
    await bridge.reconfigure();
    assert.deepEqual(lifecycle, [['connect', 1, 'app', 'feishu']]);

    live.appId = 'other-app';
    const swapping = bridge.reconfigure();
    try {
      await firstClosing.promise;
      await new Promise(setImmediate);
      assert.deepEqual(lifecycle, [['connect', 1, 'app', 'feishu'], ['stop', 1]]);
    } finally {
      finishClosing.resolve();
      await swapping;
    }
    assert.deepEqual(lifecycle, [['connect', 1, 'app', 'feishu'], ['stop', 1], ['connect', 2, 'other-app', 'feishu']]);
    assert.match((await connections[1].onAction(first)).toast.content, /菜单已过期/);
    const second = await menu(connections[1], 'new-app-menu');
    assert.equal(replies.at(-1).number, 2);

    live.domain = 'lark';
    await Promise.all([bridge.reconfigure(), bridge.reconfigure()]);
    assert.deepEqual(lifecycle.slice(3), [['stop', 2], ['connect', 3, 'other-app', 'lark'], ['connect', 4, 'other-app', 'lark']]);
    assert.equal(warnings.filter(entry => entry.includes('controlled connection failure')).length, 1);
    assert.equal(bridge.diagnostics().online, true);
    assert.match((await connections[3].onAction(second)).toast.content, /菜单已过期/);
    await menu(connections[3], 'lark-menu');
    assert.equal(replies.at(-1).number, 4);
    assert.equal(JSON.parse(await readFile(join(fixture.dir, 'connection.json'), 'utf8')).connected, true);
  } finally {
    finishClosing.resolve();
    await bridge.stop();
  }
});

test('[CONFIG-08] diagnostics route reports ingress and advances egress only after the required attachment receipt', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-01T00:00:00Z') });
  const prompts = [];
  const session = { id: 's' };
  const attachmentEntered = Promise.withResolvers();
  const attachmentReceipt = Promise.withResolvers();
  const fixture = await setup(t, {
    bind: true,
    config: { progressStyle: 'none', ackEmoji: '', reactionEmoji: '', doneEmoji: '' },
    services: {
      sessionController: { list: async () => ({ items: [{ sessionId: 's', cwd: '/workspace' }] }), async prompt(value) { prompts.push(value); } },
      agents: { get: () => ({ session, status: 'idle' }) },
      attachments: { async *readFileStream() { yield Buffer.from('sample attachment'); } },
    },
    async reply(request) {
      if (request.data.msg_type === 'file') {
        attachmentEntered.resolve(request);
        return attachmentReceipt.promise;
      }
    },
  });
  const { context, live, connections, replies } = fixture;
  const open = Promise.withResolvers();
  const disposers = [];
  let route;
  let bridge;
  const stop = activateHost({
    ...context,
    credentials: { async resolve(ref) { assert.equal(ref, SECRET_REF); return { value: 'stored-credential' }; } },
    tools: { register: () => () => {} },
    effect: install => disposers.push(install()),
    on: () => () => {},
    connection: { fetch: { register(spec) { route = spec; return () => {}; } } },
  }, live, (context, config, options) => {
    bridge = createBridge(context, config, { ...fixture.options, ...options });
    return {
      ...bridge,
      async start() {
        try { await bridge.start(); open.resolve(); } catch (error) { open.reject(error); throw error; }
      },
    };
  });
  const snapshot = async () => {
    assert.equal(route.path, '/api/feishu-bridge/status');
    const { ok, value } = await (await route.fetch()).json();
    assert.equal(ok, true);
    assert.equal(value.configured, true);
    assert.equal(value.online, true);
    return [value.lastInboundAt, value.lastOutboundAt];
  };
  try {
    await open.promise;
    assert.equal(connections[0].appSecret, 'stored-credential');
    assert.deepEqual(await snapshot(), [null, null]);
    t.mock.timers.tick(1000);
    await connections[0].onMessage(message('origin', 'produce text and attachment'));
    assert.equal(prompts.length, 1);
    const inboundAt = '2026-01-01T00:00:01.000Z';
    assert.deepEqual(await snapshot(), [inboundAt, null]);

    const emit = (type, data) => bridge.onEvent(session, { type, data });
    emit('turn/start', { turn: 1 });
    bridge.onClaimed({ session }, { source: { rpcId: prompts[0].requestId } }, 1);
    emit('assistant/message', { turn: 1, message: { channel: 'final', content: [
      { type: 'text', text: 'formal reply' }, { type: 'file', attachment: { id: 'artifact', name: 'notes.txt' } },
    ] } });
    t.mock.timers.tick(1000);
    emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
    const attachment = await attachmentEntered.promise;
    assert.equal(attachment.path.message_id, 'origin');
    const [body, file] = replies.map(item => item.request);
    assert.equal(replies.length, 2);
    assert.equal(body.path.message_id, 'origin');
    assert.match(body.data.content, /formal reply/);
    assert.equal(file.data.msg_type, 'file');
    assert.deepEqual(JSON.parse(file.data.content), { file_key: 'file-key', file_name: 'notes.txt' });
    assert.deepEqual(await snapshot(), [inboundAt, null]);

    t.mock.timers.tick(1000);
    attachmentReceipt.resolve(ok({ message_id: 'attachment-receipt' }));
    await bridge.idle();
    const outboundAt = '2026-01-01T00:00:03.000Z';
    assert.deepEqual(await snapshot(), [inboundAt, outboundAt]);
    const disk = JSON.parse(await readFile(join(fixture.dir, 'diagnostics.json'), 'utf8'));
    assert.deepEqual([disk.lastInboundAt, disk.lastOutboundAt, disk.lastEvent], [inboundAt, outboundAt, 'delivered']);
  } finally {
    attachmentReceipt.resolve(ok());
    await stop();
    for (const dispose of disposers.reverse()) dispose();
  }
});

test('[CONFIG-11] rotates unauthorized and navigation logs only above their threshold and restores private modes', async t => {
  const fixture = await setup(t, { config: { logLevel: 'DEBUG' } });
  const bridge = createBridge(fixture.context, fixture.live, fixture.options);
  const action = messageId => ({ chatId: 'chat', openId: 'ou_owner', messageId, value: { action: 'refresh' } });
  const rows = async file => (await readFile(file, 'utf8')).trim().split('\n').map(JSON.parse);
  try {
    await bridge.start();
    const socket = fixture.connections[0];
    if (process.platform !== 'win32') assert.equal((await stat(join(fixture.dir, 'activity.log'))).mode & 0o777, 0o600);
    const cases = [
      ['unauthorized.log', id => socket.onMessage(message(id, 'untrusted message', 'ou_denied')), 'WARN'],
      ['debug.log', id => socket.onAction(action(id)), 'DEBUG'],
    ];
    const limit = 256 * 1024;
    for (const [name, trigger, level] of cases) {
      const file = join(fixture.dir, name);
      await trigger(`initial-${level}`);
      await bridge.idle();
      if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
      // Start at the exact threshold. Subsequent log entries can exceed it during the same callback.
      await truncate(file, limit);
      await trigger(`boundary-${level}`);
      await bridge.idle();
      const rotated = await stat(file + '.1').catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (level === 'WARN') assert.equal(rotated, undefined);
      else assert.ok(rotated.size > limit);
      await truncate(file, limit + 1);
      await trigger(`rotated-${level}`);
      await bridge.idle();
      assert.equal((await stat(file + '.1')).size, limit + 1);
      if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
      const entries = await rows(file);
      assert.ok(entries.length > 0);
      assert.ok(entries.every(entry => entry.level === level && entry.messageId === `rotated-${level}`));
    }
    const debug = join(fixture.dir, 'debug.log');
    const debugBefore = await readFile(debug, 'utf8');
    fixture.live.logLevel = 'INFO';
    await bridge.reconfigure();
    await socket.onAction(action('no-debug-on-info'));
    await socket.onMessage(message('still-record-denied', 'untrusted message', 'ou_denied'));
    await bridge.idle();
    assert.equal(await readFile(debug, 'utf8'), debugBefore);
    assert.equal((await rows(join(fixture.dir, 'unauthorized.log'))).at(-1).messageId, 'still-record-denied');
    assert.equal(fixture.connections.length, 1);
  } finally {
    await bridge.stop();
  }
});

test('[CONFIG-12] a failed startup probe keeps the socket closed until diagnostics can be written', async t => {
  const fixture = await setup(t);
  const bridge = createBridge(fixture.context, fixture.live, fixture.options);
  const diagnosticPath = join(fixture.dir, 'diagnostics.json');
  try {
    await mkdir(diagnosticPath);
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(bridge.reconfigure(), { code: 'EISDIR' });
      assert.equal(bridge.diagnostics().online, false);
      assert.equal(fixture.connections.length, 0);
    }
    assert.deepEqual(fixture.warnings, ['[feishu-bridge] LOG_FILE_WRITE_FAILED file=diagnostics.json stage=write']);
    await rm(diagnosticPath, { recursive: true });
    await bridge.reconfigure();
    assert.equal(bridge.diagnostics().online, true);
    await fixture.connections[0].onMessage(message('after-repair', '/status'));
    assert.equal(fixture.replies.at(-1).request.path.message_id, 'after-repair');
    assert.equal(fixture.replies.at(-1).request.data.msg_type, 'text');
    const disk = JSON.parse(await readFile(diagnosticPath, 'utf8'));
    assert.equal(disk.connected, true);
    assert.equal(disk.lastEvent, 'reply');
  } finally {
    await bridge.stop();
  }
});
