/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict';
import fs, { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import os, { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createBridge, reasoningOf, safeSummary, textOf } from '../../dist/bridge.js';
import { normalizeAction } from '../../dist/feishu.js';

const ok = (data = {}) => ({ code: 0, data });
const message = (messageId, text = 'hello', overrides = {}) => ({
  messageId, chatId: 'chat', openId: 'owner', senderType: 'user', messageType: 'text',
  content: { text }, ...overrides,
});
const stateWithBinding = { chats: { chat: { workspaceId: 'w', sessionId: 's' } } };

async function setup(t, {
  state = stateWithBinding, config: configOverrides, services: serviceOverrides,
  useContext = false, start = true, makeExtras = extras => extras,
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-bridge-'));
  const statePath = join(dir, 'state.json');
  const bridges = [];
  const gates = [];
  t.after(async () => {
    for (const gate of gates) gate.release();
    for (const bridge of bridges.reverse()) {
      await bridge.stop();
      await bridge.idle().catch(() => {});
    }
    await rm(dir, { recursive: true, force: true });
  });
  if (state !== null) await writeFile(statePath, JSON.stringify(state));
  const prompts = [];
  const creations = [];
  const log = [];
  const calls = [];
  const hooks = {};
  const transport = (kind, response) => async request => {
    calls.push({ kind, request });
    if (hooks[kind]) return hooks[kind](request);
    return ok(response?.());
  };
  const newConnection = () => ({
    client: {
      im: {
        message: {
          create: transport('createMessage', () => ({ message_id: `created-${calls.length}` })),
          reply: transport('reply', () => ({ message_id: `reply-${calls.length}` })),
          patch: transport('patch'),
        },
        messageReaction: {
          create: transport('reaction', () => ({ reaction_id: `reaction-${calls.length}` })),
          delete: transport('deleteReaction'),
        },
        file: { create: transport('file', () => ({ file_key: 'uploaded-file' })) },
        image: { create: transport('image', () => ({ image_key: 'uploaded-image' })) },
        messageResource: { get: transport('download') },
      },
      cardkit: { v1: { card: {
        create: transport('card', () => ({ card_id: `entity-${calls.length}` })),
        settings: transport('settings'), update: transport('cardUpdate'), batchUpdate: transport('batch'),
      }, cardElement: { content: transport('element') } } },
    },
    stop: transport('stop'),
  });
  const workspaces = [
    { id: 'w', title: 'Workspace', path: 'C:\\Repo\\Project\\', sessionIds: ['s'] },
    { id: 'empty', title: 'Empty', path: '/empty' },
  ];
  const sessions = [{ sessionId: 's', title: 'Session', cwd: 'c:/repo/Project' }];
  const agent = { status: 'idle', session: { id: 's' } };
  const services = {
    logger: {
      info: text => log.push({ level: 'info', text }),
      error: text => log.push({ level: 'error', text }),
    },
    workspaceRegistry: { list: () => workspaces },
    sessionController: {
      state: async request => hooks.sessionState?.(request) ?? { pendingInput: ['approval'] },
      list: async () => ({ items: sessions }),
      prompt: async (request, signal) => {
        prompts.push(request);
        await hooks.prompt?.(request, signal);
      },
      create: async (request) => {
        creations.push(request);
        return { sessionId: 'created-session' };
      },
    },
    agents: { get: id => id === 's' ? agent : undefined },
    ...serviceOverrides,
  };
  const config = { allowOpenIds: 'owner, other; permitted', enableFeishuCard: false, ...configOverrides };
  let bridge;
  const startBridge = (connection = newConnection()) => {
    const ctx = useContext ? { ...services, get: name => services[name] } : {};
    const extras = { statePath, connection, ...(useContext ? {} : { services }) };
    bridge = createBridge(ctx, config, makeExtras(extras));
    bridges.push(bridge);
    return bridge;
  };
  startBridge();
  if (start) await bridge.start();
  const emit = (type, data, id = 's') => bridge.onEvent({ id }, { type, data });
  const claim = (index, turn) => {
    const request = prompts[index];
    emit('turn/start', { turn }, request.sessionId);
    bridge.onClaimed({ session: { id: request.sessionId } }, { source: { rpcId: request.requestId } }, turn);
  };
  const answer = (turn, text = 'RESULT', { channel = 'final', parts = [], id = 's' } = {}) =>
    emit('assistant/message', { turn, message: { channel, content: [{ type: 'text', text }, ...parts] } }, id);
  const end = async (turn, kind = 'completed', id = 's') => {
    emit('turn/end', { turn, reason: { kind } }, id);
    await bridge.idle();
  };
  const readState = async () => JSON.parse(await readFile(statePath, 'utf8'));
  const replies = (id, type = 'text') => calls.filter(({ kind, request }) =>
    kind === 'reply' && request.path.message_id === id && request.data.msg_type === type);
  const texts = id => replies(id).map(({ request }) => JSON.parse(request.data.content).text);
  const emojis = id => calls.filter(({ kind, request }) => kind === 'reaction' && request.path.message_id === id)
    .map(({ request }) => request.data.reaction_type.emoji_type);
  return {
    get bridge() { return bridge; }, startBridge, newConnection,
    dir, statePath, readState, config, services, workspaces, sessions, agent,
    calls, log, hooks, prompts, creations, emit, claim, answer, end, replies, texts, emojis,
    gate() {
      const gate = manualGate();
      gates.push(gate);
      return gate;
    },
  };
}

function manualGate() {
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  return {
    entered: entered.promise,
    release: released.resolve,
    wait: async value => {
      entered.resolve(value);
      await released.promise;
    },
  };
}

test('renames the bound DSH session and stores the canonical title across chat bindings', async t => {
  const f = await setup(t, { state: { chats: {
    chat: { sessionId: 's', sessionTitle: '原名称', sessions: [{ id: 's', title: '原名称' }] },
    another: { sessionId: 's', sessionTitle: '原名称' },
    question: { sessionId: 'other', sessionTitle: '待答会话', questionPrevious: { sessionId: 's', sessionTitle: '原名称' } },
  } } });
  f.services.sessionController.rename = async request => {
    assert.deepEqual(request, { sessionId: 's', title: '新会话 名称' });
    assert.equal(f.agent.status, 'running');
    f.sessions[0].title = 'DSH 保存的名称';
    return { title: f.sessions[0].title, seq: 42 };
  };
  f.agent.status = 'running';
  await f.bridge.receive(message('rename', '/rename   新会话 名称  '));
  assert.deepEqual(f.texts('rename'), ['已将会话改名为「DSH 保存的名称」。']);
  assert.deepEqual(f.prompts, []);
  const { chats } = await f.readState();
  assert.equal(chats.chat.sessionId, 's');
  assert.equal(chats.chat.sessionTitle, 'DSH 保存的名称');
  assert.equal(chats.chat.sessions[0].title, 'DSH 保存的名称');
  assert.equal(chats.another.sessionTitle, 'DSH 保存的名称');
  assert.equal(chats.question.sessionTitle, '待答会话');
  assert.equal(chats.question.questionPrevious.sessionTitle, 'DSH 保存的名称');
  await f.bridge.receive(message('rename-status', '/status'));
  await f.bridge.receive(message('rename-sessions', '/sessions'));
  assert.match(f.texts('rename-status')[0], /会话：DSH 保存的名称/);
  assert.match(f.texts('rename-sessions')[0], /1\. DSH 保存的名称/);
});

test('rejects invalid or unauthorized renames and keeps the title on Host failure', async t => {
  const f = await setup(t, { state: { chats: { chat: { sessionId: 's', sessionTitle: '原名称' } } } });
  await f.bridge.receive(message('rename-no-argument', '/rename   '));
  await f.bridge.receive(message('rename-no-binding', '/rename 名称', { chatId: 'unbound' }));
  await f.bridge.receive(message('rename-unsupported', '/rename 名称'));
  assert.deepEqual(f.texts('rename-no-argument'), ['请发送 /rename <新名称>。']);
  assert.deepEqual(f.texts('rename-no-binding'), ['当前聊天还没有绑定会话。']);
  assert.deepEqual(f.texts('rename-unsupported'), ['当前 DSH 版本不支持会话改名。']);

  const attempted = [];
  f.services.sessionController.rename = async ({ title }) => {
    attempted.push(title);
    if (title === '\u200B') throw Object.assign(new Error('Invalid title'), { code: 'session/title-invalid' });
    throw new Error('会话暂不可用。');
  };
  await f.bridge.receive(message('rename-unauthorized', '/rename 拒绝', { openId: 'outsider' }));
  await f.bridge.receive(message('rename-invalid', '/rename \u200B'));
  await f.bridge.receive(message('rename-failed', '/rename 失败'));
  assert.deepEqual(attempted, ['\u200B', '失败']);
  assert.deepEqual(f.texts('rename-invalid'), ['处理失败：会话名称必须包含可见字符。']);
  assert.deepEqual(f.texts('rename-failed'), ['处理失败：会话暂不可用。']);
  assert.equal((await f.readState()).chats.chat.sessionTitle, '原名称');
});

test('freezes a reply signature at turn completion and uses it after reload and template edits', async t => {
  const projection = { title: '原会话《{MODEL}》' };
  const f = await setup(t, {
    config: { replyFooterTemplate: '{SESSION} · {SESSIONID} · {WORKSPACENAME} · {TIME} · {DURATION} · {INPUTTOKENS}' },
    services: {
      sessionProjections: { snapshot(session, keys) {
        assert.equal(session.id, 's');
        assert.deepEqual(keys, ['title']);
        return { values: projection };
      } },
    },
  });
  await f.bridge.receive(message('signature-origin'));
  const { requestId } = f.prompts[0];
  const session = { id: 's' };
  const at = new Date(2026, 11, 12, 18, 7).getTime();
  f.bridge.onEvent(session, { type: 'turn/start', time: at - 83000, data: { turn: 1 } });
  f.bridge.onClaimed({ session }, { source: { rpcId: requestId } }, 1);
  f.emit('assistant/message', {
    turn: 1, usage: { inputTokens: 1000, cacheReadTokens: 20 },
    message: { channel: 'final', source: { model: 'used-model', provider: 'used-provider' }, content: [{ type: 'text', text: 'answer' }] },
  });
  f.bridge.onEvent(session, { type: 'turn/end', time: at, data: { turn: 1, reason: { kind: 'completed' } } });
  await f.bridge.idle();
  const frozen = '原会话《{MODEL}》 · s · Workspace · 12121807 · 1分23秒 · 1,020';
  assert.equal((await f.readState()).outbox[0].footerText, frozen);
  assert.deepEqual(f.texts('signature-origin'), [`answer\n\n────────\n${frozen}`]);

  await f.bridge.stop();
  f.config.replyFooterTemplate = '';
  projection.title = '改名后';
  await f.startBridge().start();
  await f.bridge.receive(message('replay-signature', '/resend'));
  await f.bridge.idle();
  assert.equal(f.texts('signature-origin').at(-1), `answer\n\n────────\n${frozen}`);

  f.hooks.reply = request => request.path.message_id === 'signature-origin' ? { code: 42 } : ok();
  await f.bridge.receive(message('replay-fails', '/resend'));
  await f.bridge.idle();
  const failedReplay = (await f.readState()).outbox[0];
  assert.equal(failedReplay.resultSent, false);
  delete f.hooks.reply;
  await f.bridge.receive(message('retry-signature', `/resend ${failedReplay.requestId}`));
  await f.bridge.idle();
  assert.equal((await f.readState()).outbox[0].delivered, true);
  assert.equal(f.texts('signature-origin').at(-1), `answer\n\n────────\n${frozen}`);

  await f.bridge.receive(message('signature-disabled'));
  f.claim(1, 2);
  f.answer(2, 'without signature');
  await f.end(2);
  assert.deepEqual(f.texts('signature-disabled'), ['without signature']);
  assert.equal((await f.readState()).outbox.at(-1).footerText, '');
});

test('falls back from invalid profile templates and missing live title projections', async t => {
  const f = await setup(t, {
    config: { replyFooterTemplate: '${MODEL}' },
    services: { sessionProjections: { snapshot() { throw Error('Projection unavailable'); } } },
  });
  await f.bridge.receive(message('invalid-signature'));
  f.claim(0, 1);
  f.answer(1, 'answer');
  f.bridge.onEvent({ id: 's', header: { title: '会话备选标题' } }, {
    type: 'turn/end', time: new Date(2026, 11, 12, 18, 7).getTime(), data: { turn: 1, reason: { kind: 'completed' } },
  });
  await f.bridge.idle();
  assert.match((await f.readState()).outbox[0].footerText, /^X · X  · X · 《会话备选标题》  · s · X · 12121807 · X  · /);
});

test('uses the observed working directory and last registry snapshot for a workspace name', async t => {
  const f = await setup(t, {
    config: { replyFooterTemplate: '{WORKSPACENAME} · {WORKSPACE}' },
    services: { workingDirectory: { get: () => 'c:/repo/Project' } },
  });
  f.workspaces[0].sessionIds = [];
  f.workspaces[0].path = 'C:/Repo/Project/';
  await f.bridge.receive(message('signature-workspace'));
  f.claim(0, 1);
  f.answer(1, 'answer');
  f.services.workspaceRegistry.list = () => { throw Error('Registry temporarily unavailable'); };
  await f.end(1);
  assert.deepEqual(f.texts('signature-workspace'), ['answer\n\n────────\nWorkspace · c:/repo/Project']);
});

function questionAction(record, action = 'question-answer', value = {}) {
  return {
    chatId: record.chatId, openId: record.openId, messageId: record.messageId,
    value: { token: record.token, action }, formValue: { q0_choice: '0' }, ...value,
  };
}

const ask = (agent, callId) => ({ agent, wait: { callId }, questions: [
  { id: 'q', question: '确认执行？', options: [{ label: '确认' }] },
] });
const questionAnswer = { answers: [{ id: 'q', selected: ['确认'] }] };

const approverOpenId = 'ou_owner';
const approvalAsk = { id: 'approval-1', toolName: 'edit', callId: 'call-1', reason: 'secret command and private path' };
const approvalNotices = f => f.calls.filter(({ kind, request }) => kind === 'createMessage' && request.data.msg_type === 'text');

async function startApprovalTurn(f) {
  await f.bridge.receive(message('origin', '修改文件', { openId: approverOpenId, chatType: 'group' }));
  f.claim(0, 1);
  f.emit('tool/call', { turn: 1, step: 1, callId: 'call-1', name: 'edit', arguments: { file_path: '/private/secret' } });
}

test('live approval card privately binds the original message and closes the native wait when Feishu wins', async t => {
  const f = await setup(t, { config: { allowOpenIds: `${approverOpenId},ou_other`, enableFeishuCard: true } });
  await startApprovalTurn(f);
  f.emit('tool/call', { turn: 1, step: 1, callId: 'call-1', name: 'edit', arguments: {
    command: 'printf first; printf second', description: '显示第一项', workdir: '/workspace',
  } });
  f.emit('approval/asked', approvalAsk);
  const request = { ...approvalAsk, agent: { id: 's' }, reason: '写入工作区外的文件 token=approval-secret' };
  const downstream = Promise.withResolvers();
  let downstreamSignal;
  const result = f.bridge.onApproval(request, () => {
    downstreamSignal = request.signal;
    downstreamSignal.addEventListener('abort', () => downstream.resolve('cancelled'), { once: true });
    return downstream.promise;
  });
  await f.bridge.idle();
  assert.equal(approvalNotices(f).length, 0);
  const [created] = f.calls.filter(({ kind, request }) => kind === 'createMessage' && request.data.msg_type === 'interactive');
  assert.equal(created.request.params.receive_id_type, 'open_id');
  assert.equal(created.request.data.receive_id, approverOpenId);
  assert.doesNotMatch(created.request.data.content, /approval-secret/);
  assert.match(created.request.data.content, /printf first; printf second/);
  assert.match(created.request.data.content, /执行目录：\/workspace/);
  assert.doesNotMatch(created.request.data.content, /显示第一项/);
  const card = JSON.parse(created.request.data.content);
  const [allow, reject] = cardButtons(card).filter(action => action.action === 'approval-decide');
  assert.equal(allow.decision, 'allow');
  assert.equal(reject.decision, 'reject');
  const event = { openId: approverOpenId, chatId: 'private', chatType: 'p2p', messageId: `created-${f.calls.indexOf(created) + 1}`, value: allow };
  for (const forged of [{ openId: 'ou_other' }, { chatType: 'group' }, { messageId: 'different' }, { value: { ...allow, decision: 'always' } }]) {
    assert.equal((await f.bridge.onAction({ ...event, ...forged })).toast.type, 'error');
  }
  assert.equal((await f.bridge.onAction(event)).toast.type, 'success');
  assert.equal(await result, 'allowed-once');
  assert.equal(downstreamSignal.aborted, true);
  assert.equal((await f.bridge.onAction({ ...event, value: reject })).toast.type, 'error');
  await f.bridge.idle();
  const [updated] = f.calls.filter(({ kind, request }) => kind === 'patch' && request.path.message_id === event.messageId);
  assert.match(updated.request.data.content, /已允许本次 · 飞书/);
  assert.equal(cardButtons(JSON.parse(updated.request.data.content)).length, 0);
});

test('live approval does not send an interactive card on unowned turns or with cards disabled', async t => {
  const f = await setup(t, { config: { allowOpenIds: approverOpenId } });
  const request = { ...approvalAsk, agent: { id: 's' } };
  f.config.enableFeishuCard = true;
  assert.equal(await f.bridge.onApproval(request, async () => 'rejected'), 'rejected');
  f.config.enableFeishuCard = false;
  await startApprovalTurn(f);
  f.emit('approval/asked', approvalAsk);
  assert.equal(await f.bridge.onApproval(request, async () => 'allowed-once'), 'allowed-once');
  await f.bridge.idle();
  assert.equal(approvalNotices(f).length, 1);
  assert.equal(f.calls.filter(({ kind, request }) => kind === 'createMessage' && request.data.msg_type === 'interactive').length, 0);
});

test('native approval outcomes close the Feishu card and preserve the localized request description', async t => {
  const f = await setup(t, { start: false, config: { allowOpenIds: approverOpenId, enableFeishuCard: true } });
  f.sessions.length = 0;
  await f.bridge.start();
  await startApprovalTurn(f);
  const examples = [
    [{ en: 'English', zh: '中文', 'zh-CN': '简体中文' }, '简体中文', 'rejected', /已拒绝 · DSH/],
    [{ en: 'English', zh: '中文' }, '中文', 'allowed-once', /已允许本次 · DSH/],
    [{ en: 'English' }, 'English', 'cancelled', /请求已失效/],
  ];
  f.hooks.createMessage = () => ok({ message_id: `private-card-${f.calls.length}`, chat_id: 'private' });
  for (const [displayReason, text, outcome, status] of examples) {
    const native = Promise.withResolvers();
    const result = f.bridge.onApproval({ agent: { id: 's' }, toolName: 'edit', displayReason }, () => native.promise);
    await f.bridge.idle();
    const created = f.calls.findLast(({ kind }) => kind === 'createMessage');
    assert.ok(created.request.data.content.includes(`原因：${text}`));
    assert.ok(created.request.data.content.includes('会话：s'));
    const event = { openId: approverOpenId, chatId: 'private', chatType: 'p2p', messageId: `private-card-${f.calls.indexOf(created) + 1}`, value: cardButtons(JSON.parse(created.request.data.content))[0] };
    assert.equal((await f.bridge.onAction({ ...event, chatId: 'other' })).toast.type, 'error');
    native.resolve(outcome);
    assert.equal(await result, outcome);
    assert.equal((await f.bridge.onAction(event)).toast.type, 'error');
    await f.bridge.idle();
    const updated = f.calls.findLast(({ kind, request }) => kind === 'patch' && request.path.message_id === event.messageId);
    assert.match(updated.request.data.content, status);
    assert.equal(cardButtons(JSON.parse(updated.request.data.content)).length, 0);
  }
});

test('bridge reports missing approval receipts and failed patches without changing native decisions', async t => {
  const f = await setup(t, { config: { allowOpenIds: approverOpenId, enableFeishuCard: true } });
  await startApprovalTurn(f);
  const request = { agent: { id: 's' }, toolName: 'edit' };
  const native = Promise.withResolvers();
  f.hooks.createMessage = () => ok();
  const missing = f.bridge.onApproval(request, () => native.promise);
  await f.bridge.idle();
  native.resolve('allowed-once');
  assert.equal(await missing, 'allowed-once');
  assert.ok(f.log.some(({ text }) => text.includes('APPROVAL_CARD_DELIVERY_FAILED')));

  delete f.hooks.createMessage;
  f.hooks.patch = () => ({ code: 10, msg: 'private failure details' });
  const desktop = Promise.withResolvers();
  const presented = f.bridge.onApproval(request, () => desktop.promise);
  await f.bridge.idle();
  desktop.resolve('rejected');
  assert.equal(await presented, 'rejected');
  await f.bridge.idle();
  assert.ok(f.log.some(({ text }) => text.includes('APPROVAL_CARD_UPDATE_FAILED')));
  assert.doesNotMatch(JSON.stringify(f.log), /private failure details/);
});

test('a transient update failure retries the same original card after DSH decides', async t => {
  const f = await setup(t, { config: { allowOpenIds: approverOpenId, enableFeishuCard: true } });
  await startApprovalTurn(f);
  const native = Promise.withResolvers();
  const result = f.bridge.onApproval({ agent: { id: 's' }, toolName: 'edit' }, () => native.promise);
  await f.bridge.idle();
  let attempts = 0;
  f.hooks.patch = () => ++attempts === 1 ? { code: 230020 } : ok();
  native.resolve('rejected');
  assert.equal(await result, 'rejected');
  await f.bridge.idle();
  const updates = f.calls.filter(({ kind }) => kind === 'patch').map(({ request }) => request);
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[0], updates[1]);
  assert.match(updates[1].data.content, /已拒绝 · DSH/);
});

test('stopping the bridge expires the delivered approval card and leaves the native approval live', async t => {
  const f = await setup(t, { config: { allowOpenIds: approverOpenId, enableFeishuCard: true } });
  await startApprovalTurn(f);
  const native = Promise.withResolvers();
  const request = { agent: { id: 's' }, toolName: 'edit' };
  let delegatedSignal;
  const result = f.bridge.onApproval(request, () => {
    delegatedSignal = request.signal;
    return native.promise;
  });
  await f.bridge.idle();
  const created = f.calls.findLast(({ kind }) => kind === 'createMessage');
  const messageId = `created-${f.calls.indexOf(created) + 1}`;
  const [value] = cardButtons(JSON.parse(created.request.data.content));
  await f.bridge.stop();
  const patched = f.calls.find(({ kind, request }) => kind === 'patch' && request.path.message_id === messageId);
  assert.match(patched.request.data.content, /请求已失效/);
  assert.equal(cardButtons(JSON.parse(patched.request.data.content)).length, 0);
  assert.equal((await f.bridge.onAction({ messageId, openId: approverOpenId, chatId: 'private', value })).toast.type, 'error');
  assert.equal(delegatedSignal.aborted, false);
  native.resolve('allowed-once');
  assert.equal(await result, 'allowed-once');
});

test('Feishu plan review routes callback form feedback from the actual private card', async t => {
  const f = await setup(t, { config: { allowOpenIds: approverOpenId } });
  await f.bridge.receive(message('watch-plan', '/watch', { chatType: 'p2p', openId: approverOpenId }));
  const native = Promise.withResolvers();
  const review = f.bridge.onQuestion({ agent: f.agent, questions: [{
    id: 'review', question: 'Approve?', detail: '# 第一个计划',
    options: [{ label: 'Keep planning' }, { label: 'Approve' }], intent: { kind: 'plan-review', approve: 'Approve' },
  }] }, () => native.promise);
  await f.bridge.idle();
  const delivery = f.calls.findLast(({ kind }) => kind === 'createMessage');
  const card = JSON.parse(delivery.request.data.content);
  const buttons = cardButtons(card);
  assert.deepEqual(buttons.filter(button => button.action.startsWith('question-plan-')).map(button => button.action).sort(),
    ['question-plan-approve', 'question-plan-close', 'question-plan-continue']);
  const value = buttons.find(button => button.action === 'question-plan-continue');
  const event = normalizeAction({ operator: { open_id: approverOpenId }, context: {
    open_chat_id: 'chat', open_message_id: `created-${f.calls.indexOf(delivery) + 1}`, chat_type: 'p2p',
  }, action: { value, form_value: { plan_feedback: '补上回滚步骤' } } });
  assert.equal((await f.bridge.onAction(event)).toast.type, 'success');
  assert.deepEqual(await review, { answers: [{ id: 'review', selected: ['Keep planning'], custom: '补上回滚步骤' }] });
  native.resolve(undefined);
  await f.bridge.idle();
  assert.equal((await f.bridge.onAction(event)).toast.type, 'error');
});

test('approval notice privately alerts the live Feishu origin once without sending audit details', async t => {
  const f = await setup(t, { config: { allowOpenIds: `${approverOpenId},ou_other` } });
  await startApprovalTurn(f);
  assert.equal(f.emit('approval/asked', approvalAsk), undefined);
  f.emit('approval/asked', approvalAsk);
  await f.bridge.idle();
  const [notice] = approvalNotices(f);
  assert.equal(approvalNotices(f).length, 1);
  assert.deepEqual(notice.request.params, { receive_id_type: 'open_id' });
  assert.equal(notice.request.data.receive_id, approverOpenId);
  const { text } = JSON.parse(notice.request.data.content);
  assert.match(text, /DSH.*会话.*权限审批/);
  assert.doesNotMatch(text, /edit|secret|private|call-1|approval-1/);
  assert.equal(f.replies('origin').length, 0);
  f.emit('approval/decided', { id: approvalAsk.id, outcome: 'allowed-once' });
  f.emit('approval/asked', approvalAsk);
  f.answer(1);
  await f.end(1);
  assert.equal(approvalNotices(f).length, 1);
  assert.match(f.texts('origin')[0], /RESULT/);
});

test('approval notices skip unowned, historical, settled and revoked turns', async t => {
  const f = await setup(t, { config: { allowOpenIds: approverOpenId } });
  f.emit('approval/asked', approvalAsk);
  await startApprovalTurn(f);
  f.emit('approval/asked', {});
  const controller = f.services.sessionController;
  const sessionState = controller.state;
  delete controller.state;
  f.emit('approval/asked', { ...approvalAsk, id: 'unsupported-host' });
  controller.state = sessionState;
  const checked = Promise.withResolvers();
  f.hooks.sessionState = () => { checked.resolve(); return { pendingInput: ['question'] }; };
  f.emit('approval/asked', { ...approvalAsk, id: 'fast' });
  await checked.promise;
  f.emit('approval/decided', { id: 'fast', outcome: 'unavailable' });
  delete f.hooks.sessionState;
  f.emit('approval/decided', { id: 'unobserved', outcome: 'unavailable' });
  f.emit('approval/asked', { ...approvalAsk, id: 'unowned' }, 'other-session');
  await f.bridge.idle();
  f.emit('approval/asked', { ...approvalAsk, id: 'revoked' });
  f.config.allowOpenIds = 'ou_other';
  await f.bridge.idle();
  f.config.allowOpenIds = approverOpenId;
  await f.end(1);
  f.emit('approval/asked', approvalAsk);
  f.emit('turn/start', { turn: 2 });
  f.emit('approval/asked', { ...approvalAsk, id: 'web-turn' });
  await f.bridge.idle();
  assert.equal(approvalNotices(f).length, 0);
});

test('approval notices follow the claimed continuation of the originating Feishu goal only', async t => {
  const f = await setup(t, { config: { allowOpenIds: approverOpenId } });
  await startApprovalTurn(f);
  goal(f, 'create', 'owned-goal');
  await f.end(1);
  const claimGoal = (turn, goalId) => {
    const input = { source: { kind: 'goal', goalId } };
    f.emit('agent/inbox/spliced', { inserted: [input] });
    f.emit('turn/start', { turn });
    f.bridge.onClaimed(f.agent, input, turn);
    f.emit('tool/call', { turn, step: 1, callId: 'call-1', name: 'edit' });
  };
  claimGoal(2, 'different-goal');
  f.emit('approval/asked', approvalAsk);
  await f.bridge.idle();
  assert.equal(approvalNotices(f).length, 0);
  await f.end(2);
  claimGoal(3, 'owned-goal');
  f.emit('approval/asked', { ...approvalAsk, id: 'owned-approval' });
  await f.bridge.idle();
  assert.deepEqual(approvalNotices(f).map(({ request }) => request.data.receive_id), [approverOpenId]);
});

test('stopping the bridge cancels an in-flight approval notice', async t => {
  const f = await setup(t, { config: { allowOpenIds: approverOpenId } });
  await startApprovalTurn(f);
  const gate = f.gate();
  f.hooks.createMessage = request => gate.wait(request);
  f.emit('approval/asked', approvalAsk);
  await gate.entered;
  const stop = f.bridge.stop();
  const stopped = await Promise.race([stop.then(() => true), new Promise(resolve => setTimeout(resolve, 150, false))]);
  gate.release();
  await stop;
  assert.equal(stopped, true);
});

test('approval notices omit tool labels and unsafe session IDs', async t => {
  const sessionId = 'unsafe/session';
  const f = await setup(t, {
    state: { chats: { chat: { workspaceId: 'w', sessionId } } },
    config: { allowOpenIds: approverOpenId },
  });
  await startApprovalTurn(f);
  f.emit('approval/asked', { ...approvalAsk, toolName: 'secret/path' }, sessionId);
  f.emit('approval/asked', { id: 'second-approval' }, sessionId);
  await f.bridge.idle();
  const notices = approvalNotices(f);
  assert.equal(notices.length, 2);
  for (const { request } of notices) {
    const { text } = JSON.parse(request.data.content);
    assert.match(text, /^DSH 会话有待处理的权限审批/);
    assert.doesNotMatch(text, /secret|unsafe|session/);
  }
});

test('approval decisions and final replies proceed while a failed private delivery is in flight', async t => {
  const f = await setup(t, { config: { allowOpenIds: approverOpenId } });
  await startApprovalTurn(f);
  const gate = f.gate();
  f.hooks.createMessage = async request => {
    await gate.wait(request);
    throw new Error('transport detail must not appear in bridge logs');
  };
  assert.equal(f.emit('approval/asked', approvalAsk), undefined);
  await gate.entered;
  assert.equal(approvalNotices(f).length, 1);
  const result = Promise.withResolvers();
  f.hooks.reply = request => { result.resolve(request); return ok(); };
  assert.equal(f.emit('approval/decided', { id: approvalAsk.id, outcome: 'allowed-once' }), undefined);
  f.answer(1);
  f.emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
  assert.match((await result.promise).data.content, /RESULT/);
  gate.release();
  await f.bridge.idle();
  assert.equal(approvalNotices(f).length, 1);
  assert.ok(f.log.every(({ text }) => !text.includes('transport detail')));
});

test('approval notices retry transient failures with the same recipient and UUID', async t => {
  const f = await setup(t, { config: { allowOpenIds: approverOpenId } });
  await startApprovalTurn(f);
  f.hooks.createMessage = () => {
    if (approvalNotices(f).length === 1) throw Object.assign(new Error('private transport detail'), { status: 429 });
    return ok();
  };
  f.emit('approval/asked', approvalAsk);
  await f.bridge.idle();
  const [first, second] = approvalNotices(f).map(({ request }) => request.data);
  assert.ok(first.uuid);
  assert.deepEqual(second, first);
});

test('approval notices cancel the retry when the approval is decided', async t => {
  const f = await setup(t, { config: { allowOpenIds: approverOpenId } });
  await startApprovalTurn(f);
  const started = Promise.withResolvers();
  f.hooks.createMessage = () => {
    started.resolve();
    throw Object.assign(new Error('temporarily unavailable'), { status: 503 });
  };
  f.emit('approval/asked', approvalAsk);
  await started.promise;
  await new Promise(setImmediate);
  f.emit('approval/decided', { id: approvalAsk.id, outcome: 'allowed-once' });
  await f.bridge.idle();
  assert.equal(approvalNotices(f).length, 1);
});

test('approval notices stop on a permanent failure and log only a safe code', async t => {
  const f = await setup(t, { config: { allowOpenIds: approverOpenId } });
  await startApprovalTurn(f);
  f.hooks.createMessage = () => { throw new Error('private transport detail'); };
  f.emit('approval/asked', approvalAsk);
  await f.bridge.idle();
  assert.equal(approvalNotices(f).length, 1);
  assert.ok(f.log.some(({ text }) => text.includes('APPROVAL_NOTIFICATION_FAILED')));
  assert.ok(f.log.every(({ text }) => !text.includes('private transport detail')));
});

test('approval notices recheck pending state and authorization after observing a pending approval', async t => {
  const f = await setup(t, { config: { allowOpenIds: approverOpenId } });
  await startApprovalTurn(f);
  let probes = 0;
  f.hooks.sessionState = () => ({ pendingInput: ++probes === 1 ? ['approval'] : [] });
  f.emit('approval/asked', approvalAsk);
  await f.bridge.idle();
  assert.equal(probes, 2);
  assert.equal(approvalNotices(f).length, 0);

  probes = 0;
  f.hooks.sessionState = () => {
    if (++probes === 2) f.config.allowOpenIds = 'ou_other';
    return { pendingInput: ['approval'] };
  };
  f.emit('approval/asked', { ...approvalAsk, id: 'withdrawn-during-probe' });
  await f.bridge.idle();
  assert.equal(probes, 2);
  assert.equal(approvalNotices(f).length, 0);
});

function questionSessions(fixture) {
  const second = { session: { id: 't', cwd: '/other', header: { title: 'Second' } } };
  fixture.sessions.push({ sessionId: 't', title: 'Second', cwd: fixture.sessions[0].cwd });
  fixture.workspaces[0].sessionIds.push('t');
  fixture.services.agents.get = id => ({ s: fixture.agent, t: second })[id];
  return second;
}

test('watches private chats on interaction, isolates card actions and persists manual opt-out', async t => {
  const f = await setup(t, { config: { startupNotification: false } });
  const dm = (id, text) => message(id, text, { chatType: 'p2p', openId: 'ou_owner' });
  f.config.allowOpenIds += '；ou_owner';
  const second = questionSessions(f);
  await f.bridge.receive(dm('status', '/status'));
  await f.bridge.idle();
  assert.deepEqual((await f.readState()).questionState.subscriptions.map(item => item.sessionId), ['s']);
  const watched = f.bridge.onQuestion(ask(f.agent, 'first'), () => new Promise(() => {}));
  await new Promise(setImmediate);
  await f.bridge.idle();
  const [first] = (await f.readState()).questionState.records;
  const delivery = f.calls.find(call => call.kind === 'createMessage');
  assert.deepEqual(delivery.request.params, { receive_id_type: 'open_id' });
  assert.equal(delivery.request.data.receive_id, 'ou_owner');
  assert.equal((await f.bridge.onAction(questionAction(first, 'question-answer', { openId: 'other' }))).toast.type, 'error');
  await f.bridge.receive(dm('pending', '/pending'));
  assert.match(f.texts('pending')[0], /待回答：1/);
  assert.equal((await f.bridge.onAction(questionAction(first))).toast.type, 'success');
  assert.deepEqual(await watched, questionAnswer);
  assert.equal((await f.bridge.onAction(questionAction(first))).toast.type, 'error');
  await f.bridge.receive(dm('unwatch', '/unwatch'));
  await f.bridge.stop();
  await f.startBridge().start();
  await f.bridge.receive(dm('status-again', '/status'));
  assert.deepEqual((await f.readState()).questionState.subscriptions, []);
  assert.equal(await f.bridge.onQuestion(ask(f.agent, 'ignored'), async () => questionAnswer), questionAnswer);
  await f.bridge.receive(dm('sessions', '/sessions'));
  await f.bridge.receive(dm('watch-second', '/watch 2'));
  await f.bridge.receive(dm('watching', '/watching'));
  assert.match(f.texts('watching')[0], /Second/);
  const desktop = Promise.withResolvers();
  f.workspaces[0].sessionIds.pop();
  delete second.session.header;
  const waiting = f.bridge.onQuestion(ask(second, 'second'), () => desktop.promise);
  await new Promise(setImmediate);
  await f.bridge.idle();
  const record = (await f.readState()).questionState.records.find(item => item.callId === 'second');
  assert.equal((await f.bridge.onAction(questionAction(record, 'question-switch'))).toast.type, 'success');
  assert.equal((await f.bridge.onAction(questionAction(record, 'question-switch'))).toast.type, 'success');
  assert.equal((await f.readState()).chats.chat.sessionId, 't');
  await f.bridge.stop();
  desktop.resolve(questionAnswer);
  assert.deepEqual(await waiting, questionAnswer);
  await f.startBridge().start();
  await f.bridge.receive(dm('back', '/back'));
  assert.equal((await f.readState()).chats.chat.sessionId, 's');
  await f.bridge.receive(dm('back-again', '/back'));
  assert.match(f.texts('back-again')[0], /没有可返回/);
});

test('group question controls require live opt-in and send only to the subscribed group', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const group = (id, text) => message(id, text, { chatType: 'group' });
  questionSessions(f);
  await f.bridge.receive(group('disabled', '/watch'));
  assert.match(f.texts('disabled')[0], /当前聊天未启用/);
  await f.bridge.receive(group('nav-off', '/sessions'));
  assert.doesNotMatch(JSON.stringify(cardKitMenu(f, 'nav-off').card), /"取关"|"关注"/);
  assert.deepEqual((await f.readState()).questionState.subscriptions, []);
  f.config.groupQuestionNotifications = true;
  await f.bridge.reconfigure();
  await f.bridge.receive(group('nav-on', '/sessions'));
  const { buttons, event, entityId } = cardKitMenu(f, 'nav-on');
  const unwatch = buttons.find(item => item.action === 'unwatch' && item.id === 's');
  const click = value => f.bridge.onAction({ ...event, value });
  assert.equal((await click({ ...unwatch, id: 'missing' })).toast.type, 'error');
  assert.equal((await click(unwatch)).toast.type, 'info');
  await f.bridge.idle();
  const watch = cardButtons(cardKitUpdates(f, entityId).at(-1).card).find(item => item.action === 'watch' && item.id === 's');
  assert.ok(watch);
  assert.equal((await click(watch)).toast.type, 'info');
  await f.bridge.idle();
  const desktop = Promise.withResolvers();
  const waiting = f.bridge.onQuestion(ask(f.agent, 'group-call'), () => desktop.promise);
  await new Promise(setImmediate);
  await f.bridge.idle();
  const delivery = f.calls.find(call => call.kind === 'createMessage');
  assert.deepEqual(delivery.request.params, { receive_id_type: 'chat_id' });
  assert.equal(delivery.request.data.receive_id, 'chat');
  const [record] = (await f.readState()).questionState.records;
  f.config.groupQuestionNotifications = false;
  await f.bridge.reconfigure();
  assert.equal((await f.bridge.onAction(questionAction(record))).toast.type, 'error');
  assert.equal((await click(watch)).toast.type, 'error');
  const questionUpdates = () => f.calls.filter(call => call.kind === 'patch' && call.request.path.message_id === record.messageId);
  desktop.resolve(questionAnswer);
  assert.deepEqual(await waiting, questionAnswer);
  await f.bridge.idle();
  assert.equal(questionUpdates().length, 0);
  f.config.groupQuestionNotifications = true;
  await f.bridge.reconfigure();
  assert.match(questionUpdates()[0].request.data.content, /已回答/);
});

