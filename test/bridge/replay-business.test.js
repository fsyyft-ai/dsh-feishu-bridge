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
import { normalizeAction } from '../../dist/feishu.js';

const ok = (data = {}) => ({ code: 0, data });
const pendingFile = name => ({ type: 'file', attachment: { id: name, name } });
const retained = (messageId, fields = {}) => ({
  messageId, requestId: `req-${messageId}`, chatId: 'chat', openId: 'owner', sessionId: 's',
  text: `保留正文 ${messageId}`, config: { enableFeishuCard: false }, ...fields,
});

async function setup(t, { outbox = [], cards = false, progressStyle = 'none' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-bridge-replay-'));
  const statePath = join(dir, 'state.json');
  await writeFile(statePath, JSON.stringify({ chats: { chat: { workspaceId: 'w', sessionId: 's' } }, outbox }));
  const calls = [];
  const prompts = [];
  const hooks = {};
  const session = { id: 's' };
  const agent = { session, status: 'idle' };
  const services = {
    logger: { info() {}, error() {} },
    workspaceRegistry: { list: () => [{ id: 'w', path: '/repo', sessionIds: ['s'] }] },
    sessionController: {
      list: async () => ({ items: [{ sessionId: 's', title: 'Test', cwd: '/repo' }] }),
      prompt: async request => { prompts.push(request); },
      create: async () => ({ sessionId: 'replacement' }),
    },
    agents: { get: id => id === 's' ? agent : undefined },
    attachments: { async *readFileStream(attachment) { yield Buffer.from(attachment.name); } },
  };
  const transport = (kind, response) => async request => {
    calls.push({ kind, request });
    return await hooks[kind]?.(request) ?? ok(response?.(request));
  };
  const connectFeishu = async () => ({
    client: {
      im: {
        message: { reply: transport('reply', () => ({ message_id: `reply-${calls.length}` })) },
        messageReaction: { create: transport('reaction', () => ({ reaction_id: `reaction-${calls.length}` })), delete: transport('deleteReaction') },
        file: { create: transport('upload', request => ({ file_key: `key-${request.data.file_name}` })) },
      },
      cardkit: { v1: { card: {
        create: transport('card', () => ({ card_id: `card-${calls.length}` })), settings: transport('settings'),
        update: transport('update'), batchUpdate: transport('batch'),
      }, cardElement: { content: transport('element') } } },
    },
    stop: async () => {},
  });
  const config = { allowOpenIds: 'owner,other', enableFeishuCard: cards, progressStyle, replyFooterTemplate: '', startupNotification: false,
    appId: 'replay-app', appSecret: 'initial' };
  const create = () => createBridge({}, config, { services, statePath, connectFeishu });
  let bridge = create();
  t.after(async () => {
    await bridge.stop();
    await bridge.idle();
    await rm(dir, { recursive: true, force: true });
  });
  await bridge.start();

  const emit = (type, data) => bridge.onEvent(session, { type, data });
  const replyCalls = (origin, includes) => calls.filter(({ kind, request }) => kind === 'reply'
    && request.path.message_id === origin && (includes === undefined || request.data.content.includes(includes)));
  return {
    get bridge() { return bridge; },
    calls, prompts, hooks, agent, emit, replyCalls, services, config,
    receive: (messageId, text, route) => bridge.receive({
      messageId, chatId: 'chat', openId: 'owner', chatType: 'p2p', senderType: 'user', messageType: 'text', content: { text }, ...route,
    }),
    claim: (turn, index = 0) => {
      emit('turn/start', { turn });
      bridge.onClaimed(agent, { source: { kind: 'user', rpcId: prompts[index].requestId } }, turn);
    },
    say: (turn, channel, text, parts = []) => emit('assistant/message', {
      turn, step: 1, message: { channel, content: [{ type: 'text', text }, ...parts] },
    }),
    end: turn => emit('turn/end', { turn, reason: { kind: 'completed' } }),
    readState: async () => JSON.parse(await readFile(statePath, 'utf8')),
    restart: async () => { await bridge.stop(); bridge = create(); await bridge.start(); },
    reconnect: async () => { config.appSecret = 'replaced'; await bridge.reconfigure(); },
  };
}

function failureAction(f, origin) {
  const [reply] = f.replyCalls(origin, '重发结果');
  assert.ok(reply);
  const card = JSON.parse(reply.request.data.content);
  const value = card.elements.find(element => element.tag === 'action').actions[0].value;
  return normalizeAction({
    operator: { open_id: 'owner' }, context: { open_chat_id: 'chat', open_message_id: `reply-${f.calls.indexOf(reply) + 1}` },
    action: { value },
  });
}

test('[REPLAY-01] no-argument resend selects the latest retained result for the same owner and chat', async t => {
  const attachment = pendingFile('sent.txt');
  const f = await setup(t, { outbox: [
    retained('older'),
    retained('latest', { outputs: [{ content: [attachment] }], sentAttachments: [`file:${JSON.stringify(attachment.attachment)}`] }),
    retained('other-owner', { openId: 'other' }),
    retained('other-chat', { chatId: 'elsewhere' }),
  ] });
  await f.receive('deliver-previously-pending', '/resend req-latest');
  await f.bridge.idle();
  const [initial] = f.replyCalls('latest');
  assert.ok(initial?.request.data.uuid);
  await f.receive('repeat', '/resend');
  await f.bridge.idle();
  const replies = f.replyCalls('latest', '保留正文 latest');
  assert.equal(replies.length, 2);
  assert.notEqual(replies[1].request.data.uuid, initial.request.data.uuid);
  assert.deepEqual(f.calls.filter(({ kind, request }) => kind === 'upload' || (kind === 'reply' && request.path.message_id !== 'latest')), []);
  assert.deepEqual(f.prompts, []);
  assert.equal((await f.readState()).outbox.find(row => row.messageId === 'latest').sentAttachments.length, 1);
});

test('[REPLAY-02] unknown, cross-chat and cross-owner IDs are rejected and rebinding preserves the original route', async t => {
  const f = await setup(t, { outbox: [retained('source')] });
  await f.receive('unknown', '/resend unknown-result');
  await f.receive('wrong-chat', '/resend req-source', { chatId: 'elsewhere' });
  await f.receive('wrong-owner', '/resend source', { openId: 'other' });
  for (const command of ['unknown', 'wrong-chat', 'wrong-owner']) {
    assert.deepEqual(f.replyCalls(command).map(({ request }) => JSON.parse(request.data.content).text), ['没有可重发的结果。']);
  }
  assert.equal(f.replyCalls('source').length, 0);
  await f.receive('switch', '/new');
  assert.equal((await f.readState()).chats.chat.sessionId, 'replacement');
  await f.receive('replay', '/resend source');
  await f.bridge.idle();
  assert.equal(f.replyCalls('source', '保留正文 source').length, 1);
  assert.equal(f.replyCalls('replay').length, 0);
  assert.deepEqual(f.prompts, []);
});

test('[REPLAY-03] retrying an attachment reply skips earlier receipts and sends later files in order', async t => {
  const f = await setup(t);
  let failReply = true;
  f.hooks.reply = request => {
    if (failReply && request.data.msg_type === 'file' && JSON.parse(request.data.content).file_name === 'b.txt') return { code: 721 };
  };
  await f.receive('source', '生成三个附件');
  f.claim(1);
  f.say(1, 'final', '附件结果正文', ['a.txt', 'b.txt', 'c.txt'].map(pendingFile));
  f.end(1);
  await f.bridge.idle();
  const [unresolved] = (await f.readState()).outbox;
  assert.equal(unresolved.resultSent, true);
  assert.equal(unresolved.delivered, undefined);
  assert.deepEqual(unresolved.sentAttachments.map(key => JSON.parse(key.slice('file:'.length)).name), ['a.txt']);
  const replies = () => f.replyCalls('source').filter(({ request }) => request.data.msg_type === 'file').map(({ request }) => request.data);
  assert.deepEqual(replies().map(data => JSON.parse(data.content).file_name), ['a.txt', 'b.txt']);

  failReply = false;
  await f.receive('replay', '/resend source');
  await f.bridge.idle();
  const attachmentReplies = replies();
  assert.deepEqual(attachmentReplies.map(data => JSON.parse(data.content).file_name), ['a.txt', 'b.txt', 'b.txt', 'c.txt']);
  assert.equal(attachmentReplies[1].uuid, attachmentReplies[2].uuid);
  assert.deepEqual(f.calls.filter(({ kind }) => kind === 'upload').map(({ request }) => request.data.file_name), ['a.txt', 'b.txt', 'b.txt', 'c.txt']);
  assert.equal(f.replyCalls('source', '附件结果正文').length, 1);
  assert.equal(f.replyCalls('replay').length, 0);
  assert.equal(f.prompts.length, 1);
  assert.equal((await f.readState()).outbox[0].delivered, true);
});

test('[REPLAY-04] a middle rich-result failure reuses segment UUIDs and defers attachments until the body succeeds', async t => {
  const f = await setup(t, { cards: true });
  let attempts = 0;
  f.hooks.reply = request => {
    if (request.data.content.includes('分段正文') && ++attempts === 2) return { code: 721 };
  };
  await f.receive('source', '生成分段正文和附件');
  f.claim(1);
  f.say(1, 'final', '分段正文'.repeat(8000), [pendingFile('after-body.txt')]);
  f.end(1);
  await f.bridge.idle();
  const initial = f.replyCalls('source', '分段正文');
  assert.equal(initial.length, 2);
  assert.notEqual(initial[0].request.data.uuid, initial[1].request.data.uuid);
  assert.equal(f.calls.filter(({ kind }) => kind === 'upload').length, 0);
  assert.equal((await f.readState()).outbox[0].resultSent, false);

  await f.receive('replay', '/resend source');
  await f.bridge.idle();
  const retried = f.replyCalls('source', '分段正文').slice(2);
  assert.ok(retried.length > 2);
  assert.deepEqual(retried.slice(0, 2).map(({ request }) => request), initial.map(({ request }) => request));
  const uploads = f.calls.filter(({ kind }) => kind === 'upload');
  assert.equal(uploads.length, 1);
  assert.ok(f.calls.indexOf(uploads[0]) > f.calls.indexOf(retried.at(-1)));
  assert.equal(f.replyCalls('source', 'after-body.txt').length, 1);
  assert.equal(f.replyCalls('replay').length, 0);
  assert.equal(f.prompts.length, 1);
  assert.equal((await f.readState()).outbox[0].delivered, true);
});

async function failResult(f) {
  f.hooks.reply = request => request.data.content.includes('待重发正文') ? { code: 721 } : undefined;
  await f.receive('source', '生成可重发正文');
  f.claim(1);
  f.say(1, 'final', '待重发正文');
  f.end(1);
  await f.bridge.idle();
  return failureAction(f, 'source');
}

test('[REPLAY-05] the original replay-button value retries the same request on the original message', async t => {
  const f = await setup(t, { cards: true });
  const action = await failResult(f);
  const [pending] = (await f.readState()).outbox;
  assert.equal(action.value.id, pending.requestId);
  delete f.hooks.reply;
  const response = await f.bridge.onAction(action);
  await f.bridge.idle();
  assert.equal(response.toast.type, 'success');
  const resultUuids = f.replyCalls('source', '待重发正文').map(({ request }) => request.data.uuid);
  assert.equal(resultUuids.length, 2);
  assert.equal(resultUuids[0], resultUuids[1]);
  assert.equal(f.replyCalls(action.messageId).length, 0);
  assert.equal(f.prompts.length, 1);
  assert.equal((await f.readState()).outbox[0].delivered, true);
});

test('[REPLAY-05] a failed card can retry until delivery succeeds and later clicks only reply to the card', async t => {
  const f = await setup(t, { cards: true });
  f.hooks.upload = () => ({ code: 721 });
  await f.receive('source', '生成带附件的结果');
  f.claim(1);
  f.say(1, 'final', '本轮补发正文', [pendingFile('report.txt')]);
  f.end(1);
  await f.bridge.idle();

  const action = failureAction(f, 'source');
  await f.bridge.onAction(action);
  assert.equal((await f.readState()).outbox[0].delivered, undefined);
  assert.equal(f.replyCalls(action.messageId).length, 0);
  assert.equal(f.calls.filter(({ kind }) => kind === 'upload').length, 2);

  delete f.hooks.upload;
  const outcomes = await Promise.all([f.bridge.onAction(action), f.bridge.onAction(action)]);
  assert.deepEqual(outcomes.map(response => response?.toast.type), ['success', undefined]);
  assert.equal((await f.readState()).outbox[0].delivered, true);
  assert.equal(f.calls.filter(({ kind }) => kind === 'upload').length, 3);
  assert.equal(f.replyCalls('source', '本轮补发正文').length, 1);
  assert.equal(f.replyCalls('source', 'key-report.txt').length, 1);
  assert.equal(f.replyCalls(action.messageId, '该结果已补发').length, 1);

  f.hooks.reply = request => request.data.content.includes('本轮补发正文') ? { code: 721 } : undefined;
  await f.receive('repeat', '/resend source');
  assert.equal((await f.readState()).outbox[0].delivered, false);
  const release = Promise.withResolvers();
  f.hooks.reply = request => request.data.content.includes('该结果已补发') ? release.promise : undefined;
  const click = f.bridge.onAction(action);
  const stillWaiting = new Promise(resolve => AbortSignal.timeout(1500).addEventListener('abort', () => resolve('waiting'), { once: true }));
  try {
    assert.equal(await Promise.race([click, stillWaiting]), undefined);
  } finally {
    release.resolve();
    await click;
    await f.bridge.idle();
    delete f.hooks.reply;
  }
  assert.equal(f.replyCalls(action.messageId, '该结果已补发').length, 2);
  assert.equal(f.replyCalls('source', '本轮补发正文').length, 2);
  await f.receive('recover', '/resend source');
  assert.equal((await f.readState()).outbox[0].delivered, true);
  assert.equal(f.replyCalls('source', '本轮补发正文').length, 3);
  assert.equal(f.replyCalls('source', 'key-report.txt').length, 1);
  assert.equal(f.prompts.length, 1);
});

test('[REPLAY-05] a valid failure card cannot replay a pending result evicted from the outbox', async t => {
  const f = await setup(t, { cards: true });
  const action = await failResult(f);
  f.hooks.reply = request => request.data.content.includes('超出保留体积') ? { code: 721 } : undefined;
  await f.receive('large-source', '生成超过保留体积的结果');
  f.claim(2, 1);
  f.say(2, 'final', '超出保留体积'.repeat(120_000));
  f.end(2);
  await f.bridge.idle();
  assert.deepEqual((await f.readState()).outbox.map(row => row.messageId), ['large-source']);

  assert.equal((await f.bridge.onAction(action)).toast.type, 'success');
  assert.equal(f.replyCalls('source', '没有可重发的结果').length, 1);
  assert.equal(f.replyCalls('source', '待重发正文').length, 1);
  assert.equal(f.replyCalls(action.messageId).length, 0);
  assert.equal(f.prompts.length, 2);
});

test('[REPLAY-06] the replay callback rejects mismatched routes before sending any result', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000 });
  const f = await setup(t, { cards: true });
  const action = await failResult(f);
  delete f.hooks.reply;
  const count = f.calls.length;
  for (const wrong of [
    { openId: 'other' }, { openId: 'outsider' }, { chatId: 'elsewhere' }, { messageId: 'wrong-card' },
    { value: { ...action.value, id: 'wrong-result' } },
  ]) {
    assert.equal((await f.bridge.onAction({ ...action, ...wrong })).toast.type, 'error');
  }
  t.mock.timers.tick(16 * 60 * 1000);
  assert.equal((await f.bridge.onAction(action)).toast.type, 'error');
  await f.bridge.idle();
  assert.equal(f.calls.length, count);
  assert.equal((await f.readState()).outbox[0].resultSent, false);
  await f.receive('recover', '/resend source');
  assert.equal(f.replyCalls('source', '待重发正文').length, 2);
  assert.equal(f.prompts.length, 1);
});

