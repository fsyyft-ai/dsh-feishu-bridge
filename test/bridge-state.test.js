/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachmentParts, restoreState } from '../dist/bridge/state.js';
import { createProgress, updateProgress } from '../dist/transport/cards.js';

const route = { messageId: 'trigger', chatId: 'chat', openId: 'user' };
const request = { ...route, requestId: 'request', sessionId: 'session' };
const result = { ...request, text: 'finished' };
const model = createProgress({}).model;
const card = { cardId: 'card', sequence: 2, model };

function restoreCard(saved) {
  return restoreState({ outbox: [{ ...result, card: saved }] }).outbox[0].card;
}

test('restore bridge bindings, queued inputs and retained deliveries from version 1.3.4', () => {
  const text = { type: 'text', text: 'hello' };
  const image = { type: 'image', name: 'preview.png', mediaType: 'image/png', data: 'eA==' };
  const file = { type: 'file', receiptId: 'receipt' };
  const config = { ackEmoji: 'One', reactionEmoji: 'Two', doneEmoji: 'Three', enableFeishuCard: false, progressStyle: 'none' };
  const attachment = { type: 'image', attachment: { name: 'preview.png', id: 'image' } };
  const blank = restoreState({});
  assert.deepEqual(blank, { chats: [], seen: [], pending: [], outbox: [], interrupted: [], nativeDeliveries: undefined, questionState: undefined });
  const restored = restoreState({
    chats: { chat: {
      workspaceId: 'workspace', workspaceTitle: 'Workspace', sessionId: 'session', sessionTitle: 'Session',
      workspaces: [{ id: 'workspace', title: 'Workspace', path: '/source', sessionCount: 1 }],
      sessions: [{ id: 'session', title: 'Session', cwd: '/source', updatedAt: 1500 }],
    } },
    seen: Array.from({ length: 1001 }, (_, i) => `event-${i}`),
    pending: [
      { ...request, workspaceId: 'workspace', dispatched: true, content: [text, image, file], config, metadata: { host: 'desktop' } },
      { ...request, content: null, config: {} },
      { ...request },
    ],
    outbox: [
      {
        ...result, originRequestId: 'original', turn: 3, delivered: false, resultSent: true, failed: true, taskCompleted: true,
        outputs: [{ content: [attachment] }, { data: { content: [attachment] } }, {}], sentAttachments: ['image'],
        config, summary: {
          hostname: 'host', workspace: 'work', status: 'complete', updates: ['complete'], totals: { tools: 1, thinking: 1 },
          thinking: [{ id: 'summary', text: 'Public status', step: 1 }],
          tools: [{ id: 'tool', name: 'read', status: 'completed', step: 1, description: 'Read data', input: 'input', cwd: 'work', result: 'data', exitCode: 0 }],
        }, card,
      },
      { ...result, summary: { status: 'done' }, displayPathVersion: 1 },
      result,
    ],
    interrupted: [{ ...route, reason: 'accepted before restart' }],
    nativeDeliveries: { receipt: 'disk' },
  });
  assert.equal(restored.chats[0].binding.sessions[0].cwd, '/source');
  assert.equal(restored.chats[0].binding.workspaces[0].sessionCount, 1);
  assert.equal(restored.seen.length, 1000);
  assert.equal(restored.seen[0], 'event-1');
  assert.deepEqual(restored.pending[0].content, [text, image, file]);
  assert.deepEqual(restored.pending[0].config, config);
  assert.deepEqual(restored.pending[0].metadata, { host: 'desktop' });
  assert.equal(restored.pending[0].dispatched, true);
  assert.equal(restored.pending[1].dispatched, false);
  assert.equal(restored.pending[1].content, undefined);
  assert.equal(restored.pending[2].config.progressStyle, 'card');
  assert.deepEqual(restored.outbox[0].outputs, [{ content: [attachment] }, { content: [attachment] }, { content: [] }]);
  assert.deepEqual(restored.outbox[0].card, card);
  assert.equal(restored.outbox[0].summary.tools[0].exitCode, 0);
  assert.equal(restored.outbox[1].summary.hostname, 'X');
  assert.equal(restored.outbox[1].summary.workspace, 'X');
  assert.equal(restored.outbox[1].displayPathVersion, 1);
  assert.equal(restored.outbox[2].displayPathVersion, undefined);
  assert.equal(restored.outbox[2].delivered, undefined);
  assert.equal(restored.interrupted[0].reason, 'accepted before restart');
  assert.deepEqual(restored.nativeDeliveries, { receipt: 'disk' });
});