test('syncs continued DSH questions and closes their cards only after Host settlement', async t => {
  const f = await setup(t, { config: { allowOpenIds: 'ou_owner', startupNotification: false } });
  const dm = (id, text, chatId = 'chat') => message(id, text, { chatType: 'p2p', openId: 'ou_owner', chatId });
  await f.bridge.receive(dm('watch-missing', '/watch', 'unbound'));
  assert.match(f.texts('watch-missing')[0], /先选择会话/);
  f.services.sessionProjections = { snapshot() { throw new Error('temporary projection error'); } };
  await f.bridge.receive(dm('status', '/status'));
  assert.ok(f.log.some(entry => entry.text.endsWith('QUESTION_AUTO_WATCH_FAILED')));
  await f.bridge.receive(dm('watching', '/watching'));
  assert.match(f.texts('watching')[0], /\ns$/);
  const requests = [];
  const continued = { ...ask(f.agent, 'resumed'), callId: 'resumed', state: 'continued' };
  let snapshot;
  f.services.sessionProjections = { snapshot(session, keys) {
    assert.equal(session, f.agent.session);
    assert.deepEqual(keys, ['userQuestions']);
    if (snapshot instanceof Error) throw snapshot;
    return snapshot;
  } };
  f.services.userQuestions = { answer(...args) { requests.push(args); return true; } };
  f.bridge.onQuestionProjection({});
  f.bridge.onQuestionProjection(f.agent.session);
  snapshot = {};
  f.bridge.onQuestionProjection(f.agent.session);
  snapshot = new Error('projection unavailable');
  f.bridge.onQuestionProjection(f.agent.session);
  assert.ok(f.log.some(entry => entry.text.endsWith('QUESTION_PROJECTION_SYNC_FAILED')));
  snapshot = { values: { userQuestions: { active: [continued] } } };
  f.bridge.onQuestionProjection(f.agent.session);
  await f.bridge.idle();
  const saved = async () => (await f.readState()).questionState.records;
  const [first] = await saved();
  await f.bridge.stop();
  await f.startBridge().start();
  assert.equal((await f.bridge.onAction(questionAction(first))).toast.type, 'error');
  const current = (await saved()).find(item => item.token !== first.token);
  assert.ok(current.messageId);
  f.agent.session.header = { title: 'Restored session' };
  await f.bridge.receive(dm('unbind', '/unbind'));
  assert.equal((await f.bridge.onAction(questionAction(current, 'question-switch'))).toast.type, 'success');
  assert.equal((await f.readState()).chats.chat.sessionTitle, 'Restored session');
  await f.bridge.receive(dm('return-unbound', '/back'));
  assert.equal((await f.readState()).chats.chat.sessionId, undefined);
  assert.equal((await f.bridge.onAction(questionAction(current, 'question-answer'))).toast.type, 'success');
  assert.deepEqual(requests, [[f.agent, 'resumed', questionAnswer]]);
  await f.bridge.idle();
  assert.equal((await saved()).find(item => item.token === current.token).state, 'submitting');
  snapshot = { values: { userQuestions: { settled: [{ callId: 'resumed', ...questionAnswer }] } } };
  f.bridge.onQuestionProjection(f.agent.session);
  await f.bridge.idle();
  assert.equal((await saved()).find(item => item.token === current.token).state, 'answered');
  f.services.agents.get = () => undefined;
  assert.equal((await f.bridge.onAction(questionAction(current, 'question-switch'))).toast.type, 'error');
  assert.ok(f.log.some(entry => entry.text.endsWith('QUESTION_ACTION_FAILED')));
});

test('offline bridge delegates desktop questions and records failed delivery for retry', async t => {
  const f = await setup(t, {
    config: { allowOpenIds: 'ou_owner' },
    makeExtras: ({ connection, ...extras }) => extras,
  });
  assert.equal(await f.bridge.onQuestion(ask(f.agent, 'desktop'), async () => questionAnswer), questionAnswer);
  f.services.sessionProjections = { snapshot: () => ({ values: { userQuestions: { active: [
    { ...ask(f.agent, 'continued'), callId: 'continued', state: 'continued' },
  ] } } }) };
  await f.bridge.receive(message('watch', '/watch', { chatType: 'p2p', openId: 'ou_owner' }));
  await f.bridge.idle();
  assert.ok(f.log.some(entry => entry.text.endsWith('QUESTION_DELIVERY_FAILED')));
  const [record] = (await f.readState()).questionState.records;
  assert.equal(record.messageId, '');
});

test('stopping while refreshing recovered question cards does not publish an active connection', async t => {
  const f = await setup(t, {
    start: false,
    config: { appId: 'app', appSecret: 'configured', allowOpenIds: 'ou_owner', startupNotification: false },
    makeExtras: ({ connection, ...extras }) => ({ ...extras, connectFeishu: async () => connection }),
  });
  const subscription = { chatId: 'chat', openId: 'ou_owner', chatType: 'p2p', sessionId: 's' };
  const row = { ...subscription, callId: 'old', token: 'old-token', state: 'pending', messageId: 'old-card', questions: ask(f.agent, 'old').questions, createdAt: 1, updatedAt: 1 };
  await writeFile(f.statePath, JSON.stringify({ ...stateWithBinding, questionState: { subscriptions: [subscription], records: [row], autoWatchSuppressions: [] } }));
  const patch = f.gate();
  f.hooks.patch = async () => { await patch.wait(); return ok(); };
  const startup = f.bridge.start();
  await patch.entered;
  const stop = f.bridge.stop();
  patch.release();
  await Promise.all([startup, stop]);
  await assert.rejects(readFile(join(f.dir, 'connection.json')), { code: 'ENOENT' });
});

test('startup sends a private card after 30 seconds using the installed version', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await setup(t, {
    config: { appId: 'app', appSecret: 'configured', allowOpenIds: 'ou_owner' },
    makeExtras(extras) {
      return { ...extras, version: '0.1.4-pre.r001', connection: {
        ...extras.connection, getConnectionStatus: () => ({ state: 'reconnecting', online: false }),
      } };
    },
  });
  const receipt = Promise.withResolvers();
  f.hooks.createMessage = request => {
    receipt.resolve(request);
    return ok({ message_id: 'startup-msg' });
  };
  t.mock.timers.tick(29_999);
  assert.equal(f.calls.filter(call => call.kind === 'createMessage').length, 0);
  t.mock.timers.tick(1);
  const request = await receipt.promise;
  assert.equal(request.data.receive_id, 'ou_owner');
  assert.match(request.data.content, /0\.1\.4-pre\.r001/);
  await f.bridge.idle();
  const saved = JSON.parse(await readFile(join(f.dir, 'startup-notifications.json'), 'utf8'));
  assert.ok(saved.recipients.ou_owner.sentAt);
  assert.ok(f.log.some(entry => entry.text.includes('STARTUP_DESKTOP_')));
});

test('records startup delivery receipts and failures without storing the card or recipients in activity logs', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await setup(t, { config: {
    appId: 'app', appSecret: 'startup-private-secret', allowOpenIds: 'ou_first ou_second ou_third',
    startupFooterMarkdown: 'startup-private-footer',
  } });
  f.hooks.createMessage = ({ data }) => {
    if (data.receive_id === 'ou_first') return ok({ message_id: 'startup-receipt' });
    if (data.receive_id === 'ou_second') return { code: 10014, msg: 'startup-private-error' };
    return ok({});
  };
  t.mock.timers.tick(30_000);
  await Promise.resolve();
  await f.bridge.idle();
  const activity = await readFile(join(f.dir, 'activity.log'), 'utf8');
  const entries = activity.trim().split('\n').map(JSON.parse);
  assert.deepEqual(entries.map(({ kind, level, messageId, errorCode }) => [kind, level, messageId, errorCode]), [
    ['startup-sent', 'INFO', 'startup-receipt', undefined],
    ['startup-failed', 'WARN', undefined, 10014],
    ['startup-failed', 'WARN', undefined, 'STARTUP_RECEIPT_MISSING'],
  ]);
  assert.doesNotMatch(activity, /startup-private|ou_first|ou_second|ou_third/);
});

test('records failures handled by the command and reply paths at WARN level', async t => {
  const f = await setup(t, { config: { logLevel: 'WARN', enableFeishuCard: true } });
  f.services.sessionController.modelCatalog = async () => { throw new Error('private-catalog-detail'); };
  await f.bridge.receive(message('catalog-failed', '/model private-model-name'));
  assert.match(f.texts('catalog-failed')[0], /无法读取可用模型/);
  f.hooks.reply = () => ({ code: 10014, msg: 'private-reply-detail' });
  await f.bridge.receive(message('reply-failed', '/status'));
  const activity = await readFile(join(f.dir, 'activity.log'), 'utf8');
  const entries = activity.trim().split('\n').map(JSON.parse);
  assert.deepEqual(entries.map(({ kind, stage, level, messageId, errorCode }) => [kind, stage, level, messageId, errorCode]), [
    ['command-failed', 'model-catalog', 'WARN', 'catalog-failed', 'MODEL_CATALOG_FAILED'],
    ['reply-failed', 'reply', 'WARN', 'reply-failed', 10014],
  ]);
  assert.doesNotMatch(activity, /private-/);
});

test('records missing callback receipts and failed native sends without exposing message content', async t => {
  const f = await setup(t, { config: { logLevel: 'WARN', enableFeishuCard: true, progressStyle: 'none' } });
  f.hooks.reply = () => ok({});
  await f.bridge.receive(message('missing-help-receipt', '/help'));
  await f.bridge.receive(message('native-origin'));
  f.claim(0, 1);
  f.hooks.reply = () => ({ code: 10014, msg: 'private-native-error' });
  const delivery = await f.bridge.nativeSend('s', { action: 'message', text: 'private-native-text' }, undefined, 'send-call');
  assert.equal(delivery.status, 'failed');
  await f.bridge.idle();
  const activity = await readFile(join(f.dir, 'activity.log'), 'utf8');
  const [missing, failed] = activity.trim().split('\n').map(JSON.parse);
  assert.equal(missing.kind, 'navigation-failed');
  assert.equal(missing.messageId, 'missing-help-receipt');
  assert.equal(missing.errorCode, 'CARD_RECEIPT_MISSING');
  assert.equal(failed.kind, 'native-send-failed');
  assert.equal(failed.deliveryId, delivery.deliveryId);
  assert.equal(failed.errorCode, 'SDK_10014');
  assert.deepEqual([failed.sentParts, failed.totalParts], [0, 1]);
  assert.doesNotMatch(activity, /private-native/);
});

for (const stage of ['resultSent', 'delivered', 'diagnostics', 'sentAttachments']) {
  test(`a failed ${stage} write after final reply does not prompt a resend`, async t => {
    const f = await setup(t, { config: { logLevel: 'INFO', enableFeishuCard: false } });
    const withFile = stage === 'sentAttachments';
    if (withFile) f.services.attachments = { async *readFileStream() { yield Buffer.from('file contents'); } };
    await f.bridge.receive(message('final-origin'));
    f.claim(0, 1);
    const originalWrite = fs.writeFile;
    const diagnostics = stage === 'diagnostics';
    const target = diagnostics ? join(f.dir, 'diagnostics.json') : f.statePath + '.tmp';
    let interrupted = false;
    const restore = mockBuiltin(t, fs, 'writeFile', async (file, data, ...args) => {
      if (file === target && !interrupted) {
        const snapshot = JSON.parse(data);
        const result = snapshot.outbox?.[0];
        const matches = diagnostics ? snapshot.lastEvent === 'delivered'
          : withFile ? result?.sentAttachments?.length === 1 && !result.delivered
          : result?.resultSent && Boolean(result.delivered) === (stage === 'delivered');
        if (matches) {
          interrupted = true;
          throw new Error('private-final-write-error');
        }
      }
      return originalWrite(file, data, ...args);
    });
    try {
      const parts = withFile ? [{ type: 'file', attachment: { id: 'document', name: 'file.txt' } }] : [];
      f.answer(1, 'RESULT', { parts });
      await f.end(1);
    } finally { restore(); }

    assert.equal(interrupted, true);
    assert.equal(f.texts('final-origin').length, 1);
    assert.match(f.texts('final-origin')[0], /^RESULT/);
    assert.doesNotMatch(f.texts('final-origin')[0], /重发|\/resend/);
    assert.equal(f.bridge.diagnostics().deliveryFailures, 0);
    const [result] = (await f.readState()).outbox;
    assert.equal(result.resultSent, true);
    assert.equal(result.delivered, true);
    if (withFile) {
      assert.equal(f.calls.filter(call => call.kind === 'file').length, 1);
      assert.equal(f.replies('final-origin', 'file').length, 1);
      assert.equal(result.sentAttachments.length, 1);
    } else {
      assert.deepEqual(result.outputs.flatMap(output => output.content), []);
      assert.deepEqual(result.sentAttachments, []);
    }
    const activity = await readFile(join(f.dir, 'activity.log'), 'utf8');
    assert.doesNotMatch(activity, /delivery-failed|private-final-write-error/);
    const rows = activity.trim().split('\n').map(JSON.parse).filter(row => row.requestId === result.requestId);
    assert.equal(rows.filter(row => row.kind === 'delivered').length, 1);
    const failures = rows.filter(row => row.kind === 'result-persist-failed');
    if (diagnostics) {
      assert.deepEqual(failures, []);
      assert.ok(f.log.some(({ text }) => text.includes('LOG_FILE_WRITE_FAILED file=diagnostics.json stage=write')));
    } else {
      assert.equal(failures.length, 1);
      assert.equal(failures[0].level, 'WARN');
    }
  });
}

test('logs a failed receipt save separately after successful native delivery', async t => {
  const f = await setup(t, { config: { logLevel: 'WARN' } });
  await f.bridge.receive(message('native-origin'));
  f.claim(0, 1);
  const rename = fs.rename;
  let interrupted = false;
  const restore = mockBuiltin(t, fs, 'rename', async (from, to) => {
    if (!interrupted && to === f.statePath && JSON.parse(await readFile(from, 'utf8')).nativeDeliveries[0]?.status === 'sent') {
      interrupted = true;
      throw new Error('private-write-error');
    }
    return rename(from, to);
  });
  try {
    const receipt = await f.bridge.nativeSend('s', { action: 'message', text: 'private-content' }, undefined, 'native-test');
    await f.bridge.idle();
    assert.equal(receipt.status, 'sent');
    assert.equal((await f.readState()).nativeDeliveries[0].status, 'sent');
    const activity = await readFile(join(f.dir, 'activity.log'), 'utf8');
    assert.doesNotMatch(activity, /native-send-failed|private-/);
    const row = activity.trim().split('\n').map(JSON.parse).find(entry => entry.kind === 'native-persist-failed');
    assert.deepEqual([row.errorCode, row.stage, row.sentParts, row.totalParts], ['NATIVE_PERSIST_FAILED', 'sent', 1, 1]);
  } finally { restore(); }
});

test('reports a local log write outage once and resumes writing after recovery', async t => {
  const f = await setup(t);
  const activity = join(f.dir, 'activity.log');
  await mkdir(activity);
  await f.bridge.receive(message('during-outage', '/status'));
  assert.match(f.texts('during-outage')[0], /会话：s/);
  const warnings = () => f.log.filter(({ text }) => text.includes('LOG_FILE_WRITE_FAILED file=activity.log stage=write'));
  assert.equal(warnings().length, 1);
  await rm(activity, { recursive: true });
  await f.bridge.receive(message('after-recovery', '/status'));
  assert.match(await readFile(activity, 'utf8'), /after-recovery/);
  const stat = fs.stat;
  const restore = mockBuiltin(t, fs, 'stat', async (file, ...args) => {
    if (file === activity) throw Object.assign(new Error('private-stat-error'), { code: 'EACCES' });
    return stat(file, ...args);
  });
  await f.bridge.receive(message('second-outage', '/status'));
  restore();
  assert.equal(warnings().length, 2);
  assert.doesNotMatch(JSON.stringify(f.log), /private-stat-error/);
});

function goal(fixture, operation, id = 'goal-1') {
  fixture.emit('goal/change', { operation, goal: { id } });
}

test('isolates owned turns, freezes queued routing, and marks Done only for explicit goal completion', async t => {
  const f = await setup(t, { useContext: true });
  f.emit('turn/start', { turn: 1 });
  f.emit('user/message', { source: { kind: 'user', rpcId: 'desktop' } });
  f.answer(1, 'private desktop answer');
  await f.end(1);
  assert.equal(f.calls.length, 0);
  await f.bridge.receive(message('first'));
  await f.bridge.receive(message('queued', 'queued body'));
  await f.bridge.idle();
  assert.equal(f.prompts.length, 1);
  assert.deepEqual(f.emojis('queued'), ['Get']);
  f.emit('turn/start', { turn: 2 });
  f.emit('user/message', { source: { kind: 'user', rpcId: f.prompts[0].requestId } });
  f.emit('user/message', { source: { kind: 'inject' } });
  f.answer(2, 'first answer', { parts: [{ type: 'reasoning', text: 'private reasoning' }] });
  await f.end(2);
  assert.equal(f.prompts.length, 2);
  assert.deepEqual(f.prompts[1].content, [{ type: 'text', text: 'queued body' }]);
  assert.ok(!f.emojis('first').includes('Done'));
  await f.bridge.receive(message('new-workspace', '/use empty'));
  f.claim(1, 3);
  goal(f, 'create');
  goal(f, 'complete', 'another-goal');
  goal(f, 'complete');
  f.answer(3, 'queued answer');
  await f.end(3);
  assert.equal(f.prompts[1].sessionId, 's');
  assert.match(f.texts('queued')[0], /^queued answer\n/);
  assert.deepEqual(f.emojis('queued'), ['Get', 'OnIt', 'Done']);
  const state = await f.readState();
  assert.equal(state.chats.chat.sessionId, undefined);
  assert.equal(state.outbox[1].summary.workspace, 'Project');
  assert.doesNotMatch(JSON.stringify({ state, calls: f.calls }), /private reasoning|private desktop answer/);
  await f.bridge.stop();
  const count = f.calls.length;
  await f.bridge.receive(message('after-stop'));
  f.bridge.onClaimed({ id: 's' }, { source: { rpcId: f.prompts[1].requestId } }, 4);
  f.bridge.onStream({ agent: { id: 's' }, frame: { type: 'start', turn: 4 } });
  f.answer(4);
  assert.equal(f.calls.length, count);
});

test('external human input revokes overlapping turn output and native sends', async t => {
  const f = await setup(t);
  assert.equal(f.bridge.nativeSendStatus('s').available, false);
  const send = text => f.bridge.nativeSend('s', { action: 'message', text }, undefined, text);
  await assert.rejects(send('unbound transport'), /NO_ACTIVE_FEISHU_ORIGIN/);
  await f.bridge.receive(message('root'));
  f.claim(0, 1);
  await f.bridge.idle();
  assert.equal(f.bridge.nativeSendStatus('s').available, true);
  assert.equal((await send('native message')).status, 'sent');
  f.config.allowOpenIds = 'other';
  await assert.rejects(send('unauthorized'), /NO_ACTIVE_FEISHU_ORIGIN/);
  f.config.allowOpenIds = 'owner';
  f.emit('agent/inbox/spliced', { inserted: [{ source: { kind: 'retry', rpcId: 'desktop' } }] });
  f.answer(1, 'mixed private answer');
  await f.end(1);
  await f.end(1);
  assert.equal(f.bridge.nativeSendStatus('s').available, false);
  assert.equal(f.texts('root').length, 1);
  assert.equal(f.texts('root')[0], 'native message');
  assert.equal((await f.readState()).outbox.length, 0);
});

test('recovers only undispatched requests and deduplicates a restarted inbound message', async t => {
  const f = await setup(t, { config: { injectSender: true, domain: { get: () => 'lark' } } });
  await f.bridge.receive(message('ambiguous'));
  await f.bridge.receive(message('queued', 'save this once'));
  assert.equal(f.prompts.length, 1);
  const old = await f.readState();
  await f.bridge.stop();
  f.workspaces[0].path = '/different';
  await f.startBridge().start();
  await f.bridge.idle();
  assert.equal(f.prompts.length, 2);
  assert.equal(f.prompts[1].requestId, old.pending.find(row => row.messageId === 'queued').requestId);
  assert.deepEqual(f.prompts[1].content, old.pending.find(row => row.messageId === 'queued').content);
  assert.match(f.prompts[1].content[0].text, /save this once$/);
  assert.equal(f.bridge.diagnostics().interruptedRequests, 1);
  await f.bridge.receive(message('ambiguous'));
  await f.bridge.receive(message('status', '/status'));
  assert.equal(f.prompts.length, 2);
  assert.match(f.texts('status')[0], /提交状态不明确/);
  f.claim(1, 1);
  await f.end(1);
  assert.equal((await f.readState()).outbox[0].summary.workspace, 'Project');
});

test('fails closed on corrupt state and retains interruption reasons for revoked and expired requests', async t => {
  const row = { sessionId: 's', chatId: 'chat', openId: 'owner', config: { enableFeishuCard: false, ackEmoji: '' } };
  const f = await setup(t, {
    state: { ...stateWithBinding, pending: [
      { ...row, requestId: 'expired', messageId: 'file-expired', content: [{ type: 'file', receiptId: 'expired' }] },
      { ...row, requestId: 'revoked', messageId: 'owner-revoked', content: [{ type: 'text', text: 'ignored' }] },
      { ...row, requestId: 'valid', messageId: 'allowed', openId: 'other', content: [{ type: 'text', text: 'allowed' }] },
    ] },
    config: { allowOpenIds: 'other' },
  });
  await f.bridge.idle();
  assert.deepEqual(f.prompts.map(request => request.requestId), ['valid']);
  assert.equal(f.bridge.diagnostics().interruptedRequests, 2);
  await f.bridge.receive(message('status', '/status', { openId: 'other' }));
  assert.match(f.texts('status')[0], /附件暂存凭据已过期/);
  assert.match(f.texts('status')[0], /发送者授权已撤销/);
  f.claim(0, 1);
  await f.end(1);
  assert.equal((await f.readState()).outbox[0].summary.workspace, 'X');
  await f.bridge.stop();
  await writeFile(f.statePath, '{broken');
  await assert.rejects(f.startBridge().start(), /状态文件损坏/);
  assert.equal(await readFile(f.statePath, 'utf8'), '{broken');
});

test('serializes one chat through a failed dispatch and admits the next chat independently', async t => {
  const f = await setup(t, {
    state: { chats: { ...stateWithBinding.chats, independent: { sessionId: 'unrelated' } } },
  });
  const gate = f.gate();
  f.hooks.prompt = async request => {
    if (request.content[0].text === 'blocked') {
      await gate.wait();
      throw Object.assign(new Error('prompt refused'), { code: 701 });
    }
  };
  const first = f.bridge.receive(message('first', 'blocked'));
  await gate.entered;
  const next = f.bridge.receive(message('next', 'after refusal'));
  await f.bridge.receive(message('independent', 'different chat', { chatId: 'independent' }));
  assert.deepEqual(f.prompts.map(prompt => prompt.content[0].text), ['blocked', 'different chat']);
  gate.release();
  await Promise.all([first, next]);
  assert.match(f.texts('first')[0], /没有进入会话：prompt refused/);
  assert.deepEqual(f.prompts.map(prompt => prompt.content[0].text), ['blocked', 'different chat', 'after refusal']);
});

function cardButtonElements(card) {
  function buttons(element) {
    if (element.tag === 'button') return [element];
    return [...(element.elements ?? []), ...(element.actions ?? []), ...(element.columns ?? [])].flatMap(buttons);
  }
  return buttons(card.body ?? card);
}

function cardButtons(card) {
  return cardButtonElements(card).map(button => button.value ?? button.behaviors.find(behavior => behavior.type === 'callback').value);
}

function menuReply(fixture, trigger, index) {
  const replies = fixture.replies(trigger, 'interactive');
  if (index === undefined) assert.equal(replies.length, 1);
  const reply = replies[index ?? 0];
  assert.ok(reply);
  return {
    event: { messageId: `reply-${fixture.calls.indexOf(reply) + 1}`, chatId: 'chat', openId: 'owner' },
    content: JSON.parse(reply.request.data.content),
  };
}

function menuEvent(fixture, trigger, index) {
  const { event, content } = menuReply(fixture, trigger, index);
  assert.equal(content.schema, '2.0');
  return { ...event, buttons: cardButtons(content) };
}

function cardKitMenu(fixture, trigger, index) {
  const { event, content } = menuReply(fixture, trigger, index);
  const entityId = content.data?.card_id;
  assert.ok(entityId);
  assert.deepEqual(content, { type: 'card', data: { card_id: entityId } });
  const create = fixture.calls.find(({ kind }, index) => kind === 'card' && `entity-${index + 1}` === entityId);
  assert.ok(create);
  assert.equal(create.request.data.type, 'card_json');
  const card = JSON.parse(create.request.data.data);
  assert.equal(card.schema, '2.0');
  return { event, entityId, card, buttons: cardButtons(card) };
}

function cardKitUpdates(fixture, entityId) {
  return fixture.calls.filter(({ kind, request }) => kind === 'cardUpdate' && request.path.card_id === entityId)
    .map(({ request }) => {
      assert.equal(request.data.card.type, 'card_json');
      return { sequence: request.data.sequence, card: JSON.parse(request.data.card.data) };
    });
}

function patchedButtons(fixture, messageId) {
  const { request } = fixture.calls.findLast(({ kind, request }) => kind === 'patch' && request.path.message_id === messageId);
  return cardButtons(JSON.parse(request.data.content));
}