test('[REPLAY-09] a failed explicit replay posts its recovery card only under the original task', async t => {
  const f = await setup(t, { cards: true, progressStyle: 'card' });
  await f.receive('source', '生成可再次发送的结果');
  await f.bridge.idle();
  f.claim(1);
  f.say(1, 'final', '可再次发送的正文');
  f.end(1);
  await f.bridge.idle();
  f.hooks.reply = request => request.data.content.includes('可再次发送的正文') ? { code: 721 } : undefined;

  await f.receive('replay', '/resend source');
  await f.bridge.idle();
  assert.equal(f.replyCalls('source', '重发结果').length, 1);
  assert.equal(f.replyCalls('replay').length, 0);
  const action = failureAction(f, 'source');
  const [result] = (await f.readState()).outbox;
  assert.equal(action.value.id, result.requestId);
  assert.equal(result.summary.status, '结果待重发');
  assert.equal(f.prompts.length, 1);
});

test('[REPLAY-10] an old failure card is rejected after restart or reconnect before command recovery', async t => {
  for (const transition of ['restart', 'reconnect']) {
    const f = await setup(t, { cards: true });
    const action = await failResult(f);
    delete f.hooks.reply;
    await f[transition]();
    const before = f.replyCalls('source', '待重发正文').length;
    assert.equal((await f.bridge.onAction(action)).toast.type, 'error');
    assert.equal(f.replyCalls('source', '待重发正文').length, before);
    await f.receive('recover', '/resend source');
    await f.bridge.idle();
    assert.equal(f.replyCalls('source', '待重发正文').length, before + 1);
    assert.equal(f.replyCalls('recover').length, 0);
    assert.equal(f.prompts.length, 1);
  }
});

