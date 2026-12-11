/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createBridge } from '../../dist/bridge.js';

const activeSession = { sessionId: 'a', title: 'Session A', cwd: '/primary', updatedAt: '2026-01-01T00:00:00Z' };
const laterSession = { sessionId: 'b', title: 'Session B', cwd: '/primary', updatedAt: '2026-01-02T00:00:00Z' };

async function setup(t, { enabled = true, binding = { workspaceId: 'primary', sessionId: 'a' } } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'bridge-navigation-scenario-'));
  const statePath = join(dir, 'state.json');
  const calls = [];
  const cards = new Map();
  const prompts = [];
  const creations = [];
  const workspaces = [{ id: 'primary', title: 'Primary', path: '/primary' }];
  const sessions = [activeSession, laterSession];
  const agents = new Map(sessions.map(item => [item.sessionId, { status: 'idle', session: { id: item.sessionId } }]));
  const hooks = {};
  const services = {
    workspaceRegistry: { list: () => workspaces },
    agents: { get: id => agents.get(id) },
    sessionController: {
      list: async () => ({ items: sessions }),
      state: async () => ({ pendingInput: [] }),
      prompt: async request => { prompts.push(request); },
      create: async request => {
        creations.push(request);
        return { sessionId: 'new-session' };
      },
    },
  };

  const ok = (data = {}) => ({ code: 0, data });
  const record = (kind, respond = () => ok()) => async request => {
    calls.push({ kind, request });
    return hooks[kind]?.(request) ?? respond(request);
  };
  const connection = { stop: async () => {}, client: {
    im: { message: {
      reply: record('reply', () => ok({ message_id: `reply-${calls.length}` })),
      patch: record('patch'),
    } },
    cardkit: { v1: { card: {
      create: record('create', request => {
        const cardId = `entity-${calls.length}`;
        cards.set(cardId, JSON.parse(request.data.data));
        return ok({ card_id: cardId });
      }),
      settings: record('settings'),
      update: record('update'),
    } } },
  } };
  const config = {
    allowOpenIds: 'owner', enableFeishuCard: enabled, progressStyle: 'none', startupNotification: false,
    ackEmoji: '', reactionEmoji: '', doneEmoji: '',
  };
  await writeFile(statePath, JSON.stringify({ chats: { chat: binding } }));
  const bridge = createBridge({ ...services, get: name => services[name] }, config, { statePath, connection });
  t.after(async () => {
    await bridge.stop();
    await bridge.idle();
    await rm(dir, { recursive: true, force: true });
  });
  await bridge.start();
  const replies = (origin, type) => calls.flatMap(({ kind, request }, index) =>
    kind === 'reply' && request.path.message_id === origin && request.data.msg_type === type
      ? [{ messageId: `reply-${index + 1}`, content: JSON.parse(request.data.content) }] : []);
  return {
    bridge, config, hooks, calls, agents, sessions, workspaces, services, prompts, creations,
    send: (messageId, text, chatId = 'chat') => bridge.receive({
      messageId, chatId, openId: 'owner', chatType: 'p2p', messageType: 'text', senderType: 'user', content: { text },
    }),
    bindings: async () => JSON.parse(await readFile(statePath, 'utf8')).chats,
    texts: origin => replies(origin, 'text').map(({ content }) => content.text),
    card: origin => {
      const items = replies(origin, 'interactive');
      assert.equal(items.length, 1);
      const [{ messageId, content }] = items;
      const entityId = content.data?.card_id;
      return { messageId, entityId, card: entityId ? cards.get(entityId) : content };
    },
    updates: entityId => calls.filter(({ kind, request }) => kind === 'update' && request.path.card_id === entityId)
      .map(({ request }) => JSON.parse(request.data.card.data)),
    async completePrompt({ requestId, sessionId }) {
      const event = (type, data) => bridge.onEvent({ id: sessionId }, { type, data });
      event('turn/start', { turn: 1 });
      bridge.onClaimed({ session: { id: sessionId } }, { source: { rpcId: requestId } }, 1);
      event('assistant/message', { turn: 1, message: { channel: 'final', content: [{ type: 'text', text: 'NAV-RESULT' }] } });
      event('turn/end', { turn: 1, reason: { kind: 'completed' } });
      await bridge.idle();
    },
    click: ({ messageId, card }, action, id) => {
      const value = callbacks(card).find(value => value.action === action && (id === undefined || value.id === id));
      assert.ok(value, `missing ${action} button${id ? ` for ${id}` : ''}`);
      return bridge.onAction({ messageId, chatId: 'chat', openId: 'owner', value });
    },
  };
}