test('navigation paginates, refreshes in place, and enforces owner, card, chat, and current workspace', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true, logLevel: 'DEBUG' } });
  f.agent.status = 'running';
  for (let index = 0; index < 7; ++index) f.workspaces.push({ id: `w${index}`, title: `Repo ${index}` });
  f.workspaces[0].id = '1';
  await f.bridge.receive(message('other-workspace', '/use empty'));
  f.workspaces[0].sessionIds.push('1');
  f.sessions.push({ sessionId: '1', title: 'Numeric session ID', cwd: f.sessions[0].cwd });
  await f.bridge.receive(message('menu', '/workspace'));
  const { buttons, event, entityId } = cardKitMenu(f, 'menu');
  const next = buttons.find(button => button.action === 'page');
  for (const overrides of [{ openId: 'other' }, { chatId: 'elsewhere' }, { messageId: 'old-card' }]) {
    assert.equal((await f.bridge.onAction({ ...event, ...overrides, value: next })).toast.type, 'error');
  }
  assert.equal((await f.bridge.onAction({ ...event, value: { ...next, page: '1' } })).toast.content, '操作不可用。');
  assert.equal((await f.bridge.onAction({ ...event, value: { ...next, action: 'switch' } })).toast.content, '操作不可用。');
  assert.deepEqual(cardKitUpdates(f, entityId), []);
  assert.equal((await f.bridge.onAction({ ...event, value: next })).toast.type, 'info');
  await f.bridge.idle();
  const secondPage = cardButtons(cardKitUpdates(f, entityId).at(-1).card);
  assert.ok(secondPage.some(button => button.id === 'w6'));
  const previous = secondPage.find(button => button.action === 'page');
  assert.equal((await f.bridge.onAction({ ...event, value: previous })).toast.type, 'info');
  await f.bridge.idle();
  const firstPage = cardButtons(cardKitUpdates(f, entityId).at(-1).card);
  const refresh = firstPage.find(button => button.action === 'refresh');
  assert.equal((await f.bridge.onAction({ ...event, value: refresh })).toast.type, 'info');
  await f.bridge.idle();
  const refreshed = cardButtons(cardKitUpdates(f, entityId).at(-1).card);
  const enter = refreshed.find(button => button.id === '1');
  assert.equal((await f.bridge.onAction({ ...event, value: { ...enter, id: 'missing' } })).toast.type, 'error');
  assert.equal((await f.bridge.onAction({ ...event, value: enter })).toast.type, 'info');
  await f.bridge.idle();
  const updates = cardKitUpdates(f, entityId);
  assert.deepEqual(updates.map(({ sequence }) => sequence), [2, 3, 4, 5]);
  const confirmation = updates.at(-1).card;
  assert.equal(confirmation.schema, '2.0');
  const [result] = confirmation.body.elements[0].columns;
  assert.equal(result.elements[0].content, '已切换到工作区 `Workspace`');
  assert.deepEqual(cardButtonElements(confirmation).map(button => [button.text.content, button.disabled]), [
    ['重新选择', false], ['会话管理', false],
  ]);
  const [reselect] = cardButtons(confirmation);
  assert.equal((await f.readState()).chats.chat.workspaceId, '1');
  assert.equal((await f.bridge.onAction({ ...event, value: enter })).toast.type, 'error');
  assert.equal((await f.bridge.onAction({ ...event, value: refresh })).toast.type, 'error');
  assert.equal((await f.bridge.onAction({ ...event, openId: 'other', value: reselect })).toast.type, 'error');
  assert.equal(cardKitUpdates(f, entityId).length, 4);
  assert.equal(f.replies(event.messageId, 'interactive').length, 0);
  assert.equal(f.calls.filter(call => call.kind === 'patch').length, 0);
  await f.bridge.receive(message('sessions-menu', '/sessions'));
  const sessionList = cardKitMenu(f, 'sessions-menu');
  assert.match(JSON.stringify(sessionList.card), /运行中/);
  const switchButton = sessionList.buttons.find(button => button.action === 'switch' && button.id === '1');
  assert.equal((await f.bridge.onAction({ ...sessionList.event, value: { ...switchButton, id: 'missing-session' } })).toast.type, 'error');
  assert.equal((await f.bridge.onAction({ ...sessionList.event, value: switchButton })).toast.type, 'info');
  await f.bridge.idle();
  assert.equal((await f.readState()).chats.chat.sessionId, '1');
  await f.bridge.receive(message('sessions-for-new', '/sessions'));
  const listForNew = cardKitMenu(f, 'sessions-for-new');
  const newButton = listForNew.buttons.find(button => button.action === 'new');
  assert.equal((await f.bridge.onAction({ ...listForNew.event, value: newButton })).toast.type, 'info');
  await f.bridge.idle();
  assert.deepEqual(f.creations, [{ workspaceId: '1' }]);
  assert.ok(cardButtons(cardKitUpdates(f, listForNew.entityId).at(-1).card).some(button => button.action === 'new'));
  await f.bridge.receive(message('change', '/use empty'));
  const refreshSession = listForNew.buttons.find(button => button.action === 'refresh');
  assert.equal((await f.bridge.onAction({ ...listForNew.event, value: refreshSession })).toast.content, '菜单已过期或无权操作，请重新发送命令。');
  assert.equal(cardKitUpdates(f, listForNew.entityId).length, 1);
  assert.equal(f.calls.some(call => call.kind === 'patch'), false);
  await f.bridge.idle();
  const debug = await readFile(join(f.dir, 'debug.log'), 'utf8');
  assert.ok(!debug.includes(refreshed.find(button => button.id === '1').token));
  const entries = debug.trim().split('\n').map(JSON.parse);
  const saved = entries.find(row => row.source === 'callback' && row.stage === 'workspace-saved' && row.action === 'use');
  const trace = entries.filter(row => row.traceId === saved.traceId);
  assert.deepEqual(trace.map(row => row.stage), ['callback-received', 'callback-accepted', 'workspace-save-start', 'workspace-saved', 'callback-response', 'card-send-start', 'card-send-result']);
  assert.equal(trace[3].workspaceId, '1');
  assert.equal(trace[4].toast, 'info');
  assert.equal(trace[4].deferred, true);
  assert.equal(trace[5].operation, 'cardkit-update');
  assert.equal(trace[6].businessCode, 0);
  await f.bridge.stop();
  assert.equal(await f.bridge.onAction({ ...event, value: switchButton }), undefined);
});

async function openSessionList(f) {
  f.sessions.push({ sessionId: 't', title: 'Second', cwd: f.workspaces[0].path });
  await f.bridge.receive(message('session-select', '/sessions', { chatType: 'p2p' }));
  const { buttons, event, entityId, card } = cardKitMenu(f, 'session-select');
  const select = buttons.find(button => button.action === 'switch' && button.id === 't');
  assert.ok(select, 'the second session is available to switch to');
  return { buttons, event, entityId, card, select, click: value => f.bridge.onAction({ ...event, value }) };
}

async function confirmSession(f) {
  const list = await openSessionList(f);
  assert.equal((await list.click(list.select)).toast.type, 'info');
  await f.bridge.idle();
  const reselect = cardButtons(cardKitUpdates(f, list.entityId).at(-1).card).find(button => button.action === 'reselect');
  assert.ok(reselect);
  return { ...list, reselect };
}

test('session selection acknowledges before replacing the original CardKit list with confirmation', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const { buttons, event, entityId, card, select, click } = await openSessionList(f);
  assert.match(JSON.stringify(card), /选择会话/);
  assert.ok(buttons.some(button => button.action === 'watch'));
  assert.equal((await click(select)).toast.type, 'info');
  assert.deepEqual(cardKitUpdates(f, entityId), []);
  await f.bridge.idle();
  const [confirmation] = cardKitUpdates(f, entityId);
  assert.equal(confirmation.sequence, 2);
  assert.match(JSON.stringify(confirmation.card), /已切换到会话 `Second`/);
  assert.deepEqual(cardButtons(confirmation.card).map(button => button.action), ['reselect']);
  assert.deepEqual(cardButtonElements(confirmation.card).map(button => [button.text.content, button.disabled]), [['重新选择', false]]);
  assert.equal((await f.readState()).chats.chat.sessionId, 't');
  assert.equal((await click(select)).toast.type, 'error');
  assert.equal((await click(buttons.find(button => button.action === 'watch'))).toast.type, 'error');
  assert.equal(cardKitUpdates(f, entityId).length, 1);
  assert.equal(f.replies(event.messageId, 'interactive').length, 0);
  assert.equal(f.calls.some(call => call.kind === 'patch'), false);
});

test('switching from an older card keeps the latest numeric session mapping', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const { select, click } = await openSessionList(f);
  f.sessions.push({ sessionId: 'latest', title: 'Latest', cwd: f.workspaces[0].path, updatedAt: 100 });
  await f.bridge.receive(message('latest-list', '/sessions'));
  const ids = (await f.readState()).chats.chat.sessions.map(item => item.id);
  assert.ok(ids.includes('latest'));
  assert.equal((await click(select)).toast.type, 'info');
  await f.bridge.idle();
  assert.equal((await f.readState()).chats.chat.sessionId, 't');
  assert.deepEqual((await f.readState()).chats.chat.sessions.map(item => item.id), ids);
  await f.bridge.receive(message('numeric-switch', `/switch ${ids.indexOf('latest') + 1}`));
  assert.equal((await f.readState()).chats.chat.sessionId, 'latest');
});

test('stopping during session binding persistence skips the confirmation update', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const { select, click, entityId } = await openSessionList(f);
  await f.bridge.idle();
  const committing = f.gate();
  const rename = fs.rename;
  const restore = mockBuiltin(t, fs, 'rename', async (from, to) => {
    if (to === f.statePath) await committing.wait();
    return rename(from, to);
  });
  try {
    const switching = click(select);
    await committing.entered;
    const stop = f.bridge.stop();
    committing.release();
    assert.equal(await switching, undefined);
    await stop;
    assert.deepEqual(cardKitUpdates(f, entityId), []);
  } finally {
    restore();
  }
});

test('a failed session confirmation PUT preserves the binding and allows the original switch to retry', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const { event, entityId, select, click } = await openSessionList(f);
  f.hooks.cardUpdate = () => ({ code: 722 });
  assert.equal((await click(select)).toast.type, 'info');
  await f.bridge.idle();
  assert.equal((await f.readState()).chats.chat.sessionId, 't');
  assert.deepEqual(f.texts(event.messageId), ['会话已切换，卡片更新失败，请重试。']);
  delete f.hooks.cardUpdate;
  assert.equal((await click(select)).toast.type, 'info');
  await f.bridge.idle();
  const updates = cardKitUpdates(f, entityId);
  assert.deepEqual(updates.map(update => update.sequence), [2, 3]);
  assert.deepEqual(updates[1].card, updates[0].card);
  assert.equal((await f.readState()).chats.chat.sessionId, 't');
});

test('session reselect works when the confirmation PUT times out after Feishu may have applied it', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const { event, entityId, select, click } = await openSessionList(f);
  f.hooks.cardUpdate = () => { throw Object.assign(new Error('transport timed out'), { code: 'ETIMEDOUT' }); };
  assert.equal((await click(select)).toast.type, 'info');
  await f.bridge.idle();
  const [attempt] = cardKitUpdates(f, entityId);
  const [reselect] = cardButtons(attempt.card);
  assert.equal(reselect.action, 'reselect');
  delete f.hooks.cardUpdate;
  assert.equal((await click(reselect)).toast.type, 'info');
  await f.bridge.idle();
  assert.notEqual(cardKitMenu(f, event.messageId).entityId, entityId);
  const updates = cardKitUpdates(f, entityId);
  assert.deepEqual(updates.map(update => update.sequence), [2, 3]);
  assert.deepEqual(cardButtonElements(updates.at(-1).card).map(button => button.disabled), [true]);
});

test('session reselect retries a failed list reply and disables only the original confirmation', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const { event, entityId, reselect, click } = await confirmSession(f);
  f.hooks.reply = () => ({ code: 722 });
  assert.deepEqual((await click(reselect)).toast, { type: 'error', content: '列表发送失败，请重试。' });
  assert.equal(f.replies(event.messageId, 'interactive').length, 1);
  assert.equal(cardKitUpdates(f, entityId).length, 1);
  f.config.enableFeishuCard = false;
  delete f.hooks.reply;
  assert.equal((await click(reselect)).toast.type, 'info');
  await f.bridge.idle();
  const [failed, sent] = f.replies(event.messageId, 'interactive');
  assert.equal(failed.request.data.uuid, sent.request.data.uuid);
  assert.equal(failed.request.data.content, sent.request.data.content);
  const list = cardKitMenu(f, event.messageId, 1);
  assert.notEqual(list.entityId, entityId);
  assert.notEqual(list.buttons[0].token, reselect.token);
  assert.match(JSON.stringify(list.card), /选择会话.*当前会话.*Second/);
  const updates = cardKitUpdates(f, entityId);
  assert.deepEqual(updates.map(update => update.sequence), [2, 3]);
  assert.deepEqual(cardButtonElements(updates.at(-1).card).map(button => [button.text.content, button.disabled]), [['重新选择', true]]);
  await click(reselect);
  await f.bridge.idle();
  assert.equal(f.replies(event.messageId, 'interactive').length, 2);
  assert.equal(cardKitUpdates(f, entityId).length, 2);
});

test('session reselect retries a failed disable PUT without creating or replying with another list', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const { event, entityId, reselect, click } = await confirmSession(f);
  f.hooks.cardUpdate = () => ({ code: 722 });
  assert.equal((await click(reselect)).toast.type, 'info');
  await f.bridge.idle();
  const list = cardKitMenu(f, event.messageId);
  assert.notEqual(list.entityId, entityId);
  assert.deepEqual(f.texts(event.messageId), ['列表已发送，按钮状态更新失败。']);
  delete f.hooks.cardUpdate;
  assert.equal((await click(reselect)).toast.type, 'info');
  await f.bridge.idle();
  assert.equal(f.replies(event.messageId, 'interactive').length, 1);
  assert.equal(f.calls.filter(call => call.kind === 'card').length, 2);
  const updates = cardKitUpdates(f, entityId);
  assert.deepEqual(updates.map(update => update.sequence), [2, 3, 4]);
  assert.deepEqual(updates.at(-1).card, updates[1].card);
  assert.deepEqual(cardButtonElements(updates.at(-1).card).map(button => button.disabled), [true]);
});

test('a slow session reselect reports reply failure after acknowledging and remains retryable', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const { event, entityId, reselect, click } = await confirmSession(f);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const delivery = f.gate();
  f.hooks.reply = async request => {
    if (request.data.msg_type === 'interactive') {
      await delivery.wait(request);
      return { code: 722 };
    }
    return ok({ message_id: `reply-${f.calls.length}` });
  };
  const result = click(reselect);
  const sending = await delivery.entered;
  assert.equal(sending.path.message_id, event.messageId);
  t.mock.timers.tick(2400);
  assert.equal((await result).toast.type, 'info');
  assert.deepEqual(f.texts(event.messageId), []);
  t.mock.timers.reset();
  delivery.release();
  await f.bridge.idle();
  assert.deepEqual(f.texts(event.messageId), ['列表发送失败，请重试。']);
  assert.equal(cardKitUpdates(f, entityId).length, 1);
  delete f.hooks.reply;
  assert.equal((await click(reselect)).toast.type, 'info');
  await f.bridge.idle();
  assert.equal(f.replies(event.messageId, 'interactive').length, 2);
  assert.deepEqual(cardButtonElements(cardKitUpdates(f, entityId).at(-1).card).map(button => button.disabled), [true]);
});

test('session reselect rejects an unconsumed confirmation after changing workspaces', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const { event, entityId, reselect, click } = await confirmSession(f);
  await f.bridge.receive(message('change-workspace', '/use empty'));
  assert.equal((await f.readState()).chats.chat.workspaceId, 'empty');
  assert.deepEqual((await click(reselect)).toast, { type: 'error', content: '工作区已切换，请重新打开当前工作区的会话列表。' });
  assert.equal(f.replies(event.messageId, 'interactive').length, 0);
  assert.equal(cardKitUpdates(f, entityId).length, 1);
});

test('session pagination, refresh and subscription retries update the same CardKit list after the ACK', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  for (let index = 0; index < 8; ++index) {
    f.sessions.push({ sessionId: `extra-${index}`, title: `Extra ${index}`, cwd: f.workspaces[0].path, updatedAt: index + 1 });
  }
  await f.bridge.receive(message('session-pages', '/sessions', { chatType: 'p2p' }));
  const { buttons, event, entityId, card } = cardKitMenu(f, 'session-pages');
  const click = value => f.bridge.onAction({ ...event, value });
  const updates = () => cardKitUpdates(f, entityId);
  const latestCard = () => updates().at(-1).card;
  const button = (currentCard, action, id) => cardButtons(currentCard).find(value => value.action === action && (id === undefined || value.id === id));
  const update = async value => {
    assert.ok(value);
    const prior = updates().length;
    assert.equal((await click(value)).toast.type, 'info');
    assert.equal(updates().length, prior, 'the callback returns before the CardKit PUT');
    await f.bridge.idle();
    assert.equal(updates().length, prior + 1);
  };

  assert.match(JSON.stringify(card), /第 1\/2 页/);
  await update(button(card, 'page'));
  assert.match(JSON.stringify(latestCard()), /第 2\/2 页/);
  await update(button(latestCard(), 'refresh'));
  assert.match(JSON.stringify(latestCard()), /第 2\/2 页/);
  const target = button(latestCard(), 'watch');
  assert.ok(target);
  assert.equal(button(card, 'watch', target.id), undefined);
  const subscribed = async () => (await f.readState()).questionState.subscriptions.filter(item => item.sessionId === target.id).length;
  assert.equal(await subscribed(), 0);

  for (const [action, nextAction, count, feedback] of [
    ['watch', 'unwatch', 1, '已关注，卡片更新失败，请重试。'],
    ['unwatch', 'watch', 0, '已取消关注，卡片更新失败，请重试。'],
  ]) {
    const value = button(latestCard(), action, target.id);
    f.hooks.cardUpdate = () => ({ code: 722 });
    await update(value);
    assert.equal(await subscribed(), count);
    assert.equal(f.texts(event.messageId).at(-1), feedback);
    delete f.hooks.cardUpdate;
    await update(value);
    assert.equal(await subscribed(), count);
    const updated = latestCard();
    assert.match(JSON.stringify(updated), /第 2\/2 页/);
    assert.equal(button(updated, action, target.id), undefined);
    assert.ok(button(updated, nextAction, target.id));
  }
  await update(button(latestCard(), 'page'));
  assert.match(JSON.stringify(latestCard()), /第 1\/2 页/);
  assert.equal(f.replies('session-pages', 'interactive').length, 1);
  assert.equal(f.replies(event.messageId, 'interactive').length, 0);
  assert.equal(f.calls.some(call => call.kind === 'patch'), false);
});

for (const locked of [false, true]) {
  test(`stopping a session callback before the ${locked ? 'locked retry' : 'first PUT'} skips that CardKit update`, async t => {
    const f = await setup(t, { config: { enableFeishuCard: true } });
    const { select, click, entityId } = await openSessionList(f);
    const put = Promise.withResolvers();
    f.hooks.cardUpdate = () => {
      put.resolve();
      return { code: 200810 };
    };
    assert.equal((await click(select)).toast.type, 'info');
    assert.deepEqual(cardKitUpdates(f, entityId), []);
    if (locked) {
      await put.promise;
      await new Promise(setImmediate);
    }
    await f.bridge.stop();
    await f.bridge.idle();
    assert.equal(cardKitUpdates(f, entityId).length, locked ? 1 : 0);
  });
}

test('list card positions match the numbered commands after ordering', async t => {
  const f = await setup(t, {
    state: { chats: { chat: { workspaceId: 'w', sessionId: 's' } } },
    config: { enableFeishuCard: true },
  });
  f.workspaces.reverse();
  f.workspaces[1].sessionIds.push('older', 'latest', 'running');
  f.sessions.push(
    { sessionId: 'older', title: 'Older item', cwd: f.sessions[0].cwd, updatedAt: 1 },
    { sessionId: 'latest', title: 'Latest idle', cwd: f.sessions[0].cwd, updatedAt: 200 },
    { sessionId: 'running', title: 'Running item', cwd: f.sessions[0].cwd, updatedAt: 10 },
  );
  const current = f.services.agents.get;
  f.services.agents.get = id => id === 'running' ? { status: 'running' } : current(id);
  await f.bridge.receive(message('workspace-order', '/workspaces'));
  assert.deepEqual((await f.readState()).chats.chat.workspaces.map(item => item.id), ['w', 'empty']);
  const dm = (id, text) => message(id, text, { chatType: 'p2p' });
  await f.bridge.receive(dm('session-order', '/sessions'));
  const card = JSON.stringify(cardKitMenu(f, 'session-order').card);
  assert.match(card, /当前工作区.*当前会话.*1\. Session.*2\. Running item.*3\. Latest idle.*4\. Older item/);
  await assert.rejects(readFile(join(f.dir, 'debug.log'), 'utf8'), { code: 'ENOENT' });
  assert.deepEqual((await f.readState()).chats.chat.sessions.map(item => item.id), ['s', 'running', 'latest', 'older']);
  await f.bridge.receive(dm('watch-number', '/watch 2'));
  assert.match(f.texts('watch-number')[0], /已关注：Running item/);
  await f.bridge.receive(dm('switch-number', '/switch 3'));
  assert.equal((await f.readState()).chats.chat.sessionId, 'latest');
  await f.bridge.receive(dm('use-number', '/use 2'));
  assert.equal((await f.readState()).chats.chat.workspaceId, 'empty');
});

test('help tabs and read-only shortcuts keep navigation tied to the original caller', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true, groupQuestionNotifications: false } });
  await f.bridge.receive(message('help-card', '/help', { chatType: 'p2p' }));
  const { buttons, ...event } = menuEvent(f, 'help-card');
  const click = value => f.bridge.onAction({ ...event, value });
  const select = (items, id) => items.find(button => button.id === id);
  const switchTab = async (target, value) => {
    assert.equal(value.action, 'help-tab');
    const prior = f.calls.length;
    const response = await f.bridge.onAction({ ...target, value });
    assert.deepEqual({ toast: response.toast.type, calls: f.calls.slice(prior).map(call => call.kind) },
      { toast: 'info', calls: [] }, 'the callback returns an info ACK before the IM PATCH');
    assert.equal(response.card, undefined);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calls.length, prior, 'the IM PATCH is delayed after the ACK');
    await f.bridge.idle();
    const updates = f.calls.slice(prior);
    assert.deepEqual(updates.map(call => call.kind), ['patch']);
    const [{ request }] = updates;
    assert.equal(request.path.message_id, target.messageId);
    const card = JSON.parse(request.data.content);
    assert.equal(card.schema, '2.0');
    assert.equal(card.header.template, 'blue');
    assert.equal(card.config.update_multi, true);
    const tabs = cardButtonElements(card).filter(button => button.behaviors[0].value.action === 'help-tab');
    assert.deepEqual(tabs.map(button => button.behaviors[0].value.id), ['sessions', 'questions', 'maintenance']);
    assert.deepEqual(tabs.filter(button => button.type === 'primary').map(button => button.behaviors[0].value.id), [value.id]);
    return cardButtons(card);
  };
  assert.equal((await f.bridge.onAction({ ...event, openId: 'other', value: select(buttons, 'questions') })).toast.type, 'error');
  assert.equal((await click({ ...select(buttons, 'questions'), id: 'unknown' })).toast.type, 'error');
  assert.equal((await click({ ...select(buttons, 'workspaces'), id: 'new' })).toast.type, 'error');
  assert.ok(buttons.some(button => button.action === 'help-run' && button.id === 'new'));
  const { content } = menuReply(f, 'help-card');
  const body = content.body.elements;
  const markdown = body.flatMap(element => element.columns?.flatMap(column => column.elements) ?? [element])
    .filter(element => element.tag === 'markdown').map(element => element.content);
  assert.ok(markdown.includes('`/use <序号>`'));
  assert.ok(markdown.includes('`/switch <序号>`'));
  assert.ok(markdown.includes('<font color="grey">进入工作区。</font>'));
  assert.equal(body.at(-1).text_size, 'notation');
  assert.equal(markdown.at(-1), '<font color="grey">欢迎使用 @fsyyft-ai/dsh-feishu-bridge 飞书桥接插件，有需求或问题可到</font> [https://github.com/fsyyft-ai/dsh-feishu-bridge/issues](https://github.com/fsyyft-ai/dsh-feishu-bridge/issues) <font color="grey">反馈。</font>');
  assert.equal((await click(select(buttons, 'workspaces'))).toast.type, 'success');
  assert.equal(f.replies('help-card', 'interactive').length, 2);
  assert.equal(f.replies(event.messageId, 'interactive').length, 0);
  const workspace = cardKitMenu(f, 'help-card', 1);
  assert.equal(f.calls.some(call => call.kind === 'patch'), false);
  const back = workspace.buttons.find(button => button.action === 'help-back');
  assert.equal((await f.bridge.onAction({ ...workspace.event, value: back })).toast.type, 'success');
  assert.equal(f.replies('help-card', 'interactive').length, 3);
  assert.equal(f.replies(workspace.event.messageId, 'interactive').length, 0);
  assert.deepEqual(cardKitUpdates(f, workspace.entityId), []);
  assert.equal(f.calls.some(call => call.kind === 'patch'), false);
  const { buttons: newButtons, ...newHelp } = menuEvent(f, 'help-card', 2);
  assert.notEqual(newButtons[0].token, buttons[0].token);
  const clickNew = value => f.bridge.onAction({ ...newHelp, value });
  assert.ok(select(await switchTab(event, select(buttons, 'questions')), 'pending'));
  assert.equal((await clickNew(newButtons.find(button => button.action === 'help-open' && button.id === 'sessions'))).toast.type, 'success');
  assert.equal(f.replies('help-card', 'interactive').length, 4);
  const sessionList = cardKitMenu(f, 'help-card', 3);
  assert.match(JSON.stringify(sessionList.card), /选择会话/);
  assert.equal(f.replies(newHelp.messageId, 'interactive').length, 0);
  assert.equal(f.calls.some(call => call.kind === 'patch' && call.request.path.message_id === newHelp.messageId), false);
  const sessionBack = sessionList.buttons.find(button => button.action === 'help-back');
  assert.equal((await f.bridge.onAction({ ...sessionList.event, value: sessionBack })).toast.type, 'success');
  assert.equal(f.replies('help-card', 'interactive').length, 5);
  assert.equal(f.replies(sessionList.event.messageId, 'interactive').length, 0);
  assert.deepEqual(cardKitUpdates(f, sessionList.entityId), []);
  const returnedHelp = menuEvent(f, 'help-card', 4);
  assert.notEqual(returnedHelp.buttons[0].token, newButtons[0].token);
  const questions = await switchTab(newHelp, select(newButtons, 'questions'));
  await clickNew(select(questions, 'watching'));
  assert.match(f.texts(newHelp.messageId).at(-1), /关注的会话/);
  await clickNew(select(questions, 'pending'));
  assert.match(f.texts(newHelp.messageId).at(-1), /没有待回答/);
  const maintenance = await switchTab(newHelp, select(questions, 'maintenance'));
  await clickNew(select(maintenance, 'status'));
  assert.match(f.texts(newHelp.messageId).at(-1), /排队/);
  const sessions = await switchTab(newHelp, select(maintenance, 'sessions'));
  assert.ok(sessions.some(button => button.action === 'help-open' && button.id === 'sessions'));
  await f.bridge.receive(message('group-help', '/help', { chatType: 'group' }));
  const { buttons: groupButtons, ...group } = menuEvent(f, 'group-help');
  const groupQuestions = await switchTab(group, select(groupButtons, 'questions'));
  await f.bridge.onAction({ ...group, value: select(groupQuestions, 'pending') });
  assert.match(f.texts(group.messageId).at(-1), /当前聊天未启用/);
});

test('help new and unbind execute their commands once and refresh the same page after ACK', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  await f.bridge.receive(message('help-mutate', '/help'));
  const { buttons, ...event } = menuEvent(f, 'help-mutate');
  const click = value => f.bridge.onAction({ ...event, value });
  const button = (items, id) => items.find(item => item.action === 'help-run' && item.id === id);
  const latest = () => f.calls.findLast(call => call.kind === 'patch' && call.request.path.message_id === event.messageId);
  assert.match(JSON.stringify(menuReply(f, 'help-mutate').content), /工作区「Workspace」新建并绑定/);
  assert.match(JSON.stringify(menuReply(f, 'help-mutate').content), /解除当前飞书聊天与会话「Session」的绑定.*保留工作区「Workspace」.*新发的普通消息暂停转发/);

  const create = button(buttons, 'new');
  f.hooks.patch = () => ({ code: 722 });
  assert.equal((await click(create)).toast.type, 'info');
  assert.equal(latest(), undefined);
  await f.bridge.idle();
  assert.deepEqual(f.creations, [{ workspaceId: 'w' }]);
  assert.match(f.texts(event.messageId)[0], /已新建并绑定会话 created-session/);
  assert.match(f.texts(event.messageId).at(-1), /命令结果已回复，帮助卡更新失败/);
  assert.equal((await f.readState()).chats.chat.sessionId, 'created-session');

  assert.equal((await click(create)).toast.type, 'info');
  await f.bridge.idle();
  assert.equal(f.creations.length, 1);
  assert.match(f.texts(event.messageId).at(-1), /帮助卡刷新失败/);

  delete f.hooks.patch;
  assert.equal((await click(create)).toast.type, 'info');
  await f.bridge.idle();
  assert.equal(f.creations.length, 1);
  assert.match(f.texts(event.messageId).at(-1), /帮助卡已刷新，请重新确认/);
  const unbind = button(patchedButtons(f, event.messageId), 'unbind');
  assert.equal((await click(unbind)).toast.type, 'info');
  await f.bridge.idle();
  assert.match(f.texts(event.messageId).at(-1), /已解除当前聊天的会话绑定/);
  assert.deepEqual((({ workspaceId, sessionId }) => ({ workspaceId, sessionId }))((await f.readState()).chats.chat),
    { workspaceId: 'w', sessionId: undefined });
  const updatedCard = JSON.parse(latest().request.data.content);
  assert.ok(cardButtonElements(updatedCard).some(item => item.type === 'primary' && item.behaviors[0].value.id === 'sessions'));
  assert.match(JSON.stringify(updatedCard), /当前飞书聊天未绑定会话/);
  assert.deepEqual(f.texts('help-mutate'), []);
});

for (const patchFails of [false, true]) {
  test(`help reports reply delivery failure when the follow-up PATCH ${patchFails ? 'fails' : 'succeeds'}`, async t => {
    const f = await setup(t, {
      state: { chats: { chat: { workspaceId: 'missing-workspace', sessionId: 'missing-session' } } },
      config: { enableFeishuCard: true },
    });
    await f.bridge.receive(message('help-failed-reply', '/help'));
    const { buttons, ...event } = menuEvent(f, 'help-failed-reply');
    const card = JSON.stringify(menuReply(f, 'help-failed-reply').content);
    assert.match(card, /在工作区「missing-workspace」新建并绑定/);
    assert.match(card, /会话「missing-session」的绑定/);
    f.hooks.reply = () => ({ code: 722 });
    if (patchFails) f.hooks.patch = () => ({ code: 722 });
    const unbind = buttons.find(item => item.action === 'help-run' && item.id === 'unbind');
    assert.equal((await f.bridge.onAction({ ...event, value: unbind })).toast.type, 'info');
    await f.bridge.idle();
    assert.equal((await f.readState()).chats.chat.sessionId, undefined);
    const attemptedReplies = f.texts(event.messageId);
    assert.match(attemptedReplies[0], /已解除当前聊天的会话绑定/);
    assert.match(attemptedReplies[1], patchFails ? /结果和帮助卡均发送失败/ : /命令已处理，结果发送失败/);
  });
}

for (const action of ['tab', 'new']) {
  test(`help skips a pending ${action} callback after stopping during cwd lookup`, async t => {
    const f = await setup(t, { state: { chats: { chat: { sessionId: 's' } } }, config: { enableFeishuCard: true } });
    await f.bridge.receive(message('help-cwd-stop', '/help'));
    const { buttons, ...event } = menuEvent(f, 'help-cwd-stop');
    const query = f.gate();
    f.services.sessionController.list = async () => { await query.wait(); return { items: f.sessions }; };
    const value = buttons.find(item => item.id === (action === 'tab' ? 'sessions' : 'new'));
    const callback = f.bridge.onAction({ ...event, value });
    await query.entered;
    const stopping = f.bridge.stop();
    query.release();
    await Promise.all([stopping, callback]);
    assert.deepEqual(f.creations, []);
    assert.deepEqual(f.texts(event.messageId), []);
    assert.equal(f.calls.some(call => call.kind === 'patch'), false);
  });
}

for (const cwd of [undefined, '/not-in-a-workspace/repo']) {
  test(`help new ${cwd ? 'uses the current session cwd and refreshes when it changes' : 'explains a missing target'}`, async t => {
    const f = await setup(t, { state: { chats: { chat: cwd ? { sessionId: 's' } : {} } }, config: { enableFeishuCard: true } });
    f.sessions[0].cwd = cwd;
    await f.bridge.receive(message('help-cwd', '/help'));
    const { buttons, ...event } = menuEvent(f, 'help-cwd');
    const activate = items => f.bridge.onAction({ ...event, value: items.find(item => item.action === 'help-run' && item.id === 'new') });
    const original = JSON.stringify(menuReply(f, 'help-cwd').content);
    if (cwd) {
      assert.ok(original.includes(cwd));
      f.sessions[0].cwd += '-moved';
      assert.equal((await activate(buttons)).toast.type, 'info');
      await f.bridge.idle();
      assert.deepEqual(f.creations, []);
      assert.match(f.texts(event.messageId).at(-1), /操作目标已变化.*请重新确认/);
      assert.equal((await activate(patchedButtons(f, event.messageId))).toast.type, 'info');
      await f.bridge.idle();
      assert.deepEqual(f.creations, [{ cwd: `${cwd}-moved` }]);
      assert.match(f.texts(event.messageId).at(-1), /已新建并绑定会话/);
    } else {
      assert.match(original, /暂无可用的新建位置/);
      assert.equal((await activate(buttons)).toast.type, 'info');
      await f.bridge.idle();
      assert.deepEqual(f.creations, []);
      assert.match(f.texts(event.messageId).at(-1), /先用 \/workspaces/);
    }
  });
}

