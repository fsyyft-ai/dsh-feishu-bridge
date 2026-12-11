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
import { normalizeEvent } from '../../dist/feishu.js';

async function setup(t, { cards = false, bound = true, secondChat = false, cardCreateCode = 0, online = true, config: overrides } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-bridge-follow-'));
  const statePath = join(dir, 'state.json');
  const calls = [];
  const prompts = [];
  const cancellations = [];
  const events = [];
  const hooks = {};
  const snapshotEvents = (fromSeq = 0, toSeqExclusive = events.length) => events.slice(fromSeq, toSeqExclusive);
  const session = {
    id: 's',
    get seq() { return events.length; },
    snapshotEvents,
    readEvents: async (...range) => snapshotEvents(...range),
  };
  const agent = { id: session.id, session, status: 'idle' };
  let boundary = { lastTurn: 0, openTurnStartSeq: null };
  const services = {
    logger: { info() {}, error() {} },
    workspaceRegistry: { list: () => [{ id: 'w', title: 'Workspace', path: '/repo', sessionIds: ['s'] }] },
    sessionController: {
      list: async () => ({ items: [{ sessionId: 's', title: 'Session', cwd: '/repo' }] }),
      prompt: async request => { prompts.push(request); },
      cancel: request => { cancellations.push(request); return { accepted: true }; },
    },
    agents: {
      get: id => id === session.id ? agent : undefined,
      turnBoundaryOf: target => target === session ? boundary : undefined,
    },
  };
  const transport = (kind, response, code = 0) => async request => {
    calls.push({ kind, request });
    return await hooks[kind]?.(request) ?? { code, data: response?.() };
  };
  const makeConnection = () => ({
    client: {
      im: {
        message: {
          create: transport('createMessage', () => ({ message_id: `created-${calls.length}` })),
          reply: transport('reply', () => ({ message_id: `reply-${calls.length}` })),
          patch: transport('patch'),
        },
        messageResource: { get: transport('download') },
        messageReaction: {
          create: transport('reaction', () => ({ reaction_id: `reaction-${calls.length}` })),
          delete: transport('deleteReaction'),
        },
      },
      cardkit: { v1: { card: {
        create: transport('card', () => ({ card_id: `entity-${calls.length}` }), cardCreateCode),
        settings: transport('settings'),
        update: transport('cardUpdate'),
        batchUpdate: transport('batch'),
      }, cardElement: { content: transport('element') } } },
    },
    stop: async () => {},
  });
  const binding = { workspaceId: 'w', sessionId: 's' };
  const state = { chats: { ...(bound && { chat: binding }), ...(secondChat && { 'other-chat': binding }) } };
  await writeFile(statePath, JSON.stringify(state));
  const config = { allowOpenIds: 'owner', enableFeishuCard: cards, groupReplyAll: true, replyFooterTemplate: '', ...overrides };
  const makeBridge = connected => createBridge({}, config, {
    statePath, ...(connected && { connection: makeConnection() }), services,
  });
  let bridge = makeBridge(online);
  t.after(async () => {
    await bridge.stop();
    await bridge.idle();
    await rm(dir, { recursive: true, force: true });
  });
  await bridge.start();

  function emit(type, data, { publish = true } = {}) {
    const event = { type, data, seq: session.seq, time: Date.now() };
    events.push(event);
    if (type === 'turn/start') {
      boundary = { lastTurn: data.turn, openTurnStartSeq: event.seq };
      agent.status = 'running';
    } else if (type === 'turn/end' && boundary.lastTurn === data.turn) {
      boundary = { ...boundary, openTurnStartSeq: null };
      agent.status = 'idle';
    }
    if (publish) bridge.onEvent(session, event);
    return event;
  }

  return {
    get bridge() { return bridge; },
    session, agent, calls, prompts, cancellations, hooks, emit, config, services,
    readState: () => readFile(statePath, 'utf8'),
    readActivity: () => readFile(join(dir, 'activity.log'), 'utf8'),
    restart: async (connected = online) => {
      await bridge.stop();
      await bridge.idle();
      bridge = makeBridge(connected);
      await bridge.start();
    },
    receive: (messageId, text, chatId = 'chat', chatType = 'p2p', overrides = {}) => bridge.receive({
      messageId, chatId, chatType, openId: 'owner', senderType: 'user',
      messageType: 'text', content: { text }, ...overrides,
    }),
    start: (turn, options) => emit('turn/start', { turn }, options),
    end: (turn, reason = { kind: 'completed' }, options) => emit('turn/end', { turn, reason }, options),
    say: (turn, channel, text, options) => emit('assistant/message', {
      turn, step: 1, stream: [], message: { channel, content: [{ type: 'text', text }] },
    }, options),
    claim: (turn, message) => bridge.onClaimed(agent, message, turn),
    replies: (origin, text) => calls.filter(({ kind, request }) => kind === 'reply' &&
      request.path.message_id === origin && (text === undefined || request.data.content.includes(text))),
  };
}

function progressCardId(f, origin) {
  const cardReplies = f.replies(origin).filter(({ request }) => request.data.msg_type === 'interactive');
  assert.equal(cardReplies.length, 1);
  const cardId = JSON.parse(cardReplies[0].request.data.content).data?.card_id;
  assert.ok(cardId);
  return cardId;
}

function progressUpdates(f, cardId) {
  return f.calls.filter(({ kind, request }) => ['cardUpdate', 'element', 'batch'].includes(kind) &&
    request.path.card_id === cardId);
}

test('/follow catches up with the current desktop turn and delivers its final result once', async t => {
  const f = await setup(t);
  // The bridge missed these publications. Only the live Session has this history.
  const history = { publish: false };
  f.start(1, history);
  f.say(1, 'commentary', '上轮公开进展标记', history);
  f.end(1, undefined, history);
  f.start(2, history);
  f.say(2, 'commentary', '当前轮历史进展标记', history);
  f.say(2, 'analysis', '当前轮私密推理标记', history);

  await f.receive('follow', '/follow');
  await f.bridge.idle();
  assert.ok(f.replies('follow', '当前轮历史进展标记').length > 0);
  assert.doesNotMatch(JSON.stringify(f.calls), /上轮公开进展标记|当前轮私密推理标记/);
  assert.deepEqual(f.prompts, []);

  await f.receive('again', '/follow');
  assert.ok(f.replies('again').some(({ request }) => /已.*(?:跟进|同步)/.test(request.data.content)));
  f.say(2, 'final', '当前桌面轮最终结果标记');
  f.end(2);
  await f.bridge.idle();
  assert.equal(f.replies('follow', '当前桌面轮最终结果标记').length, 1);
  assert.equal(f.replies('again', '当前桌面轮最终结果标记').length, 0);
  assert.equal(f.replies('again', '当前轮历史进展标记').length, 0);
  assert.deepEqual(f.prompts, []);

  const deliveries = f.calls.length;
  f.start(3);
  f.say(3, 'commentary', '后续桌面轮进展标记');
  f.say(3, 'final', '后续桌面轮结果标记');
  f.end(3);
  await f.bridge.idle();
  assert.equal(f.calls.length, deliveries, 'a later desktop turn produces no Feishu deliveries');

  await f.receive('new-prompt', '飞书发起的新请求');
  assert.deepEqual(f.prompts.map(({ content }) => content), [[{ type: 'text', text: '飞书发起的新请求' }]]);
  f.start(4);
  f.claim(4, { source: { kind: 'user', rpcId: f.prompts[0].requestId } });
  f.say(4, 'final', '飞书新请求结果标记');
  f.end(4);
  await f.bridge.idle();
  assert.equal(f.replies('new-prompt', '飞书新请求结果标记').length, 1);
  assert.equal(f.replies('follow', '飞书新请求结果标记').length, 0);
});