function elements(element) {
  return [element, ...[...(element.elements ?? []), ...(element.columns ?? []), ...(element.actions ?? [])].flatMap(elements)];
}

function callbacks(card) {
  return elements(card.body).flatMap(element => (element.behaviors ?? []).map(behavior => behavior.value));
}

const numbered = text => text.split('\n').filter(line => /^\d+\. /.test(line));

test('[NAV-02] initial CardKit creation failure returns the ordered text list to each command', async t => {
  const f = await setup(t);
  f.workspaces.unshift({ id: 'external', title: 'External', path: '/external' });
  f.hooks.create = () => ({ code: 1, msg: 'injected create error' });
  for (const [id, command, titles] of [
    ['workspace-list', '/ws', ['1. Primary', '2. External']],
    ['session-list', '/list', ['1. Session A', '2. Session B']],
  ]) {
    const before = f.calls.length;
    await f.send(id, command);
    assert.deepEqual(f.calls.slice(before).map(({ kind }) => kind), ['create', 'reply']);
    assert.deepEqual(numbered(f.texts(id)[0]), titles);
  }
});

test('[NAV-02] failed in-place list refresh replies to the original command in refreshed order', async t => {
  const f = await setup(t);
  await f.send('list-origin', '/sessions');
  const list = f.card('list-origin');
  assert.deepEqual(f.texts('list-origin'), []);
  f.sessions.push({ sessionId: 'c', title: 'Session C', cwd: '/primary', updatedAt: '2026-01-03T00:00:00Z' });
  f.hooks.update = () => ({ code: 1, msg: 'injected PUT error' });
  const before = f.calls.length;
  assert.equal((await f.click(list, 'refresh')).toast.type, 'info');
  assert.equal(f.calls.length, before);
  await f.bridge.idle();
  assert.deepEqual(f.calls.slice(before).map(({ kind }) => kind), ['update', 'reply']);
  assert.equal(f.updates(list.entityId).length, 1);
  assert.equal(f.texts(list.messageId).length, 0);
  const [fallback] = f.texts('list-origin');
  assert.deepEqual(numbered(fallback), ['1. Session A', '2. Session C', '3. Session B']);
  await f.send('fallback-number', '/switch 2');
  assert.equal((await f.bindings()).chat.sessionId, 'c');
});

test('[NAV-04] a listed workspace admits either registry membership or cwd and falls back when the workspace is missing', async t => {
  const f = await setup(t, { enabled: false });
  f.workspaces[0].sessionIds = ['registered'];
  f.workspaces.unshift({ id: 'external', title: 'External', path: '/external' });
  f.sessions.splice(0, f.sessions.length,
    { sessionId: 'registered', title: 'Registered only', cwd: '/external' },
    { sessionId: 'cwd', title: 'Cwd only', cwd: '/primary/' },
    { sessionId: 'outside', title: 'Outside', cwd: '/primary-other' },
    { sessionId: 'subagent', title: 'Subagent', cwd: '/primary', origin: 'subagent' },
    { sessionId: 'child', title: 'Child', cwd: '/primary', parentSessionId: 'registered' },
    { sessionId: 'blank', title: 'Blank', cwd: '/primary', blank: true },
  );
  for (const [id, command] of [['workspace', '/workspace'], ['workspaces', '/workspaces'], ['short', '/ws']]) {
    await f.send(id, command);
    assert.deepEqual(numbered(f.texts(id)[0]), ['1. Primary', '2. External']);
  }
  await f.send('scoped', '/sessions');
  assert.deepEqual(numbered(f.texts('scoped')[0]), ['1. Registered only', '2. Cwd only']);
  await f.send('unscoped', '/list', 'other-chat');
  assert.deepEqual(numbered(f.texts('unscoped')[0]), ['1. Registered only', '2. Cwd only', '3. Outside']);

  f.workspaces.splice(1, 1);
  await f.send('refresh-registry', '/ws');
  await f.send('missing-workspace', '/sessions');
  assert.deepEqual(numbered(f.texts('missing-workspace')[0]), numbered(f.texts('unscoped')[0]));
  assert.equal((await f.bindings()).chat.workspaceId, 'primary');
});