test('reject malformed persisted state before applying it', () => {
  for (const state of [null, [], { pending: [null] }]) {
    assert.throws(() => restoreState(state), /桥接状态对象/);
  }
  assert.throws(() => restoreState({ seen: [42] }), /缺少文本字段/);
  assert.throws(() => restoreState({ pending: [{ ...request, content: [{ type: 'unsupported' }] }] }), /未知的排队消息类型/);
  for (const invalid of [
    { ...card, cardId: 1 },
    { ...card, sequence: '2' },
    { ...card, model: { view: {}, ids: {} } },
    { ...card, model: { data: {}, ids: {} } },
    { ...card, model: { data: {}, view: {} } },
  ]) {
    assert.throws(() => restoreCard(invalid), /无效的桥接进度卡/);
  }
  const batch = (operation, data, changes = {}) => ({
    operation, model, request: { data: { sequence: 2, ...data }, path: { card_id: 'card' } }, ...changes,
  });
  for (const unsent of [
    batch('update', { card: {} }),
    batch('batchUpdate', { actions: [] }),
    batch('batchUpdate', { actions: '[]' }, { model: undefined }),
    batch('batchUpdate', {}, { request: { data: { actions: '[]' } } }),
  ]) {
    assert.throws(() => restoreCard({ ...card, unsent }), /无效的待发送进度卡/);
  }
  for (const unsent of [batch('update', { card: { type: 'card_json', data: '{}' } }), batch('batchUpdate', { actions: '[]' })]) {
    assert.deepEqual(restoreCard({ ...card, unsent }), { ...card, unsent });
  }
});

test('restore card delivery identities, diagnostics and legacy in-flight batches', () => {
  const populated = createProgress({
    thinking: [{ id: 'note', text: 'Public progress' }],
    tools: [{ id: 'call', name: 'read', status: 'completed' }],
  }).model;
  const unsent = {
    model: populated,
    request: { path: { card_id: 'card' }, data: { sequence: 3, uuid: 'stable', actions: '[]' } },
  };
  const saved = {
    ...card, model: populated, unsent,
    messageId: 'card-message', sourceMessageId: 'trigger', requestId: 'request',
    rejectedFingerprint: 'fingerprint', closed: false,
    lastError: { operation: 'card.update', code: 400, permanent: true, httpStatus: 400 },
  };
  assert.deepEqual(restoreCard(saved), saved);
  const rejected = { operation: 'card.batchUpdate', code: 'CARD_REQUEST_REJECTED', permanent: true };
  assert.deepEqual(restoreCard({ ...card, lastError: rejected }).lastError, rejected);
  assert.equal(restoreCard({ ...card, lastError: { ...rejected, code: 'private transport error' } }).lastError, undefined);

  const invalidIcon = structuredClone(populated);
  invalidIcon.view.tools[0].icon = { tag: 'other', token: 'invalid' };
  assert.throws(() => restoreCard({ ...card, model: invalidIcon }), /无效的桥接进度卡/);
});

test('rebuild cards retained before header support without losing progress history', () => {
  const legacy = structuredClone(createProgress({
    thinking: [{ id: 'note', text: 'Already sent' }],
    tools: [{ id: 'call', name: 'read', status: 'completed' }],
  }).model);
  delete legacy.view.header;
  const restored = restoreCard({ ...card, model: legacy });
  assert.equal(restored.model.view.header, undefined);
  const next = updateProgress(restored.model, { thinking: [{ id: 'new', text: 'New progress' }] });
  assert.equal(next.json.header.title.tag, 'plain_text');
  assert.deepEqual(next.model.data.lanes.thinking.map(row => row.id), ['note', 'new']);
  assert.equal(next.model.ids['["tools","call"]'], legacy.ids['["tools","call"]']);

  const corrupt = structuredClone(legacy);
  corrupt.view.header = { template: 'blue', title: { tag: 'markdown', content: 'Unsupported header' } };
  assert.throws(() => restoreCard({ ...card, model: corrupt }), /无效的桥接进度卡/);
});

test('extract only valid native file and image attachment parts', () => {
  const file = { type: 'file', attachment: { name: 'report' } };
  const image = { type: 'image', attachment: {} };
  assert.deepEqual(attachmentParts([null, { type: 'text' }, { type: 'image' }, { type: 'file', attachment: { name: 23 } }, file, image]), [file, image]);
});
