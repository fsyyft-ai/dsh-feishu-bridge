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
import { restoreState } from '../../dist/bridge/state.js';
import { normalizeAction } from '../../dist/feishu.js';
import { buttons, content, ok, owner, setupBridge } from '../support/question-approval-bridge.js';

const tables = Array.from({ length: 12 }, (_, i) => `| 项目 | 值 |\n|---|---|\n| 表项${i + 1} | A |`).join('\n\n');
const config = { enableFeishuCard: true, replyFooterTemplate: '' };
const isBody = request => request.data.content.includes('表项');
const bodyCalls = f => f.calls.filter(call => call.kind === 'reply' && isBody(call.request));
const limit = { code: 230099, msg: 'Failed to create card content, ext=ErrCode: 11310; ErrMsg: card table number over limit; ErrorValue: table;' };

async function submit(f, attachments = []) {
  await f.receive('source', '生成多表结果');
  f.event('turn/start', { turn: 1 });
  f.bridge.onClaimed(f.agents['session-a'], { source: { kind: 'user', rpcId: f.prompts[0].requestId } }, 1);
  f.event('assistant/message', { turn: 1, step: 1, message: { channel: 'final', content: [{ type: 'text', text: tables }, ...attachments] } });
  f.event('turn/end', { turn: 1, reason: { kind: 'completed' } });
  await f.bridge.idle();
}

test('[REPLAY-16] button resumes the failed table card and explicit replay starts a fresh body', async t => {
  const f = await setupBridge(t, { config });
  f.hooks.reply = ({ request }) => {
    if (isBody(request) && bodyCalls(f).length === 2) return { code: 721 };
  };
  await submit(f);
  const initial = bodyCalls(f);
  assert.equal(initial.length, 2);
  const [pending] = (await f.state()).outbox;
  assert.deepEqual(pending.tableProgress.sent, [initial[0].request.data.uuid]);
  assert.equal(pending.resultSent, false);
  const failure = f.calls.find(call => call.kind === 'reply' && call.request.data.content.includes('重发结果'));
  assert.doesNotMatch(failure.request.data.content, /表格数量超限/);
  const [value] = buttons(content(failure));
  await f.bridge.onAction(normalizeAction({ operator: { open_id: owner }, action: { value },
    context: { open_chat_id: 'chat', open_message_id: failure.receipt.message_id } }));
  await f.bridge.idle();
  const recovered = bodyCalls(f);
  assert.equal(recovered.length, 4);
  assert.deepEqual(recovered[2].request, initial[1].request);
  assert.equal((await f.state()).outbox[0].delivered, true);
  await f.receive('repeat', '/resend source');
  await f.bridge.idle();
  const repeated = bodyCalls(f).slice(4);
  assert.equal(repeated.length, 3);
  assert.ok(repeated.every(({ request }) => request.path.message_id === 'source' && !recovered.some(c => c.request.data.uuid === request.data.uuid)));
  assert.deepEqual((await f.state()).outbox[0].tableProgress.sent, repeated.map(c => c.request.data.uuid));
  assert.equal(f.prompts.length, 1);
});

test('[REPLAY-16] restore accepts legacy records and keeps only valid segment UUIDs', () => {
  const row = { messageId: 'source', chatId: 'chat', openId: owner, requestId: 'req', sessionId: 'session-a', text: tables };
  const uuid = 'a'.repeat(32);
  const { outbox } = restoreState({ outbox: [row, { ...row, tableProgress: {
    sent: [uuid, null, {}, 'bad', 'z'.repeat(32)], rejected: 'invalid',
  } }] });
  assert.equal(outbox[0].tableProgress, undefined);
  assert.deepEqual(outbox[1].tableProgress, { sent: [uuid], rejected: [] });
});

test('[REPLAY-16] restart skips both rejected and acknowledged cards and defers attachments until completion', async t => {
  const f = await setupBridge(t, { config });
  f.hooks.reply = ({ request }) => {
    if (isBody(request)) {
      const n = bodyCalls(f).length;
      if (n === 2) return limit;
      if (n === 4) return { code: 721 };
    }
  };
  let reads = 0;
  f.services.attachments = { async *readFileStream() { reads++; yield Buffer.from('demo'); } };
  await submit(f, [{ type: 'file', attachment: { id: 'file', name: 'demo.txt' } }]);
  const initial = bodyCalls(f).map(c => c.request.data.uuid);
  assert.equal(initial.length, 4);
  assert.equal(reads, 0);
  await f.bridge.stop();
  const state = await f.state();
  assert.deepEqual(state.outbox[0].tableProgress, { sent: [initial[0], initial[2]], rejected: [initial[1]] });
  const dir = await mkdtemp(join(tmpdir(), 'bridge-table-replay-'));
  const statePath = join(dir, 'state.json');
  await writeFile(statePath, JSON.stringify(state));
  const replies = [];
  const connection = { stop: async () => {}, client: { im: {
    message: { reply: async request => { replies.push(request); return ok({ message_id: `reply-${replies.length}` }); } },
    file: { create: async () => ok({ file_key: 'uploaded' }) },
  } } };
  const bridge = createBridge({}, f.config, { statePath, services: f.services, connection });
  t.after(async () => { await bridge.stop(); await rm(dir, { recursive: true, force: true }); });
  await bridge.start();
  const resend = messageId => bridge.receive({ messageId, chatId: 'chat', chatType: 'p2p', openId: owner, senderType: 'user', messageType: 'text', content: { text: '/resend source' } });
  await resend('resume');
  await bridge.idle();
  const continued = replies.filter(isBody);
  assert.equal(continued[0].data.uuid, initial[3]);
  assert.ok(continued.every(request => !initial.slice(0, 3).includes(request.data.uuid)));
  assert.deepEqual(continued.flatMap(request => request.data.content.match(/表项\d+/g)), Array.from({ length: 7 }, (_, i) => `表项${i + 6}`));
  assert.equal(replies.at(-1).data.msg_type, 'file');
  assert.ok(replies.every(request => request.path.message_id === 'source'));
  assert.equal(JSON.parse(await readFile(statePath, 'utf8')).outbox[0].delivered, true);
  await resend('repeat');
  await bridge.idle();
  assert.equal(reads, 1);
  assert.equal(replies.filter(request => request.data.msg_type === 'file').length, 1);
  assert.equal(f.prompts.length, 1);

  // A fresh explicit replay is rejected even after the single-table and text fallbacks.
  connection.client.im.message.reply = async request => {
    replies.push(request);
    return isBody(request) ? limit : ok({ message_id: `reply-${replies.length}` });
  };
  await resend('rejected');
  await bridge.idle();
  const failure = replies.find(request => request.data.content.includes('重发结果'));
  assert.match(failure.data.content, /飞书卡片表格数量超限，结果发送未完成。发送 \/resend /);
  assert.doesNotMatch(failure.data.content, /Failed to create card content/);
  assert.equal(replies.filter(isBody).at(-1).data.msg_type, 'text');
  const activity = (await readFile(join(dir, 'activity.log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  for (const kind of ['card-table-limit', 'delivery-failed']) {
    assert.ok(activity.some(entry => entry.kind === kind && entry.stage === 'result' && entry.errorCode === 'CARD_TABLE_LIMIT'));
  }
  assert.equal(JSON.parse(await readFile(statePath, 'utf8')).outbox[0].resultSent, false);
});
