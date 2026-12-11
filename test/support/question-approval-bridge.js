/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBridge } from '../../dist/bridge.js';

export const owner = 'ou_owner';
export const other = 'ou_other';
export const binding = { sessionId: 'session-a', sessionTitle: 'Session A', workspaceId: 'wa', workspaceTitle: 'Workspace A' };
export const ok = (data = {}) => ({ code: 0, data });

export function buttons(card) {
  function visit(element) {
    if (element.tag === 'button') return [element.value ?? element.behaviors.find(behavior => behavior.type === 'callback').value];
    return [...(element.elements ?? []), ...(element.actions ?? []), ...(element.columns ?? [])].flatMap(visit);
  }
  return visit(card.body ?? card);
}

export async function setupBridge(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'bridge-question-approval-'));
  const statePath = join(dir, 'state.json');
  const calls = [];
  const prompts = [];
  const hooks = {};
  const connections = [];
  const config = { allowOpenIds: `${owner},${other}`, startupNotification: false, progressStyle: 'none', ...options.config };
  const agents = {
    'session-a': { id: 'session-a', status: 'idle', session: { id: 'session-a', cwd: '/workspace-a', header: { title: 'Session A' } } },
    'session-b': { id: 'session-b', status: 'idle', session: { id: 'session-b', cwd: '/workspace-b', header: { title: 'Session B' } } },
  };
  const services = {
    logger: { info() {}, error() {} },
    agents: { get: id => agents[id] },
    workspaceRegistry: { list: () => [
      { id: 'wa', title: 'Workspace A', path: '/workspace-a', sessionIds: ['session-a'] },
      { id: 'wb', title: 'Workspace B', path: '/workspace-b', sessionIds: ['session-b'] },
    ] },
    sessionController: {
      list: async () => ({ items: Object.values(agents).map(({ session }) => ({ sessionId: session.id, title: session.header.title, cwd: session.cwd })).concat({ sessionId: 'session-b-peer', title: 'Session in Workspace A', cwd: '/workspace-a' }) }),
      create: async () => ({ sessionId: 'new-session' }),
      prompt: async request => { prompts.push(request); },
      state: async () => ({ pendingInput: ['approval'] }),
    },
  };
  const transport = (kind, connectionNumber, makeData = () => ({})) => async request => {
    const call = { kind, request, connectionNumber, ...makeData(calls.length + 1) };
    calls.push(call);
    return hooks[kind]?.(call) ?? ok(call.receipt);
  };
  function connect() {
    const index = connections.length;
    const connection = {
      client: {
        im: {
          message: {
            create: transport('create', index, id => ({ receipt: { message_id: `created-${id}`, chat_id: 'private-chat' } })),
            reply: transport('reply', index, id => ({ receipt: { message_id: `reply-${id}` } })),
            patch: transport('patch', index),
          },
          messageReaction: { create: transport('react', index), delete: transport('unreact', index) },
        },
        cardkit: { v1: { card: {
          create: transport('card', index, id => ({ receipt: { card_id: `entity-${id}` } })),
          settings: transport('settings', index), update: transport('cardUpdate', index),
        } } },
      },
      stop: transport('stop', index),
    };
    connections.push(connection);
    return connection;
  }
  const extras = options.reconnect ? { connectFeishu: async () => connect() } : { connection: connect() };
  const bridge = createBridge({}, config, { statePath, services, ...extras });
  t.after(async () => {
    await bridge.stop();
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(statePath, JSON.stringify({ chats: { chat: binding, ...options.chats }, ...options.state }));
  await bridge.start();
  return {
    bridge, agents, services, config, calls, hooks, prompts,
    state: async () => JSON.parse(await readFile(statePath, 'utf8')),
    receive: (messageId, text, overrides = {}) => bridge.receive({
      messageId, chatId: 'chat', chatType: 'p2p', openId: owner, senderType: 'user', messageType: 'text', content: { text }, ...overrides,
    }),
    event: (type, data, id = binding.sessionId) => bridge.onEvent({ id }, { type, data }),
    reply: (messageId, type) => calls.find(call => call.kind === 'reply'
      && call.request.path.message_id === messageId && call.request.data.msg_type === type),
  };
}

export const content = call => JSON.parse(call.request.data.content);