test('/follow shows live public progress on the same card before the desktop turn ends', async t => {
  const f = await setup(t, { cards: true });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  f.start(1);
  f.say(1, 'commentary', '跟进前的公开进展标记');
  await f.receive('card-follow', '/follow');
  await f.bridge.idle();
  const opened = f.calls.filter(({ kind }) => kind === 'card');
  assert.equal(opened.length, 1);
  assert.match(JSON.stringify(opened[0]), /跟进前的公开进展标记/);
  const cardId = progressCardId(f, 'card-follow');

  await f.receive('repeat-card-follow', '/follow');
  f.say(1, 'analysis', '跟进后的私密推理标记');
  f.say(1, 'commentary', '跟进后的实时公开进展标记');
  t.mock.timers.tick(1500);
  await f.bridge.idle();
  const updates = progressUpdates(f, cardId);
  assert.match(JSON.stringify(updates), /跟进后的实时公开进展标记/);
  assert.doesNotMatch(JSON.stringify(f.calls), /跟进后的私密推理标记/);
  assert.equal(f.calls.filter(({ kind }) => kind === 'card').length, 1);

  f.say(1, 'final', '卡片跟进最终结果标记');
  f.end(1);
  await f.bridge.idle();
  assert.equal(f.replies('card-follow', '卡片跟进最终结果标记').length, 1);
  assert.equal(f.replies('repeat-card-follow', '卡片跟进最终结果标记').length, 0);
  assert.deepEqual(f.prompts, []);
});

test('/follow pins the running turn if it ends while the command is being received', async t => {
  const f = await setup(t);
  f.start(1);
  f.say(1, 'final', '已写入历史的本轮结果标记', { publish: false });
  const following = f.receive('near-end-follow', '/follow');
  f.end(1);
  f.start(2);
  f.say(2, 'final', '随后启动的桌面轮结果标记');
  f.end(2);

  await following;
  await f.bridge.idle();
  assert.equal(f.replies('near-end-follow', '已写入历史的本轮结果标记').length, 1);
  assert.doesNotMatch(JSON.stringify(f.calls), /随后启动的桌面轮结果标记/);
  assert.deepEqual(f.prompts, []);
});

test('/follow keeps the original Feishu reply route and tells other chats where the turn started', async t => {
  const f = await setup(t, { secondChat: true });
  await f.receive('original', '原始飞书请求');
  assert.equal(f.prompts.length, 1);
  f.start(1);
  f.claim(1, { source: { kind: 'user', rpcId: f.prompts[0].requestId } });
  await f.receive('reuse', '/follow');
  assert.ok(f.replies('reuse').some(({ request }) => /已.*(?:跟进|同步)/.test(request.data.content)));
  await f.receive('cross-chat', '/follow', 'other-chat');
  assert.ok(f.replies('cross-chat').some(({ request }) => /(?:另一|原)聊天/.test(request.data.content)));
  f.say(1, 'final', '原始飞书请求最终结果标记');
  f.end(1);
  await f.bridge.idle();
  assert.equal(f.replies('original', '原始飞书请求最终结果标记').length, 1);
  assert.equal(f.replies('reuse', '原始飞书请求最终结果标记').length, 0);
  assert.equal(f.replies('cross-chat', '原始飞书请求最终结果标记').length, 0);
  assert.equal(f.prompts.length, 1);
});

test('each bound chat can follow a desktop turn and unbinding one leaves the other follow open', async t => {
  const f = await setup(t, { secondChat: true });
  f.start(1);
  f.say(1, 'commentary', '两个聊天共同跟进的公开进展标记');
  await Promise.all([
    f.receive('first-chat-follow', '/follow'),
    f.receive('second-chat-follow', '/follow', 'other-chat'),
  ]);
  await f.bridge.idle();
  assert.ok(f.replies('first-chat-follow', '两个聊天共同跟进的公开进展标记').length > 0);
  assert.ok(f.replies('second-chat-follow', '两个聊天共同跟进的公开进展标记').length > 0);

  await f.receive('first-chat-unbind', '/unbind');
  f.say(1, 'final', '仍绑定聊天的桌面轮结果标记');
  f.end(1);
  await f.bridge.idle();
  assert.equal(f.replies('first-chat-follow', '仍绑定聊天的桌面轮结果标记').length, 0);
  assert.equal(f.replies('second-chat-follow', '仍绑定聊天的桌面轮结果标记').length, 1);
  assert.deepEqual(f.prompts, []);
});

test('/follow falls back to a text update and still delivers the result when card creation fails', async t => {
  const f = await setup(t, { cards: true, cardCreateCode: 724 });
  f.start(1);
  f.say(1, 'commentary', '卡片不可用时的公开进展标记');
  await f.receive('fallback-follow', '/follow');
  await f.bridge.idle();
  assert.equal(f.calls.filter(({ kind }) => kind === 'card').length, 1);
  assert.ok(f.replies('fallback-follow', '卡片不可用时的公开进展标记')
    .some(({ request }) => request.data.msg_type === 'text'));

  f.say(1, 'final', '卡片不可用时的最终结果标记');
  f.end(1);
  await f.bridge.idle();
  assert.equal(f.replies('fallback-follow', '卡片不可用时的最终结果标记').length, 1);
  assert.deepEqual(f.prompts, []);
});