for (const [name, previous, description] of [
  ['none', undefined, /没有可恢复的切换前状态/],
  ['unbound', { workspaceId: 'empty', workspaceTitle: 'Empty' }, /恢复切换前未绑定会话的状态.*恢复工作区「Empty」/],
  ['bound', { sessionId: 'prior', sessionTitle: 'Prior session' }, /恢复切换前的会话「Prior session」/],
]) {
  test(`help back handles a ${name} previous binding`, async t => {
    const f = await setup(t, { state: { chats: { chat: { workspaceId: 'w', sessionId: 's', questionPrevious: previous } } }, config: { enableFeishuCard: true } });
    await f.bridge.receive(message('help-back-state', '/help', { chatType: 'p2p' }));
    const { buttons, ...event } = menuEvent(f, 'help-back-state');
    const click = value => f.bridge.onAction({ ...event, value });
    const latest = () => JSON.parse(f.calls.findLast(call => call.kind === 'patch').request.data.content);
    const back = card => cardButtonElements(card).find(item => item.behaviors[0].value.id === 'back');
    assert.equal((await click(buttons.find(item => item.id === 'questions'))).toast.type, 'info');
    await f.bridge.idle();
    assert.match(JSON.stringify(latest()), description);
    const action = back(latest());
    assert.equal(action.disabled, !previous);
    await click(action.behaviors[0].value);
    await f.bridge.idle();
    const state = (await f.readState()).chats.chat;
    if (!previous) {
      assert.equal(state.sessionId, 's');
      assert.match(f.texts(event.messageId).at(-1), /没有可恢复/);
      return;
    }
    assert.equal(state.sessionId, previous.sessionId);
    assert.equal(state.workspaceId, previous.workspaceId);
    assert.equal(state.questionPrevious, undefined);
    assert.match(f.texts(event.messageId).at(-1), previous.sessionId ? /已返回原会话/ : /已恢复为未绑定会话/);
    assert.equal(back(latest()).disabled, true);
    assert.ok(cardButtonElements(latest()).some(item => item.type === 'primary' && item.behaviors[0].value.id === 'questions'));
  });
}

test('help compact acknowledges before running and reuses the command result and busy feedback', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  await f.bridge.receive(message('help-compact', '/help'));
  const { buttons, ...event } = menuEvent(f, 'help-compact');
  const click = value => f.bridge.onAction({ ...event, value });
  await click(buttons.find(item => item.id === 'maintenance'));
  await f.bridge.idle();
  const patch = f.calls.findLast(call => call.kind === 'patch');
  assert.match(JSON.stringify(JSON.parse(patch.request.data.content)), /压缩会话「Session」的历史.*会话忙碌时跳过/);
  const compact = patchedButtons(f, event.messageId).find(item => item.id === 'compact');
  const executing = f.gate();
  let started = false;
  f.services.commands = { execute: async (agent, text) => {
    started = true;
    assert.equal(agent, f.agent);
    await executing.wait(text);
    return { result: { kind: 'success', text: '压缩完成' } };
  } };
  assert.equal((await click(compact)).toast.type, 'info');
  assert.equal(started, false);
  assert.equal(await executing.entered, '/compact');
  assert.deepEqual(f.texts(event.messageId), []);
  executing.release();
  await f.bridge.idle();
  assert.deepEqual(f.texts(event.messageId), ['压缩完成']);
  assert.equal(f.emojis(event.messageId).includes('Done'), true);

  f.agent.status = 'running';
  started = false;
  assert.equal((await click(compact)).toast.type, 'info');
  await f.bridge.idle();
  assert.equal(started, false);
  assert.match(f.texts(event.messageId).at(-1), /未执行：当前会话忙碌，不打断当前任务/);
  assert.deepEqual(f.calls.filter(call => call.kind === 'patch'), [patch]);

  f.agent.status = 'idle';
  f.services.commands.execute = async () => ({ result: { kind: 'error', text: '压缩失败' } });
  await click(compact);
  await f.bridge.idle();
  assert.match(f.texts(event.messageId).at(-1), /处理失败：压缩失败/);
  await f.bridge.receive(message('unbind-compact-target', '/unbind'));
  f.services.commands.execute = async () => assert.fail('a stale compact button must not execute');
  await click(compact);
  await f.bridge.idle();
  assert.match(f.texts(event.messageId).at(-1), /操作目标已变化.*请重新确认/);
  const refreshedCard = JSON.parse(f.calls.findLast(call => call.kind === 'patch').request.data.content);
  assert.ok(cardButtonElements(refreshedCard).some(item => item.type === 'primary' && item.behaviors[0].value.id === 'maintenance'));
  assert.match(JSON.stringify(refreshedCard), /压缩当前绑定会话的历史/);
  assert.deepEqual(f.texts('help-compact'), []);
  assert.deepEqual(f.prompts, []);
});

test('stopping during help compact suppresses the late command reply', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  await f.bridge.receive(message('help-compact-stop', '/help'));
  const { buttons, ...event } = menuEvent(f, 'help-compact-stop');
  const click = value => f.bridge.onAction({ ...event, value });
  await click(buttons.find(item => item.id === 'maintenance'));
  await f.bridge.idle();
  const executing = Promise.withResolvers();
  f.services.commands = { execute: (_agent, _text, _flags, signal) => {
    executing.resolve(signal);
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('host cancelled')), { once: true }));
  } };
  const compact = patchedButtons(f, event.messageId).find(item => item.id === 'compact');
  assert.equal((await click(compact)).toast.type, 'info');
  const signal = await executing.promise;
  await f.bridge.stop();
  await f.bridge.idle();
  assert.equal(signal.aborted, true);
  assert.deepEqual(f.texts(event.messageId), []);
  assert.equal(f.emojis(event.messageId).includes('Done'), false);
});

test('a failed help tab PATCH replies to the help card and the same button can retry', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  await f.bridge.receive(message('help-tab-retry', '/help'));
  const { buttons, ...event } = menuEvent(f, 'help-tab-retry');
  const value = buttons.find(button => button.action === 'help-tab' && button.id === 'questions');
  const click = () => f.bridge.onAction({ ...event, value });
  const patches = () => f.calls.filter(call => call.kind === 'patch');

  f.hooks.patch = () => ({ code: 722 });
  assert.equal((await click()).toast.type, 'info');
  assert.deepEqual(f.texts(event.messageId), []);
  await f.bridge.idle();
  assert.equal(patches().length, 1);
  assert.deepEqual(f.texts(event.messageId), ['帮助卡切换失败，请重试。']);
  assert.deepEqual(f.texts('help-tab-retry'), []);

  delete f.hooks.patch;
  assert.equal((await click()).toast.type, 'info');
  await f.bridge.idle();
  assert.deepEqual(patches().map(({ request }) => request.path.message_id), [event.messageId, event.messageId]);
  assert.ok(patchedButtons(f, event.messageId).some(button => button.action === 'help-open' && button.id === 'pending'));
  assert.deepEqual(f.texts(event.messageId), ['帮助卡切换失败，请重试。']);
  assert.equal(f.replies('help-tab-retry', 'interactive').length, 1);
});

test('stopping after a help tab ACK skips the delayed IM PATCH', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  await f.bridge.receive(message('help-tab-stop', '/help'));
  const { buttons, ...event } = menuEvent(f, 'help-tab-stop');
  const value = buttons.find(button => button.action === 'help-tab' && button.id === 'questions');
  assert.equal((await f.bridge.onAction({ ...event, value })).toast.type, 'info');
  assert.equal(f.calls.some(call => call.kind === 'patch'), false);
  await f.bridge.stop();
  await f.bridge.idle();
  assert.equal(f.calls.some(call => call.kind === 'patch'), false);
  assert.deepEqual(f.texts(event.messageId), []);
});

test('reconnecting drops queued help clicks and late failure replies from the old connection', async t => {
  const config = { appId: 'test-app', appSecret: 'first-secret', allowOpenIds: 'owner', enableFeishuCard: true };
  let connections = 0;
  const f = await setup(t, {
    start: false,
    makeExtras: ({ connection: _unused, ...extras }) => ({
      ...extras,
      readConfig: () => config,
      async connectFeishu() { connections++; return f.newConnection(); },
    }),
  });
  await f.bridge.start();
  await f.bridge.receive(message('help-reconnect', '/help'));
  const { buttons, ...event } = menuEvent(f, 'help-reconnect');
  const click = id => f.bridge.onAction({ ...event, value: buttons.find(button => button.id === id) });
  const pendingPatch = f.gate();
  f.hooks.patch = async () => {
    await pendingPatch.wait();
    return { code: 722 };
  };
  assert.equal((await click('questions')).toast.type, 'info');
  await pendingPatch.entered;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const queued = click('maintenance');
  t.mock.timers.tick(2400);
  assert.equal((await queued).toast.type, 'info');
  config.appSecret = 'second-secret';
  await f.bridge.reconfigure();
  assert.equal(connections, 2);
  pendingPatch.release();
  await f.bridge.idle();
  assert.deepEqual(f.calls.filter(call => call.kind === 'patch').map(call => call.request.path.message_id), [event.messageId]);
  assert.deepEqual(f.texts(event.messageId), []);
});

test('skips an interactive workspace list while the transport is unavailable', async t => {
  const f = await setup(t, { start: false, config: { enableFeishuCard: true } });
  await f.bridge.receive(message('offline-workspaces', '/workspaces'));
  assert.equal(f.replies('offline-workspaces', 'interactive').length, 0);
  assert.equal(f.calls.some(call => call.kind === 'card'), false);
});

test('a slow help shortcut acknowledges the click before delivering the new CardKit list', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await setup(t, { config: { enableFeishuCard: true, logLevel: 'DEBUG' } });
  await f.bridge.receive(message('slow-help', '/help'));
  const { buttons, ...event } = menuEvent(f, 'slow-help');
  const query = f.gate();
  f.services.sessionController.list = async () => { await query.wait(); return { items: f.sessions }; };
  const creation = f.gate();
  f.hooks.card = async request => {
    const entityId = `entity-${f.calls.length}`;
    await creation.wait(request);
    return ok({ card_id: entityId });
  };
  const result = f.bridge.onAction({ ...event, value: buttons.find(button => button.action === 'help-open' && button.id === 'sessions') });
  await query.entered;
  t.mock.timers.tick(2400);
  assert.match((await result).toast.content, /正在处理/);
  assert.equal(f.replies('slow-help', 'interactive').length, 1);
  assert.equal(f.calls.some(call => call.kind === 'card'), false);
  query.release();
  const created = await creation.entered;
  assert.equal(created.data.type, 'card_json');
  creation.release();
  await f.bridge.idle();
  assert.match(JSON.stringify(cardKitMenu(f, 'slow-help', 1).card), /选择会话/);
  assert.equal(f.calls.some(call => call.kind === 'patch'), false);
  const debug = (await readFile(join(f.dir, 'debug.log'), 'utf8')).trim().split('\n').map(JSON.parse);
  const trace = debug.filter(row => row.source === 'callback');
  assert.ok(trace.findIndex(row => row.stage === 'callback-response' && row.deferred) < trace.findIndex(row => row.stage === 'card-send-start'));
  assert.equal(trace.find(row => row.stage === 'callback-response').toast, 'info');
});

test('stopping the bridge while a help shortcut loads prevents a late CardKit list', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true, logLevel: 'DEBUG' } });
  await f.bridge.receive(message('help-before-stop', '/help'));
  const { buttons, ...event } = menuEvent(f, 'help-before-stop');
  const query = f.gate();
  f.services.sessionController.list = async () => { await query.wait(); return { items: f.sessions }; };
  const value = buttons.find(button => button.action === 'help-open' && button.id === 'sessions');
  const result = f.bridge.onAction({ ...event, value });
  await query.entered;
  const stop = f.bridge.stop();
  query.release();
  await Promise.all([stop, result]);
  await f.bridge.idle();
  assert.equal(f.replies('help-before-stop', 'interactive').length, 1);
  assert.equal(f.calls.some(call => ['card', 'cardUpdate', 'patch'].includes(call.kind)), false);
  assert.match(await readFile(join(f.dir, 'debug.log'), 'utf8'), /card-send-skipped/);
});

test('reports failed navigation or card action and falls back to text', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true, logLevel: 'DEBUG' } });
  f.hooks.reply = request => {
    if (request.path.message_id.startsWith('bad-menu') && request.data.msg_type === 'interactive') return { code: 722 };
    return ok({ message_id: `reply-${f.calls.length}` });
  };
  await f.bridge.receive(message('bad-menu', '/workspaces'));
  assert.match(f.texts('bad-menu')[0], /Workspace/);
  await f.bridge.receive(message('bad-menu-help', '/help'));
  assert.match(f.texts('bad-menu-help')[0], /\/resend/);
  await f.bridge.receive(message('menu', '/list'));
  const { buttons, event } = cardKitMenu(f, 'menu');
  f.services.sessionController.create = async () => { throw Object.assign(new Error('secret'), { code: 723 }); };
  const result = await f.bridge.onAction({ ...event, value: buttons.find(button => button.action === 'new') });
  assert.deepEqual(result.toast, { type: 'error', content: '操作失败，请重试。' });
  const log = await readFile(join(f.dir, 'activity.log'), 'utf8');
  assert.match(log, /"stage":"navigation-send","errorCode":722/);
  assert.match(log, /"stage":"navigation-action","errorCode":723/);
  assert.doesNotMatch(log, /secret/);
  f.hooks.cardUpdate = () => {
    throw Object.assign(new Error('secret'), { response: { status: 429, data: { code: 724 }, headers: { 'x-request-id': 'request-724', authorization: 'secret' } } });
  };
  const refresh = buttons.find(button => button.action === 'refresh');
  assert.equal((await f.bridge.onAction({ ...event, value: refresh })).toast.type, 'info');
  await f.bridge.idle();
  f.hooks.cardUpdate = () => { throw { response: { status: 500, headers: { 'x-tt-logid': 'trace-500' } } }; };
  assert.equal((await f.bridge.onAction({ ...event, value: refresh })).toast.type, 'info');
  await f.bridge.idle();
  const debug = await readFile(join(f.dir, 'debug.log'), 'utf8');
  assert.doesNotMatch(debug, /secret|authorization/);
  const failures = debug.trim().split('\n').map(JSON.parse).filter(row => row.stage === 'card-send-result' && row.failed);
  assert.ok(failures.some(row => row.businessCode === 722));
  assert.ok(failures.some(row => row.businessCode === 724 && row.httpStatus === 429 && row.requestId === 'request-724'));
});

test('handles plain commands, filters internal sessions, and creates a session from the current cwd', async t => {
  const f = await setup(t, { state: {} });
  f.sessions.push(
    { sessionId: 'automatic', cwd: 'C:/Repos/Projected', projections: { values: { title: ' Projected title ' } } },
    { sessionId: 'alternate', cwd: '/', projections: { values: { sessionTitle: ' Alternate title ' } } },
    { sessionId: 'basenamed', cwd: 'C:\\Repos\\Directory\\' },
    { sessionId: 'root', cwd: '/' },
    { sessionId: 'untitled-long-identifier' },
    { sessionId: 'exclude-subagent', origin: 'subagent' },
    { sessionId: 'exclude-parented', parentSessionId: 's' },
    { sessionId: 'exclude-blank', blank: true },
  );
  const command = async text => {
    const id = `command-${f.calls.length}`;
    await f.bridge.receive(message(id, text));
    return f.texts(id)[0];
  };
  assert.match(await command('/status'), /还没有绑定/);
  assert.match(await command('/new'), /先用/);
  assert.match(await command('/help'), /\/resend/);
  assert.match(await command('/not-a-command'), /命令不可用/);
  assert.match(await command('/use'), /没有这个工作区/);
  assert.match(await command('/switch 99'), /没有这个会话/);
  const sessions = await command('/list');
  assert.match(sessions, /Projected title/);
  assert.match(sessions, /Alternate title/);
  assert.match(sessions, /Directory/);
  assert.match(sessions, /untitled/);
  assert.doesNotMatch(sessions, /exclude-/);
  assert.match(await command('/switch Projected title'), /会话：Projected title/);
  assert.match(await command('/new'), /created-session/);
  assert.deepEqual(f.creations, [{ cwd: 'C:/Repos/Projected' }]);
  assert.match(await command('/unbind'), /已解除/);
  assert.match(await command('/use 1'), /绑定唯一会话/);
  f.agent.status = 'running';
  assert.match(await command('/status'), /正在回复/);
  f.services.sessionController.create = async () => ({ agent: { id: 'agent-id' } });
  assert.match(await command('/new'), /agent-id/);
  f.services.sessionController.create = async () => ({});
  assert.match(await command('/new'), /没有得到新会话编号/);
  assert.match(await command('/use Empty'), /没有可继续的会话/);
  assert.match(await command('ordinary unbound text'), /还没有绑定会话/);
  assert.equal(f.prompts.length, 0);
});

test('prevents unauthorized, app and unmentioned group inputs from reaching the host', async t => {
  const f = await setup(t, { config: { groupReplyAll: false, injectSender: true } });
  await f.bridge.receive(message('', 'missing message id'));
  await f.bridge.receive(message('missing-chat', 'ignored', { chatId: '' }));
  await f.bridge.receive(message('app', 'ignored', { senderType: 'app' }));
  await f.bridge.receive(message('group', 'ignored', { chatType: 'group' }));
  const openId = 'ou_example0123456789';
  await f.bridge.receive(message('denied', 'secret of untrusted sender', { openId, userId: 'private-sender' }));
  await f.bridge.receive(message('unknown', 'ignored', { openId: '', messageType: undefined }));
  assert.equal(f.prompts.length, 0);
  const cardElements = id => f.replies(id, 'interactive').map(({ request }) => JSON.parse(request.data.content).body.elements);
  assert.deepEqual(cardElements('denied'), [[{
    tag: 'markdown', content: `用户未授权。\n需要您把这个 open_id 加到插件配置 allowOpenIds：\`${openId}\``,
  }]]);
  assert.match(cardElements('unknown')[0][0].content, /没有可用的 open_id/);
  const deniedLog = await readFile(join(f.dir, 'unauthorized.log'), 'utf8');
  assert.match(deniedLog, /private-sender/);
  const activity = await readFile(join(f.dir, 'activity.log'), 'utf8');
  assert.doesNotMatch(activity, /secret of untrusted sender|private-sender/);
  const allowed = message('allowed', '@_user_1 group request', { chatType: 'group', mentions: [{ key: '@_user_1' }] });
  await Promise.all([f.bridge.receive(allowed), f.bridge.receive(allowed)]);
  assert.equal(f.prompts.length, 1);
  assert.match(f.prompts[0].content[0].text, /group request$/);
  assert.doesNotMatch(f.prompts[0].content[0].text, /@_user_1/);
});

const png = Buffer.from('89504e470d0a1a0a', 'hex');

test('admission stages files, recognizes image bytes, and rejects invalid or oversized input', async t => {
  const f = await setup(t, { config: { injectSender: true } });
  const staged = [];
  f.services.fileUploads = { async uploadStream({ sessionId, data, name, signal }) {
    for await (const chunk of data) staged.push({ sessionId, chunk: Buffer.from(chunk), name, aborted: signal.aborted });
    return { receiptId: 'receipt-1' };
  } };
  const file = (id, key, name) => message(id, '', { messageType: 'file', content: { file_key: key, file_name: name } });
  const image = (id, key) => message(id, '', { messageType: 'image', content: { image_key: key } });
  f.hooks.download = ({ path }) => {
    if (path.file_key === 'png') return png;
    if (path.file_key === 'large') return Buffer.alloc(20 * 1024 * 1024 + 1);
    return Buffer.from('binary attachment');
  };
  await f.bridge.receive(image('picture', 'png'));
  assert.equal(f.prompts[0].content[0].type, 'text');
  assert.deepEqual(f.prompts[0].content[1], { type: 'image', name: 'image', mediaType: 'image/png', data: png.toString('base64') });
  await f.bridge.receive(file('file-picture', 'png', 'renamed.bin'));
  await f.bridge.receive(file('valid', 'bin', 'notes.bin'));
  assert.deepEqual(staged, [{ sessionId: 's', chunk: Buffer.from('binary attachment'), name: 'notes.bin', aborted: false }]);
  f.claim(0, 1);
  await f.end(1);
  assert.equal(f.prompts[1].content[1].name, 'renamed.bin');
  f.claim(1, 2);
  await f.end(2);
  assert.deepEqual(f.prompts[2].content[1], { type: 'file', receiptId: 'receipt-1' });
  await f.bridge.receive(image('bad-type', 'bin'));
  assert.match(f.texts('bad-type')[0], /不是 PNG/);
  await f.bridge.receive(file('too-big', 'large', 'large.bin'));
  assert.match(f.texts('too-big')[0], /文件超过 20MB/);
  delete f.services.fileUploads;
  await f.bridge.receive(file('no-upload', 'bin', 'notes.bin'));
  assert.match(f.texts('no-upload')[0], /没有文件上传服务/);
  await f.bridge.receive(message('empty', ''));
  assert.match(f.texts('empty')[0], /没有文本、图片或文件/);
  assert.equal(f.prompts.length, 3);
});

test('replays only the failed attachment and keeps earlier delivery receipts across restart', async t => {
  const f = await setup(t);
  f.services.attachments = {
    readImage: async () => ({ data: png.toString('base64') }),
    async *readFileStream(attachment) {
      yield Buffer.from(attachment.name);
      yield Buffer.from(' attachment');
    },
  };
  const uploads = [];
  const readUpload = async stream => {
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
  };
  f.hooks.image = async request => {
    assert.deepEqual(await readUpload(request.data.image), png);
    uploads.push('picture');
    return { image_key: 'picture-key' };
  };
  let failFile = true;
  f.hooks.file = async request => {
    uploads.push((await readUpload(request.data.file)).toString());
    if (failFile) return { code: 721 };
    return { file_key: 'file-key' };
  };
  await f.bridge.receive(message('source'));
  f.claim(0, 1);
  goal(f, 'create');
  goal(f, 'complete');
  f.answer(1, 'final response', { parts: [
    { type: 'image', attachment: { id: 'picture', name: 'picture.png' } },
    { type: 'file', attachment: { id: 'document', name: 'file.txt' } },
  ] });
  await f.end(1);
  const { outbox: [record] } = await f.readState();
  assert.equal(record.resultSent, true);
  assert.equal(record.sentAttachments.length, 1);
  assert.equal(f.bridge.diagnostics().deliveryFailures, 1);
  assert.ok(!f.emojis('source').includes('Done'));
  await f.bridge.stop();
  await f.startBridge().start();
  failFile = false;
  await f.bridge.receive(message('denied-replay', `/resend ${record.requestId}`, { openId: 'other' }));
  assert.match(f.texts('denied-replay')[0], /没有可重发/);
  await f.bridge.receive(message('replay', '/resend source'));
  await f.bridge.idle();
  assert.deepEqual(uploads, ['picture', 'file.txt attachment', 'file.txt attachment']);
  assert.equal(f.replies('source', 'image').length, 1);
  assert.equal(f.replies('source', 'file').length, 1);
  assert.equal(f.texts('source').filter(text => text.startsWith('final response')).length, 1);
  assert.equal(f.prompts.length, 1);
  assert.ok(f.emojis('source').includes('Done'));
  await f.bridge.receive(message('replay-again', '/resend'));
  assert.equal(f.texts('source').filter(text => text.startsWith('final response')).length, 2);
  assert.equal(uploads.length, 3);
});

for (const [mode, expected] of [
  ['unbound', /还没有绑定/],
  ['no-service', /没有斜杠命令服务/],
  ['busy', /会话忙碌/],
  ['no-agent', /会话还没打开/],
  ['unknown', /不可用/],
  ['failed', /压缩出错/],
  ['empty-result', /命令执行失败/],
  ['success', /压缩完成/],
  ['empty-success', /已执行/],
]) {
  test(`/compact reports ${mode} with the correct reaction lifecycle`, async t => {
    const f = await setup(t, mode === 'unbound' ? { state: {} } : {});
    f.agent.status = mode === 'busy' ? 'running' : 'idle';
    f.services.agents = mode === 'no-agent' || mode === 'empty-success' ? undefined : f.services.agents;
    if (mode === 'empty-success') f.services.fileUploads = { resolveAgent: async id => {
      assert.equal(id, 's');
      return f.agent;
    } };
    const flushes = [];
    f.services.sessions = { flush: async session => {
      flushes.push(session);
      throw new Error('best-effort flush');
    } };
    let calls = 0;
    if (mode !== 'no-service') f.services.commands = { execute: async (agent, raw, flags, signal) => {
      ++calls;
      assert.equal(agent, f.agent);
      assert.equal(raw, '/compact detail');
      assert.deepEqual(flags, []);
      assert.equal(signal.aborted, false);
      if (mode === 'unknown') return undefined;
      if (mode === 'failed') return { result: { kind: 'error', text: '压缩出错' } };
      if (mode === 'empty-result') return {};
      if (mode === 'empty-success') return { result: { kind: 'success' } };
      return { result: { kind: 'success', text: '压缩完成' } };
    } };
    await f.bridge.receive(message('compact', '/compact detail'));
    await f.bridge.idle();
    assert.match(f.texts('compact')[0], expected);
    assert.equal(calls, ['unbound', 'no-service', 'busy', 'no-agent'].includes(mode) ? 0 : 1);
    assert.equal(f.emojis('compact').includes('Done'), ['success', 'empty-success'].includes(mode));
    assert.equal(flushes.length, ['failed', 'empty-result', 'success', 'empty-success'].includes(mode) ? 1 : 0);
    assert.equal(f.prompts.length, 0);
  });
}

for (const cause of ['timeout', 'stop']) {
  test(`/compact ${cause} cancels waiting without a Done or model rerun`, async t => {
    const f = await setup(t, { config: { compactTimeoutSeconds: cause === 'timeout' ? 1 : 0 } });
    const executing = Promise.withResolvers();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    f.services.commands = { execute: async (_agent, _raw, _flags, signal) => {
      executing.resolve(signal);
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('host cancelled')), { once: true }));
    } };
    const work = f.bridge.receive(message('compact', '/compact'));
    const signal = await executing.promise;
    assert.equal(signal.aborted, false);
    if (cause === 'timeout') t.mock.timers.tick(1000);
    else await f.bridge.stop();
    await work;
    await f.bridge.idle();
    assert.equal(signal.aborted, true);
    assert.equal(f.emojis('compact').includes('Done'), false);
    assert.equal(f.prompts.length, 0);
    if (cause === 'timeout') assert.match(f.texts('compact')[0], /实际压缩结果需在 DSH 会话中查看/);
    else assert.deepEqual(f.texts('compact'), []);
  });
}

test('finalizes after late progress creation without delaying delivery on progress creation', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const progress = f.gate();
  const result = f.gate();
  f.hooks.card = async request => {
    await progress.wait(request);
    return ok({ card_id: 'late-card' });
  };
  f.hooks.reply = async request => {
    if (request.data.content.includes('FINAL_RESPONSE')) await result.wait(request);
    return ok({ message_id: `reply-${f.calls.length}` });
  };
  await f.bridge.receive(message('source'));
  const progressRequest = await progress.entered;
  assert.match(progressRequest.data.data, /已排队/);
  f.claim(0, 1);
  goal(f, 'resume');
  goal(f, 'complete');
  f.answer(1, 'FINAL_RESPONSE');
  f.emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
  const replyRequest = await result.entered;
  assert.equal(replyRequest.path.message_id, 'source');
  assert.equal(f.calls.filter(call => call.kind === 'cardUpdate').length, 0);
  result.release();
  progress.release();
  await f.bridge.idle();
  const cardUpdates = f.calls.filter(call => call.kind === 'cardUpdate');
  assert.equal(cardUpdates.length, 1);
  assert.match(cardUpdates[0].request.data.card.data, /处理完成/);
  assert.ok(f.emojis('source').includes('Done'));
  const [{ card }] = (await f.readState()).outbox;
  assert.equal(card.cardId, 'late-card');
  assert.equal(card.closed, true);
});

test('records progress creation, update, and finalization errors with sanitized diagnostics', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  f.hooks.card = () => ({ code: 724, msg: 'private transport detail' });
  await f.bridge.receive(message('failed-card'));
  f.claim(0, 1);
  f.answer(1, 'first final');
  await f.end(1);
  assert.equal(f.bridge.diagnostics().lastProgressErrorCode, 724);
  assert.match(JSON.stringify(f.replies('failed-card', 'interactive')), /first final/);
  delete f.hooks.card;
  await f.bridge.receive(message('source'));
  await f.bridge.idle();
  f.claim(1, 2);
  f.hooks.cardUpdate = () => { throw new Error('private transport detail'); };
  f.emit('assistant/message', { turn: 2, message: { channel: 'commentary', content: [{ type: 'text', text: 'Public update' }] } });
  f.emit('assistant/message', { turn: 2, message: { channel: 'analysis', content: [{ type: 'text', text: 'Private reasoning' }] } });
  t.mock.timers.tick(1500);
  await f.bridge.idle();
  assert.equal(f.bridge.diagnostics().lastProgressErrorCode, 'TRANSPORT_ERROR');
  f.hooks.cardUpdate = () => ({ code: 725, msg: 'private transport detail' });
  await f.end(2, 'cancelled');
  const diagnostics = f.bridge.diagnostics();
  assert.equal(diagnostics.progressFailures, 3);
  assert.equal(diagnostics.lastProgressErrorCode, 725);
  const activity = await readFile(join(f.dir, 'activity.log'), 'utf8');
  assert.match(activity, /progress-create/);
  assert.match(activity, /progress-update/);
  assert.match(activity, /progress-final/);
  assert.doesNotMatch(activity, /private transport detail|Private reasoning/);
  assert.match(JSON.stringify(f.replies('source', 'interactive')), /处理未完成/);
});

test('uses an owner-bound replay card after failed result delivery and falls back if the card itself fails', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true, progressStyle: 'none' } });
  let failResult = true;
  let failCard = false;
  f.hooks.reply = request => {
    if (failResult && request.data.content.includes('RESULT')) throw new Error('unavailable');
    if (failCard && request.data.msg_type === 'interactive') throw new Error('card unavailable');
    return ok({ message_id: `reply-${f.calls.length}` });
  };
  await f.bridge.receive(message('source'));
  f.claim(0, 1);
  await f.bridge.idle();
  f.answer(1);
  await f.end(1);
  const [, replayCard] = f.replies('source', 'interactive');
  const [value] = cardButtons(JSON.parse(replayCard.request.data.content));
  const action = { messageId: `reply-${f.calls.indexOf(replayCard) + 1}`, chatId: 'chat', openId: 'owner', value };
  assert.equal((await f.bridge.onAction({ ...action, value: { ...value, id: 'wrong' } })).toast.type, 'error');
  failResult = false;
  assert.equal((await f.bridge.onAction({ ...action, value: { ...value, id: 'source' } })).toast.type, 'success');
  assert.equal(f.bridge.diagnostics().deliveryFailures, 1);
  assert.equal(f.prompts.length, 1);
  const successful = f.replies('source', 'interactive').at(-1).request;
  assert.match(successful.data.content, /RESULT/);
  assert.equal(successful.data.uuid, f.replies('source', 'interactive')[0].request.data.uuid);
  await f.bridge.receive(message('second'));
  f.claim(1, 2);
  f.answer(2);
  failResult = true;
  failCard = true;
  await f.end(2);
  assert.match(f.texts('second')[0], /重发未送达内容/);
  assert.equal(f.calls.filter(call => call.kind === 'card').length, 0);
});

for (const [label, receipt] of [['missing', {}], ['blank', { message_id: '  \t' }]]) {
  test(`a ${label} replay card receipt triggers a text fallback for the same result`, async t => {
    const f = await setup(t, { config: { enableFeishuCard: true, progressStyle: 'none' } });
    f.hooks.reply = request => {
      if (request.data.content.includes('RESULT')) throw new Error('unavailable');
      if (request.data.msg_type === 'interactive') return ok(receipt);
      return ok({ message_id: `reply-${f.calls.length}` });
    };
    await f.bridge.receive(message('source'));
    f.claim(0, 1);
    f.answer(1);
    await f.end(1);
    const [record] = (await f.readState()).outbox;
    assert.match(f.replies('source', 'interactive').at(-1).request.data.content, /重发结果/);
    assert.equal(f.texts('source').length, 1);
    assert.ok(f.texts('source')[0].includes(`/resend ${record.requestId}`));
    const activity = await readFile(join(f.dir, 'activity.log'), 'utf8');
    const failed = activity.trim().split('\n').map(JSON.parse).filter(entry => entry.stage === 'replay-card');
    assert.equal(failed.length, 1);
    assert.equal(failed[0].failed, true);
    assert.equal(failed[0].requestId, record.requestId);
  });
}