test('[REPLAY-12] earlier settlement cannot overwrite progress on the newer turn’s shared card', { timeout: 5000 }, async t => {
  const f = await setup(t, { cards: true, progressStyle: 'card' });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const updated = Promise.withResolvers();
  const timeout = new Promise((_, reject) => AbortSignal.timeout(3500).addEventListener('abort', () => {
    reject(new Error('Timed out waiting for the old reply or the new card progress'));
  }, { once: true }));
  f.hooks.reply = async request => {
    if (request.data.content.includes('旧轮正文等待中')) {
      const messageId = `old-${f.calls.length}`;
      started.resolve();
      await release.promise;
      return ok({ message_id: messageId });
    }
  };
  f.hooks.update = f.hooks.batch = f.hooks.element = request => {
    if (JSON.stringify(request).includes('新轮共享卡的进度')) updated.resolve(request);
  };
  const updates = () => f.calls.filter(({ kind }) => ['update', 'batch', 'element'].includes(kind));
  try {
    await f.receive('source', '多轮原任务');
    await f.bridge.idle();
    const [cardReply] = f.replyCalls('source');
    const cardId = JSON.parse(cardReply.request.data.content).data.card_id;
    assert.ok(cardId);
    f.claim(1);
    f.say(1, 'commentary', '旧轮公开进度');
    f.say(1, 'final', '旧轮正文等待中');
    f.end(1);
    await Promise.race([started.promise, timeout]);
    const [oldBody] = f.replyCalls('source', '旧轮正文等待中');
    const oldBodyId = `old-${f.calls.indexOf(oldBody) + 1}`;

    f.emit('turn/start', { turn: 2 });
    f.bridge.onStream({ agent: f.agent, frame: { type: 'start', turn: 2 } });
    f.say(2, 'commentary', '新轮共享卡的进度');
    t.mock.timers.tick(1500);
    const progress = await Promise.race([updated.promise, timeout]);
    assert.equal(progress.path.card_id, cardId);
    const progressCount = updates().length;
    release.resolve();
    await f.bridge.idle();
    t.mock.timers.tick(1500);
    await f.bridge.idle();
    assert.equal(updates().length, progressCount);
    assert.equal(f.replyCalls('source', '旧轮正文等待中').length, 1);
    assert.equal(f.replyCalls(oldBodyId, '上一轮结果').length, 1);

    f.say(2, 'final', '新轮最终结果');
    f.end(2);
    await f.bridge.idle();
    assert.equal(f.replyCalls('source', '新轮最终结果').length, 1);
    assert.equal(f.replyCalls('source', '新轮最终结果')[0].request.data.content.includes('上一轮结果'), false);
    assert.equal(f.calls.filter(({ kind }) => kind === 'card').length, 1);

    const retainedOld = (await f.readState()).outbox.find(result => result.turn === 1);
    assert.equal(retainedOld.delivered, true);
    const finalUpdateCount = updates().length;
    await f.receive('repeat-old', `/resend ${retainedOld.requestId}`);
    await f.bridge.idle();
    const [, replayedOldBody] = f.replyCalls('source', '旧轮正文等待中');
    assert.match(replayedOldBody.request.data.content, /上一轮结果（第 1 轮）/);
    assert.notEqual(replayedOldBody.request.data.uuid, oldBody.request.data.uuid);
    assert.equal(f.replyCalls('source', '新轮最终结果').length, 1);
    assert.equal(updates().length, finalUpdateCount);
  } finally {
    release.resolve();
  }
});