test('queuing a desktop prompt for the next turn preserves the current Feishu reply', async t => {
  const f = await setup(t);
  await f.receive('current-feishu', '当前飞书请求');
  assert.equal(f.prompts.length, 1);
  f.start(1);
  f.claim(1, { source: { kind: 'user', rpcId: f.prompts[0].requestId } });
  const desktop = {
    id: 'desktop-message', role: 'user', source: { kind: 'user', rpcId: 'desktop-rpc' },
    content: [{ type: 'text', text: '排队的桌面提示词' }],
  };
  f.emit('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [desktop] });
  f.say(1, 'final', '排队期间的飞书最终结果标记');
  f.end(1);

  f.start(2);
  f.emit('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] });
  f.claim(2, desktop);
  f.emit('user/message', desktop);
  f.say(2, 'final', '已消费的桌面轮结果标记');
  f.end(2);
  await f.bridge.idle();
  assert.equal(f.replies('current-feishu', '排队期间的飞书最终结果标记').length, 1);
  assert.doesNotMatch(JSON.stringify(f.calls), /已消费的桌面轮结果标记/);
  assert.equal(f.prompts.length, 1);
});

test('/follow can attach after the desktop input is claimed but before its user message is published', async t => {
  const f = await setup(t);
  await f.receive('earlier-feishu', '上一轮飞书请求');
  assert.equal(f.prompts.length, 1);
  f.start(1);
  f.claim(1, { source: { kind: 'user', rpcId: f.prompts[0].requestId } });
  const desktop = {
    id: 'desktop-message', role: 'user', source: { kind: 'user', rpcId: 'desktop-rpc' },
    content: [{ type: 'text', text: '下一轮桌面提示词' }],
  };
  f.emit('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [desktop] });
  f.say(1, 'final', '切轮前尚待投递的飞书结果标记');
  f.end(1);
  f.start(2);
  f.emit('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] });
  f.claim(2, desktop);

  const following = f.receive('follow-claimed-desktop', '/follow');
  f.emit('user/message', desktop);
  f.say(2, 'final', '已跟进的桌面新轮结果标记');
  f.end(2);
  await following;
  await f.bridge.idle();
  assert.equal(f.replies('earlier-feishu', '切轮前尚待投递的飞书结果标记').length, 1);
  assert.equal(f.replies('earlier-feishu', '已跟进的桌面新轮结果标记').length, 0);
  assert.equal(f.replies('follow-claimed-desktop', '已跟进的桌面新轮结果标记').length, 1);
  assert.equal(f.prompts.length, 1);
});

test('/unbind closes a follow before the current turn can deliver more output', async t => {
  const f = await setup(t);
  f.start(1);
  f.say(1, 'commentary', '解绑前历史进展标记');
  await f.receive('follow-before-unbind', '/follow');
  await f.bridge.idle();
  assert.ok(f.replies('follow-before-unbind', '解绑前历史进展标记').length > 0);
  await f.receive('unbind', '/unbind');
  await f.bridge.idle();
  assert.ok(f.replies('unbind').length > 0);
  const deliveries = f.calls.length;

  f.say(1, 'commentary', '解绑后公开进展标记');
  f.say(1, 'final', '解绑后本轮结果标记');
  f.end(1);
  await f.bridge.idle();
  assert.equal(f.calls.length, deliveries);
  assert.deepEqual(f.prompts, []);
});

test('/follow delivers the stopped turn outcome after the host confirms the turn ended', async t => {
  const f = await setup(t);
  f.start(1);
  await f.receive('follow-until-stop', '/follow');
  await f.receive('stop', '/stop');
  await f.bridge.idle();
  assert.deepEqual(f.cancellations, [{ sessionId: 's' }]);
  assert.equal(f.replies('follow-until-stop', '当前轮已停止').length, 0);

  f.end(1, { kind: 'aborted', reason: { kind: 'user' } });
  await f.bridge.idle();
  assert.equal(f.replies('follow-until-stop', '当前轮已停止').length, 1);
  assert.deepEqual(f.prompts, []);
});

test('/follow leaves an idle session untouched and an unbound chat cannot follow a running session', async t => {
  const idle = await setup(t);
  await idle.receive('idle-follow', '/follow');
  assert.ok(idle.replies('idle-follow').some(({ request }) => /没有正在运行|空闲/.test(request.data.content)));
  assert.deepEqual(idle.prompts, []);

  const unbound = await setup(t, { bound: false });
  unbound.start(1);
  await unbound.receive('unbound-follow', '/follow');
  assert.ok(unbound.replies('unbound-follow').some(({ request }) => /未绑定|没有绑定/.test(request.data.content)));
  unbound.say(1, 'final', '未绑定会话的结果标记');
  unbound.end(1);
  await unbound.bridge.idle();
  assert.doesNotMatch(JSON.stringify(unbound.calls), /未绑定会话的结果标记/);
  assert.deepEqual(unbound.prompts, []);
});

test('/follow requires a private chat and accepts no arguments', async t => {
  const f = await setup(t);
  f.start(1);
  await f.receive('group-follow', '/follow', 'chat', 'group');
  await f.receive('args-follow', '/follow another-session');
  assert.ok(f.replies('group-follow', '私聊').length > 0);
  assert.ok(f.replies('args-follow', '用法').length > 0);
  f.say(1, 'final', '不应投递到无效命令的结果标记');
  f.end(1);
  await f.bridge.idle();
  assert.doesNotMatch(JSON.stringify(f.calls), /不应投递到无效命令的结果标记/);
  assert.deepEqual(f.prompts, []);
});

test('/follow explains an unavailable history reader and can retry a failed history read', async t => {
  const f = await setup(t);
  f.start(1);
  f.say(1, 'commentary', '稍后成功读取的历史进展标记');
  const { snapshotEvents, readEvents } = f.session;
  delete f.session.snapshotEvents;
  delete f.session.readEvents;
  await f.receive('missing-history', '/follow');
  assert.ok(f.replies('missing-history', '不支持').length > 0);
  f.session.snapshotEvents = () => { throw new Error('宿主内部错误明细标记'); };
  f.session.readEvents = async () => f.session.snapshotEvents();
  await f.receive('broken-history', '/follow');
  assert.ok(f.replies('broken-history', '重试').length > 0);
  assert.doesNotMatch(JSON.stringify(f.calls), /宿主内部错误明细标记/);

  Object.assign(f.session, { snapshotEvents, readEvents });
  await f.receive('retry-history', '/follow');
  await f.bridge.idle();
  assert.ok(f.replies('retry-history', '稍后成功读取的历史进展标记').length > 0);
  f.say(1, 'final', '读取恢复后的本轮结果标记');
  f.end(1);
  await f.bridge.idle();
  assert.equal(f.replies('retry-history', '读取恢复后的本轮结果标记').length, 1);
  assert.equal(f.replies('missing-history', '读取恢复后的本轮结果标记').length, 0);
  assert.equal(f.replies('broken-history', '读取恢复后的本轮结果标记').length, 0);
  assert.deepEqual(f.prompts, []);
});

test('/follow filters already seen sequence numbers and events from another turn', async t => {
  const f = await setup(t);
  f.start(1);
  await f.receive('sequence-follow', '/follow');
  const winner = f.say(1, 'final', '同一轮有效结果标记');
  f.bridge.onEvent(f.session, {
    ...winner, data: { ...winner.data, message: { channel: 'final', content: [{ type: 'text', text: '重复序号覆盖标记' }] } },
  });
  f.say(2, 'final', '其他轮次覆盖标记');
  f.emit('turn/end', { turn: 2, reason: { kind: 'completed' } });
  await f.bridge.idle();
  assert.equal(f.replies('sequence-follow', '同一轮有效结果标记').length, 0);

  const completion = f.end(1);
  f.bridge.onEvent(f.session, completion);
  await f.bridge.idle();
  assert.equal(f.replies('sequence-follow', '同一轮有效结果标记').length, 1);
  assert.doesNotMatch(JSON.stringify(f.calls), /重复序号覆盖标记|其他轮次覆盖标记/);
});

test('/follow shows approval and question states while keeping their arguments and results private', async t => {
  const f = await setup(t, { cards: true });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  f.start(1);
  f.emit('tool/call', { turn: 1, step: 1, callId: 'tool', name: 'exit_plan_mode', arguments: '{"text":"内部工具参数标记"}' });
  f.emit('approval/asked', { id: 'approval', turn: 1 });
  await f.receive('wait-follow', '/follow');
  await f.bridge.idle();
  const cardId = progressCardId(f, 'wait-follow');
  const opened = f.calls.find(({ kind }) => kind === 'card');
  assert.match(opened.request.data.data, /等待权限审批/);
  assert.match(opened.request.data.data, /工具：exitplanmode/);
  assert.match(opened.request.data.data, /运行中/);

  f.emit('approval/decided', { id: 'approval', turn: 1, outcome: 'allowed-once' });
  f.emit('tool/result', { turn: 1, step: 1, message: { toolCallId: 'tool', isError: true, content: [{ type: 'text', text: '内部工具输出标记' }] } });
  t.mock.timers.tick(1500);
  await f.bridge.idle();
  const afterApproval = JSON.stringify(progressUpdates(f, cardId).at(-1));
  assert.match(afterApproval, /跟进中/);
  assert.match(afterApproval, /失败/);

  f.emit('tool/call', { turn: 1, step: 2, callId: 'question', name: 'ask_user_question', arguments: '{"text":"内部提问参数标记"}' });
  t.mock.timers.tick(1500);
  await f.bridge.idle();
  assert.match(JSON.stringify(progressUpdates(f, cardId).at(-1)), /等待回答/);
  f.emit('tool/result', { turn: 1, step: 2, message: { toolCallId: 'question', content: [{ type: 'text', text: '内部用户回答标记' }] } });
  t.mock.timers.tick(1500);
  await f.bridge.idle();
  const afterQuestion = JSON.stringify(progressUpdates(f, cardId).at(-1));
  assert.match(afterQuestion, /跟进中/);
  assert.match(afterQuestion, /完成/);

  f.say(1, 'final', '公开最终结果标记');
  f.end(1);
  await f.bridge.idle();
  assert.equal(f.replies('wait-follow', '公开最终结果标记').length, 1);
  assert.doesNotMatch(JSON.stringify(f.calls), /内部工具参数标记|内部工具输出标记|内部提问参数标记|内部用户回答标记/);
});

async function followWaitFixture(t) {
  const f = await setup(t, { cards: true });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  f.start(1);
  let cardId;
  return {
    ask: callId => f.emit('tool/call', { turn: 1, step: 1, callId, name: 'ask_user_question', arguments: '{"questions":[{"id":"choice","question":"private-question"}]}' }),
    answer: toolCallId => f.emit('tool/result', { turn: 1, step: 1, message: {
      role: 'tool', toolCallId, content: [{ type: 'text', text: `private-answer-${toolCallId}` }],
    } }),
    // DSH approval events are keyed by request id and carry no turn number.
    request: id => f.emit('approval/asked', { id, toolName: 'bash', reason: 'private-reason' }),
    decide: id => f.emit('approval/decided', { id, outcome: 'allowed-once' }),
    async expectStatus(expected) {
      if (!cardId) {
        await f.receive('waits', '/follow');
        await f.bridge.idle();
        cardId = progressCardId(f, 'waits');
      } else {
        t.mock.timers.tick(1500);
        await f.bridge.idle();
      }
      // Element-only patches leave the previous header intact.
      const update = progressUpdates(f, cardId).findLast(({ kind }) => kind === 'cardUpdate');
      const card = update ?? f.calls.find(({ kind }) => kind === 'card');
      assert.equal(JSON.stringify(card).match(/DSH · ([^·]+) ·/)?.[1], expected);
    },
    async finish() {
      f.say(1, 'final', '公开结论');
      f.end(1);
      await f.bridge.idle();
      assert.equal(f.replies('waits', '公开结论').length, 1);
      assert.doesNotMatch(JSON.stringify(f.calls) + await f.readState(), /private-(question|answer|reason)/);
    },
  };
}

test('/follow keeps waiting for the remaining question across history and live answers', async t => {
  const f = await followWaitFixture(t);
  f.ask('q1');
  f.ask('q2');
  f.answer('q1');
  await f.expectStatus('等待回答');
  f.ask('q3');
  f.answer('q2');
  await f.expectStatus('等待回答');
  f.answer('q3');
  await f.expectStatus('跟进中');
  await f.finish();
});

test('/follow prioritizes overlapping approvals then restores the outstanding question', async t => {
  const f = await followWaitFixture(t);
  f.ask('q1');
  f.request('a1');
  await f.expectStatus('等待权限审批');
  f.request('a2');
  f.decide('a1');
  await f.expectStatus('等待权限审批');
  f.ask('q2');
  f.answer('q1');
  await f.expectStatus('等待权限审批');
  f.decide('a2');
  await f.expectStatus('等待回答');
  f.answer('q2');
  await f.expectStatus('跟进中');
  await f.finish();
});

test('/follow restores a pending question after a live approval and ignores unrelated decisions', async t => {
  const f = await followWaitFixture(t);
  f.ask('q1');
  await f.expectStatus('等待回答');
  f.request(undefined);
  await f.expectStatus('等待回答');
  f.request('a1');
  await f.expectStatus('等待权限审批');
  f.decide('a1');
  await f.expectStatus('等待回答');
  f.decide('before-history-window');
  await f.expectStatus('等待回答');
  f.answer('q1');
  await f.expectStatus('跟进中');
  await f.finish();
});

test('/follow shows explicit inspect failures without sharing arguments or concurrent question answers', async t => {
  const f = await setup(t, { cards: true });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  f.start(1);
  f.emit('tool/call', { turn: 1, callId: 'inspect', name: 'inspect', arguments: '{"text":"内部工具参数标记"}' });
  f.emit('approval/asked', { id: 'approval', turn: 1 });
  await f.receive('inspect-follow', '/follow');
  await f.bridge.idle();
  const id = progressCardId(f, 'inspect-follow');
  const initial = f.calls.find(({ kind }) => kind === 'card').request.data.data;
  assert.match(initial, /inspect/);
  assert.match(initial, /运行中/);
  assert.match(initial, /等待权限审批/);
  f.emit('approval/decided', { id: 'approval', turn: 1, outcome: 'allowed-once' });
  f.emit('tool/call', { turn: 1, callId: 'q', name: 'functions.ask_user_question' });
  f.emit('tool/result', { turn: 1, message: { toolCallId: 'inspect', isError: true, content: '检查失败详情' } });
  t.mock.timers.tick(1500);
  await f.bridge.idle();
  const failed = JSON.stringify(progressUpdates(f, id).at(-1));
  assert.match(failed, /工具失败/);
  assert.match(failed, /检查失败详情/);
  assert.match(failed, /等待回答/);
  f.emit('tool/result', { turn: 1, message: { toolCallId: 'q', content: '内部用户回答标记' } });
  f.emit('tool/call', { turn: 1, callId: 'unknown', name: '  ' });
  f.emit('tool/result', { turn: 1, message: { toolCallId: 'unknown', content: '匿名输出标记' } });
  t.mock.timers.tick(1500);
  await f.bridge.idle();
  assert.match(JSON.stringify(progressUpdates(f, id).at(-1)), /跟进中/);
  f.say(1, 'final', '公开最终结果标记');
  f.end(1);
  await f.bridge.idle();
  assert.equal(f.replies('inspect-follow', '公开最终结果标记').length, 1);
  assert.doesNotMatch(JSON.stringify(f.calls) + await f.readState(), /内部工具参数标记|内部用户回答标记|匿名输出标记/);
});

test('/follow shows bounded historical file reads and live command results while keeping call arguments private', async t => {
  const f = await setup(t, { cards: true });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const result = (toolCallId, text) => ({ turn: 1, step: 1, message: { toolCallId, content: [{ type: 'text', text }] } });
  f.start(1);
  f.emit('tool/call', { turn: 1, step: 1, callId: 'read', name: 'read', arguments: { file_path: 'private-read-argument' } });
  f.emit('tool/result', result('read', `文件内容标记\ntoken=private-output-token\n${'字'.repeat(1400)}末尾裁剪标记`));
  f.emit('tool/result', result('orphan', 'private-unattributed-output'));
  await f.receive('output-follow', '/follow');
  await f.bridge.idle();
  const cardId = progressCardId(f, 'output-follow');
  const opened = f.calls.find(({ kind }) => kind === 'card').request.data.data;
  assert.match(opened, /读取文件/);
  assert.match(opened, /文件内容标记/);
  assert.match(opened, /\[REDACTED\]/);
  assert.doesNotMatch(opened, /末尾裁剪标记|无输出/);

  f.emit('tool/call', { turn: 1, step: 2, callId: 'command', name: 'bash', arguments: { command: 'private-command-argument' } });
  f.emit('tool/result', result('command', '命令输出标记\n[exit code: 7]'));
  t.mock.timers.tick(1500);
  await f.bridge.idle();
  const updated = JSON.stringify(progressUpdates(f, cardId).at(-1));
  assert.match(updated, /命令输出标记/);
  assert.match(updated, /工具失败/);
  assert.match(updated, /exit code: 7/);

  f.say(1, 'final', '正常最终答复');
  f.end(1);
  await f.bridge.idle();
  assert.equal(f.replies('output-follow', '正常最终答复').length, 1);
  const state = await f.readState();
  assert.match(state, /文件内容标记/);
  assert.match(state, /命令输出标记/);
  assert.doesNotMatch(JSON.stringify(f.calls) + state, /private-(read-argument|output-token|unattributed-output|command-argument)/);
});

test('/follow separates file contents and command stdout from the final shell exit marker', async t => {
  const f = await setup(t, { cards: true });
  f.start(1);
  function tool(name, text) {
    f.emit('tool/call', { turn: 1, name, callId: name });
    f.emit('tool/result', { turn: 1, message: { toolCallId: name, content: text } });
  }
  tool('read', '文档示例\n[exit code: 7]');
  await f.receive('exit-follow', '/follow');
  await f.bridge.idle();
  tool('functions.bash', 'old [exit code: 0]\n[exit code: 7]');
  tool('pwsh', '正文\n[exit code: 9]\n末行');
  f.say(1, 'final', '结束');
  f.end(1);
  await f.bridge.idle();
  const { summary } = JSON.parse(await f.readState()).outbox[0];
  assert.deepEqual(summary.tools.map(row => [row.name, row.status, row.exitCode]), [
    ['read', '完成', undefined], ['functions.bash', '失败', 7], ['pwsh', '完成', undefined],
  ]);
});

test('/follow preserves command interruptions across replay, live updates and stored summaries', async t => {
  const f = await setup(t, { cards: true });
  f.start(1);
  function tool(name, text) {
    f.emit('tool/call', { turn: 1, name, callId: name });
    f.emit('tool/result', { turn: 1, message: { toolCallId: name, content: text } });
  }
  tool('ns:bash', 'body\n[killed by signal: SIGTERM]');
  await f.receive('interrupted', '/follow');
  await f.bridge.idle();
  const opened = f.calls.find(({ kind }) => kind === 'card').request.data.data;
  assert.match(opened, /执行命令/);
  assert.match(opened, /已终止/);
  tool('ns/pwsh', 'body\n[timed out after 100ms]\n[exit code: 1]');
  tool('bash', '[stopped: user]\n[killed by signal: SIGTERM]');
  tool('read', 'example\n[killed by signal: SIGTERM]');
  f.say(1, 'final', '完成');
  f.end(1);
  await f.bridge.idle();
  const { summary } = JSON.parse(await f.readState()).outbox[0];
  assert.deepEqual(summary.tools.map(row => [row.name, row.status, row.exitCode]), [
    ['ns:bash', '已终止', undefined], ['ns/pwsh', '超时', 1], ['bash', '已停止', undefined], ['read', '完成', undefined],
  ]);
});

test('/unbind closes the visible follow card without sending a later result', async t => {
  const f = await setup(t, { cards: true });
  f.start(1);
  await f.receive('card-unbind-follow', '/follow');
  await f.bridge.idle();
  const cardId = progressCardId(f, 'card-unbind-follow');
  await f.receive('close-follow', '/unbind');
  await f.bridge.idle();
  const updates = progressUpdates(f, cardId);
  assert.match(JSON.stringify(updates.at(-1)), /已结束跟进/);
  f.say(1, 'final', '已解绑卡片不应收到的结果标记');
  f.end(1);
  await f.bridge.idle();
  assert.equal(progressUpdates(f, cardId).length, updates.length);
  assert.doesNotMatch(JSON.stringify(f.calls), /已解绑卡片不应收到的结果标记/);
});

test('/follow sends the final result while creating the progress card is still blocked', async t => {
  const f = await setup(t, { cards: true });
  const creating = Promise.withResolvers();
  const release = Promise.withResolvers();
  const delivered = Promise.withResolvers();
  f.hooks.card = () => {
    creating.resolve();
    return release.promise;
  };
  f.hooks.reply = request => {
    if (request.data.content.includes('卡片尚未建成时的最终结果标记')) delivered.resolve(request);
  };
  const deadline = AbortSignal.timeout(5000);
  const timeout = new Promise((_, reject) => deadline.addEventListener('abort', () => {
    reject(new Error('Timed out while checking that progress card creation cannot block the final reply'));
  }, { once: true }));
  try {
    f.start(1);
    await f.receive('slow-card-follow', '/follow');
    await Promise.race([creating.promise, timeout]);
    f.say(1, 'final', '卡片尚未建成时的最终结果标记');
    f.end(1);
    const reply = await Promise.race([delivered.promise, timeout]);
    assert.equal(reply.path.message_id, 'slow-card-follow');
  } finally {
    release.resolve({ code: 0, data: { card_id: 'delayed-card' } });
  }
  await f.bridge.idle();
  assert.equal(f.replies('slow-card-follow', '卡片尚未建成时的最终结果标记').length, 1);
  assert.match(JSON.stringify(progressUpdates(f, 'delayed-card').at(-1)), /本轮跟进结束/);
});

test('a retained one-turn follow can be resent after restart and closes its original card', async t => {
  const f = await setup(t, { cards: true });
  f.start(1);
  await f.receive('retained-follow', '/follow');
  await f.bridge.idle();
  const cardId = progressCardId(f, 'retained-follow');
  f.hooks.reply = request => {
    if (request.data.content.includes('重启后重发的跟进结果标记')) throw new Error('Feishu unavailable');
  };
  f.say(1, 'final', '重启后重发的跟进结果标记');
  f.end(1);
  await f.bridge.idle();
  assert.match(JSON.stringify(progressUpdates(f, cardId).at(-1)), /结果待重发/);

  await f.restart();
  delete f.hooks.reply;
  const beforeReplay = f.replies('retained-follow', '重启后重发的跟进结果标记').length;
  await f.receive('replay-retained-follow', '/resend retained-follow');
  await f.bridge.idle();
  assert.equal(f.replies('retained-follow', '重启后重发的跟进结果标记').length, beforeReplay + 1);
  assert.match(JSON.stringify(progressUpdates(f, cardId).at(-1)), /本轮跟进结束/);
  assert.deepEqual(f.prompts, []);
});

test('/ps supplements a followed desktop turn while the same follow card and final route stay active', async t => {
  const f = await setup(t, { cards: true });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const pending = new Map();
  f.agent.send = t.mock.fn(input => pending.set(input.id, input));
  f.agent.inbox = { remove: id => pending.delete(id) };
  f.start(1);
  await f.receive('follow-with-ps', '/follow');
  await f.bridge.idle();
  const cardId = progressCardId(f, 'follow-with-ps');
  await f.receive('ps-from-feishu', '/ps 补充当前轮要求');
  assert.equal(f.agent.send.mock.callCount(), 1);
  const [input, target, carriesTurn] = f.agent.send.mock.calls[0].arguments;
  assert.equal(target, 'next-step');
  assert.equal(carriesTurn, false);
  assert.deepEqual(input.content, [{ type: 'text', text: '补充当前轮要求' }]);
  assert.ok(f.replies('ps-from-feishu', '已提交').length > 0);

  f.emit('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [input] });
  assert.equal(pending.delete(input.id), true);
  f.emit('agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: 1, inserted: [] });
  f.claim(1, input);
  f.emit('user/message', input);
  f.say(1, 'commentary', '同轮补充后的进度标记');
  t.mock.timers.tick(1500);
  await f.bridge.idle();
  assert.match(JSON.stringify(progressUpdates(f, cardId).at(-1)), /同轮补充后的进度标记/);
  f.say(1, 'final', '同轮补充后的最终结果标记');
  f.end(1);
  await f.bridge.idle();
  assert.equal(f.replies('follow-with-ps', '同轮补充后的最终结果标记').length, 1);
  assert.equal(f.replies('ps-from-feishu', '同轮补充后的最终结果标记').length, 0);

  f.start(2);
  f.say(2, 'final', '补充后无关下一轮的结果标记');
  f.end(2);
  await f.bridge.idle();
  assert.doesNotMatch(JSON.stringify(f.calls), /补充后无关下一轮的结果标记/);
  assert.deepEqual(f.prompts, []);
});

test('a Feishu prompt claimed after another chat started following takes over its own turn', async t => {
  const f = await setup(t, { cards: true, secondChat: true });
  await f.receive('owning-chat-prompt', '第二个聊天的排队请求', 'other-chat');
  assert.equal(f.prompts.length, 1);
  f.start(1);
  await f.receive('before-claim-follow', '/follow');
  await f.bridge.idle();
  const followCardId = progressCardId(f, 'before-claim-follow');

  const originalInput = { role: 'user', source: { kind: 'user', rpcId: f.prompts[0].requestId } };
  f.claim(1, originalInput);
  f.emit('user/message', originalInput);
  await f.bridge.idle();
  assert.match(JSON.stringify(progressUpdates(f, followCardId).at(-1)), /已结束跟进/);

  f.say(1, 'final', '应仅发往实际发起聊天的结果标记');
  f.end(1);
  await f.bridge.idle();
  assert.equal(f.replies('owning-chat-prompt', '应仅发往实际发起聊天的结果标记').length, 1);
  assert.equal(f.replies('before-claim-follow', '应仅发往实际发起聊天的结果标记').length, 0);
  assert.equal(f.prompts.length, 1);
});

test('/follow still delivers the final result if its initial text receipt fails', async t => {
  const f = await setup(t);
  f.hooks.reply = request => {
    if (request.data.content.includes('文字回执失败时的历史进展标记')) throw new Error('Feishu unavailable');
  };
  f.start(1);
  f.say(1, 'commentary', '文字回执失败时的历史进展标记');
  await f.receive('no-receipt-follow', '/follow');
  await f.bridge.idle();
  assert.ok(f.replies('no-receipt-follow', '文字回执失败时的历史进展标记').length > 0);
  f.say(1, 'final', '文字回执失败后的最终结果标记');
  f.end(1);
  await f.bridge.idle();
  assert.equal(f.replies('no-receipt-follow', '文字回执失败后的最终结果标记').length, 1);
  assert.deepEqual(f.prompts, []);
});

test('/follow treats an unchannelled assistant tool message as progress and clears a stale answer', async t => {
  const f = await setup(t);
  f.start(1);
  f.say(1, undefined, '工具继续执行前的暂定结果标记');
  f.emit('assistant/message', {
    turn: 1, step: 2, stream: [], message: { content: [
      { type: 'text', text: '工具继续执行的公开说明标记' },
      { type: 'tool-call', id: 'call', name: 'inspect', arguments: '{"text":"不应显示的调用参数标记"}' },
    ] },
  });
  await f.receive('tool-only-follow', '/follow');
  await f.bridge.idle();
  assert.ok(f.replies('tool-only-follow', '工具继续执行的公开说明标记').length > 0);
  f.end(1);
  await f.bridge.idle();
  assert.ok(f.replies('tool-only-follow', '本轮已结束').length > 0);
  assert.doesNotMatch(JSON.stringify(f.calls), /工具继续执行前的暂定结果标记|不应显示的调用参数标记/);
});

test('an offline /follow never carries a subscription into a later connection', async t => {
  const f = await setup(t, { online: false });
  f.start(1);
  await f.receive('offline-follow', '/follow');
  await f.restart(true);
  f.say(1, 'final', '恢复连接后的离线命令结果标记');
  f.end(1);
  await f.bridge.idle();
  assert.doesNotMatch(JSON.stringify(f.calls), /恢复连接后的离线命令结果标记/);
  assert.deepEqual(f.prompts, []);
});

test('a card creation failure after unbind sends no fallback receipt', { timeout: 5000 }, async t => {
  const f = await setup(t, { cards: true });
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.hooks.card = () => { entered.resolve(); return release.promise; };
  try {
    f.start(1);
    await f.receive('pending-card-unbind', '/follow');
    await entered.promise;
    await f.receive('detach-pending-card', '/unbind');
  } finally {
    release.resolve({ code: 724 });
  }
  await f.bridge.idle();
  assert.equal(f.replies('pending-card-unbind').length, 0);
});

test('bridge shutdown cancels a pending card closure after unbind', { timeout: 5000 }, async t => {
  const f = await setup(t, { cards: true });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  f.start(1);
  await f.receive('pending-close-follow', '/follow');
  await f.bridge.idle();
  const cardId = progressCardId(f, 'pending-close-follow');
  const updating = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.hooks.cardUpdate = f.hooks.batch = () => { updating.resolve(); return release.promise; };
  try {
    f.say(1, 'commentary', '退出时已经在途的公开进展标记');
    t.mock.timers.tick(1500);
    await updating.promise;
    await f.receive('unbind-before-shutdown', '/unbind');
    const stopping = f.bridge.stop();
    release.resolve({ code: 0 });
    await stopping;
  } finally {
    release.resolve({ code: 0 });
  }
  assert.doesNotMatch(JSON.stringify(progressUpdates(f, cardId)), /已结束跟进/);
});

test('/follow shows a generic tool status when the host did not record a tool name', async t => {
  const f = await setup(t);
  f.start(1);
  f.emit('tool/call', { turn: 1, step: 1, callId: 'unnamed', arguments: '{}' });
  await f.receive('unnamed-tool-follow', '/follow');
  await f.bridge.idle();
  assert.ok(f.replies('unnamed-tool-follow', '工具 · 运行中').length > 0);
  assert.doesNotMatch(JSON.stringify(f.calls), /undefined/);
  f.say(1, 'final', '其他宿主输入不影响本轮结果标记');
  f.end(1);
  await f.bridge.idle();
  assert.equal(f.replies('unnamed-tool-follow', '其他宿主输入不影响本轮结果标记').length, 1);
});

test('[FOLLOW-01] text progress only catches up once and the result keeps its configured format', async t => {
  for (const cards of [false, true]) {
    const f = await setup(t, { cards, config: { progressStyle: 'none' } });
    f.start(1);
    f.say(1, 'commentary', '历史公开进度');
    f.say(1, 'analysis', '历史私密推理');
    await f.receive('follow', '/follow');
    await f.bridge.idle();
    assert.deepEqual(f.replies('follow').map(({ request }) => request.data.msg_type), ['text']);
    assert.equal(f.replies('follow', '历史公开进度').length, 1);
    assert.doesNotMatch(JSON.stringify(f.calls), /历史私密推理/);

    const callCount = f.calls.length;
    f.say(1, 'commentary', '跟进建立后的公开进度');
    await f.bridge.idle();
    assert.equal(f.calls.length, callCount);
    f.say(1, 'final', '最终正文');
    f.end(1);
    await f.bridge.idle();
    assert.deepEqual(f.replies('follow', '最终正文').map(({ request }) => request.data.msg_type), [cards ? 'interactive' : 'text']);
    assert.equal(f.calls.filter(({ kind }) => kind === 'card').length, 0);
    assert.deepEqual(f.prompts, []);
  }
});

test('[FOLLOW-07] rejects events without a sequence and events from a replacement session object', async t => {
  const f = await setup(t);
  f.start(1);
  await f.receive('follow', '/follow');
  await f.bridge.idle();
  const valid = f.say(1, 'final', '仍属原会话对象的结果');
  const invalid = text => ({ ...valid.data, message: { channel: 'final', content: [{ type: 'text', text }] } });
  f.bridge.onEvent(f.session, { type: valid.type, data: invalid('无序号的结果') });
  f.bridge.onEvent({ id: f.session.id }, { ...valid, seq: valid.seq + 10, data: invalid('替换对象的结果') });
  const end = { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } };
  f.bridge.onEvent(f.session, end);
  f.bridge.onEvent({ id: f.session.id }, { ...end, seq: valid.seq + 10 });
  await f.bridge.idle();
  assert.equal(f.replies('follow', '仍属原会话对象的结果').length, 0);
  assert.equal(f.replies('follow').length, 1);

  f.end(1);
  await f.bridge.idle();
  assert.equal(f.replies('follow', '仍属原会话对象的结果').length, 1);
  assert.doesNotMatch(JSON.stringify(f.calls), /无序号的结果|替换对象的结果/);
});

test('[FOLLOW-09] reads at most the last 200 sequence positions of the running turn', async t => {
  const f = await setup(t);
  f.start(1);
  const excluded = f.say(1, 'commentary', '历史边界以外的进度', { publish: false });
  const included = f.say(1, 'commentary', '历史边界以内的进度', { publish: false });
  for (let index = 0; index < 199; index++) f.emit('step/end', { turn: 1 }, { publish: false });
  const snapshot = t.mock.method(f.session, 'snapshotEvents');

  await f.receive('follow', '/follow');
  await f.bridge.idle();
  assert.deepEqual(snapshot.mock.calls.map(call => call.arguments), [[included.seq, f.session.seq]]);
  assert.equal(included.seq, excluded.seq + 1);
  assert.equal(f.replies('follow', '历史边界以内的进度').length, 1);
  assert.doesNotMatch(JSON.stringify(f.calls), /历史边界以外的进度/);
});

test('[FOLLOW-10] a failed progress card falls back to text and keeps the admission result format', async t => {
  const f = await setup(t, { cards: true, cardCreateCode: 724 });
  f.start(1);
  await f.receive('follow', '/follow');
  await f.bridge.idle();
  assert.equal(f.calls.filter(({ kind }) => kind === 'card').length, 1);
  assert.deepEqual(f.replies('follow', '正在跟进当前轮').map(({ request }) => request.data.msg_type), ['text']);
  f.config.enableFeishuCard = false;
  f.say(1, 'final', '建卡失败后的正式结果');
  f.end(1);
  await f.bridge.idle();
  assert.deepEqual(f.replies('follow', '建卡失败后的正式结果').map(({ request }) => request.data.msg_type), ['interactive']);
  assert.deepEqual(f.prompts, []);
});

test('[FOLLOW-11] switching one chat closes its old card while another chat keeps the follow', async t => {
  const f = await setup(t, { cards: true, secondChat: true });
  f.services.sessionController.create = async () => ({ sessionId: 'replacement' });
  f.start(1);
  await f.receive('old-follow', '/follow');
  await f.receive('kept-follow', '/follow', 'other-chat');
  await f.bridge.idle();
  const oldCard = progressCardId(f, 'old-follow');
  const keptCard = progressCardId(f, 'kept-follow');

  await f.receive('switch', '/new');
  await f.bridge.idle();
  const { chats } = JSON.parse(await f.readState());
  assert.equal(chats.chat.sessionId, 'replacement');
  assert.equal(chats['other-chat'].sessionId, 's');
  const oldUpdates = progressUpdates(f, oldCard).length;
  assert.match(JSON.stringify(progressUpdates(f, oldCard).at(-1)), /已结束跟进/);
  f.say(1, 'commentary', '换绑后仅原会话可见的进展');
  f.say(1, 'final', '换绑后原会话的最终结果');
  f.end(1);
  await f.bridge.idle();
  assert.equal(progressUpdates(f, oldCard).length, oldUpdates);
  assert.match(JSON.stringify(progressUpdates(f, keptCard).at(-1)), /换绑后仅原会话可见的进展/);
  assert.equal(f.replies('old-follow').length, 1);
  assert.equal(f.replies('kept-follow', '换绑后原会话的最终结果').length, 1);
  assert.deepEqual(f.prompts, []);
});

test('[FOLLOW-13] a mixed turn never delivers to the rejected follow or revoked task', async t => {
  const f = await setup(t);
  await f.receive('original', '来自飞书的请求');
  f.start(1);
  f.claim(1, { source: { kind: 'user', rpcId: f.prompts[0].requestId } });
  f.emit('agent/inbox/spliced', { target: 'next-step', inserted: [{ source: { kind: 'user', rpcId: 'external-input' } }] });
  await f.receive('follow', '/follow');
  assert.equal(f.replies('follow', '当前轮已混入其他入口的指令，请在 DSH 中查看。').length, 1);

  f.say(1, 'commentary', '混入外部指令后的进度');
  f.say(1, 'final', '混入外部指令后的结果');
  f.end(1);
  await f.bridge.idle();
  assert.doesNotMatch(JSON.stringify(f.calls), /混入外部指令后的进度|混入外部指令后的结果/);
  assert.equal(f.replies('follow').length, 1);
  assert.equal(f.bridge.diagnostics().retainedResults, 0);
  assert.equal(f.prompts.length, 1);
});

test('[FOLLOW-14] a non-user failure delivers once and marks the original follow card incomplete', async t => {
  const f = await setup(t, { cards: true });
  f.start(1);
  await f.receive('follow', '/follow');
  await f.bridge.idle();
  const cardId = progressCardId(f, 'follow');
  f.end(1, { kind: 'error' });
  await f.bridge.idle();
  assert.equal(f.replies('follow', '处理未完成：error').length, 1);
  const card = JSON.parse(progressUpdates(f, cardId).at(-1).request.data.card.data);
  assert.match(card.header.title.content, /处理失败/);
  assert.equal(card.header.template, 'red');
  assert.equal(JSON.parse(await f.readState()).outbox[0].summary.status, '处理未完成');
  assert.deepEqual(f.prompts, []);
});

test('[FOLLOW-15] revoking access drops queued progress and prevents settlement delivery', async t => {
  const f = await setup(t, { cards: true });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  f.start(1);
  await f.receive('follow', '/follow');
  await f.bridge.idle();
  const cardId = progressCardId(f, 'follow');
  f.say(1, 'commentary', '授权撤销前尚未发送的进展');
  const updateCount = progressUpdates(f, cardId).length;
  f.config.allowOpenIds = 'another-owner';
  t.mock.timers.tick(1500);
  f.say(1, 'commentary', '授权撤销后收到的进展');
  f.say(1, 'final', '授权撤销后不得外发的结果');
  f.end(1);
  await f.bridge.idle();
  assert.equal(progressUpdates(f, cardId).length, updateCount);
  assert.equal(f.replies('follow').length, 1);
  assert.equal(f.bridge.diagnostics().retainedResults, 0);
});

test('[FOLLOW-15] restoring access during the same turn requires a fresh follow', async t => {
  const f = await setup(t, { cards: true, secondChat: true, config: { allowOpenIds: 'owner,other-owner' } });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  f.start(1);
  await f.receive('old-follow', '/follow');
  await f.receive('other-follow', '/follow', 'other-chat', 'p2p', { openId: 'other-owner' });
  await f.bridge.idle();
  const oldCard = progressCardId(f, 'old-follow');
  const otherCard = progressCardId(f, 'other-follow');
  f.say(1, 'commentary', '撤权前排队的进展');
  const oldUpdates = progressUpdates(f, oldCard).length;

  f.config.allowOpenIds = 'other-owner';
  const revoked = f.bridge.reconfigure();
  f.config.allowOpenIds = 'owner,other-owner';
  await Promise.all([revoked, f.bridge.reconfigure()]);
  f.say(1, 'commentary', '恢复授权后尚未重新跟进的进展');
  t.mock.timers.tick(1500);
  await f.bridge.idle();
  assert.equal(progressUpdates(f, oldCard).length, oldUpdates);
  assert.match(JSON.stringify(progressUpdates(f, otherCard)), /恢复授权后尚未重新跟进的进展/);

  await f.receive('new-follow', '/follow');
  await f.bridge.idle();
  const newCard = progressCardId(f, 'new-follow');
  assert.notEqual(newCard, oldCard);
  f.say(1, 'commentary', '重新跟进后的进展');
  t.mock.timers.tick(1500);
  await f.bridge.idle();
  assert.match(JSON.stringify(progressUpdates(f, newCard)), /重新跟进后的进展/);
  f.say(1, 'final', '重新跟进后本轮的结果');
  f.end(1);
  await f.bridge.idle();
  assert.equal(progressUpdates(f, oldCard).length, oldUpdates);
  assert.equal(f.replies('old-follow').length, 1);
  assert.equal(f.replies('new-follow', '重新跟进后本轮的结果').length, 1);
  assert.equal(f.replies('other-follow', '重新跟进后本轮的结果').length, 1);
  assert.deepEqual(f.prompts, []);
});

test('[FOLLOW-15] an event or card timer that observes revocation invalidates the follow', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  for (const source of ['event', 'timer']) {
    const f = await setup(t, { cards: true });
    f.start(1);
    await f.receive('follow', '/follow');
    await f.bridge.idle();
    const cardId = progressCardId(f, 'follow');
    f.say(1, 'commentary', '授权撤销前尚未发送的进展');
    const updateCount = progressUpdates(f, cardId).length;
    f.config.allowOpenIds = 'another-owner';
    if (source === 'event') f.say(1, 'commentary', '撤权时宿主发布的进展');
    else t.mock.timers.tick(1500);
    f.config.allowOpenIds = 'owner';
    f.say(1, 'commentary', '恢复授权后旧卡不可见的进展');
    t.mock.timers.tick(1500);
    f.say(1, 'final', '恢复授权后旧命令不可见的结果');
    f.end(1);
    await f.bridge.idle();
    assert.equal(progressUpdates(f, cardId).length, updateCount, source);
    assert.equal(f.replies('follow').length, 1, source);
    assert.equal(f.bridge.diagnostics().retainedResults, 0, source);
  }
});

test('[FOLLOW-15] revoking access removes a follow result queued for delivery', async t => {
  const f = await setup(t, { cards: true });
  f.start(1);
  await f.receive('follow', '/follow');
  await f.bridge.idle();
  const cardId = progressCardId(f, 'follow');
  const updateCount = progressUpdates(f, cardId).length;
  f.say(1, 'final', '已结算但未开始发送的跟进结果');
  f.end(1);
  assert.equal(f.bridge.diagnostics().retainedResults, 1);

  f.config.allowOpenIds = 'another-owner';
  const revoked = f.bridge.reconfigure();
  f.config.allowOpenIds = 'owner';
  await Promise.all([revoked, f.bridge.reconfigure()]);
  await f.bridge.idle();
  assert.equal(progressUpdates(f, cardId).length, updateCount);
  assert.equal(f.replies('follow').length, 1);
  assert.deepEqual(JSON.parse(await f.readState()).outbox, []);
  await f.receive('resend', '/resend follow');
  assert.equal(f.replies('resend', '没有可重发的结果。').length, 1);
});

function attachSteering(t, f) {
  const pending = new Map();
  const send = t.mock.fn(input => pending.set(input.id, input));
  const remove = t.mock.fn(id => pending.delete(id));
  Object.assign(f.agent, { send, inbox: { remove } });
  return { pending, send, remove };
}

test('[SUPPLEMENT-01] queued work replies to its own message after a supplemented turn finishes', async t => {
  const f = await setup(t);
  const { pending, send } = attachSteering(t, f);
  await f.receive('source-a', '第一条任务');
  f.start(1);
  f.claim(1, { source: { kind: 'user', rpcId: f.prompts[0].requestId } });
  await f.receive('source-b', '下一轮任务');
  await f.receive('ps', '/ps 第一轮补充');
  assert.equal(f.prompts.length, 1);
  assert.equal(send.mock.callCount(), 1);
  const [supplement] = send.mock.calls[0].arguments;
  assert.equal(pending.delete(supplement.id), true);
  f.claim(1, supplement);
  f.emit('user/message', supplement);
  f.say(1, 'final', '只回复第一条任务的内容');
  f.end(1);
  await f.bridge.idle();
  assert.equal(f.prompts.length, 2);
  assert.deepEqual(f.prompts[1].content, [{ type: 'text', text: '下一轮任务' }]);
  f.start(2);
  f.claim(2, { source: { kind: 'user', rpcId: f.prompts[1].requestId } });
  f.say(2, 'final', '只回复第二条任务的内容');
  f.end(2);
  await f.bridge.idle();
  assert.deepEqual(f.replies('source-a').map(({ request }) => JSON.parse(request.data.content).text), ['只回复第一条任务的内容']);
  assert.deepEqual(f.replies('source-b').map(({ request }) => JSON.parse(request.data.content).text), ['只回复第二条任务的内容']);
  assert.deepEqual(f.replies('ps').map(({ request }) => JSON.parse(request.data.content).text), ['已提交补充指令，等待当前轮处理。']);
  assert.equal(f.prompts.length, 2);
  assert.equal(send.mock.callCount(), 1);
});

test('[SUPPLEMENT-06] an inbox removal method alone cannot submit a supplement', async t => {
  const f = await setup(t);
  const remove = t.mock.fn();
  f.agent.inbox = { remove };
  f.start(1);
  await f.receive('unsupported', '/ps 仅支持移除的宿主');
  assert.equal(f.replies('unsupported', '当前 DSH 不支持补充指令。').length, 1);
  f.end(1);
  await f.bridge.idle();
  assert.equal(remove.mock.callCount(), 0);
  assert.deepEqual(f.prompts, []);
});

test('[SUPPLEMENT-07] only an authorized mentioned group user reaches the live turn', async t => {
  const f = await setup(t, { config: { groupReplyAll: false } });
  const { send } = attachSteering(t, f);
  f.start(1);
  const mentions = [{ key: '@_user_1' }];
  await f.receive('unauthorized', '/ps 未授权', 'chat', 'group', { openId: 'outsider', mentions });
  await f.receive('bot', '/ps 来自应用', 'chat', 'group', { senderType: 'app', mentions });
  await f.receive('unmentioned', '/ps 没有提及', 'chat', 'group');
  assert.equal(f.replies('unauthorized', '用户未授权').length, 1);
  assert.equal(f.replies('bot').length, 0);
  assert.equal(f.replies('unmentioned').length, 0);
  assert.equal(send.mock.callCount(), 0);

  await f.receive('mentioned', '@_user_1 /ps 合法群补充', 'chat', 'group', { mentions });
  assert.equal(f.replies('mentioned', '已提交补充指令').length, 1);
  assert.equal(send.mock.callCount(), 1);
  const [message, target, wakeup] = send.mock.calls[0].arguments;
  assert.deepEqual(message.content, [{ type: 'text', text: '合法群补充' }]);
  assert.equal(target, 'next-step');
  assert.equal(wakeup, false);
  assert.deepEqual(f.prompts, []);
});

test('[SUPPLEMENT-09] a turn ending before receipt finishes cannot receive the stale supplement', async t => {
  for (const successor of [false, true]) {
    const f = await setup(t);
    const { send } = attachSteering(t, f);
    f.start(1);
    const receiving = f.receive('ps', '/ps 只补给收到时的轮次');
    f.end(1);
    if (successor) f.start(2);
    await receiving;
    await f.bridge.idle();
    assert.equal(f.replies('ps', '收到 /ps 时的轮次已结束或变化，请重新发送 /ps。').length, 1);
    assert.equal(send.mock.callCount(), 0);
    assert.deepEqual(f.prompts, []);
  }
});

test('[SUPPLEMENT-10] only matching completion or bridge shutdown removes pending supplements', async t => {
  const f = await setup(t);
  const { pending, send, remove } = attachSteering(t, f);
  f.start(1);
  await f.receive('first-ps', '/ps 未认领的补充');
  const [first] = send.mock.calls[0].arguments;
  await f.receive('stop', '/stop');
  assert.equal(f.replies('stop', '已请求停止当前轮').length, 1);
  assert.deepEqual(f.cancellations, [{ sessionId: 's' }]);
  f.bridge.onEvent({ id: f.session.id }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  f.emit('turn/end', { turn: 99, reason: { kind: 'completed' } });
  await f.bridge.idle();
  assert.equal(remove.mock.callCount(), 0);
  assert.equal(pending.get(first.id), first);

  f.end(1);
  assert.equal(remove.mock.callCount(), 0, 'host inbox removal is deferred until event publication returns');
  await f.bridge.idle();
  f.start(2);
  assert.deepEqual(remove.mock.calls.map(call => call.arguments), [[first.id]]);
  assert.equal(pending.size, 0, 'the next turn has no pending supplement from its predecessor');

  await f.receive('second-ps', '/ps 关闭桥接时未认领的补充');
  const [second] = send.mock.calls[1].arguments;
  assert.equal(pending.get(second.id), second);
  await f.bridge.stop();
  assert.deepEqual(remove.mock.calls.map(call => call.arguments), [[first.id], [second.id]]);
  assert.equal(pending.size, 0);
  assert.deepEqual(f.prompts, []);
});

test('[SUPPLEMENT-11] a mixed-case post submits normalized text and honors sender context', async t => {
  const f = await setup(t);
  const { send } = attachSteering(t, f);
  f.start(1);
  for (const enabled of [false, true]) {
    f.config.injectSender = enabled;
    const messageId = enabled ? 'post-with-context' : 'post-without-context';
    await f.bridge.receive(normalizeEvent({ event: {
      message: {
        message_id: messageId, chat_id: 'chat', chat_type: 'p2p', message_type: 'post',
        content: JSON.stringify({ content: [
          [{ tag: 'text', text: ' @_user_1  /pS 第一行' }, { tag: 'at', user_id: 'ou_example' }],
          [{ tag: 'text', text: '第二行 ' }, { tag: 'img', image_key: 'supplement-image' }],
        ] }),
        mentions: [{ key: '@_user_1' }],
      },
      sender: { sender_type: 'user', sender_id: { open_id: 'owner', user_id: 'owner' } },
    } }));
    assert.equal(f.replies(messageId, '已提交补充指令').length, 1);
  }
  assert.deepEqual(send.mock.calls.map(({ arguments: [input] }) => input.content), [
    [{ type: 'text', text: '第一行\n第二行' }],
    [{ type: 'text', text: '[feishu-bridge platform=feishu sender_id="owner" chat_id="chat" message_id="post-with-context"]\n\n第一行\n第二行' }],
  ]);
  assert.equal(f.calls.filter(({ kind }) => kind === 'download').length, 0);
  assert.deepEqual(f.prompts, []);
});

test('[SUPPLEMENT-12] a failed receipt leaves the supplement claimable and the original task deliverable', async t => {
  const f = await setup(t);
  const { pending, send, remove } = attachSteering(t, f);
  await f.receive('source', '原始任务');
  f.start(1);
  f.claim(1, { source: { kind: 'user', rpcId: f.prompts[0].requestId } });
  f.hooks.reply = request => request.path.message_id === 'ps' ? { code: 721 } : undefined;
  await f.receive('ps', '/ps 回执失败也应处理');
  assert.equal(send.mock.callCount(), 1);
  const [input] = send.mock.calls[0].arguments;
  assert.equal(pending.get(input.id), input);
  const activity = (await f.readActivity()).trim().split('\n').map(JSON.parse);
  assert.ok(activity.some(entry => entry.kind === 'reply-failed' && entry.messageId === 'ps' && entry.stage === 'reply' && entry.errorCode === 721));

  f.emit('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [input] });
  assert.equal(pending.delete(input.id), true);
  f.claim(1, input);
  f.emit('user/message', input);
  f.say(1, 'final', '带补充输入的正式结果');
  f.end(1);
  await f.bridge.idle();
  assert.equal(f.replies('source', '带补充输入的正式结果').length, 1);
  assert.equal(f.replies('ps').length, 1);
  assert.equal(f.replies('ps', '带补充输入的正式结果').length, 0);
  assert.deepEqual(remove.mock.calls.map(call => call.arguments), [[input.id]]);
  assert.equal(pending.size, 0);
  assert.equal(f.prompts.length, 1);
});

test('[DELIVERY-17] /follow delivers twelve numbered tables to the original message and closes the progress card', async t => {
  const f = await setup(t, { cards: true });
  f.start(1);
  await f.receive('follow-tables', '/follow');
  await f.bridge.idle();
  const cardId = progressCardId(f, 'follow-tables');
  const delivered = [];
  f.hooks.reply = request => {
    if (!request.data.content.includes('表项')) return;
    assert.equal(request.path.message_id, 'follow-tables');
    const content = JSON.parse(request.data.content).body.elements[0].content;
    const ids = content.match(/表项\d+/g);
    assert.ok(ids.length <= 4);
    delivered.push(...ids);
  };
  const ids = Array.from({ length: 12 }, (_, i) => `表项${i + 1}`);
  f.say(1, 'final', ids.map(id => `| 编号 | 值 |\n|---|---|\n| ${id} | A |`).join('\n\n'));
  f.end(1);
  await f.bridge.idle();
  assert.deepEqual(delivered, ids);
  assert.equal(f.replies('follow-tables', '重发结果').length, 0);
  assert.match(JSON.stringify(progressUpdates(f, cardId).at(-1)), /本轮跟进结束/);
  assert.deepEqual(f.prompts, []);
});