test('command timeouts and signals are logged separately from user stops and explicit tool errors', async t => {
  const f = await setup(t);
  await f.bridge.receive(message('commands'));
  f.claim(0, 1);
  for (const [id, content] of [['signal', '[killed by signal: SIGTERM]'], ['timeout', '[timed out after 30ms]'], ['stop', '[stopped: user]'], ['explicit', 'failed']]) {
    f.emit('tool/call', { turn: 1, name: 'bash', callId: id });
    f.emit('tool/result', { turn: 1, message: { toolCallId: id, content, isError: id === 'explicit' } });
  }
  f.answer(1);
  await f.end(1);
  const logs = (await readFile(join(f.dir, 'activity.log'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(logs.filter(row => row.kind === 'tool-failed').map(row => [row.toolCallId, row.errorCode]), [
    ['signal', 'TOOL_TERMINATED'], ['timeout', 'TOOL_TIMEOUT'], ['explicit', 'TOOL_ERROR'],
  ]);
});

test('keeps bounded public commentary and tool progress while preserving the final answer only', async t => {
  const f = await setup(t);
  await f.bridge.receive(message('source'));
  f.claim(0, 1);
  f.emit('tool/call', { turn: 1, name: 'missing id' });
  f.emit('tool/call', { turn: 1, callId: 'explicit', arguments: '{"command":"ls --token abc123","workdir":"/repo"}', step: 1 });
  f.emit('tool/call', { turn: 1, callId: 'unstructured', name: 'inspect', arguments: 'unstructured input' });
  f.emit('tool/result', { turn: 1, error: true, message: { toolCallId: 'explicit', content: '[exit code: -1]' } });
  f.emit('tool/result', { turn: 1, message: { toolCallId: 'unstructured', isError: true } });
  f.emit('tool/result', { turn: 1, message: { toolCallId: 'passed', content: '[exit code: 0]' } });
  f.emit('tool/result', { turn: 1, message: { toolCallId: 'empty' } });
  f.answer(1, 'First sentence. discard this.', { channel: 'commentary' });
  f.answer(1, 'First sentence. duplicate summary', { channel: 'commentary' });
  f.answer(1, '```\nprivate code\n```', { channel: 'commentary' });
  f.answer(1, 'Hidden analysis', { channel: 'analysis' });
  f.answer(1, 'Private channel', { channel: 'private' });
  f.emit('assistant/message', { turn: 1, message: { content: [] } });
  f.emit('assistant/message', { turn: 1 });
  f.emit('assistant/message', { turn: 1, data: {}, message: { content: [
    { type: 'text', text: 'Working on tools.' },
    { type: 'tool-call', id: 'tool-id', arguments: { description: 'Public description', cwd: '/project' } },
    { type: 'tool-call', toolCallId: 'toolCallId', name: 'read', arguments: '{"file_path":"/project/file"}' },
    { type: 'tool-call', callId: 'callId', name: 'glob', arguments: { pattern: '*.js' } },
    { type: 'tool-call' },
  ] } });
  f.answer(1, 'Final answer');
  await f.end(1);
  const [{ summary }] = (await f.readState()).outbox;
  assert.deepEqual(summary.thinking.map(item => item.text), ['First sentence.', 'Working on tools.']);
  assert.deepEqual(summary.tools.map(tool => [tool.id, tool.status]), [
    ['explicit', '失败'], ['unstructured', '失败'], ['passed', '完成'], ['empty', '完成'],
    ['tool-id', '未报告结果'], ['toolCallId', '未报告结果'], ['callId', '未报告结果'],
  ]);
  assert.equal(summary.tools[0].cwd, '/repo');
  assert.equal(summary.tools[0].exitCode, -1);
  assert.equal(summary.tools[1].result, '工具报告错误');
  assert.equal(summary.tools[2].exitCode, 0);
  assert.equal(summary.tools[3].result, '已报告结果');
  assert.match(f.texts('source')[0], /^Final answer\n/);
  assert.doesNotMatch(JSON.stringify(summary), /abc123|discard this|private code|Hidden analysis|Private channel/);
  f.bridge.onStream({ agent: { id: 's' }, frame: { type: 'start', turn: 2 } });
  for (let index = 0; index < 202; ++index) {
    f.emit('tool/call', { turn: 2, callId: `tool-${index}`, arguments: { query: 'query' } });
    f.answer(2, `Step ${index}.`, { channel: 'commentary' });
  }
  f.emit('tool/result', { turn: 2, message: { toolCallId: 'explicit', content: '' } });
  await f.end(2, 'cancelled');
  const capped = (await f.readState()).outbox[1].summary;
  assert.equal(capped.tools.length, 200);
  assert.equal(capped.thinking.length, 200);
  assert.equal(capped.totals.tools, 209);
  assert.equal(capped.totals.thinking, 204);
  assert.equal(capped.tools[0].id, 'tool-2');
  assert.equal(capped.tools.at(-1).status, '取消 / 未报告结果');
  assert.equal(capped.thinking[0].text, 'Step 2.');
});

test('public summary utilities preserve visible text and redact before truncation', () => {
  const unsafe = {
    token: 'secret-token', payload: '{"nested":[{"pwd":"first-secret"},12,null]}', depth: {},
    details: 'Authorization: Bearer auth-credential\npassword="sesame" URL=https://me:pass@example.com/?q=raw&safe=visible --api-key CLI_SECRET ghp_123_GIT',
  };
  let deep = unsafe.depth;
  for (let depth = 0; depth < 33; ++depth) deep = deep.next = {};
  const safe = safeSummary(unsafe, 4000);
  assert.match(safe, /REDACTED/);
  assert.match(safe, /OMITTED/);
  assert.doesNotMatch(safe, /secret-token|first-secret|auth-credential|sesame|me:pass|=raw|=visible|CLI_SECRET|123_GIT/);
  assert.equal(safeSummary('password=sesame', 14), 'password=[REDA…');
  assert.equal(safeSummary(null), '');
  assert.equal(safeSummary('12'), '12');
  assert.equal(safeSummary('[1,2]'), '[1,2]');
  assert.equal(textOf([false, 'first', { type: 'text-delta' }, { type: 'text-delta', text: ' ' },
    { type: 'block-end', block: { text: 'second' } }, { type: 'reasoning-delta', text: 'hidden' },
    { type: 'tool-call-delta', text: 'hidden' }, { type: 'tool-call', text: 'hidden' }, { delta: ' ' },
    { content: [{ type: 'text', text: 'last' }, { type: 'text' }] }, { type: 'text', text: 0 },
  ]), 'first second last');
  assert.equal(reasoningOf({ type: 'reasoning-delta', text: 'primary', delta: 'secondary' }), 'primary');
  assert.equal(reasoningOf({ type: 'reasoning-delta', delta: 'secondary' }), 'secondary');
  assert.equal(reasoningOf({ type: 'reasoning-delta' }), '');
  assert.equal(reasoningOf(), '');
});

test('uses cached workspace and session query metadata when Host lookups fail', async t => {
  const f = await setup(t, { start: false });
  let workspaceFailure = true;
  let queryFailure = true;
  f.services.workspaceRegistry.list = () => {
    if (workspaceFailure) throw new Error('workspace unavailable');
    return [{ id: 'w', path: '/repo/Cached' }, { id: 'unknown' }];
  };
  f.services.sessionController.list = async () => { throw 'list unavailable'; };
  f.services.sessionQuery = { async listSessions() {
    if (queryFailure) throw 'query unavailable';
    return [{ header: { id: 's', title: 'Recovered title', cwd: '/repo/Cached/' }, updatedAt: '2026-01-01T00:00:00Z' }];
  } };
  await f.bridge.start();
  assert.match(f.log[0].text, /启动时读取工作区失败/);
  assert.ok(f.log.some(({ text }) => text.includes('启动时读取会话失败')));
  await f.bridge.receive(message('empty-workspaces', '/ws'));
  assert.match(f.texts('empty-workspaces')[0], /没有工作区/);
  workspaceFailure = false;
  queryFailure = false;
  await f.bridge.receive(message('workspaces', '/ws'));
  assert.match(f.texts('workspaces')[0], /\/repo\/Cached/);
  assert.match(f.texts('workspaces')[0], /unknown/);
  await f.bridge.receive(message('sessions', '/sessions'));
  assert.match(f.texts('sessions')[0], /Recovered title.*\n.*2026-01-01 08:00:00/);
  queryFailure = true;
  workspaceFailure = true;
  await f.bridge.receive(message('cached', '/list'));
  assert.match(f.texts('cached')[0], /Recovered title/);
  let lookups = 0;
  f.services.agents.get = () => {
    if (++lookups === 1) throw new Error('agent not loaded');
    return f.agent;
  };
  f.services.sessions = { flush: async () => { throw new Error('flush failed'); } };
  await f.bridge.receive(message('prompt'));
  assert.equal((await f.readState()).pending[0].metadata.workspace, 'Cached');
  assert.equal(f.prompts.length, 1);
});

test('continues queued operations after transient state and activity storage failures', async t => {
  const f = await setup(t);
  const activity = join(f.dir, 'activity.log');
  const rotated = activity + '.1';
  await writeFile(activity, 'x'.repeat(256 * 1024 + 1));
  await mkdir(rotated);
  const temporary = f.statePath + '.tmp';
  await mkdir(temporary);
  const first = f.bridge.receive(message('first', '/help'));
  const failed = assert.rejects(first, /EISDIR/);
  await failed;
  assert.equal(f.texts('first').length, 0);
  await rm(temporary, { recursive: true });
  await rm(rotated, { recursive: true });
  await f.bridge.receive(message('second', '/help'));
  assert.match(f.texts('second')[0], /查看命令/);
  assert.ok((await readFile(rotated, 'utf8')).length > 256 * 1024);
  await rm(activity);
  await mkdir(activity);
  f.hooks.reply = () => { throw 'transport offline'; };
  await f.bridge.receive(message('failed-reply', '/help'));
  assert.ok(f.log.some(({ level, text }) => level === 'error' && text.includes('transport offline')));
  await rm(activity, { recursive: true });
  delete f.hooks.reply;
  await f.bridge.receive(message('third', '/status'));
  assert.match(f.texts('third')[0], /会话：s/);
  assert.match(await readFile(activity, 'utf8'), /"messageId":"third"/);
});

test('background delivery persistence failure leaves earlier state intact and permits later requests', async t => {
  const f = await setup(t);
  const before = await f.readState();
  await f.bridge.receive(message('first'));
  f.claim(0, 1);
  const temporary = f.statePath + '.tmp';
  await mkdir(temporary);
  f.answer(1, 'will be retained in memory');
  f.emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
  await assert.rejects(f.bridge.idle(), /EISDIR/);
  assert.deepEqual((await f.readState()).outbox, before.outbox ?? []);
  assert.equal(f.texts('first').length, 0);
  assert.ok(f.log.some(({ text }) => text.includes('BRIDGE_BACKGROUND_ERROR')));
  await rm(temporary, { recursive: true });
  await f.bridge.receive(message('resend', '/resend first'));
  assert.match(f.texts('first')[0], /will be retained in memory/);
  assert.equal(f.prompts.length, 1);
});

test('revokes an owned request while reply metadata is outstanding', async t => {
  const f = await setup(t);
  const metadata = f.gate();
  f.services.llm = { resolveModelInfo: async () => {
    await metadata.wait();
    return { context: { contextWindow: 100 } };
  } };
  await f.bridge.receive(message('owned'));
  f.claim(0, 1);
  f.emit('assistant/message', { turn: 1, message: {
    channel: 'final', source: { provider: 'example', model: 'model' },
    content: [{ type: 'text', text: 'visible only while owned' }],
  } });
  f.emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
  await metadata.entered;
  f.emit('user/message', { source: { kind: 'user', rpcId: 'desktop' } });
  metadata.release();
  await f.bridge.idle();
  assert.equal(f.texts('owned').length, 0);
  assert.equal(f.bridge.diagnostics().retainedResults, 0);
  assert.deepEqual((await f.readState()).outbox, []);
  await f.bridge.stop();
  await f.startBridge().start();
  await f.bridge.receive(message('resend-after-restart', '/resend owned'));
  assert.match(f.texts('resend-after-restart')[0], /没有可重发/);
  assert.equal(f.texts('owned').length, 0);
});

test('a later turn keeps its card and result while earlier delivery is still in flight', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const earlier = f.gate();
  const later = Promise.withResolvers();
  f.hooks.reply = async request => {
    if (request.data.content.includes('OLDER_RESULT')) await earlier.wait();
    if (request.data.content.includes('NEWER_RESULT')) later.resolve();
    return ok({ message_id: `reply-${f.calls.length}` });
  };
  await f.bridge.receive(message('source'));
  await f.bridge.idle();
  f.claim(0, 1);
  f.answer(1, 'OLDER_RESULT');
  f.emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
  await earlier.entered;
  f.bridge.onStream({ agent: { session: { id: 's' } }, frame: { type: 'start', turn: 2 } });
  f.answer(2, 'NEWER_RESULT');
  f.emit('turn/end', { turn: 2, reason: { kind: 'completed' } });
  await later.promise;
  earlier.release();
  await f.bridge.idle();
  const { outbox } = await f.readState();
  assert.deepEqual(outbox.map(record => [record.turn, record.text, record.delivered]), [
    [1, 'OLDER_RESULT', true], [2, 'NEWER_RESULT', true],
  ]);
  assert.equal(outbox[0].card.cardId, outbox[1].card.cardId);
  assert.equal(f.prompts.length, 1);
});

test('revokes a generated attachment after reading begins and does not send its bytes', async t => {
  const f = await setup(t);
  const file = f.gate();
  f.services.attachments = { async *readFileStream() {
    await file.wait();
    yield Buffer.from('never sent');
  } };
  await f.bridge.receive(message('source'));
  f.claim(0, 1);
  f.answer(1, 'text was sent', { parts: [{ type: 'file', attachment: { id: 'slow', name: 'slow.bin' } }] });
  f.emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
  await file.entered;
  f.emit('user/message', { source: { kind: 'user', rpcId: 'desktop' } });
  file.release();
  await f.bridge.idle();
  assert.match(f.texts('source')[0], /^text was sent/);
  assert.equal(f.calls.filter(call => call.kind === 'file').length, 0);
  assert.equal((await f.readState()).outbox[0].delivered, undefined);
});

test('rejects a generated file stream over the attachment bound while preserving the delivered text', async t => {
  const f = await setup(t);
  f.services.attachments = { async *readFileStream() {
    yield Buffer.alloc(20 * 1024 * 1024);
    yield Buffer.from('overflow');
  } };
  await f.bridge.receive(message('source'));
  f.claim(0, 1);
  f.answer(1, 'delivered text', { parts: [{ type: 'file', attachment: { id: 'large', name: 'large.bin' } }] });
  await f.end(1);
  assert.match(f.texts('source')[0], /^delivered text/);
  assert.match(f.texts('source')[1], /重发未送达内容/);
  assert.equal(f.calls.filter(call => call.kind === 'file').length, 0);
  assert.equal((await f.readState()).outbox[0].resultSent, true);
});

test('bounds recent results and deduplication state when persisted history is already full', async t => {
  const previous = Array.from({ length: 30 }, (_, index) => ({
    requestId: `previous-${index}`, messageId: `result-${index}`, chatId: 'chat', openId: 'owner', sessionId: 's', text: 'saved answer',
  }));
  const seen = Array.from({ length: 1000 }, (_, index) => `id-${index}`);
  const interrupted = Array.from({ length: 100 }, (_, index) => ({
    messageId: `old-${index}`, chatId: 'elsewhere', openId: 'owner', reason: 'older interruption',
  }));
  const f = await setup(t, { state: { ...stateWithBinding, outbox: previous, seen, interrupted, pending: [
    { requestId: 'uncertain', messageId: 'uncertain', chatId: 'chat', openId: 'owner', sessionId: 's', dispatched: true },
  ] } });
  assert.equal(f.bridge.diagnostics().interruptedRequests, 100);
  await f.bridge.receive(message('new'));
  f.claim(0, 1);
  f.answer(1, 'new answer');
  await f.end(1);
  const state = await f.readState();
  assert.equal(state.outbox.length, 30);
  assert.equal(state.outbox[0].requestId, 'previous-1');
  assert.equal(state.outbox.at(-1).messageId, 'new');
  assert.equal(state.seen.length, 1000);
  assert.equal(state.seen[0], 'id-1');
  assert.equal(state.seen.at(-1), 'new');
  assert.equal(state.interrupted[0].messageId, 'old-1');
});

test('connects with current config, restarts on credential change, and invalidates the previous card menu', async t => {
  const credentials = { allowOpenIds: 'owner,ou_owner', enableFeishuCard: true };
  const connections = [];
  const f = await setup(t, {
    start: false,
    makeExtras: ({ connection: _unused, ...extras }) => ({
      ...extras,
      version: 'test-version',
      readConfig: () => credentials,
      async connectFeishu(callbacks) {
        const connection = f.newConnection();
        const number = connections.length;
        connections.push({ callbacks, connection });
        if (number === 1) throw 'connection down';
        connection.getConnectionStatus = () => number === 0
          ? { online: true, state: 'connected' }
          : { online: false, state: '' };
        return connection;
      },
    }),
  });
  await f.bridge.start();
  assert.equal(connections.length, 0);
  assert.equal(f.bridge.diagnostics().configured, false);
  assert.equal(JSON.parse(await readFile(join(f.dir, 'diagnostics.json'), 'utf8')).lastEvent, 'started');
  assert.ok(f.log.some(({ text }) => text.includes('未连接')));
  credentials.appId = 'test-app';
  credentials.appSecret = { get: () => 'first-secret' };
  credentials.domain = 'lark';
  await f.bridge.reconfigure();
  const { callbacks, connection } = connections[0];
  assert.deepEqual([callbacks.appId, callbacks.appSecret, callbacks.domain], ['test-app', 'first-secret', 'lark']);
  const diagnostics = f.bridge.diagnostics();
  assert.equal(diagnostics.configured, true);
  assert.equal(diagnostics.online, true);
  assert.equal(diagnostics.credentialsVerified, false);
  assert.equal(diagnostics.version, 'test-version');
  await callbacks.onNotice({ kind: 'bot-added', chatId: 'chat' });
  assert.equal(f.calls.length, 0);
  await callbacks.onMessage(message('menu', '/workspace'));
  const { buttons, event } = cardKitMenu(f, 'menu');
  await callbacks.onMessage(message('admitted', 'hello', { openId: approverOpenId }));
  f.claim(0, 1);
  await f.bridge.idle();
  await f.bridge.reconfigure();
  assert.equal(connections.length, 1, 'same credentials leave the socket alone');
  const approvalSend = f.gate();
  f.hooks.createMessage = request => approvalSend.wait(request);
  f.emit('approval/asked', approvalAsk);
  await approvalSend.entered;
  const originalStop = connection.stop;
  connection.stop = async () => {
    await originalStop();
    throw new Error('failed to close cleanly');
  };
  credentials.appSecret = 'next-secret';
  await Promise.all([f.bridge.reconfigure(), f.bridge.reconfigure()]);
  assert.equal(connections.length, 3, 'serialized reconfigure retries the failed connect');
  assert.ok(f.log.some(({ level, text }) => level === 'error' && /connection down/.test(text)));
  assert.equal(f.bridge.diagnostics().connection, 'unknown');
  assert.equal((await connections.at(-1).callbacks.onAction({ ...event, value: buttons[0] })).toast.type, 'error');
  const persisted = await readFile(join(f.dir, 'connection.json'), 'utf8');
  assert.equal(JSON.parse(persisted).status, 'unknown');
  assert.ok(!persisted.includes('first-secret'));
  assert.ok(!persisted.includes(credentials.appSecret));
  assert.equal(f.prompts.length, 1, 'reconnect must not resubmit in-flight work');
  const drained = await Promise.race([f.bridge.idle().then(() => true), new Promise(resolve => setTimeout(resolve, 150, false))]);
  approvalSend.release();
  assert.equal(drained, true, 'credential rotation cancels an approval send from the previous connection');
});

test('stops a socket which completes after bridge shutdown', async t => {
  const f = await setup(t, {
    start: false,
    config: { appId: 'test-app', appSecret: 'test-secret' },
    makeExtras: ({ connection: _unused, ...extras }) => ({
      ...extras,
      async connectFeishu() {
        await gate.wait();
        return f.newConnection();
      },
    }),
  });
  const gate = f.gate();
  const starting = f.bridge.start();
  await gate.entered;
  await f.bridge.stop();
  gate.release();
  await starting;
  assert.equal(f.calls.filter(call => call.kind === 'stop').length, 1);
  assert.equal(f.bridge.diagnostics().online, false);
  await assert.rejects(readFile(join(f.dir, 'connection.json')), /ENOENT/);
});

test('reconfigure can recover from a failed connection diagnostics write', async t => {
  const config = { appId: 'id', appSecret: 'secret' };
  const f = await setup(t, {
    start: false,
    makeExtras: ({ connection: _unused, ...extras }) => ({
      ...extras,
      readConfig: () => config,
      connectFeishu: async () => f.newConnection(),
    }),
  });
  const diagnostics = join(f.dir, 'diagnostics.json');
  await mkdir(diagnostics);
  await assert.rejects(f.bridge.reconfigure(), /EISDIR/);
  await rm(diagnostics, { recursive: true });
  await f.bridge.reconfigure();
  const connection = JSON.parse(await readFile(join(f.dir, 'connection.json'), 'utf8'));
  assert.equal(connection.connected, false);
  assert.equal(connection.status, 'stopped');
});

test('does not prompt after shutdown interrupts inbound resource download', async t => {
  const f = await setup(t);
  const downloading = f.gate();
  f.hooks.download = async () => {
    await downloading.wait();
    return png;
  };
  const inbound = f.bridge.receive(message('picture', '', { messageType: 'image', content: { image_key: 'key' } }));
  await downloading.entered;
  const stopping = f.bridge.stop();
  downloading.release();
  await Promise.all([inbound, stopping]);
  assert.equal(f.prompts.length, 0);
  assert.deepEqual(f.texts('picture'), []);
});

test('logs a thrown transport error through the default logger and remains responsive', async t => {
  const logs = [];
  t.mock.method(console, 'warn', text => logs.push(text));
  t.mock.method(console, 'info', text => logs.push(text));
  const f = await setup(t, { services: { logger: undefined } });
  const list = f.services.sessionController.list;
  f.services.sessionController.list = async () => { throw new Error('controller temporarily failed'); };
  await f.bridge.receive(message('query-fallback', '/sessions'));
  f.services.sessionController.list = list;
  assert.match(logs.shift(), /会话列表走查询接口/);
  f.hooks.reply = () => { throw new Error('reply temporarily failed'); };
  await f.bridge.receive(message('failed', '/help'));
  assert.match(logs[0], /飞书回复失败: reply temporarily failed/);
  f.hooks.prompt = async () => { throw 'prompt temporarily failed'; };
  delete f.hooks.reply;
  await f.bridge.receive(message('failed-prompt'));
  assert.match(f.texts('failed-prompt')[0], /prompt temporarily failed/);
  delete f.hooks.prompt;
  await f.bridge.receive(message('success'));
  assert.equal(f.prompts.length, 2);
  assert.equal(f.bridge.diagnostics().pending, 1);
  f.hooks.stop = async () => { throw new Error('transport shutdown rejected'); };
  await f.bridge.stop();
  assert.equal(f.bridge.diagnostics().online, false);
});

test('construction reports missing Host and withholds delivery until a connection starts', async t => {
  assert.throws(() => createBridge(undefined, {}), /缺少 DSH 服务上下文/);
  const bridge = createBridge({}, {});
  assert.equal(bridge.nativeSendStatus('s').available, false);
  assert.equal(bridge.diagnostics().configured, false);
  await bridge.stop();
  await bridge.reconfigure();
  const f = await setup(t, { start: false });
  await f.bridge.receive(message('idle-text'));
  await f.bridge.receive(message('idle-help', '/help'));
  await f.bridge.reconfigure();
  assert.equal(f.prompts.length, 0);
  assert.equal(f.calls.length, 0);
});

test('unconfigured start rechecks the Host after shutdown interrupted startup', async t => {
  const f = await setup(t, { start: false });
  const listing = f.gate();
  f.services.sessionController.list = async () => {
    await listing.wait();
    return [];
  };
  const starting = f.bridge.start();
  await listing.entered;
  await f.bridge.stop();
  listing.release();
  await starting;
  assert.equal(f.bridge.diagnostics().online, false);
  assert.equal(f.calls.length, 0);
});

test('logs command rejection and keeps the next command operational', async t => {
  const f = await setup(t);
  f.services.commands = { async execute() { throw 'non-Error command rejection'; } };
  await f.bridge.receive(message('compact', '/compact'));
  assert.match(f.texts('compact')[0], /处理失败：non-Error command rejection/);
  await f.bridge.receive(message('help', '/help'));
  assert.match(f.texts('help')[0], /查看命令/);
});

test('a rejected reaction receipt has no effect on completion or result delivery', async t => {
  const f = await setup(t);
  f.hooks.reaction = () => ok();
  await f.bridge.receive(message('reaction-without-id'));
  await f.bridge.idle();
  f.claim(0, 1);
  f.bridge.onStream({ agent: { id: 's' }, frame: { type: 'start', turn: 1 } });
  f.answer(1, 'answer remains available');
  await f.end(1);
  assert.match(f.texts('reaction-without-id')[0], /answer remains available/);
  assert.ok(f.log.some(({ text }) => text.includes('REACTION_CREATE_FAILED')));
  assert.deepEqual(f.emojis('reaction-without-id'), ['Get', 'OnIt']);
});

test('missing queued prompt content reports a failure and releases the queue', async t => {
  const row = { sessionId: 's', chatId: 'chat', openId: 'owner', config: { enableFeishuCard: false } };
  const f = await setup(t, { state: { ...stateWithBinding, pending: [
    { ...row, requestId: 'without-content', messageId: 'missing' },
    { ...row, requestId: 'with-content', messageId: 'usable', content: [{ type: 'text', text: 'available' }] },
  ] } });
  await f.bridge.idle();
  assert.match(f.texts('missing')[0], /排队请求缺少消息内容/);
  assert.deepEqual(f.prompts.map(request => request.requestId), ['with-content']);
  assert.equal(f.bridge.diagnostics().pending, 1);
});

test('drops leading interruption entries when admission rejects another revoked row', async t => {
  const interrupted = Array.from({ length: 100 }, (_, index) => ({
    messageId: `older-${index}`, chatId: 'chat', openId: 'owner', reason: 'older interruption',
  }));
  const f = await setup(t, { state: { ...stateWithBinding, interrupted, pending: [
    { requestId: 'denied', sessionId: 's', chatId: 'chat', openId: 'withdrawn', messageId: 'denied', content: [{ type: 'text', text: 'ignored' }] },
  ] } });
  await f.bridge.idle();
  const saved = (await f.readState()).interrupted;
  assert.equal(saved.length, 100);
  assert.equal(saved[0].messageId, 'older-1');
  assert.equal(saved.at(-1).messageId, 'denied');
  assert.deepEqual(f.prompts, []);
});

test('ignores malformed Host events and keeps public text fallback safe', async t => {
  const f = await setup(t);
  assert.equal(safeSummary(Symbol('internal')), '');
  f.bridge.onEvent(undefined, { type: 'turn/start', data: { turn: 1 } });
  f.bridge.onStream(undefined);
  f.bridge.onClaimed({}, {}, 1);
  await f.bridge.receive(message('owned'));
  const source = { rpcId: f.prompts[0].requestId };
  f.bridge.onClaimed({ id: 'different-session' }, { source }, 1);
  f.bridge.onClaimed({ id: 's' }, { source }, 'invalid-turn');
  assert.equal(f.bridge.nativeSendStatus('s').available, false);
  f.bridge.onClaimed({ id: 's' }, { source }, 1);
  f.emit('agent/inbox/spliced', { inserted: [{ source: { kind: 'goal', goalId: 'from-message' } }] });
  f.emit('turn/start', { turn: 1 });
  goal(f, 'complete', 'from-message');
  f.emit('irrelevant', {});
  f.emit('assistant/message', { turn: 1, channel: 'reasoning', message: { content: [{ type: 'text', text: 'hidden' }] } });
  f.emit('assistant/message', { turn: 1, message: { content: [null, false, { type: 'text' }] } });
  f.emit('tool/call', { turn: 1, callId: 'empty', arguments: {} });
  f.emit('turn/end', { turn: 1 });
  await f.bridge.idle();
  assert.match(f.texts('owned')[0], /处理未完成：unknown/);
  assert.ok(!f.emojis('owned').includes('Done'));
  const [record] = (await f.readState()).outbox;
  assert.equal(record.taskCompleted, true);
  assert.equal(record.summary.tools[0].description, '');
  assert.doesNotMatch(JSON.stringify(record), /hidden/);
});

test('a conflicting claim mutes the overlapping turn and cleans up its pending card timer', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  await f.bridge.receive(message('first'));
  f.claim(0, 1);
  await f.bridge.receive(message('second'));
  await f.bridge.idle();
  const { pending } = await f.readState();
  f.bridge.onClaimed({ id: 's' }, { source: { rpcId: pending[1].requestId } }, 1);
  f.answer(1, 'ambiguous answer');
  await f.end(1);
  t.mock.timers.tick(1500);
  await f.bridge.idle();
  assert.equal((await f.readState()).outbox.length, 0);
  assert.doesNotMatch(JSON.stringify(f.calls), /ambiguous answer/);
});

test('can use listed cwd and workspace title as target metadata fallbacks', async t => {
  const f = await setup(t, { state: { chats: { chat: {
    sessionId: 's', sessions: [{ id: 's', title: 'Unrelated title', cwd: '/' }],
  } } }, start: false });
  f.services.sessionController.list = async () => [];
  f.services.workspaceRegistry.list = () => [{ id: 'assigned', title: 'Workspace label', sessionIds: ['s'] }];
  await f.bridge.start();
  await f.bridge.receive(message('workspace-title'));
  assert.deepEqual((await f.readState()).pending[0].metadata, { hostname: hostname(), workspace: 'Workspace label' });
  f.claim(0, 1);
  await f.end(1);
  f.services.workspaceRegistry = undefined;
  f.sessions.length = 0;
  await f.bridge.receive(message('listed'));
  assert.equal((await f.readState()).pending[0].metadata.workspace, 'Workspace label');
});

test('supports silent startup without optional workspace and query services', async t => {
  const f = await setup(t, { start: false, services: { workspaceRegistry: undefined } });
  f.services.sessionController.list = async () => undefined;
  await f.bridge.start();
  await f.bridge.receive(message('missing-list', '/list'));
  assert.match(f.texts('missing-list')[0], /没有可继续的会话/);
  f.services.sessionController.list = async () => { throw new Error('no listing service'); };
  await f.bridge.receive(message('missing-query', '/list'));
  assert.match(f.texts('missing-query')[0], /没有可继续的会话/);
  assert.ok(f.log.some(({ text }) => text.includes('会话列表走查询接口')));
});

test('falls back to plain session navigation when the rich reply fails', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  f.hooks.reply = request => {
    if (request.data.msg_type === 'interactive') throw new Error('plain text only');
    return ok({ message_id: 'fallback' });
  };
  await f.bridge.receive(message('menu', '/sessions'));
  assert.match(f.texts('menu')[0], /会话：\n1\. Session/);
});

for (const action of ['stop', 'desktop input']) {
  test(`${action} clears a live progress timer and freezes its output`, async t => {
    const f = await setup(t, { config: { enableFeishuCard: true } });
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
    await f.bridge.receive(message('pending-card'));
    await f.bridge.idle();
    f.claim(0, 1);
    f.answer(1, 'should not escape');
    if (action === 'stop') await f.bridge.stop();
    else {
      f.emit('user/message', { source: { kind: 'user', rpcId: 'desktop' } });
      await f.end(1);
    }
    t.mock.timers.tick(1500);
    await f.bridge.idle();
    assert.equal(f.replies('pending-card', 'interactive').length, 1);
    assert.equal(f.calls.filter(call => ['cardUpdate', 'batch'].includes(call.kind)).length, 0);
    assert.doesNotMatch(JSON.stringify(f.calls), /should not escape/);
  });
}

for (const action of ['stop', 'desktop input']) {
  test(`${action} while sending the initial card prevents later card updates`, async t => {
    const f = await setup(t, { config: { enableFeishuCard: true } });
    const cardReply = f.gate();
    f.hooks.reply = async request => {
      if (request.data.msg_type === 'interactive') await cardReply.wait();
      return ok({ message_id: 'late-progress-card' });
    };
    await f.bridge.receive(message('pending-card'));
    await cardReply.entered;
    f.claim(0, 1);
    if (action === 'stop') {
      const stopping = f.bridge.stop();
      cardReply.release();
      await stopping;
    } else {
      f.emit('user/message', { source: { kind: 'user', rpcId: 'desktop' } });
      cardReply.release();
      await f.end(1);
    }
    await f.bridge.idle();
    assert.equal(f.replies('pending-card', 'interactive').length, 1);
    assert.equal(f.calls.filter(call => ['cardUpdate', 'batch'].includes(call.kind)).length, 0);
  });
}