test('[NAV-06] both list endpoints retain the latest usable snapshots after Host failures', async t => {
  const f = await setup(t, { enabled: false });
  let registryUnavailable = false;
  let queryUnavailable = false;
  let queryReads = 0;
  f.services.workspaceRegistry.list = () => {
    if (registryUnavailable) throw new Error('no registry');
    return [{ id: 'bare' }, { id: 'primary', path: '/primary' }];
  };
  // Keep the top-level controller identity and replace only the method it exposes.
  f.services.sessionController.list = async () => { throw new Error('no controller list'); };
  f.services.sessionQuery = { async listSessions() {
    queryReads++;
    if (queryUnavailable) throw new Error('no query');
    return [{ header: { id: 'a', cwd: '/primary', title: 'Fallback A' }, updatedAt: activeSession.updatedAt }];
  } };
  await f.send('registry-success', '/ws');
  await f.send('query-success', '/sessions');
  registryUnavailable = true;
  queryUnavailable = true;
  await f.send('cached-registry', '/workspaces');
  await f.send('cached-query', '/list');
  assert.equal(queryReads, 2);
  assert.deepEqual(numbered(f.texts('cached-registry')[0]), ['1. /primary', '2. bare']);
  assert.deepEqual(f.texts('cached-registry'), f.texts('registry-success'));
  assert.deepEqual(numbered(f.texts('cached-query')[0]), ['1. Fallback A']);
  assert.match(f.texts('cached-query')[0], /2026-01-01 08:00:00/);
  assert.deepEqual(f.texts('cached-query'), f.texts('query-success'));
});

test('[NAV-07] moving to a workspace with several sessions clears the previous binding without auto-selecting', async t => {
  const f = await setup(t);
  f.workspaces.push({ id: 'multi', title: 'Multi', path: '/multi' });
  f.sessions.push({ sessionId: 'c', title: 'Session C', cwd: '/multi' }, { sessionId: 'd', title: 'Session D', cwd: '/multi' });
  await f.send('use-multi', '/use multi');
  assert.match(JSON.stringify(f.card('use-multi').card), /已切换到工作区 `Multi`/);
  const { chat } = await f.bindings();
  assert.equal(chat.workspaceId, 'multi');
  assert.equal(chat.sessionId, undefined);
  assert.deepEqual(chat.sessions.map(item => item.id), ['c', 'd']);
  await f.send('unknown-use', '/use unknown');
  assert.match(f.texts('unknown-use')[0], /没有这个工作区/);
  assert.deepEqual((await f.bindings()).chat, chat);
});

test('[NAV-08] card and text selection route ordinary prompts only to the selected session', async t => {
  const f = await setup(t);
  await f.send('list-for-switch', '/sessions');
  const list = f.card('list-for-switch');
  assert.equal((await f.click(list, 'switch', 'b')).toast.type, 'info');
  await f.bridge.idle();
  await f.send('probe-b', 'NAV-B');
  assert.deepEqual(f.prompts.map(({ sessionId }) => sessionId), ['b']);
  await f.completePrompt(f.prompts[0]);
  assert.match(JSON.stringify(f.card('probe-b').card), /NAV-RESULT/);
  f.config.enableFeishuCard = false;
  await f.send('switch-by-title', '/switch Session A');
  assert.match(f.texts('switch-by-title')[0], /会话：Session A/);
  await f.send('probe-a', 'NAV-A');
  assert.deepEqual(f.prompts.map(({ sessionId }) => sessionId), ['b', 'a']);
  await f.completePrompt(f.prompts[1]);
  assert.match(f.texts('probe-a')[0], /^NAV-RESULT/);
});

test('[NAV-10] a session confirmation first used with cards disabled replies with text and disables the original button', async t => {
  const f = await setup(t);
  await f.send('list-to-confirm', '/sessions');
  const list = f.card('list-to-confirm');
  assert.equal((await f.click(list, 'switch', 'b')).toast.type, 'info');
  await f.bridge.idle();
  const confirmation = { ...list, card: f.updates(list.entityId).at(-1) };
  f.config.enableFeishuCard = false;
  const before = f.calls.length;
  assert.equal((await f.click(confirmation, 'reselect')).toast.type, 'info');
  await f.bridge.idle();
  assert.deepEqual(f.calls.slice(before).map(({ kind }) => kind), ['reply', 'update']);
  assert.deepEqual(numbered(f.texts(list.messageId)[0]), ['1. Session B', '2. Session A']);
  const [reselect] = elements(f.updates(list.entityId).at(-1).body).filter(element => element.tag === 'button');
  assert.equal(reselect.disabled, true);
  await f.click(confirmation, 'reselect');
  await f.bridge.idle();
  assert.equal(f.texts(list.messageId).length, 1);
  assert.equal(f.updates(list.entityId).length, 2);
});