test('[REPLAY-12] a shared-source older body is labeled before submission and keeps its retry UUIDs', { timeout: 5000 }, async t => {
  const f = await setup(t, { cards: true });
  const metadata = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.config.replyFooterTemplate = '{{modelName}}';
  f.services.llm = { resolveModelInfo: async () => {
    metadata.resolve();
    await release.promise;
    return { context: { contextWindow: 100 } };
  } };
  f.hooks.reply = request => request.data.content.includes('待标注旧轮正文') ? { code: 721 } : undefined;
  try {
    await f.receive('source', '产生两轮共享原消息的结果');
    f.claim(1);
    f.emit('assistant/message', { turn: 1, message: {
      channel: 'final', source: { provider: 'example', model: 'model' },
      content: [{ type: 'text', text: '待标注旧轮正文' }],
    } });
    f.end(1);
    await metadata.promise;

    f.emit('turn/start', { turn: 2 });
    f.bridge.onStream({ agent: f.agent, frame: { type: 'start', turn: 2 } });
    f.say(2, 'final', '同源新轮正文');
    f.end(2);
    release.resolve();
    await f.bridge.idle();

    const [first] = f.replyCalls('source', '待标注旧轮正文');
    assert.match(first.request.data.content, /上一轮结果/);
    assert.match(f.replyCalls('source', '重发结果')[0].request.data.content, /上一轮结果/);
    assert.doesNotMatch(f.replyCalls('source', '同源新轮正文')[0].request.data.content, /上一轮结果/);
    const card = failureAction(f, 'source');
    await f.bridge.onAction({ ...card, value: { ...card.value, id: 'source' } });
    await f.restart();
    delete f.hooks.reply;
    await f.receive('recovery', `/resend ${card.value.id}`);
    assert.deepEqual(f.replyCalls('source', '待标注旧轮正文').map(({ request }) => request), [first.request, first.request, first.request]);
    assert.equal(f.replyCalls('source', '同源新轮正文').length, 1);
  } finally {
    release.resolve();
  }
});