test('a failed explicit replay finalizes an existing progress card and clears its queued update', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  await f.bridge.receive(message('source'));
  await f.bridge.idle();
  f.claim(0, 1);
  f.answer(1);
  await f.end(1);
  f.hooks.reply = request => {
    if (request.data.content.includes('RESULT')) throw new Error('explicit replay failed');
    return ok({ message_id: 'retry-menu' });
  };
  await f.bridge.receive(message('replay', '/resend source'));
  await f.bridge.idle();
  const updates = f.calls.filter(call => ['cardUpdate', 'batch'].includes(call.kind));
  t.mock.timers.tick(1500);
  await f.bridge.idle();
  assert.equal(f.calls.filter(call => ['cardUpdate', 'batch'].includes(call.kind)).length, updates.length);
  assert.match(JSON.stringify(updates), /结果待重发/);
});

test('stops without opening a progress card while dispatched admission is in flight', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const prompt = f.gate();
  f.hooks.prompt = prompt.wait;
  const receive = f.bridge.receive(message('admitting'));
  await prompt.entered;
  const stopping = f.bridge.stop();
  prompt.release();
  await Promise.all([receive, stopping]);
  assert.equal(f.prompts.length, 1);
  assert.equal(f.calls.filter(call => call.kind === 'card').length, 0);
});

test('stops safely while recording an inbound receipt or showing a navigation card', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true }, services: {
    logger: undefined,
  } });
  const inboundEntered = Promise.withResolvers();
  let watch = false;
  const config = f.config;
  config.appId = { get() {
    if (watch) inboundEntered.resolve();
    return '';
  } };
  watch = true;
  const receive = f.bridge.receive(message('during-log', '/workspaces'));
  await inboundEntered.promise;
  const stopping = f.bridge.stop();
  await Promise.all([receive, stopping]);
  assert.equal(f.replies('during-log', 'interactive').length, 0);
});

test('suppresses remaining result work when a reader or provider detects ownership revocation', async t => {
  const f = await setup(t);
  const build = async (id, index, turn, failReply) => {
    let intercepted = false;
    f.hooks.reply = request => {
      if (request.path.message_id === id && request.data.msg_type === 'text') {
        intercepted = true;
        f.emit('user/message', { source: { kind: 'user', rpcId: `desktop-${id}` } });
        if (failReply) throw new Error('provider dropped response');
      }
      return ok({ message_id: 'reply' });
    };
    await f.bridge.receive(message(id));
    f.claim(index, turn);
    f.answer(turn, 'owned result', { parts: [{ type: 'file', attachment: { id: 'skip.bin' } }] });
    await f.end(turn);
    assert.equal(intercepted, true);
  };
  await build('sent-before-revoke', 0, 1, false);
  await build('failed-after-revoke', 1, 2, true);
  assert.equal(f.bridge.diagnostics().deliveryFailures, 0);
  assert.equal(f.calls.filter(call => call.kind === 'file').length, 0);
});

test('discards an inbound attachment whose ownership generation changed during download', async t => {
  const f = await setup(t);
  const downloading = f.gate();
  f.hooks.download = async () => {
    await downloading.wait();
    return png;
  };
  const incoming = f.bridge.receive(message('stale-picture', '', { messageType: 'image', content: { image_key: 'key' } }));
  await downloading.entered;
  f.emit('user/message', { source: { kind: 'user', rpcId: 'desktop' } });
  downloading.release();
  await incoming;
  await f.bridge.idle();
  assert.deepEqual(f.prompts, []);
  assert.deepEqual((await f.readState()).pending, []);
  await f.bridge.receive(message('fresh-prompt'));
  assert.equal(f.prompts.length, 1);
});

function mockBuiltin(t, target, name, replacement) {
  const method = t.mock.method(target, name, replacement);
  syncBuiltinESMExports();
  return () => {
    method.mock.restore();
    syncBuiltinESMExports();
  };
}

for (const stopDuring of ['admission', 'dispatch']) {
  test(`stopping during ${stopDuring} state persistence never invokes the model`, async t => {
    const f = await setup(t);
    const blocked = f.gate();
    const rename = fs.rename;
    const restore = mockBuiltin(t, fs, 'rename', async (from, to) => {
      if (to === f.statePath) {
        const { pending } = JSON.parse(await readFile(from, 'utf8'));
        if (pending.length && pending[0].dispatched === (stopDuring === 'dispatch')) await blocked.wait();
      }
      return rename(from, to);
    });
    try {
      const receive = f.bridge.receive(message('pending'));
      await blocked.entered;
      const stop = f.bridge.stop();
      blocked.release();
      await Promise.all([receive, stop]);
      assert.deepEqual(f.prompts, []);
      assert.equal((await f.readState()).pending[0].dispatched, stopDuring === 'dispatch');
      assert.deepEqual(f.texts('pending'), []);
    } finally {
      restore();
    }
  });
}

test('rejects an obsolete claim and keeps a revoked old turn silent after a fresh origin', async t => {
  const f = await setup(t);
  const downloading = f.gate();
  const committing = f.gate();
  f.hooks.download = async () => {
    await downloading.wait();
    return png;
  };
  const rename = fs.rename;
  const restore = mockBuiltin(t, fs, 'rename', async (from, to) => {
    if (to === f.statePath) {
      const { pending } = JSON.parse(await readFile(from, 'utf8'));
      const stale = pending.find(row => row.messageId === 'stale-picture');
      if (stale) await committing.wait(stale);
    }
    return rename(from, to);
  });
  try {
    await f.bridge.receive(message('first'));
    f.claim(0, 1);
    f.emit('turn/start', { turn: 2 });
    const incoming = f.bridge.receive(message('stale-picture', '', { messageType: 'image', content: { image_key: 'key' } }));
    await downloading.entered;
    f.emit('user/message', { source: { kind: 'user', rpcId: 'desktop' } });
    downloading.release();
    const stale = await committing.entered;
    f.bridge.onClaimed({ id: 's' }, { source: { rpcId: stale.requestId } }, 2);
    assert.equal(f.bridge.nativeSendStatus('s').available, false);
    committing.release();
    await incoming;
    await f.bridge.receive(message('fresh'));
    f.claim(1, 3);
    f.answer(1, 'old answer');
    await f.end(1);
    f.answer(3, 'fresh answer');
    await f.end(3);
    assert.deepEqual((await f.readState()).outbox.map(record => record.text), ['fresh answer']);
    assert.equal(f.texts('first').length, 0);
    assert.equal(f.prompts.length, 2);
  } finally {
    restore();
  }
});

test('bypasses attachment transport after shutdown during result persistence', async t => {
  const f = await setup(t);
  const committing = f.gate();
  const rename = fs.rename;
  const restore = mockBuiltin(t, fs, 'rename', async (from, to) => {
    if (to === f.statePath) {
      const { outbox } = JSON.parse(await readFile(from, 'utf8'));
      if (outbox[0]?.resultSent && !outbox[0].delivered) await committing.wait();
    }
    return rename(from, to);
  });
  try {
    await f.bridge.receive(message('source'));
    f.claim(0, 1);
    f.answer(1, 'result before shutdown', { parts: [{ type: 'file', attachment: { id: 'skipped' } }] });
    f.emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
    await committing.entered;
    const stop = f.bridge.stop();
    committing.release();
    await stop;
    assert.equal(f.calls.filter(call => call.kind === 'file').length, 0);
    assert.match(f.texts('source')[0], /^result before shutdown/);
  } finally {
    restore();
  }
});

test('log levels apply live to activity and full Feishu message details', async t => {
  let callbacks;
  const hostLogs = [];
  const f = await setup(t, {
    start: false,
    config: { appId: 'id', appSecret: 'secret', logLevel: 'WARN', enableFeishuCard: true },
    services: { logger: { info: text => hostLogs.push(['INFO', text]), warn: text => hostLogs.push(['WARN', text]) } },
    makeExtras: ({ connection: _unused, ...extras }) => ({
      ...extras,
      connectFeishu: async options => { callbacks = options; return f.newConnection(); },
    }),
  });
  await f.bridge.start();
  const file = join(f.dir, 'feishu-messages.log');
  const activity = join(f.dir, 'activity.log');
  const rows = async path => (await readFile(path, 'utf8')).trim().split('\n').map(JSON.parse);
  const details = '完整正文'.repeat(1_000);
  f.hooks.reply = () => ({ code: 722 });
  for (const level of ['WARN', 'INFO', 'DEBUG']) {
    f.config.logLevel = level;
    callbacks.log.info(`status-${level}`);
    callbacks.log.error(`warning-${level}`);
    callbacks.traceMessage()?.({ direction: 'inbound', payload: { text: details } });
    callbacks.traceMessage()?.({ direction: 'outbound', payload: { text: details } });
    await callbacks.onMessage(message(`levels-${level}`, '/help'));
    await f.bridge.idle();
    const entries = (await rows(activity)).filter(row => row.messageId === `levels-${level}`);
    assert.ok(entries.some(row => row.level === 'WARN' && row.kind === 'navigation-failed'));
    assert.equal(entries.some(row => row.level === 'INFO' && row.kind === 'inbound'), level !== 'WARN');
    assert.equal(hostLogs.some(([severity, text]) => severity === 'INFO' && text.endsWith(`status-${level}`)), level !== 'WARN');
    assert.ok(hostLogs.some(([severity, text]) => severity === 'WARN' && text.endsWith(`warning-${level}`)));
    if (level !== 'DEBUG') await assert.rejects(readFile(file), { code: 'ENOENT' });
  }
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.deepEqual((await rows(file)).map(row => [row.level, row.direction, row.payload.text]), [
    ['DEBUG', 'inbound', details], ['DEBUG', 'outbound', details],
  ]);
  await fs.truncate(file, 10 * 1024 * 1024 + 1);
  callbacks.traceMessage()({ direction: 'inbound', payload: { text: '轮转后正文' } });
  await f.bridge.idle();
  assert.equal((await fs.stat(file + '.1')).size, 10 * 1024 * 1024 + 1);
  assert.equal((await rows(file))[0].payload.text, '轮转后正文');
  f.config.logLevel = 'INFO';
  assert.equal(callbacks.traceMessage(), undefined);
});

test('logs and retries failed Host startup and Feishu connection without replacing pending work', async t => {
  let attempt = 0;
  const f = await setup(t, {
    config: { appId: 'id', appSecret: 'secret' },
    start: false,
    makeExtras: ({ connection: _unused, ...extras }) => ({
      ...extras,
      connectFeishu: async () => {
        if (++attempt === 1) throw new Error('connect error');
        return f.newConnection();
      },
    }),
  });
  f.services.workspaceRegistry.list = () => { throw 'registry error'; };
  f.services.sessionController.list = async () => { throw new Error('controller error'); };
  f.services.sessionQuery = { async listSessions() { throw new Error('query error'); } };
  await f.bridge.start();
  assert.ok(f.log.some(({ text }) => /启动时读取工作区失败: registry error/.test(text)));
  assert.ok(f.log.some(({ text }) => /启动时读取会话失败: query error/.test(text)));
  assert.ok(f.log.some(({ text }) => /飞书连接失败: connect error/.test(text)));
  await f.bridge.reconfigure();
  await f.bridge.receive(message('workspace-list', '/workspaces'));
  await f.bridge.receive(message('session-list', '/sessions'));
  assert.match(f.texts('workspace-list')[0], /没有工作区/);
  assert.match(f.texts('session-list')[0], /没有可继续的会话/);
  assert.equal(attempt, 2);
  assert.ok(f.log.some(({ text }) => /刷新工作区失败.*registry error/.test(text)));
  assert.ok(f.log.some(({ text }) => /刷新会话失败.*query error/.test(text)));
});

for (const unavailable of ['', new Error('host name lookup failed')]) {
  test(`uses an unknown host name when the platform lookup ${unavailable ? 'throws' : 'returns empty'}`, async t => {
    const f = await setup(t);
    const restore = mockBuiltin(t, os, 'hostname', () => {
      if (unavailable instanceof Error) throw unavailable;
      return unavailable;
    });
    try {
      await f.bridge.receive(message('source'));
      assert.equal((await f.readState()).pending[0].metadata.hostname, 'X');
    } finally {
      restore();
    }
  });
}

test('fails early when the installed plugin package manifest omits its version', () => {
  const require = createRequire(import.meta.url);
  const path = require.resolve('../../package.json');
  require(path);
  const cached = require.cache[path];
  const manifest = cached.exports;
  cached.exports = {};
  try {
    assert.throws(() => createBridge({}, {}), /插件清单缺少版本/);
  } finally {
    cached.exports = manifest;
  }
});

test('a failed reconnect aborts a multi-image prompt and suppresses late reaction creation', async t => {
  let connected = false;
  const f = await setup(t, {
    config: { appId: 'id', appSecret: 'initial' },
    start: false,
    makeExtras: ({ connection: _unused, ...extras }) => ({
      ...extras,
      connectFeishu: async () => {
        if (connected) throw new Error('no socket after credential rotation');
        connected = true;
        return f.newConnection();
      },
    }),
  });
  await f.bridge.start();
  await f.bridge.receive(message('owned'));
  await f.bridge.idle();
  const deleting = f.gate();
  const downloading = f.gate();
  f.hooks.deleteReaction = async () => { await deleting.wait(); return ok(); };
  f.hooks.download = async () => { await downloading.wait(); return png; };
  f.claim(0, 1);
  await deleting.entered;
  const incoming = f.bridge.receive(message('images', '', {
    messageType: 'post', content: { content: [[
      { tag: 'img', image_key: 'first-image' }, { tag: 'img', image_key: 'second-image' },
    ]] },
  }));
  await downloading.entered;
  f.config.appSecret = 'rotated';
  await f.bridge.reconfigure();
  downloading.release();
  deleting.release();
  await incoming;
  await f.bridge.idle();
  assert.equal(f.calls.filter(call => call.kind === 'download').length, 1);
  assert.deepEqual(f.emojis('owned'), ['Get']);
  assert.equal(f.prompts.length, 1);
  assert.ok(f.log.some(({ text }) => text.includes('no socket after credential rotation')));
});

test('an unclaimed turn with public progress cannot produce a delivery', async t => {
  const f = await setup(t);
  f.emit('turn/start', { turn: 9 });
  f.emit('tool/call', { turn: 9, callId: 'not-owned' });
  f.answer(9, 'unclaimed text');
  await f.end(9);
  assert.equal(f.calls.length, 0);
});

test('shutdown between outbox commit and result delivery preserves a replayable result', async t => {
  const f = await setup(t);
  const committing = f.gate();
  const rename = fs.rename;
  const restore = mockBuiltin(t, fs, 'rename', async (from, to) => {
    if (to === f.statePath) {
      const { outbox } = JSON.parse(await readFile(from, 'utf8'));
      if (outbox[0] && !outbox[0].resultSent) await committing.wait();
    }
    return rename(from, to);
  });
  try {
    await f.bridge.receive(message('source'));
    f.claim(0, 1);
    f.answer(1, 'answer waits for replay');
    f.emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
    await committing.entered;
    const stop = f.bridge.stop();
    committing.release();
    await stop;
    assert.deepEqual(f.texts('source'), []);
    assert.equal((await f.readState()).outbox[0].resultSent, false);
  } finally {
    restore();
  }
  await f.startBridge().start();
  await f.bridge.receive(message('replay', '/resend source'));
  assert.match(f.texts('source')[0], /answer waits for replay/);
  assert.equal(f.prompts.length, 1);
});

test('updates the original workspace card after a slow selection has acknowledged the click', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await setup(t, { config: { enableFeishuCard: true, logLevel: 'DEBUG' } });
  await f.bridge.receive(message('workspace-slow', '/workspaces'));
  const { buttons, event, entityId } = cardKitMenu(f, 'workspace-slow');
  const listing = f.gate();
  const list = f.services.sessionController.list;
  f.services.sessionController.list = async () => {
    await listing.wait();
    return list();
  };
  const enter = buttons.find(button => button.action === 'use' && button.id === 'empty');
  assert.ok(enter);
  const result = f.bridge.onAction({ ...event, value: enter });
  await listing.entered;
  t.mock.timers.tick(2400);
  assert.deepEqual((await result).toast, { type: 'info', content: '正在处理，请稍候。' });
  assert.deepEqual(cardKitUpdates(f, entityId), []);
  t.mock.timers.reset();
  listing.release();
  await f.bridge.idle();
  const [update] = cardKitUpdates(f, entityId);
  assert.equal(update.sequence, 2);
  assert.match(JSON.stringify(update.card), /已切换到工作区 `Empty`/);
  assert.equal(f.calls.some(call => call.kind === 'patch'), false);
  assert.equal(f.replies(event.messageId, 'interactive').length, 0);
});

async function confirmWorkspace(f, id = 'empty') {
  await f.bridge.receive(message('workspace-list', '/workspaces'));
  const { event, entityId, buttons } = cardKitMenu(f, 'workspace-list');
  const select = buttons.find(button => button.action === 'use' && button.id === id);
  assert.equal((await f.bridge.onAction({ ...event, value: select })).toast.type, 'info');
  await f.bridge.idle();
  const [reselect, sessions] = cardButtons(cardKitUpdates(f, entityId).at(-1).card);
  return { event, entityId, reselect, sessions, click: value => f.bridge.onAction({ ...event, value }) };
}

function assertDisabledWorkspaceButtons(f, entityId, sequences = [2, 3]) {
  const updates = cardKitUpdates(f, entityId);
  assert.deepEqual(updates.map(update => update.sequence), sequences);
  assert.deepEqual(cardButtonElements(updates.at(-1).card).map(button => button.disabled), [true, true]);
}

test('/use replies with the Enter confirmation card and supports both follow-up actions', async t => {
  const initialState = { chats: { chat: { workspaceId: 'empty' } } };
  const options = { state: initialState, config: { enableFeishuCard: true } };
  const reference = await setup(t, options);
  const entered = await confirmWorkspace(reference, 'w');
  const enteredCard = cardKitUpdates(reference, entered.entityId).at(-1).card;
  const withoutTokens = card => JSON.parse(JSON.stringify(card, (key, value) => key === 'token' ? undefined : value));

  for (const [target, action] of [['2', 'reselect'], ['Workspace', 'workspace-sessions']]) {
    await t.test(action, async t => {
      const f = await setup(t, options);
      if (action === 'workspace-sessions') questionSessions(f);
      f.sessions.push({ sessionId: 'outside', title: 'Outside the workspace', cwd: '/empty' });
      if (target === '2') await f.bridge.receive(message('listed-workspaces', '/workspaces'));

      await f.bridge.receive(message('use-command', `/use ${target}`));
      await f.bridge.idle();
      const { event, entityId, card, buttons } = cardKitMenu(f, 'use-command');
      assert.deepEqual(f.texts('use-command'), []);
      assert.deepEqual(cardKitUpdates(f, entityId), []);
      assert.deepEqual(buttons.map(button => button.action), ['reselect', 'workspace-sessions']);
      assert.deepEqual(cardButtonElements(card).map(button => button.text.content), ['重新选择', '会话管理']);
      assert.notEqual(buttons[0].token, entered.reselect.token);
      assert.deepEqual(withoutTokens(card), withoutTokens(enteredCard));
      const chat = (await f.readState()).chats.chat;
      assert.equal(chat.workspaceId, 'w');
      assert.equal(chat.sessionId, action === 'reselect' ? 's' : undefined);

      const value = buttons.find(button => button.action === action);
      assert.equal((await f.bridge.onAction({ ...event, value })).toast.type, 'info');
      await f.bridge.idle();
      const list = cardKitMenu(f, event.messageId);
      assert.notEqual(list.entityId, entityId);
      if (action === 'reselect') {
        assert.match(JSON.stringify(list.card), /选择工作区.*当前工作区.*Workspace/);
      } else {
        assert.match(JSON.stringify(list.card), /选择会话.*当前工作区.*Workspace/);
        assert.deepEqual(list.buttons.filter(button => button.action === 'switch').map(button => button.id), ['s', 't']);
      }
      assertDisabledWorkspaceButtons(f, entityId, [2]);
      assert.equal((await f.bridge.onAction({ ...event, value })).toast.type, 'success');
      assert.equal(f.replies(event.messageId, 'interactive').length, 1);
    });
  }
});

test('/use replies with the existing error for an unknown workspace when cards are enabled', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  await f.bridge.receive(message('unknown-workspace', '/use missing'));
  assert.deepEqual(f.texts('unknown-workspace'), ['没有这个工作区。先发送 /workspaces。']);
  assert.equal(f.replies('unknown-workspace', 'interactive').length, 0);
  assert.equal(f.calls.some(call => call.kind === 'card'), false);
  const chat = (await f.readState()).chats.chat;
  assert.equal(chat.workspaceId, 'w');
  assert.equal(chat.sessionId, 's');
});

test('/use preserves the text result when confirmation cards are disabled or delivery fails', async t => {
  for (const failure of ['disabled', 'create', 'reply']) {
    await t.test(failure, async t => {
      const f = await setup(t, { config: { enableFeishuCard: failure !== 'disabled' } });
      if (failure === 'create') f.hooks.card = () => ({ code: 722 });
      if (failure === 'reply') {
        f.hooks.reply = request => request.data.msg_type === 'interactive'
          ? { code: 722 }
          : ok({ message_id: `reply-${f.calls.length}` });
      }
      await f.bridge.receive(message('use-text', '/use Empty'));
      assert.deepEqual(f.texts('use-text'), ['已使用工作区 Empty。\n这个范围内没有可继续的会话。']);
      assert.equal(f.calls.filter(call => call.kind === 'card').length, failure === 'disabled' ? 0 : 1);
      assert.equal(f.replies('use-text', 'interactive').length, failure === 'reply' ? 1 : 0);
      const chat = (await f.readState()).chats.chat;
      assert.equal(chat.workspaceId, 'empty');
      assert.equal(chat.sessionId, undefined);
    });
  }
});

test('/use does not send a late text fallback through a replacement connection', async t => {
  const config = { appId: 'test-app', appSecret: 'first-secret', allowOpenIds: 'owner', enableFeishuCard: true };
  let connections = 0;
  const f = await setup(t, {
    start: false,
    makeExtras: ({ connection: _unused, ...extras }) => ({
      ...extras,
      readConfig: () => config,
      async connectFeishu() { connections++; return f.newConnection(); },
    }),
  });
  await f.bridge.start();
  const pendingReply = f.gate();
  f.hooks.reply = async request => {
    if (request.data.msg_type === 'interactive') {
      await pendingReply.wait();
      return { code: 722 };
    }
    return ok();
  };
  const command = f.bridge.receive(message('use-before-reconnect', '/use Empty'));
  await pendingReply.entered;
  config.appSecret = 'second-secret';
  await f.bridge.reconfigure();
  assert.equal(connections, 2);
  pendingReply.release();
  await command;
  assert.equal(f.replies('use-before-reconnect', 'interactive').length, 1);
  assert.deepEqual(f.texts('use-before-reconnect'), []);
});

test('/use skips confirmation delivery when shutdown interrupts session listing', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const listing = f.gate();
  f.services.sessionController.list = async () => {
    await listing.wait();
    return { items: f.sessions };
  };
  const command = f.bridge.receive(message('use-before-stop', '/use Empty'));
  await listing.entered;
  const stop = f.bridge.stop();
  listing.release();
  await Promise.all([command, stop]);
  assert.equal(f.calls.some(call => call.kind === 'card'), false);
  assert.equal(f.replies('use-before-stop', 'interactive').length, 0);
  assert.deepEqual(f.texts('use-before-stop'), []);
});

test('workspace reselect replies with a fresh CardKit list and consumes the confirmation', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const { event, entityId, reselect, sessions, click } = await confirmWorkspace(f);
  assert.equal((await click(reselect)).toast.type, 'info');
  await f.bridge.idle();
  const list = cardKitMenu(f, event.messageId);
  assert.notEqual(list.entityId, entityId);
  assert.notEqual(list.buttons[0].token, reselect.token);
  assert.match(JSON.stringify(list.card), /选择工作区.*当前工作区.*Empty.*当前/);
  assertDisabledWorkspaceButtons(f, entityId);
  assert.equal((await click(sessions)).toast.type, 'success');
  assert.equal(f.replies(event.messageId, 'interactive').length, 1);
  assert.equal(cardKitUpdates(f, entityId).length, 2);
});

test('workspace session management replies with a fresh session list for the selected workspace', async t => {
  const f = await setup(t, { state: { chats: { chat: { workspaceId: 'empty' } } }, config: { enableFeishuCard: true } });
  questionSessions(f);
  f.sessions.push({ sessionId: 'outside', title: 'Outside the workspace', cwd: '/empty' });
  const { event, entityId, sessions, click } = await confirmWorkspace(f, 'w');
  assert.equal((await click(sessions)).toast.type, 'info');
  await f.bridge.idle();
  const list = cardKitMenu(f, event.messageId);
  assert.notEqual(list.entityId, entityId);
  assert.notEqual(list.buttons[0].token, sessions.token);
  assert.deepEqual(list.buttons.filter(button => button.action === 'switch').map(button => button.id), ['s', 't']);
  assert.match(JSON.stringify(list.card), /选择会话.*当前工作区.*Workspace/);
  assertDisabledWorkspaceButtons(f, entityId);
});

test('concurrent confirmation clicks send only the winning list', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const { event, entityId, reselect, sessions, click } = await confirmWorkspace(f);
  const delivery = f.gate();
  f.hooks.reply = async request => {
    const messageId = `reply-${f.calls.length}`;
    await delivery.wait(request);
    return ok({ message_id: messageId });
  };
  const first = click(sessions);
  const sending = await Promise.race([delivery.entered, first]);
  assert.equal(sending.path?.message_id, event.messageId);
  assert.equal(cardKitUpdates(f, entityId).length, 1);
  const second = click(reselect);
  delivery.release();
  assert.deepEqual((await Promise.all([first, second])).map(result => result.toast.type), ['info', 'success']);
  await f.bridge.idle();
  const list = cardKitMenu(f, event.messageId);
  assert.ok(list.buttons.some(button => button.action === 'new'));
  assertDisabledWorkspaceButtons(f, entityId);
});

test('workspace session management rejects a stale confirmation after changing workspaces', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const { event, entityId, reselect, sessions, click } = await confirmWorkspace(f);
  await f.bridge.receive(message('change-workspace', '/use w'));
  assert.equal((await f.readState()).chats.chat.workspaceId, 'w');
  assert.deepEqual((await click(sessions)).toast, { type: 'error', content: '工作区已切换，请从最新确认卡进入会话管理。' });
  assert.equal(f.replies(event.messageId, 'interactive').length, 0);
  assert.equal(cardKitUpdates(f, entityId).length, 1);
  assert.equal((await click(reselect)).toast.type, 'info');
  await f.bridge.idle();
  assert.match(JSON.stringify(cardKitMenu(f, event.messageId).card), /当前工作区.*Workspace.*当前/);
});

test('workspace confirmation retries a failed list reply before disabling its buttons', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const { event, entityId, reselect, click } = await confirmWorkspace(f);
  f.hooks.reply = () => ({ code: 722 });
  assert.deepEqual((await click(reselect)).toast, { type: 'error', content: '列表发送失败，请重试。' });
  assert.equal(f.replies(event.messageId, 'interactive').length, 1);
  assert.equal(cardKitUpdates(f, entityId).length, 1);
  assert.deepEqual(f.texts(event.messageId), []);
  delete f.hooks.reply;
  assert.equal((await click(reselect)).toast.type, 'info');
  await f.bridge.idle();
  const replies = f.replies(event.messageId, 'interactive');
  assert.equal(replies.length, 2);
  assert.equal(replies[0].request.data.uuid, replies[1].request.data.uuid);
  assert.equal(replies[0].request.data.content, replies[1].request.data.content);
  assert.notEqual(cardKitMenu(f, event.messageId, 1).entityId, entityId);
  assertDisabledWorkspaceButtons(f, entityId);
});

test('workspace confirmation retries failed button disabling without replying with another list', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const { event, entityId, reselect, sessions, click } = await confirmWorkspace(f);
  f.hooks.cardUpdate = () => ({ code: 722 });
  assert.deepEqual((await click(sessions)).toast, { type: 'info', content: '正在处理，请稍候。' });
  await f.bridge.idle();
  assert.equal(f.replies(event.messageId, 'interactive').length, 1);
  assert.deepEqual(f.texts(event.messageId), ['列表已发送，按钮状态更新失败。']);
  assertDisabledWorkspaceButtons(f, entityId);
  delete f.hooks.cardUpdate;
  assert.equal((await click(reselect)).toast.type, 'info');
  await f.bridge.idle();
  assert.equal(f.replies(event.messageId, 'interactive').length, 1);
  assertDisabledWorkspaceButtons(f, entityId, [2, 3, 4]);
});

test('workspace confirmation replies with text when interactive lists are disabled', async t => {
  for (const [action, command] of [['reselect', '/workspaces'], ['sessions', '/sessions']]) {
    await t.test(action, async t => {
      const f = await setup(t, { config: { enableFeishuCard: true } });
      const confirmation = await confirmWorkspace(f);
      const { event, entityId, click } = confirmation;
      f.config.enableFeishuCard = false;
      assert.equal((await click(confirmation[action])).toast.type, 'info');
      await f.bridge.idle();
      await f.bridge.receive(message('list-text', command));
      assert.equal(f.texts(event.messageId).length, 1);
      assert.deepEqual(f.texts(event.messageId), f.texts('list-text'));
      assert.equal(f.replies(event.messageId, 'interactive').length, 0);
      assertDisabledWorkspaceButtons(f, entityId);
    });
  }
});

test('workspace confirmation returns its callback before the first CardKit PUT and waits again before retrying a lock', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  await f.bridge.receive(message('workspace-locked', '/workspaces'));
  const { buttons, event, entityId } = cardKitMenu(f, 'workspace-locked');
  const value = buttons.find(button => button.action === 'use' && button.id === 'empty');
  const starts = [];
  f.hooks.cardUpdate = request => {
    starts.push(performance.now());
    if (request.data.sequence === 2) throw Object.assign(new Error('locked'), { response: { data: { code: 200810 } } });
    return ok();
  };
  const response = await f.bridge.onAction({ ...event, value });
  const returnedAt = performance.now();
  assert.deepEqual(response.toast, { type: 'info', content: '正在处理，请稍候。' });
  assert.deepEqual(starts, [], 'the callback has returned before the transport starts the first PUT');
  await f.bridge.idle();
  const updates = cardKitUpdates(f, entityId);
  assert.deepEqual(updates.map(update => update.sequence), [2, 3]);
  assert.deepEqual(updates[0].card, updates[1].card);
  assert.ok(starts[0] - returnedAt >= 450, 'the first PUT waits about 500 ms after the callback');
  assert.ok(starts[1] - starts[0] >= 300, 'the retry waits another 350 ms after the lock');
});

test('a failed workspace confirmation update keeps the original Enter action retryable', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true, logLevel: 'DEBUG' } });
  await f.bridge.receive(message('workspace-confirmation-failed', '/workspaces'));
  const { buttons, event } = cardKitMenu(f, 'workspace-confirmation-failed');
  const value = buttons.find(button => button.action === 'use' && button.id === 'empty');
  f.hooks.cardUpdate = () => ({ code: 722 });
  assert.deepEqual((await f.bridge.onAction({ ...event, value })).toast, { type: 'info', content: '正在处理，请稍候。' });
  await f.bridge.idle();
  assert.equal((await f.readState()).chats.chat.workspaceId, 'empty');
  assert.deepEqual(f.texts(event.messageId), ['工作区已切换，卡片更新失败，请重试。']);
  delete f.hooks.cardUpdate;
  assert.equal((await f.bridge.onAction({ ...event, value })).toast.type, 'info');
  await f.bridge.idle();
  assert.deepEqual(f.calls.filter(call => call.kind === 'cardUpdate').map(call => call.request.data.sequence), [2, 3]);
});

test('does not refresh navigation after shutdown interrupts workspace selection', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const listing = f.gate();
  await f.bridge.receive(message('menu', '/workspace'));
  const { buttons, event } = cardKitMenu(f, 'menu');
  const list = f.services.sessionController.list;
  f.services.sessionController.list = async () => {
    await listing.wait();
    return list();
  };
  const action = f.bridge.onAction({ ...event, value: buttons.find(button => button.action === 'use' && button.id === 'empty') });
  await listing.entered;
  const stop = f.bridge.stop();
  listing.release();
  await Promise.all([action, stop]);
  assert.equal(f.calls.some(call => call.kind === 'cardUpdate' || call.kind === 'patch'), false);
  assert.equal(f.replies(event.messageId, 'interactive').length, 0);
});