test('[NAV-13] new from the second page binds the returned session and refreshes the original list to page one', async t => {
  const f = await setup(t);
  for (let i = 1; i <= 6; i++) f.sessions.push({ sessionId: `extra-${i}`, title: `Extra ${i}`, cwd: '/primary' });
  f.services.sessionController.create = async request => {
    f.creations.push(request);
    f.sessions.push({ sessionId: 'new-session', title: 'New session', cwd: '/primary' });
    return { sessionId: 'new-session' };
  };
  await f.send('list-to-create', '/sessions');
  const list = f.card('list-to-create');
  assert.equal((await f.click(list, 'page')).toast.type, 'info');
  await f.bridge.idle();
  const pageTwo = f.updates(list.entityId).at(-1);
  assert.match(JSON.stringify(pageTwo), /第 2\/2 页/);
  assert.equal((await f.click({ ...list, card: pageTwo }, 'new')).toast.type, 'info');
  await f.bridge.idle();
  const updated = f.updates(list.entityId).at(-1);
  assert.match(JSON.stringify(updated), /第 1\/2 页/);
  assert.match(JSON.stringify(updated), /当前会话.*New session/);
  assert.deepEqual(f.creations, [{ workspaceId: 'primary' }]);
  assert.equal((await f.bindings()).chat.sessionId, 'new-session');
});

test('[NAV-13] no creation target keeps the chat unbound for command and list button', async t => {
  const f = await setup(t, { binding: {} });
  await f.send('new-without-target', '/new');
  assert.equal(f.texts('new-without-target')[0], '先用 /workspaces 和 /use <序号> 选择工作区，再发送 /new。');
  const listSessions = f.services.sessionController.list;
  let listReads = 0;
  f.services.sessionController.list = async (...args) => {
    listReads++;
    return listSessions(...args);
  };
  await f.send('list-without-target', '/sessions');
  const list = f.card('list-without-target');
  const before = { calls: f.calls.length, listReads };
  assert.ok(before.listReads > 0);
  const { toast } = await f.click(list, 'new');
  await f.bridge.idle();
  assert.deepEqual(f.creations, []);
  const { chat } = await f.bindings();
  assert.equal(chat.workspaceId, undefined);
  assert.equal(chat.sessionId, undefined);
  assert.deepEqual({ toast, listReads: listReads - before.listReads, transport: f.calls.slice(before.calls).map(({ kind }) => kind) }, {
    toast: { type: 'error', content: '请先选择工作区，再新建会话。' }, listReads: 0, transport: [],
  });
});

test('[NAV-13] a Host response without a new session ID keeps the previous binding for command and list button', async t => {
  const f = await setup(t);
  f.services.sessionController.create = async request => {
    f.creations.push(request);
    return {};
  };
  await f.send('list-before-missing-id', '/sessions');
  const list = f.card('list-before-missing-id');
  await f.send('new-without-id', '/new');
  assert.match(f.texts('new-without-id')[0], /没有得到新会话编号/);
  assert.equal((await f.bindings()).chat.sessionId, 'a');
  assert.equal((await f.click(list, 'new')).toast.type, 'error');
  assert.equal((await f.bindings()).chat.sessionId, 'a');
  assert.deepEqual(f.creations, [{ workspaceId: 'primary' }, { workspaceId: 'primary' }]);
  assert.deepEqual(f.updates(list.entityId), []);
});

test('[NAV-16] a help unbind reply stays under its card and the next prompt never reaches the Host', async t => {
  const f = await setup(t);
  await f.send('help-to-unbind', '/help');
  const help = f.card('help-to-unbind');
  assert.equal((await f.click(help, 'help-run', 'unbind')).toast.type, 'info');
  await f.bridge.idle();
  assert.match(f.texts(help.messageId)[0], /已解除当前聊天的会话绑定/);
  assert.deepEqual(f.texts('help-to-unbind'), []);
  const patch = f.calls.find(({ kind }) => kind === 'patch');
  assert.equal(patch.request.path.message_id, help.messageId);
  assert.match(JSON.stringify(JSON.parse(patch.request.data.content)), /当前飞书聊天未绑定会话/);
  await f.send('after-disconnect', 'NAV-UNBOUND');
  assert.match(f.texts('after-disconnect')[0], /还没有绑定会话/);
  assert.deepEqual(f.prompts, []);
  const { chat } = await f.bindings();
  assert.equal(chat.workspaceId, 'primary');
  assert.equal(chat.sessionId, undefined);
});