test('[REPLAY-12] overlapping results with separate original messages keep their own unmarked replies', { timeout: 5000 }, async t => {
  const f = await setup(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.hooks.reply = async request => {
    if (request.data.content.includes('旧来源正文')) {
      entered.resolve();
      await release.promise;
    }
  };
  try {
    await f.receive('old-source', '旧来源');
    f.claim(1);
    f.say(1, 'final', '旧来源正文');
    f.end(1);
    await entered.promise;
    await f.receive('new-source', '新来源');
    f.claim(2, 1);
    f.say(2, 'final', '新来源正文');
    f.end(2);
    release.resolve();
    await f.bridge.idle();
    assert.equal(f.replyCalls('old-source', '旧来源正文').length, 1);
    assert.equal(f.replyCalls('new-source', '新来源正文').length, 1);
    assert.equal(f.calls.filter(({ kind, request }) => kind === 'reply' && request.data.content.includes('上一轮结果')).length, 0);
  } finally {
    release.resolve();
  }
});

test('[REPLAY-12] a missing body receipt falls back to the original message even when the label reply fails', { timeout: 5000 }, async t => {
  const f = await setup(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.hooks.reply = async request => {
    if (request.data.content.includes('无消息编号的旧正文')) {
      entered.resolve();
      await release.promise;
      return ok({ message_id: ' ' });
    }
    if (request.data.content.includes('上一轮结果')) return { code: 721 };
  };
  try {
    await f.receive('source', '产生两轮共享原消息的结果');
    f.claim(1);
    f.say(1, 'final', '无消息编号的旧正文');
    f.end(1);
    await entered.promise;
    f.emit('turn/start', { turn: 2 });
    f.bridge.onStream({ agent: f.agent, frame: { type: 'start', turn: 2 } });
    release.resolve();
    await f.bridge.idle();
    assert.equal(f.replyCalls('source', '上一轮结果（第 1 轮）').length, 1);
    assert.equal(f.replyCalls('source', '无消息编号的旧正文').length, 1);
    assert.equal(f.replyCalls('source', '重发未送达内容').length, 0);
    assert.equal((await f.readState()).outbox[0].delivered, true);
  } finally {
    release.resolve();
  }
});

test('[REPLAY-13] byte eviction keeps the latest result even when it alone exceeds the limit', async t => {
  const f = await setup(t, { outbox: [retained('older')] });
  f.hooks.reply = request => request.data.content.includes('大正文') ? { code: 721 } : undefined;
  await f.receive('source', '生成超过保留体积的大正文');
  f.claim(1);
  f.say(1, 'final', '大正文'.repeat(240_000));
  f.end(1);
  await f.bridge.idle();
  const { outbox } = await f.readState();
  assert.deepEqual(outbox.map(row => row.messageId), ['source']);
  assert.ok(Buffer.byteLength(outbox[0].text) > 2 * 1024 * 1024);
  await f.receive('evicted', '/resend older');
  assert.equal(f.replyCalls('evicted', '没有可重发的结果。').length, 1);
  assert.equal(f.prompts.length, 1);
});