test('accepts Host ownership before a turn number arrives and delivers once the turn exists', async t => {
  const f = await setup(t);
  await f.bridge.receive(message('source'));
  f.emit('user/message', { source: { kind: 'user', rpcId: f.prompts[0].requestId } });
  assert.equal(f.bridge.nativeSendStatus('s').available, true);
  f.emit('turn/start', { turn: 1 });
  f.bridge.onStream({ agent: { id: 's' }, frame: { type: 'start', turn: 1 } });
  f.answer(1, 'claimed later');
  await f.end(1);
  assert.equal(f.texts('source').length, 1);
  assert.match(f.texts('source')[0], /^claimed later/);
  assert.equal(f.prompts.length, 1);
});

test('a message already waiting in the same chat proceeds when the preceding receipt cannot commit', async t => {
  const f = await setup(t);
  const failing = f.gate();
  const rename = fs.rename;
  let firstCommit = true;
  const restore = mockBuiltin(t, fs, 'rename', async (from, to) => {
    if (to === f.statePath && firstCommit) {
      firstCommit = false;
      await failing.wait();
      throw new Error('receipt commit failed');
    }
    return rename(from, to);
  });
  try {
    const first = f.bridge.receive(message('failed', '/help'));
    const rejected = assert.rejects(first, /receipt commit failed/);
    await failing.entered;
    const next = f.bridge.receive(message('next', '/status'));
    failing.release();
    await Promise.all([rejected, next]);
    assert.deepEqual(f.texts('failed'), []);
    assert.match(f.texts('next')[0], /会话：s/);
  } finally {
    restore();
  }
});

function attachSupplementInbox(t, agent) {
  const pending = new Map();
  const send = t.mock.fn(input => {
    pending.set(input.id, input);
  });
  const remove = t.mock.fn(id => pending.delete(id));
  Object.assign(agent, { send, inbox: { remove } });
  return { pending, send, remove };
}

test('/ps injects text into the live turn and keeps the original reply and approval route', async t => {
  const f = await setup(t, { config: { allowOpenIds: `${approverOpenId},ou_other` } });
  await startApprovalTurn(f);
  f.agent.status = 'running';
  const { pending, send } = attachSupplementInbox(t, f.agent);

  await f.bridge.receive(message('ordinary', '下一轮处理这条', { openId: 'ou_other' }));
  assert.equal(f.prompts.length, 1);
  assert.deepEqual(f.emojis('ordinary'), ['Get']);
  assert.equal(send.mock.callCount(), 0);

  const supplement = message('supplement', '/ps 补充条件：只看日志\n请保留原报告', { openId: 'ou_other' });
  await Promise.all([f.bridge.receive(supplement), f.bridge.receive(supplement)]);
  assert.equal(send.mock.callCount(), 1);
  const [input, timing, carriesTurn] = send.mock.calls[0].arguments;
  assert.equal(timing, 'next-step');
  assert.equal(carriesTurn, false);
  assert.equal(input.role, 'user');
  assert.deepEqual(input.content, [{ type: 'text', text: '补充条件：只看日志\n请保留原报告' }]);
  assert.equal(typeof input.source.rpcId, 'string');
  assert.ok(input.source.rpcId.length > 0);
  assert.notEqual(input.source.rpcId, f.prompts[0].requestId);
  const receipt = '已提交补充指令，等待当前轮处理。';
  assert.deepEqual(f.texts('supplement'), [receipt]);
  assert.equal(f.prompts.length, 1);

  assert.equal(pending.delete(input.id), true);
  f.emit('agent/inbox/spliced', { inserted: [input] });
  f.bridge.onClaimed(f.agent, input, 1);
  f.emit('user/message', input);
  f.emit('approval/asked', approvalAsk);
  await f.bridge.idle();
  assert.deepEqual(approvalNotices(f).map(({ request }) => request.data.receive_id), [approverOpenId]);
  f.emit('approval/decided', { id: approvalAsk.id, outcome: 'allowed-once' });
  f.answer(1, '带补充条件的原轮回复');
  f.agent.status = 'idle';
  await f.end(1);
  assert.match(f.texts('origin')[0], /^带补充条件的原轮回复/);
  assert.deepEqual(f.texts('supplement'), [receipt]);

  assert.deepEqual(f.prompts.map(({ content }) => content[0].text), ['修改文件', '下一轮处理这条']);
  f.claim(1, 2);
  await f.end(2);
  assert.equal(f.prompts.length, 2);
  assert.equal(send.mock.callCount(), 1);
});

test('/ps can reach the live turn while a same-chat prompt still awaits its host receipt', async t => {
  const f = await setup(t);
  const prompting = f.gate();
  const { send } = attachSupplementInbox(t, f.agent);
  f.hooks.prompt = () => prompting.wait();

  const ordinary = f.bridge.receive(message('pending-host-receipt', '正在启动的请求'));
  await prompting.entered;
  f.agent.status = 'running';
  f.claim(0, 1);

  let timeout;
  try {
    const deadline = new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('/ps waited for the host prompt receipt')), 5000);
    });
    await Promise.race([f.bridge.receive(message('immediate-supplement', '/ps 立即补充')), deadline]);
    assert.equal(send.mock.callCount(), 1);
    assert.deepEqual(f.texts('immediate-supplement'), ['已提交补充指令，等待当前轮处理。']);
    assert.equal(f.prompts.length, 1);
  } finally {
    clearTimeout(timeout);
    prompting.release();
    await ordinary;
  }
});

test('/ps with no text replies with usage even while a turn is running', async t => {
  const f = await setup(t);
  f.agent.status = 'running';
  f.emit('turn/start', { turn: 1 });
  const { send } = attachSupplementInbox(t, f.agent);

  await f.bridge.receive(message('empty-supplement', '/ps \n  '));
  assert.deepEqual(f.texts('empty-supplement'), ['用法：/ps <补充指令>']);
  assert.equal(send.mock.callCount(), 0);
  assert.deepEqual(f.prompts, []);
});

test('/ps reports that an idle session has no running turn and never starts one', async t => {
  const f = await setup(t);
  const { send } = attachSupplementInbox(t, f.agent);

  await f.bridge.receive(message('idle-supplement', '/ps 安静地等下一轮'));
  await f.bridge.idle();
  assert.deepEqual(f.texts('idle-supplement'), ['当前会话没有正在运行的轮次。']);
  assert.equal(send.mock.callCount(), 0);
  assert.deepEqual(f.prompts, []);
});

test('/ps tells an unbound chat to bind a session', async t => {
  const f = await setup(t, { state: { chats: {} } });
  const { send } = attachSupplementInbox(t, f.agent);
  f.agent.status = 'running';
  f.emit('turn/start', { turn: 1 });

  await f.bridge.receive(message('unbound-supplement', '/ps 这条来自未绑定的聊天'));
  assert.match(f.texts('unbound-supplement')[0], /还没有绑定会话/);
  assert.equal(send.mock.callCount(), 0);
  assert.deepEqual(f.prompts, []);
});

test('/ps requires the host to support both insertion and removal', async t => {
  const f = await setup(t);
  f.agent.status = 'running';
  f.emit('turn/start', { turn: 1 });

  await f.bridge.receive(message('no-inbox-supplement', '/ps 宿主缺少补充能力'));
  assert.deepEqual(f.texts('no-inbox-supplement'), ['当前 DSH 不支持补充指令。']);

  f.agent.send = t.mock.fn();
  await f.bridge.receive(message('no-removal-supplement', '/ps 宿主缺少清理能力'));
  assert.deepEqual(f.texts('no-removal-supplement'), ['当前 DSH 不支持补充指令。']);
  assert.equal(f.agent.send.mock.callCount(), 0);
  assert.deepEqual(f.prompts, []);
});

test('/ps does not reach the host for an unauthorized sender', async t => {
  const f = await setup(t);
  const { send } = attachSupplementInbox(t, f.agent);
  f.agent.status = 'running';
  f.emit('turn/start', { turn: 1 });

  await f.bridge.receive(message('unauthorized-supplement', '/ps 未授权的补充', { openId: 'unauthorized' }));
  const [reply] = f.replies('unauthorized-supplement', 'interactive');
  assert.match(JSON.parse(reply.request.data.content).body.elements[0].content, /用户未授权/);
  assert.equal(send.mock.callCount(), 0);
  assert.deepEqual(f.prompts, []);
});

test('/ps rejects a change to the chat binding while it is pending', async t => {
  const f = await setup(t);
  const creating = f.gate();
  const { send } = attachSupplementInbox(t, f.agent);
  f.agent.status = 'running';
  f.emit('turn/start', { turn: 1 });
  f.services.sessionController.create = async () => {
    await creating.wait();
    return { sessionId: 'replacement-session' };
  };

  const replacing = f.bridge.receive(message('replacement', '/new'));
  await creating.entered;
  const receiving = f.bridge.receive(message('rebound-supplement', '/ps 只补给原会话'));
  creating.release();
  await Promise.all([replacing, receiving]);

  assert.match(f.texts('replacement')[0], /已新建并绑定会话 replacement-session/);
  assert.deepEqual(f.texts('rebound-supplement'), ['当前绑定会话已变化，请重新发送 /ps。']);
  assert.equal(send.mock.callCount(), 0);
  assert.deepEqual(f.prompts, []);
});

test('/ps rejects an unbind and rebind to the same live session', async t => {
  const f = await setup(t, { config: { logLevel: 'INFO' } });
  const logging = f.gate();
  const { send } = attachSupplementInbox(t, f.agent);
  f.agent.status = 'running';
  f.emit('turn/start', { turn: 1 });
  const appendFile = fs.appendFile;
  const restore = mockBuiltin(t, fs, 'appendFile', async (file, data, options) => {
    if (file === join(f.dir, 'activity.log') && JSON.parse(data).messageId === 'before-rebind') await logging.wait();
    return appendFile(file, data, options);
  });

  const receiving = f.bridge.receive(message('before-rebind', '/ps 只补给保持原绑定的轮次'));
  try {
    await Promise.race([
      logging.entered,
      receiving.then(() => assert.fail('/ps finished before the inbound audit write')),
    ]);
    f.config.logLevel = 'WARN';
    await f.bridge.receive(message('unbind', '/unbind'));
    assert.equal((await f.readState()).chats.chat.sessionId, undefined);
    await f.bridge.receive(message('rebind', '/switch 1'));
    assert.equal((await f.readState()).chats.chat.sessionId, 's');
  } finally {
    logging.release();
    restore();
  }
  await receiving;

  assert.deepEqual(f.texts('before-rebind'), ['当前绑定会话已变化，请重新发送 /ps。']);
  assert.equal(send.mock.callCount(), 0);
  assert.deepEqual(f.prompts, []);
});

test('/ps rejects a replacement of the same turn number during receipt persistence', async t => {
  const f = await setup(t);
  const persisting = f.gate();
  let openTurnStartSeq = 10;
  f.agent.status = 'running';
  f.services.agents.turnBoundaryOf = () => ({ lastTurn: 1, openTurnStartSeq });
  f.emit('turn/start', { turn: 1 });
  const { send } = attachSupplementInbox(t, f.agent);
  const rename = fs.rename;
  const restore = mockBuiltin(t, fs, 'rename', async (from, to) => {
    if (to === f.statePath) await persisting.wait();
    return rename(from, to);
  });

  const receiving = f.bridge.receive(message('stale-supplement', '/ps 只补给收到时的轮次'));
  try {
    await Promise.race([
      persisting.entered,
      receiving.then(() => assert.fail('/ps must finish persisting the receipt before sending')),
    ]);
    openTurnStartSeq = 20;
  } finally {
    persisting.release();
    restore();
  }
  await receiving;

  assert.deepEqual(f.texts('stale-supplement'), ['收到 /ps 时的轮次已结束或变化，请重新发送 /ps。']);
  assert.equal(send.mock.callCount(), 0);
  assert.deepEqual(f.prompts, []);
});

test('/ps removes an unclaimed supplement when the live turn is aborted', async t => {
  const f = await setup(t);
  const { pending, send, remove } = attachSupplementInbox(t, f.agent);
  f.agent.status = 'running';
  f.emit('turn/start', { turn: 1 });

  await f.bridge.receive(message('unclaimed-supplement', '/ps 只补给本轮'));
  assert.equal(send.mock.callCount(), 1);
  const [input] = send.mock.calls[0].arguments;
  assert.ok(input.id);
  assert.equal(pending.get(input.id), input);

  f.agent.status = 'idle';
  f.bridge.onEvent(f.agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } } });
  await f.bridge.idle();
  assert.deepEqual(remove.mock.calls.map(call => call.arguments), [[input.id]]);
  assert.equal(pending.size, 0);
  assert.deepEqual(f.prompts, []);
});

function attachFollowSession(f) {
  f.agent.status = 'running';
  f.agent.session.seq = 1;
  f.agent.session.snapshotEvents = () => [{ type: 'turn/start', seq: 0, data: { turn: 1 } }];
  f.services.agents.turnBoundaryOf = () => ({ lastTurn: 1, openTurnStartSeq: 0 });
  f.emit('turn/start', { turn: 1 });
  return (type, data) => f.bridge.onEvent(f.agent.session, { type, seq: f.agent.session.seq++, data });
}

for (const action of ['stop', 'reconnect']) {
  test(`${action} invalidates an active follow and its pending card updates`, async t => {
    const f = await setup(t, {
      config: { appId: 'app', appSecret: 'initial', enableFeishuCard: true },
      makeExtras: ({ connection, ...extras }) => ({ ...extras, connectFeishu: async () => connection }),
    });
    const emit = attachFollowSession(f);
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
    await f.bridge.receive(message('active-follow', '/follow', { chatType: 'p2p' }));
    await f.bridge.idle();
    assert.equal(f.replies('active-follow', 'interactive').length, 1);
    emit('assistant/message', { turn: 1, message: { channel: 'commentary', content: [{ type: 'text', text: 'pending update' }] } });
    if (action === 'stop') await f.bridge.stop();
    else {
      f.config.appSecret = 'rotated';
      await f.bridge.reconfigure();
    }
    const count = f.calls.length;
    t.mock.timers.tick(1500);
    emit('assistant/message', { turn: 1, message: { channel: 'final', content: [{ type: 'text', text: 'retired follow result' }] } });
    emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
    await f.bridge.idle();
    assert.equal(f.calls.length, count);
  });
}

test('/follow refuses a mixed turn after external steering revokes its Feishu route', async t => {
  const f = await setup(t);
  attachFollowSession(f);
  await f.bridge.receive(message('original'));
  f.claim(0, 1);
  f.emit('agent/inbox/spliced', { target: 'next-step', inserted: [{ source: { kind: 'user', rpcId: 'desktop-steering' } }] });
  await f.bridge.receive(message('mixed-follow', '/follow', { chatType: 'p2p' }));
  assert.match(f.texts('mixed-follow')[0], /其他入口.*DSH/);
});

test('a desktop claim blocks progress from inheriting the previous Feishu route before admission', async t => {
  const f = await setup(t);
  await f.bridge.receive(message('previous'));
  f.claim(0, 1);
  f.answer(1, 'previous result');
  await f.end(1);
  f.emit('turn/start', { turn: 2 });
  const input = { source: { kind: 'user', rpcId: 'desktop-claimed' } };
  f.bridge.onClaimed(f.agent, input, 2);
  f.bridge.onStream({ agent: f.agent, frame: { type: 'start', turn: 2 } });
  f.emit('user/message', input);
  f.answer(2, 'desktop result');
  await f.end(2);
  assert.equal(f.texts('previous').length, 1);
  assert.doesNotMatch(JSON.stringify(f.calls), /desktop result/);
});

test('/follow does not create a standing watch for later questions', async t => {
  const f = await setup(t);
  const emit = attachFollowSession(f);
  await f.bridge.receive(message('temporary-follow', '/follow', { chatType: 'p2p' }));
  emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
  await f.bridge.idle();
  assert.match(f.texts('temporary-follow').at(-1), /本轮已结束/);
  await f.bridge.receive(message('watch-list', '/watching', { chatType: 'p2p' }));
  assert.deepEqual(f.texts('watch-list'), ['关注的会话：']);
});

test('stopping the bridge during follow admission suppresses the initial card', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  attachFollowSession(f);
  const receiving = f.bridge.receive(message('pending-follow', '/follow', { chatType: 'p2p' }));
  await Promise.all([receiving, f.bridge.stop()]);
  assert.equal(f.calls.filter(({ kind }) => kind === 'card').length, 0);
});

test('a failed text follow receipt does not prevent delivery when the turn ends', async t => {
  const f = await setup(t);
  const emit = attachFollowSession(f);
  f.hooks.reply = request => request.data.content.includes('正在跟进') ? { code: 42 } : ok();
  await f.bridge.receive(message('follow-without-receipt', '/follow', { chatType: 'p2p' }));
  await f.bridge.idle();
  emit('step/end', undefined);
  emit('assistant/message', { turn: 1, message: { content: [
    { type: 'text', text: '工具调用前的公开进展' },
    { type: 'text' },
    { type: 'tool-call', id: 'call' },
  ] } });
  emit('assistant/message', { turn: 1, message: { channel: 'final', content: [{ type: 'text', text: '回执失败后的最终结果' }] } });
  emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
  await f.bridge.idle();
  assert.match(f.texts('follow-without-receipt').at(-1), /回执失败后的最终结果/);
  assert.equal((await f.readState()).outbox[0].delivered, true);
});

test('a stopped follow closes its progress card with the stop state', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const emit = attachFollowSession(f);
  await f.bridge.receive(message('stopped-follow', '/follow', { chatType: 'p2p' }));
  await f.bridge.idle();
  emit('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } });
  await f.bridge.idle();
  const [result] = (await f.readState()).outbox;
  assert.equal(result.summary.status, '已停止');
  assert.equal(result.card.closed, true);
});

test('unbinding a follow drops its throttled progress update before closing the card', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const emit = attachFollowSession(f);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  await f.bridge.receive(message('throttled-follow', '/follow', { chatType: 'p2p' }));
  await f.bridge.idle();
  t.mock.timers.tick(0);
  await f.bridge.idle();
  emit('assistant/message', { turn: 1, message: { channel: 'commentary', content: [{ type: 'text', text: '等待发送的进展' }] } });
  await f.bridge.receive(message('unbind-throttled-follow', '/unbind'));
  await f.bridge.idle();
  t.mock.timers.tick(1500);
  await f.bridge.idle();
  assert.match(JSON.stringify(f.calls), /已结束跟进/);
  assert.doesNotMatch(JSON.stringify(f.calls), /等待发送的进展/);
});

test('[DELIVERY-01] rejects invalid routes and unauthorised senders before admitting a newly allowed request', async t => {
  const f = await setup(t, { config: { allowOpenIds: '' } });
  await f.bridge.receive(message('', 'missing message ID'));
  await f.bridge.receive(message('missing-chat', 'missing chat ID', { chatId: '' }));
  await f.bridge.receive(message('from-app', 'application payload', { senderType: 'app' }));
  await f.bridge.receive(message('unknown-sender', 'missing open ID', { openId: undefined, userId: 'owner' }));
  await f.bridge.receive(message('empty-allowlist', 'eligible after configuration'));
  await f.bridge.receive(message('denied-group', 'private request', { chatType: 'group', openId: 'outsider' }));
  assert.deepEqual(f.prompts, []);
  const replies = () => f.calls.filter(call => call.kind === 'reply').map(call => call.request);
  assert.deepEqual(replies().map(request => request.path.message_id), ['unknown-sender', 'empty-allowlist', 'denied-group']);
  assert.match(replies()[0].data.content, /没有可用的 open_id/);
  assert.match(replies()[1].data.content, /allowOpenIds.*`owner`/);
  assert.match(replies()[2].data.content, /allowOpenIds.*`outsider`/);
  assert.doesNotMatch(JSON.stringify(replies()), /eligible after configuration|private request/);

  f.config.allowOpenIds = 'owner';
  await f.bridge.receive(message('new-allowed', 'send only the new request'));
  assert.deepEqual(f.prompts.map(request => [request.sessionId, request.content]), [
    ['s', [{ type: 'text', text: 'send only the new request' }]],
  ]);
});

test('[DELIVERY-02] applies the group mention gate and replies to each accepted original group message', async t => {
  const f = await setup(t, { config: { replyFooterTemplate: '' } });
  await f.bridge.receive(message('default-group', 'default group body', { chatType: 'group' }));
  f.claim(0, 1);
  f.answer(1, 'default group result');
  await f.end(1);

  f.config.groupReplyAll = false;
  await f.bridge.receive(message('no-mention', 'ignored body', { chatType: 'group', mentions: [] }));
  for (const [index, id, openId] of [[1, 'robot-mention', 'test-bot'], [2, 'person-mention', 'another-member']]) {
    await f.bridge.receive(message(id, `@_user_1 ${id} body`, {
      chatType: 'group', mentions: [{ key: '@_user_1', id: { open_id: openId } }],
    }));
    f.claim(index, index + 1);
    f.answer(index + 1, `${id} result`);
    await f.end(index + 1);
  }
  assert.deepEqual(f.prompts.map(request => [request.sessionId, request.content[0].text]), [
    ['s', 'default group body'], ['s', 'robot-mention body'], ['s', 'person-mention body'],
  ]);
  assert.deepEqual(f.calls.filter(call => call.kind === 'reply').map(({ request }) => [
    request.path.message_id, JSON.parse(request.data.content).text,
  ]), [
    ['default-group', 'default group result'], ['robot-mention', 'robot-mention result'], ['person-mention', 'person-mention result'],
  ]);
});

test('[DELIVERY-03] parallel copies of one inbound message create exactly one runnable request and one reply', async t => {
  const f = await setup(t, { config: { replyFooterTemplate: '' } });
  const incoming = message('repeated-source', 'one request');
  await Promise.all([f.bridge.receive(incoming), f.bridge.receive(incoming)]);
  assert.deepEqual((await f.readState()).pending.map(row => row.messageId), ['repeated-source']);
  f.claim(0, 1);
  f.answer(1, 'one result');
  await f.end(1);
  await f.bridge.receive(incoming);
  await f.bridge.idle();
  assert.equal(f.prompts.length, 1);
  assert.deepEqual(f.texts('repeated-source'), ['one result']);
  const state = await f.readState();
  assert.deepEqual(state.pending, []);
  assert.deepEqual(state.seen, ['repeated-source']);
});

test('[DELIVERY-04] prompts unbound private and group chats to select a workspace without entering DSH', async t => {
  const f = await setup(t, { state: null });
  for (const chatType of ['p2p', 'group']) {
    const id = `unbound-${chatType}`;
    await f.bridge.receive(message(id, 'ordinary text', { chatId: chatType, chatType }));
    assert.equal(f.texts(id).length, 1);
    assert.match(f.texts(id)[0], /还没有绑定会话.*\/workspaces.*\/use/);
  }
  assert.deepEqual(f.prompts, []);
  const state = await f.readState();
  assert.ok(Object.values(state.chats).every(chat => chat.sessionId === undefined));
  assert.deepEqual(state.pending, []);
});

test('[DELIVERY-05] submits rich text with two link forms and its image together and replies to the post', async t => {
  const { normalizeEvent } = await import('../../dist/feishu.js');
  const f = await setup(t, { config: { replyFooterTemplate: '' } });
  f.hooks.download = () => png;
  const post = { title: 'Test title', content: [[{ tag: 'text', text: 'Body ' },
      { tag: 'a', text: 'Displayed link', href: 'https://example.test/displayed' },
      { tag: 'text', text: ' ' }, { tag: 'a', href: 'https://example.test/fallback' }],
    [{ tag: 'img', image_key: 'inline-image' }]],
  };
  await f.bridge.receive(normalizeEvent({ event: {
    message: { message_id: 'rich-post', chat_id: 'chat', chat_type: 'p2p', message_type: 'post', content: JSON.stringify(post) },
    sender: { sender_type: 'user', sender_id: { open_id: 'owner' } },
  } }));
  assert.deepEqual(f.calls.filter(call => call.kind === 'download').map(({ request }) => request.path), [
    { message_id: 'rich-post', file_key: 'inline-image' },
  ]);
  assert.deepEqual(f.prompts.map(request => [request.sessionId, request.mode, request.clientTimeZone, request.content]), [
    ['s', 'queue', 'Asia/Shanghai', [
      { type: 'text', text: 'Test title\nBody Displayed link https://example.test/fallback' },
      { type: 'image', name: 'image', mediaType: 'image/png', data: png.toString('base64') },
    ]],
  ]);
  f.claim(0, 1);
  f.answer(1, 'post response');
  await f.end(1);
  assert.deepEqual(f.texts('rich-post'), ['post response']);
});

test('[DELIVERY-07] sender context is opt-in and is added once only after admission', async t => {
  const f = await setup(t);
  await f.bridge.receive(message('context-off', 'plain body'));
  assert.deepEqual(f.prompts[0].content, [{ type: 'text', text: 'plain body' }]);
  f.claim(0, 1);
  await f.end(1);

  f.config.injectSender = true;
  await f.bridge.receive(message('context-denied', 'never submit this', { openId: 'outsider', userId: 'owner' }));
  assert.equal(f.prompts.length, 1);
  assert.equal(f.replies('context-denied', 'interactive').length, 1);
  f.hooks.download = () => png;
  await f.bridge.receive(message('context-on', '', { messageType: 'image', content: { image_key: 'sample' } }));
  assert.equal(f.prompts.length, 2);
  const [prefix, image] = f.prompts[1].content;
  assert.equal(prefix.type, 'text');
  assert.equal(prefix.text.match(/\[feishu-bridge /g)?.length, 1);
  assert.match(prefix.text, /chat_id="chat" message_id="context-on"\]\n\n$/);
  assert.equal(image.type, 'image');
  assert.equal(f.prompts[1].content.length, 2);
});

test('[DELIVERY-08] honours each disabled reaction and removes processing on a failed goal turn', async t => {
  const f = await setup(t, { config: { replyFooterTemplate: '' } });
  for (const [index, [key, expected]] of [
    ['ackEmoji', ['OnIt', 'Done']], ['reactionEmoji', ['Get', 'Done']], ['doneEmoji', ['Get', 'OnIt']],
  ].entries()) {
    const id = `without-${key}`;
    f.config[key] = '';
    await f.bridge.receive(message(id));
    await f.bridge.idle();
    f.claim(index, index + 1);
    await f.bridge.idle();
    goal(f, 'create');
    goal(f, 'complete');
    f.answer(index + 1, `${id} result`);
    await f.end(index + 1);
    assert.deepEqual(f.emojis(id), expected);
    assert.deepEqual(f.texts(id), [`${id} result`]);
    delete f.config[key];
  }
  await f.bridge.receive(message('failed-with-goal'));
  await f.bridge.idle();
  f.claim(3, 4);
  await f.bridge.idle();
  const processing = f.calls.findIndex(({ kind, request }) => kind === 'reaction'
    && request.path.message_id === 'failed-with-goal' && request.data.reaction_type.emoji_type === 'OnIt');
  assert.ok(processing >= 0);
  goal(f, 'create');
  goal(f, 'complete');
  await f.end(4, 'failed');
  assert.deepEqual(f.emojis('failed-with-goal'), ['Get', 'OnIt']);
  assert.deepEqual(f.texts('failed-with-goal'), ['处理未完成：failed']);
  assert.deepEqual(f.calls.filter(({ kind, request }) => kind === 'deleteReaction'
    && request.path.message_id === 'failed-with-goal').at(-1)?.request.path, {
    message_id: 'failed-with-goal', reaction_id: `reaction-${processing + 1}`,
  });
});

test('[DELIVERY-09] coalesces live card updates for 1500 ms and uses the newest visibility limit', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true, progressVisibleLimit: 3 } });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  await f.bridge.receive(message('progress-source'));
  await f.bridge.idle();
  f.claim(0, 1);
  const updates = () => f.calls.filter(call => call.kind === 'cardUpdate' || call.kind === 'batch');
  f.answer(1, 'First public marker.', { channel: 'commentary' });
  t.mock.timers.tick(0);
  await f.bridge.idle();
  const [initial] = updates();
  assert.equal(updates().length, 1);
  assert.match(JSON.stringify(initial), /First public marker/);

  f.answer(1, 'Earlier pending marker.', { channel: 'commentary' });
  f.answer(1, 'Latest pending marker.', { channel: 'commentary' });
  f.answer(1, 'Hidden reasoning marker', { channel: 'reasoning' });
  f.bridge.onStream({ agent: { id: 's' }, frame: { type: 'reasoning-delta', turn: 1, text: 'Hidden stream marker' } });
  f.config.progressVisibleLimit = 1;
  t.mock.timers.tick(1499);
  await f.bridge.idle();
  assert.equal(updates().length, 1);
  t.mock.timers.tick(1);
  await f.bridge.idle();
  assert.equal(updates().length, 2);
  const latest = updates()[1];
  assert.equal(latest.request.path.card_id, initial.request.path.card_id);
  assert.match(JSON.stringify(latest), /Latest pending marker/);
  assert.doesNotMatch(JSON.stringify(latest), /First public marker|Earlier pending marker|Hidden reasoning marker|Hidden stream marker/);

  f.answer(1, 'Final answer');
  await f.end(1);
  assert.equal(f.calls.filter(call => call.kind === 'card').length, 1);
  assert.match(JSON.stringify(f.replies('progress-source', 'interactive')), /Final answer/);
  assert.doesNotMatch(JSON.stringify(f.calls), /Hidden reasoning marker|Hidden stream marker/);
  const [{ summary }] = (await f.readState()).outbox;
  assert.deepEqual(summary.thinking.map(item => item.text), ['First public marker.', 'Earlier pending marker.', 'Latest pending marker.']);
  assert.equal(summary.totals.thinking, 3);
});

test('[DELIVERY-11] clears stale final candidates after tools and retains only the valid replacement or turn fallback', async t => {
  const f = await setup(t, { config: { replyFooterTemplate: '' } });
  for (const [index, variant] of ['tool-event', 'embedded-tool', 'replacement', 'failed'].entries()) {
    const turn = index + 1;
    await f.bridge.receive(message(variant));
    f.claim(index, turn);
    f.emit('assistant/message', { turn, message: { content: [{ type: 'text', text: 'stale candidate' }] } });
    if (variant === 'embedded-tool') {
      f.answer(turn, 'working', { channel: 'commentary', parts: [{ type: 'tool-call', id: 'embedded', name: 'read' }] });
    } else {
      f.emit('tool/call', { turn, callId: 'standalone', name: 'read' });
    }
    if (variant === 'replacement') f.answer(turn, 'fresh complete final\nsecond line');
    f.answer(turn, 'public progress only', { channel: 'commentary' });
    await f.end(turn, variant === 'failed' ? 'failed' : 'completed');
  }
  assert.deepEqual(f.texts('tool-event'), ['本轮结束，等待后续进展。']);
  assert.deepEqual(f.texts('embedded-tool'), ['本轮结束，等待后续进展。']);
  assert.deepEqual(f.texts('replacement'), ['fresh complete final\nsecond line']);
  assert.deepEqual(f.texts('failed'), ['处理未完成：failed']);
  assert.doesNotMatch(JSON.stringify((await f.readState()).outbox), /stale candidate/);
});

test('[DELIVERY-12] confirms text and distinct attachments before Done and ignores duplicate output references and turn ends', async t => {
  const f = await setup(t, { config: { replyFooterTemplate: '' } });
  const reads = [];
  f.services.attachments = {
    async readImage(ref) { reads.push(ref.id); return { data: png.toString('base64') }; },
    async *readFileStream(ref) { reads.push(ref.id); yield Buffer.from('sample file'); },
  };
  const fileReply = f.gate();
  f.hooks.reply = async request => {
    if (request.data.msg_type === 'file') await fileReply.wait(request);
    return ok({ message_id: `reply-${f.calls.length}` });
  };
  await f.bridge.receive(message('three-outputs'));
  f.claim(0, 1);
  goal(f, 'create');
  goal(f, 'complete');
  const image = { type: 'image', attachment: { id: 'picture', name: 'picture.png' } };
  const file = { type: 'file', attachment: { id: 'document', name: 'notes.txt' } };
  f.answer(1, 'complete text', { parts: [image, file, image, file] });
  f.emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
  await fileReply.entered;
  assert.deepEqual(f.texts('three-outputs'), ['complete text']);
  const [partial] = (await f.readState()).outbox;
  assert.equal(partial.resultSent, true);
  assert.equal(partial.sentAttachments.length, 1);
  assert.ok(!f.emojis('three-outputs').includes('Done'));
  fileReply.release();
  await f.bridge.idle();
  await f.end(1);
  assert.deepEqual(reads, ['picture', 'document']);
  assert.deepEqual(f.calls.filter(call => call.kind === 'reply').map(({ request }) => [
    request.path.message_id, request.data.msg_type,
  ]), [['three-outputs', 'text'], ['three-outputs', 'image'], ['three-outputs', 'file']]);
  const [delivered] = (await f.readState()).outbox;
  assert.equal(delivered.resultSent, true);
  assert.equal(delivered.sentAttachments.length, 2);
  assert.equal(delivered.summary.status, '已完成');
  assert.equal(f.emojis('three-outputs').at(-1), 'Done');
});

test('[DELIVERY-14] reads the live signature template and title at turn completion', async t => {
  const title = { title: 'Before claim' };
  const f = await setup(t, {
    config: { replyFooterTemplate: '{SESSIONID}' },
    services: { sessionProjections: { snapshot: () => ({ values: title }) } },
  });
  await f.bridge.receive(message('live-signature'));
  f.claim(0, 1);
  f.answer(1, 'Final body');
  f.config.replyFooterTemplate = 'End title {SESSION}';
  title.title = 'Updated while running';
  await f.end(1);
  const [{ footerText }] = (await f.readState()).outbox;
  assert.equal(footerText, 'End title Updated while running');
  assert.deepEqual(f.texts('live-signature'), ['Final body\n\n────────\nEnd title Updated while running']);
});

async function executeSendTool(f) {
  const { registerSendTool } = await import('../../dist/send-tool.js');
  let tool;
  const source = { filePath: 'samples/report.txt', bytes: Buffer.from('sample text') };
  registerSendTool({
    tools: { register(definition) { tool = definition; } },
    workingDirectory: { ensure: () => '/workspace' },
    fs: {
      resolve(path) { assert.equal(path, source.filePath); return path; },
      stat: () => ({ type: 'file', size: source.bytes.length }),
      readBytes: () => source.bytes,
    },
  }, f.bridge);
  const signal = new AbortController().signal;
  return Object.assign(source, {
    run(args, callId, sessionId = 's', executionSignal = signal) {
      return tool.execute(args, { agent: { session: { id: sessionId }, ctx: {} }, callId, signal: executionSignal });
    },
  });
}

test('[SEND-01] routes all registered tool actions and the final answer to each claimed private or group request', async t => {
  const f = await setup(t, { state: { chats: { private: { sessionId: 's' }, group: { sessionId: 's' } } }, config: { replyFooterTemplate: '' } });
  const tool = await executeSendTool(f);
  for (const [index, [chatId, chatType]] of [['private', 'p2p'], ['group', 'group']].entries()) {
    const id = `request-${chatId}`;
    await f.bridge.receive(message(id, 'please send the samples', { chatId, chatType }));
    f.claim(index, index + 1);
    for (const [args, bytes] of [
      [{ action: 'message', text: `independent ${chatId} message` }],
      [{ action: 'file', file_path: 'samples/report.txt' }, Buffer.from('sample text')],
      [{ action: 'image', file_path: 'samples/picture.png' }, png],
    ]) {
      if (bytes) {
        tool.filePath = args.file_path;
        tool.bytes = bytes;
      }
      const receipt = await tool.run(args, args.action);
      assert.equal(receipt.status, 'sent');
      assert.equal(receipt.sentParts, 1);
      assert.equal(receipt.totalParts, 1);
      assert.deepEqual(await tool.run({ action: 'status', deliveryId: receipt.deliveryId }), receipt);
    }
    f.answer(index + 1, `final ${chatId} answer`);
    await f.end(index + 1);
    assert.deepEqual(f.texts(id), [`independent ${chatId} message`, `final ${chatId} answer`]);
  }
  assert.deepEqual(f.calls.filter(call => call.kind === 'reply').map(({ request }) => [request.path.message_id, request.data.msg_type]), [
    ['request-private', 'text'], ['request-private', 'file'], ['request-private', 'image'], ['request-private', 'text'],
    ['request-group', 'text'], ['request-group', 'file'], ['request-group', 'image'], ['request-group', 'text'],
  ]);
  assert.equal(f.calls.filter(call => call.kind === 'createMessage').length, 0);
});

test('[SEND-02] retains a settled origin until a new claim and refuses an old receipt across chat origins', async t => {
  const f = await setup(t, { state: { chats: { chat: { sessionId: 's' }, group: { sessionId: 's' } } }, config: { replyFooterTemplate: '' } });
  const tool = await executeSendTool(f);
  const send = (text) => tool.run({ action: 'message', text }, text);
  await f.bridge.receive(message('old-private'));
  assert.deepEqual(await tool.run({ action: 'status' }), { available: false, deliveries: [] });
  await assert.rejects(send('before claim'), { message: 'NO_ACTIVE_FEISHU_ORIGIN' });
  f.claim(0, 1);
  f.answer(1, 'private final');
  await f.end(1);

  f.hooks.reply = request => {
    if (request.data.content.includes('temporary failure')) throw new Error('temporary reply failure');
    return ok({ message_id: `reply-${f.calls.length}` });
  };
  const previous = await send('temporary failure');
  assert.equal(previous.status, 'failed');
  assert.equal(previous.retryable, true);
  assert.equal((await tool.run({ action: 'status' })).available, true);

  await f.bridge.receive(message('new-group', 'new source', { chatId: 'group', chatType: 'group' }));
  f.claim(1, 2);
  const count = f.calls.filter(call => call.kind === 'reply').length;
  assert.equal((await tool.run({ action: 'status', deliveryId: previous.deliveryId })).status, 'failed');
  await assert.rejects(tool.run({ action: 'retry', deliveryId: previous.deliveryId }), { message: 'DELIVERY_REVOKED' });
  assert.equal(f.calls.filter(call => call.kind === 'reply').length, count);
  assert.equal((await send('valid in new group')).status, 'sent');
  assert.deepEqual(f.texts('new-group'), ['valid in new group']);
  assert.deepEqual(f.texts('old-private'), ['private final', 'temporary failure']);
});

test('[SEND-06] leaves an uploaded file out of both chats if another request is claimed during upload', async t => {
  const f = await setup(t, { state: { chats: { chat: { sessionId: 's' }, group: { sessionId: 's' } } }, config: { replyFooterTemplate: '' } });
  const tool = await executeSendTool(f);
  await f.bridge.receive(message('old-file-origin'));
  f.claim(0, 1);
  f.answer(1, 'old final');
  await f.end(1);

  const upload = f.gate();
  f.hooks.file = async request => {
    const chunks = [];
    for await (const chunk of request.data.file) chunks.push(chunk);
    await upload.wait(Buffer.concat(chunks));
    return ok({ file_key: 'unused-upload' });
  };
  const pending = tool.run({ action: 'file', file_path: tool.filePath }, 'upload-call');
  assert.deepEqual(await upload.entered, tool.bytes);
  await f.bridge.receive(message('new-file-origin', 'another request', { chatId: 'group', chatType: 'group' }));
  const beforeClaim = (await tool.run({ action: 'status' })).available;
  f.claim(1, 2);
  upload.release();
  const receipt = await pending;
  assert.equal(beforeClaim, true);
  assert.equal(receipt.status, 'failed');
  assert.equal(receipt.errorCode, 'DELIVERY_REVOKED');
  assert.equal(receipt.sentParts, 0);
  assert.equal(receipt.retryable, false);
  assert.equal(f.calls.filter(call => call.kind === 'reply' && call.request.data.msg_type === 'file').length, 0);
  assert.equal((await tool.run({ action: 'message', text: 'fresh probe' }, 'probe')).status, 'sent');
  assert.deepEqual(f.texts('new-file-origin'), ['fresh probe']);
});

test('[SEND-07] retries the same Host call without sending again and includes the filename in the key conflict check', async t => {
  const f = await setup(t);
  const tool = await executeSendTool(f);
  await f.bridge.receive(message('idempotent-root'));
  f.claim(0, 1);
  const args = { action: 'message', text: 'call ID is the default key' };
  const first = await tool.run(args, 'original-call');
  const repeated = await tool.run(args, 'original-call');
  assert.equal(first.status, 'sent');
  assert.equal(repeated.deliveryId, first.deliveryId);
  assert.equal(repeated.alreadySent, true);
  await assert.rejects(tool.run({ ...args, text: 'changed text' }, 'original-call'), { message: 'IDEMPOTENCY_CONFLICT' });
  const other = await tool.run(args, 'other-call');
  assert.equal(other.status, 'sent');
  assert.notEqual(other.deliveryId, first.deliveryId);
  assert.deepEqual(f.texts('idempotent-root'), [args.text, args.text]);

  const file = { action: 'file', file_path: tool.filePath, deliveryId: 'file-key' };
  const sent = await tool.run(file, 'file-call');
  assert.equal(sent.status, 'sent');
  tool.filePath = 'different-dir/report.txt';
  assert.equal((await tool.run({ ...file, file_path: tool.filePath }, 'same-name')).deliveryId, sent.deliveryId);
  tool.filePath = 'samples/renamed.txt';
  await assert.rejects(tool.run({ ...file, file_path: tool.filePath }, 'different-name'), { message: 'IDEMPOTENCY_CONFLICT' });
  assert.equal(f.calls.filter(call => call.kind === 'file').length, 1);
  assert.equal(f.replies('idempotent-root', 'file').length, 1);
});

test('[SEND-12] limits status list and receipt lookups to the trusted execution session', async t => {
  const f = await setup(t, { state: { chats: { chat: { sessionId: 's' }, other: { sessionId: 'other-session' } } } });
  const tool = await executeSendTool(f);
  const send = (sessionId, text) => tool.run({ action: 'message', text }, text, sessionId);
  await f.bridge.receive(message('status-origin'));
  f.claim(0, 1);
  await f.bridge.receive(message('other-status-origin', 'other request', { chatId: 'other' }));
  f.claim(1, 1);
  f.hooks.reply = ({ data }) => {
    if (data.content.includes('failed body')) throw new Error('private transport detail');
    return ok({ message_id: `reply-${f.calls.length}` });
  };
  const sent = await send('s', 'private successful body');
  const failed = await send('s', 'failed body');
  const foreign = await send('other-session', 'other session body');
  assert.equal(sent.status, 'sent');
  assert.equal(failed.status, 'failed');
  assert.equal(foreign.status, 'sent');
  const ownList = await tool.run({ action: 'status' });
  assert.deepEqual(ownList, { available: true, deliveries: [sent, failed] });
  assert.doesNotMatch(JSON.stringify(ownList), /originToken|private successful body|failed body|private transport detail/);
  assert.deepEqual(await tool.run({ action: 'status', deliveryId: failed.deliveryId }), failed);
  assert.deepEqual(await tool.run({ action: 'status' }, undefined, 'other-session'), { available: true, deliveries: [foreign] });
  await assert.rejects(tool.run({ action: 'status', deliveryId: foreign.deliveryId }), { message: 'DELIVERY_NOT_FOUND' });
  await assert.rejects(tool.run({ action: 'status', deliveryId: sent.deliveryId }, undefined, 'other-session'), { message: 'DELIVERY_NOT_FOUND' });
});

test('[SEND-13] restores actual receipts after bridge restart without restoring the old route or content', async t => {
  const f = await setup(t, { config: { replyFooterTemplate: '' } });
  const tool = await executeSendTool(f);
  await f.bridge.receive(message('before-restart'));
  f.claim(0, 1);
  f.hooks.reply = ({ data }) => {
    if (data.content.includes('transient payload')) return { code: 2200, msg: 'secret error' };
    if (data.content.includes('permanent payload')) return { code: 234001, msg: 'secret error' };
    return ok({ message_id: `reply-${f.calls.length}` });
  };
  const send = text => tool.run({ action: 'message', text }, text);
  const sent = await send('sent payload');
  const temporary = await send('transient payload');
  const permanent = await send('permanent payload');
  assert.equal(sent.status, 'sent');
  assert.equal(temporary.retryable, true);
  assert.equal(permanent.retryable, false);
  await f.end(1);
  await f.bridge.idle();
  const stored = await f.readState();
  assert.doesNotMatch(JSON.stringify(stored), /sent payload|transient payload|permanent payload|secret error/);
  await f.bridge.stop();
  await f.startBridge().start();
  const restored = await executeSendTool(f);
  assert.deepEqual(await restored.run({ action: 'status' }), {
    available: false, deliveries: [sent, { ...temporary, status: 'expired', errorCode: 'CONTENT_EXPIRED', retryable: false }, permanent],
  });
  const count = f.calls.filter(call => call.kind === 'reply').length;
  await assert.rejects(restored.run({ action: 'retry', deliveryId: temporary.deliveryId }), { message: 'NO_ACTIVE_FEISHU_ORIGIN' });
  assert.equal(f.calls.filter(call => call.kind === 'reply').length, count);
  await f.bridge.receive(message('after-restart'));
  f.claim(1, 2);
  await assert.rejects(restored.run({ action: 'retry', deliveryId: temporary.deliveryId }), { message: 'DELIVERY_REVOKED' });
  assert.equal((await restored.run({ action: 'message', text: 'after restart probe' }, 'new-call')).status, 'sent');
  assert.deepEqual(f.texts('after-restart'), ['after restart probe']);
});

async function openCompactHelp(f, chatId = 'chat') {
  const trigger = 'compact-help';
  await f.bridge.receive(message(trigger, '/help', { chatId }));
  const { buttons, ...route } = menuEvent(f, trigger);
  const event = { ...route, chatId };
  const click = value => f.bridge.onAction({ ...event, value });
  await click(buttons.find(button => button.id === 'maintenance'));
  await f.bridge.idle();
  const button = () => patchedButtons(f, event.messageId).find(button => button.id === 'compact');
  assert.ok(button());
  return { event, click, button };
}

async function compactRoute(f, entry) {
  if (entry === 'text') return { id: 'compact', submit: () => f.bridge.receive(message('compact', '/compact')) };
  const { event, click, button } = await openCompactHelp(f);
  return {
    id: event.messageId,
    async submit() {
      assert.deepEqual(await click(button()), { toast: { type: 'info', content: '正在处理，请稍候。' } });
    },
  };
}

async function compactActivity(f, kind) {
  const activity = await readFile(join(f.dir, 'activity.log'), 'utf8');
  return activity.trim().split('\n').map(line => JSON.parse(line)).filter(entry => entry.kind === kind);
}

test('[COMPACT-01] both busy entries skip execution, cancellation and new model work', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const routes = await Promise.all(['text', 'help'].map(entry => compactRoute(f, entry)));
  const hostCalls = [];
  f.services.commands = { execute() { hostCalls.push('execute'); } };
  f.services.sessions = { async flush() { hostCalls.push('flush'); } };
  f.services.sessionController.cancel = () => { hostCalls.push('cancel'); return { accepted: true }; };

  f.agent.status = 'running';
  f.emit('turn/start', { turn: 7 });
  for (const { id, submit } of routes) {
    await submit();
    await f.bridge.idle();
    assert.deepEqual(f.texts(id), ['未执行：当前会话忙碌，不打断当前任务。']);
    assert.equal(f.emojis(id).includes('Done'), false);
  }
  await f.bridge.receive(message('busy-status', '/status'));
  assert.match(f.texts('busy-status')[0], /状态：正在回复.*\n排队：0/);
  assert.deepEqual(hostCalls, []);
  assert.deepEqual(f.prompts, []);
  f.agent.status = 'idle';
  await f.end(7);
});

test('[COMPACT-04] a changed target, tab or page revision refreshes help without executing compact', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  f.sessions.push({ sessionId: 's2', title: 'Second session', cwd: f.workspaces[0].path });
  f.services.agents.get = id => ({ s: f.agent, s2: { status: 'idle', session: { id: 's2' } } })[id];
  const { event, click, button } = await openCompactHelp(f);
  const executions = [];
  f.services.commands = { execute(agent, text) { executions.push([agent.session.id, text]); } };
  const patches = () => f.calls.filter(call => call.kind === 'patch' && call.request.path.message_id === event.messageId);
  const checkStale = async value => {
    const count = patches().length;
    assert.equal((await click(value)).toast.type, 'info');
    await f.bridge.idle();
    assert.deepEqual(executions, []);
    assert.equal(patches().length, count + 1);
    assert.match(f.texts(event.messageId).at(-1), /操作目标已变化.*请重新确认/);
  };
  const first = button();
  await click(patchedButtons(f, event.messageId).find(value => value.id === 'questions'));
  await f.bridge.idle();
  await checkStale(first);
  await click(patchedButtons(f, event.messageId).find(value => value.id === 'maintenance'));
  await f.bridge.idle();
  assert.notEqual(button().revision, first.revision);
  await checkStale(first);

  const current = button();
  await f.bridge.receive(message('switch-compact-target', '/switch s2'));
  assert.equal((await f.readState()).chats.chat.sessionId, 's2');
  await checkStale(current);
  assert.match(patches().at(-1).request.data.content, /压缩会话「Second session」/);
  assert.equal(f.emojis(event.messageId).includes('Done'), false);
  assert.deepEqual(f.prompts, []);
});

test('[COMPACT-04] another allowed operator and an expired menu cannot execute or refresh compact', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const { event, click, button } = await openCompactHelp(f);
  const value = button();
  const executions = [];
  f.services.commands = { execute(...args) { executions.push(args); } };
  const count = f.calls.length;

  const rejected = { toast: { type: 'error', content: '菜单已过期或无权操作，请重新发送命令。' } };
  assert.deepEqual(await f.bridge.onAction({ ...event, value, openId: 'other' }), rejected);
  now += 10 * 60_000;
  assert.deepEqual(await click(value), rejected);
  await f.bridge.idle();
  assert.deepEqual(f.calls.slice(count), []);
  assert.deepEqual(executions, []);
  assert.deepEqual(f.prompts, []);
});

test('[COMPACT-04] an authorized help button still compacts after rebinding the same session', async t => {
  const f = await setup(t, { config: { enableFeishuCard: true } });
  const { event, click, button } = await openCompactHelp(f);
  const original = button();
  const patches = () => f.calls.filter(call => call.kind === 'patch' && call.request.path.message_id === event.messageId);
  const patchCount = patches().length;
  const executed = [];
  f.services.commands = { execute(agent, text) {
    executed.push([agent, text]);
    return { result: { kind: 'success', text: '原会话压缩完成' } };
  } };

  await f.bridge.receive(message('unbind-before-rebinding', '/unbind'));
  assert.equal((await f.readState()).chats.chat?.sessionId, undefined);
  await f.bridge.receive(message('rebind-original-session', '/switch s'));
  assert.match(f.texts('rebind-original-session')[0], /会话：Session/);

  assert.deepEqual(await click(original), { toast: { type: 'info', content: '正在处理，请稍候。' } });
  await f.bridge.idle();
  assert.deepEqual(executed, [[f.agent, '/compact']]);
  assert.deepEqual(f.texts(event.messageId), ['原会话压缩完成']);
  assert.ok(f.emojis(event.messageId).includes('Done'));
  assert.equal(patches().length, patchCount);
  assert.deepEqual(f.prompts, []);
});

for (const entry of ['text', 'help']) {
  test(`[COMPACT-06] ${entry} compact reports a Host throw and removes its processing reaction`, { timeout: 5000 }, async t => {
    const f = await setup(t, { config: { enableFeishuCard: true } });
    const { id, submit } = await compactRoute(f, entry);
    const exercising = f.gate();
    const processing = Promise.withResolvers();
    f.hooks.reaction = request => {
      if (request.data.reaction_type.emoji_type === 'OnIt') {
        processing.resolve();
        return ok({ reaction_id: 'compact-processing' });
      }
      return ok({ reaction_id: `reaction-${f.calls.length}` });
    };
    const executions = [];
    const flushes = [];
    f.services.commands = { async execute(agent, text) {
      executions.push({ agent, text });
      await exercising.wait();
      throw new Error('宿主拒绝压缩');
    } };
    f.services.sessions = { async flush(session) { flushes.push(session); } };

    const work = submit();
    await exercising.entered;
    await processing.promise;
    assert.deepEqual(f.texts(id), []);
    exercising.release();
    await work;
    await f.bridge.idle();

    assert.deepEqual(executions, [{ agent: f.agent, text: '/compact' }]);
    assert.deepEqual(f.texts(id), ['处理失败：宿主拒绝压缩']);
    assert.ok(f.calls.some(({ kind, request }) => kind === 'deleteReaction'
      && request.path.message_id === id && request.path.reaction_id === 'compact-processing'));
    assert.equal(f.emojis(id).includes('Done'), false);
    assert.deepEqual(flushes, []);
    assert.deepEqual(f.prompts, []);
  });
}

test('[COMPACT-07] logs command flush failures while retaining successful and failed Host outcomes', async t => {
  const f = await setup(t);
  const steps = [];
  f.services.sessions = { async flush(session) {
    assert.equal(session, f.agent.session);
    steps.push('flush');
    throw new Error('simulated flush rejection');
  } };
  f.hooks.reply = ({ path }) => {
    steps.push(path.message_id);
    return ok({ message_id: `reply-${f.calls.length}` });
  };

  for (const [kind, expected] of [['success', '宿主报告成功'], ['error', '处理失败：宿主报告失败']]) {
    const id = `flush-${kind}`;
    f.services.commands = { execute() {
      steps.push('execute');
      return { result: { kind, text: kind === 'success' ? '宿主报告成功' : '宿主报告失败' } };
    } };
    await f.bridge.receive(message(id, '/compact'));
    await f.bridge.idle();
    assert.deepEqual(f.texts(id), [expected]);
    assert.equal(f.emojis(id).includes('Done'), kind === 'success');
  }
  assert.deepEqual(steps, ['execute', 'flush', 'flush-success', 'execute', 'flush', 'flush-error']);
  assert.deepEqual((await compactActivity(f, 'session-flush-failed'))
    .map(({ failed, sessionId, stage, errorCode }) => ({ failed, sessionId, stage, errorCode })),
  Array.from({ length: 2 }, () => ({ failed: true, sessionId: 's', stage: 'command-flush', errorCode: 'SESSION_FLUSH_FAILED' })));
  assert.deepEqual(f.prompts, []);
});

test('[COMPACT-08] a successful Host result after timeout still reaches Feishu once', { timeout: 5000 }, async t => {
  const f = await setup(t, { config: { compactTimeoutSeconds: 1 } });
  const host = f.gate();
  const executions = [];
  const flushes = [];
  f.services.commands = { async execute(agent, text, args, signal) {
    executions.push({ agent, text, args });
    await host.wait(signal);
    return { result: { kind: 'success', text: '取消请求后的宿主成功' } };
  } };
  f.services.sessions = { async flush(session) { flushes.push(session); } };
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const work = f.bridge.receive(message('late-compact', '/compact'));
  const signal = await host.entered;
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1000);
  assert.equal(signal.aborted, true);
  assert.equal(signal.reason.name, 'CompactWaitTimeout');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.texts('late-compact'), []);
  assert.deepEqual(flushes, []);
  host.release();
  await work;
  await f.bridge.idle();

  assert.deepEqual(f.texts('late-compact'), ['取消请求后的宿主成功']);
  assert.equal(f.emojis('late-compact').filter(emoji => emoji === 'Done').length, 1);
  assert.deepEqual(executions, [{ agent: f.agent, text: '/compact', args: [] }]);
  assert.deepEqual(flushes, [f.agent.session]);
  assert.deepEqual(f.prompts, []);
});

for (const entry of ['text', 'help']) {
  test(`[COMPACT-09] ${entry} compact suppresses a successful result returned after bridge shutdown begins`, { timeout: 5000 }, async t => {
    const f = await setup(t, { config: { enableFeishuCard: true, compactTimeoutSeconds: 0 } });
    const { id, submit } = await compactRoute(f, entry);
    const host = f.gate();
    const issued = [];
    f.services.commands = { async execute(_agent, text, _args, signal) {
      issued.push(text);
      await host.wait(signal);
      return { result: { kind: 'success', text: '关闭后返回成功' } };
    } };

    const work = submit();
    const signal = await host.entered;
    assert.equal(signal.aborted, false);
    const closing = f.bridge.stop();
    try {
      assert.equal(signal.aborted, true);
    } finally {
      host.release();
      await Promise.all([work, closing]);
    }
    assert.deepEqual(f.texts(id), []);
    assert.equal(f.emojis(id).includes('Done'), false);
    assert.deepEqual(issued, ['/compact']);
    assert.deepEqual(f.prompts, []);
  });
}

test('[COMPACT-10] the bridge preserves case and parameter spacing on the text command', { timeout: 5000 }, async t => {
  const f = await setup(t, { config: { doneEmoji: 'OK' } });
  const host = f.gate();
  f.services.commands = { async execute(agent, text, args, signal) {
    await host.wait({ agent, text, args, signal });
    return { result: { kind: 'success' } };
  } };
  const raw = '/CoMpAcT  keep   recent';
  const work = f.bridge.receive(message('text-variant', raw));
  const { agent, text, args, signal } = await host.entered;
  assert.equal(agent, f.agent);
  assert.equal(text, raw);
  assert.deepEqual(args, []);
  assert.equal(signal.aborted, false);
  host.release();
  await work;
  await f.bridge.idle();
  assert.deepEqual(f.texts('text-variant'), ['已执行。']);
  assert.equal(f.emojis('text-variant').at(-1), 'OK');
  assert.equal(f.emojis('text-variant').includes('Done'), false);
  assert.deepEqual(f.prompts, []);
});

test('[COMPACT-11] compact resolves the new binding after queued switching and holds later commands', { timeout: 5000 }, async t => {
  const f = await setup(t);
  const secondTitle = 'Queue target';
  const second = { status: 'idle', session: { id: 's2' } };
  f.sessions.push({ sessionId: 's2', title: secondTitle, cwd: f.workspaces[0].path });
  f.services.agents.get = id => ({ s: f.agent, s2: second })[id];
  const listing = f.gate();
  const host = f.gate();
  f.services.sessionController.list = async () => {
    await listing.wait();
    return { items: f.sessions };
  };
  const executions = [];
  f.services.commands = { async execute(agent) {
    executions.push(agent);
    await host.wait();
    return { result: { kind: 'success', text: '完成新会话压缩' } };
  } };

  const switching = f.bridge.receive(message('compact-switch', '/switch s2'));
  await listing.entered;
  assert.equal((await f.readState()).chats.chat.sessionId, 's');
  const compacting = f.bridge.receive(message('queued-compact', '/compact'));
  const reporting = f.bridge.receive(message('compact-status', '/status'));
  assert.deepEqual(executions, []);
  listing.release();
  await host.entered;
  assert.deepEqual(executions, [second]);
  assert.match(f.texts('compact-switch')[0], /会话：Queue target/);
  assert.deepEqual(f.texts('queued-compact'), []);
  assert.deepEqual(f.texts('compact-status'), []);
  host.release();
  await Promise.all([switching, compacting, reporting]);
  await f.bridge.idle();

  const routeIds = f.calls.filter(({ kind, request }) => kind === 'reply' && request.data.msg_type === 'text')
    .map(({ request }) => request.path.message_id);
  assert.deepEqual(routeIds, ['compact-switch', 'queued-compact', 'compact-status']);
  assert.deepEqual(f.texts('queued-compact'), ['完成新会话压缩']);
  assert.match(f.texts('compact-status')[0], /会话：Queue target/);
  assert.deepEqual(f.prompts, []);
});

test('[COMPACT-11] text and help arbitrate by session before Host resolution and release on failure', { timeout: 5000 }, async t => {
  const f = await setup(t, {
    state: { chats: { ...stateWithBinding.chats, second: { sessionId: 's' }, third: { sessionId: 's2' } } },
    config: { enableFeishuCard: true },
  });
  const { event, click, button } = await openCompactHelp(f, 'second');
  const resolving = f.gate();
  const compacting = f.gate();
  const secondAgent = { status: 'idle', session: { id: 's2' } };
  let resolutions = 0;
  f.services.agents.get = id => id === 's2' ? secondAgent : undefined;
  f.services.fileUploads = { async resolveAgent(id) {
    assert.equal(id, 's');
    if (++resolutions === 1) await resolving.wait(id);
    return f.agent;
  } };
  const executions = [];
  f.services.commands = { async execute(agent, text) {
    executions.push([agent.session.id, text]);
    if (text === '/compact first') {
      await compacting.wait(agent.session.id);
      throw new Error('宿主压缩失败');
    }
    return { result: { kind: 'success', text: '压缩完成' } };
  } };
  const cardReply = Promise.withResolvers();
  f.hooks.reply = request => {
    if (request.path.message_id === event.messageId) cardReply.resolve();
    return ok();
  };

  const first = f.bridge.receive(message('first-chat-compact', '/compact first'));
  assert.equal(await resolving.entered, 's');
  assert.equal((await click(button())).toast.type, 'info');
  await cardReply.promise;
  const busy = '未执行：当前会话忙碌，不打断当前任务。';
  assert.deepEqual(f.texts(event.messageId), [busy]);
  assert.equal(resolutions, 1);
  assert.deepEqual(executions, []);
  assert.equal(f.emojis(event.messageId).includes('Done'), false);

  resolving.release();
  assert.equal(await compacting.entered, 's');
  await f.bridge.receive(message('second-chat-text-compact', '/compact', { chatId: 'second' }));
  assert.deepEqual(f.texts('second-chat-text-compact'), [busy]);
  assert.equal(f.emojis('second-chat-text-compact').includes('Done'), false);
  await f.bridge.receive(message('different-session-compact', '/compact', { chatId: 'third' }));
  assert.deepEqual(f.texts('different-session-compact'), ['压缩完成']);
  assert.deepEqual(executions, [['s', '/compact first'], ['s2', '/compact']]);

  compacting.release();
  await first;
  assert.deepEqual(f.texts('first-chat-compact'), ['处理失败：宿主压缩失败']);
  assert.equal((await click(button())).toast.type, 'info');
  await f.bridge.idle();
  assert.deepEqual(f.texts(event.messageId), [busy, '压缩完成']);
  assert.deepEqual(executions, [['s', '/compact first'], ['s2', '/compact'], ['s', '/compact']]);
  assert.equal(resolutions, 2);
  assert.deepEqual(f.prompts, []);
});

test('[COMPACT-11] a cancelled help compact stays busy until the Host settles and then allows retry', { timeout: 5000 }, async t => {
  const f = await setup(t, {
    state: { chats: { ...stateWithBinding.chats, second: { sessionId: 's' } } },
    config: { enableFeishuCard: true, compactTimeoutSeconds: 1 },
  });
  const { event, click, button } = await openCompactHelp(f);
  const host = f.gate();
  const executions = [];
  f.services.commands = { async execute(agent, text, _args, signal) {
    executions.push([agent, text]);
    if (executions.length === 1) {
      await host.wait(signal);
      throw signal.reason;
    }
    return { result: { kind: 'success', text: '重试压缩完成' } };
  } };
  t.mock.timers.enable({ apis: ['setTimeout'] });

  assert.equal((await click(button())).toast.type, 'info');
  const signal = await host.entered;
  t.mock.timers.tick(1000);
  assert.equal(signal.reason.name, 'CompactWaitTimeout');
  await f.bridge.receive(message('compact-before-host-settles', '/compact', { chatId: 'second' }));
  assert.deepEqual(f.texts('compact-before-host-settles'), ['未执行：当前会话忙碌，不打断当前任务。']);
  assert.deepEqual(f.texts(event.messageId), []);
  assert.deepEqual(executions, [[f.agent, '/compact']]);

  host.release();
  await f.bridge.idle();
  assert.match(f.texts(event.messageId)[0], /已请求取消.*实际压缩结果需在 DSH 会话中查看/);
  assert.equal(f.emojis(event.messageId).includes('Done'), false);
  await f.bridge.receive(message('compact-after-host-settles', '/compact retry', { chatId: 'second' }));
  assert.deepEqual(f.texts('compact-after-host-settles'), ['重试压缩完成']);
  assert.deepEqual(executions, [[f.agent, '/compact'], [f.agent, '/compact retry']]);
  assert.deepEqual(f.prompts, []);
});

for (const entry of ['text', 'help']) {
  test(`[COMPACT-12] ${entry} compact logs Feishu reply failure without repeating the successful Host command`, async t => {
    const f = await setup(t, { config: { enableFeishuCard: true, logLevel: 'WARN' } });
    const { id, submit } = await compactRoute(f, entry);
    const calls = [];
    const successText = '宿主已经压缩';
    f.services.commands = { execute(agent) {
      calls.push(['execute', agent.session.id]);
      return { result: { kind: 'success', text: successText } };
    } };
    f.services.sessions = { async flush(session) { calls.push(['flush', session.id]); } };
    const delivered = [];
    f.hooks.reply = ({ path, data }) => {
      assert.equal(path.message_id, id);
      const { text } = JSON.parse(data.content);
      if (text === successText) return { code: 234001, msg: 'simulated Feishu rejection' };
      delivered.push(text);
      return ok({ message_id: 'failure-feedback' });
    };

    await submit();
    await f.bridge.idle();
    const fallback = '命令已处理，结果发送失败。';
    assert.deepEqual(f.texts(id), entry === 'text' ? [successText] : [successText, fallback]);
    assert.deepEqual(delivered, entry === 'text' ? [] : [fallback]);
    assert.deepEqual(calls, [['execute', 's'], ['flush', 's']]);
    assert.deepEqual((await compactActivity(f, 'reply-failed'))
      .map(({ failed, messageId, stage, errorCode }) => ({ failed, messageId, stage, errorCode })),
    [{ failed: true, messageId: id, stage: 'reply', errorCode: 234001 }]);
    assert.deepEqual(f.prompts, []);
  });
}
