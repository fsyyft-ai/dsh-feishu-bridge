/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeAction } from '../dist/feishu.js';
import { createFailureNotifications } from '../dist/failure-notifications.js';
import { binding, buttons, content, other, owner, setupBridge } from './support/question-approval-bridge.js';

const dm = { chatId: 'private-chat' };
const created = f => f.calls.filter(call => call.kind === 'create');
const error = code => ({ kind: 'error', error: { code, message: 'token=synthetic-private-value' } });

async function watch(t, chat = binding, command = '/watch') {
  const f = await setupBridge(t, { chats: { [dm.chatId]: chat } });
  const agent = f.agents[binding.sessionId];
  agent.model = { current: () => ({ provider: 'primary', model: 'first' }) };
  f.services.sessionController.modelCatalog = async () => ({ groups: [{ id: 'primary', name: 'Primary', models: [
    { id: 'first', name: 'First Model' }, { id: 'second', name: 'Second Model' },
  ] }] });
  f.services.sessionProjections = {
    snapshot(session, keys) {
      if (keys[0] !== 'conversationContinuation') return { values: {} };
      assert.equal(session, agent.session);
      assert.deepEqual(keys, ['conversationContinuation']);
      return { values: { conversationContinuation: f.continuation ?? null } };
    },
  };
  f.services.sessionController.prompt = async request => {
    f.prompts.push(request);
    return { accepted: true };
  };
  await f.receive('watch', command, dm);
  await f.bridge.idle();
  assert.ok((await f.state()).questionState.subscriptions.some(row => row.sessionId === binding.sessionId && row.openId === owner));
  return f;
}

function emit(f, type, data) {
  const { session } = f.agents[binding.sessionId];
  session.seq = (session.seq ?? 0) + 1;
  if (type === 'turn/start') f.continuation = null;
  if (type === 'turn/end' && data.reason.error?.code === 'SERVER') f.continuation = session.seq;
  f.bridge.onEvent(session, { type, seq: session.seq, time: Date.now(), data });
}

async function fail(f, turn = 1, code = 'SERVER') {
  emit(f, 'turn/start', { turn });
  emit(f, 'turn/end', { turn, reason: error(code) });
  await f.bridge.idle();
}

function click(f, card, action, openId = owner) {
  const value = buttons(content(card)).find(button => button.failureAction === action);
  assert.ok(value?.failureToken, `缺少异常卡按钮 ${action}`);
  return f.bridge.onAction(normalizeAction({ operator: { open_id: openId }, context: {
    open_chat_id: dm.chatId, open_message_id: card.receipt.message_id, chat_type: 'p2p',
  }, action: { value } }));
}

test('[FAILURE-01] 桌面轮次失败私发关注者，重复结束只通知一次，下一轮 UNKNOWN 仍通知', async t => {
  const f = await watch(t);
  await fail(f);
  emit(f, 'turn/end', { turn: 1, reason: error('SERVER') });
  await f.bridge.idle();
  assert.equal(created(f).length, 1);
  const [card] = created(f);
  assert.equal(card.request.params.receive_id_type, 'open_id');
  assert.equal(card.request.data.receive_id, owner);
  assert.equal(card.request.data.msg_type, 'interactive');
  assert.match(card.request.data.content, /Session A/);
  assert.match(card.request.data.content, /SERVER/);
  assert.doesNotMatch(card.request.data.content, /synthetic-private-value/);
  assert.deepEqual(buttons(content(card)).map(value => value.failureAction).sort(), ['ignore', 'model', 'retry', 'switch']);
  await fail(f, 2, 'UNKNOWN');
  assert.equal(created(f).length, 2);
  assert.match(created(f)[1].request.data.content, /UNKNOWN/);
  assert.equal(buttons(content(created(f)[1])).some(value => value.failureAction === 'retry'), false);
});

test('[FAILURE-02] 重试后正常完成、主动停止和取关后失败均不通知', async t => {
  const f = await watch(t);
  emit(f, 'turn/start', { turn: 1 });
  emit(f, 'llm/retry', { turn: 1, step: 1, error: error('TIMEOUT').error });
  emit(f, 'llm/retry-started', { turn: 1, step: 1 });
  await f.bridge.idle();
  assert.deepEqual(created(f), []);
  emit(f, 'turn/end', { turn: 1, reason: { kind: 'completed' } });
  emit(f, 'turn/start', { turn: 2 });
  emit(f, 'turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } });
  await f.bridge.idle();
  assert.deepEqual(created(f), []);
  await f.receive('unwatch', '/unwatch', dm);
  await fail(f, 3);
  assert.deepEqual(created(f), []);
});

for (const enabled of [false, true]) {
  test(`[FAILURE-03] 群内多人关注，群聊异常通知${enabled ? '开启时仅发一张' : '默认关闭'}`, async t => {
    const f = await setupBridge(t, { config: { groupQuestionNotifications: true, ...(enabled && { groupFailureNotifications: true }) } });
    for (const openId of [owner, other]) await f.receive(`watch-${openId}`, '/watch', { chatType: 'group', openId });
    await f.bridge.idle();
    assert.equal((await f.state()).questionState.subscriptions.length, 2);
    await fail(f);
    assert.deepEqual(created(f).map(call => [call.request.params.receive_id_type, call.request.data.receive_id]),
      enabled ? [['chat_id', 'chat']] : []);
  });
}

test('[FAILURE-04] 仅本人可忽略，异步更新原卡，旧按钮失效且不取消后续关注', async t => {
  const f = await watch(t);
  await fail(f);
  const [card] = created(f);
  const patches = () => f.calls.filter(call => call.kind === 'patch' && call.request.path.message_id === card.receipt.message_id);
  assert.equal((await click(f, card, 'ignore', other)).toast.type, 'error');
  assert.equal((await click(f, card, 'ignore')).toast.type, 'success');
  assert.equal(patches().length, 0);
  await f.bridge.idle();
  assert.equal(patches().length, 1);
  assert.match(patches()[0].request.data.content, /已忽略/);
  assert.deepEqual(buttons(content(patches()[0])), []);
  assert.equal((await click(f, card, 'retry')).toast.type, 'error');
  assert.deepEqual(f.prompts, []);
  await fail(f, 2);
  assert.equal(created(f).length, 2);
});

test('[FAILURE-05] 当前绑定 B 时收到已关注 A 的异常，可从原卡切换到 A', async t => {
  const f = await watch(t, { sessionId: 'session-b', sessionTitle: 'Session B', workspaceId: 'wb', workspaceTitle: 'Workspace B',
    sessions: [{ id: binding.sessionId, title: binding.sessionTitle, cwd: '/workspace-a' }] }, '/watch 1');
  await fail(f);
  assert.equal((await f.state()).chats[dm.chatId].sessionId, 'session-b');
  assert.equal((await click(f, created(f)[0], 'switch')).toast.type, 'success');
  await f.bridge.idle();
  assert.equal((await f.state()).chats[dm.chatId].sessionId, binding.sessionId);
  assert.deepEqual(f.prompts, []);
});

test('[FAILURE-05] 未绑定时从异常卡切回，状态和模型菜单均使用投影标题', async t => {
  const f = await watch(t);
  const agent = f.agents[binding.sessionId];
  delete agent.session.header.title;
  const snapshot = f.services.sessionProjections.snapshot;
  f.services.sessionProjections.snapshot = (session, keys) => keys[0] === 'title'
    ? { values: { title: '最新测试标题' } } : snapshot(session, keys);
  await fail(f);
  await f.receive('unbind', '/unbind', dm);
  const [card] = created(f);
  assert.equal((await click(f, card, 'switch')).toast.type, 'success');
  await f.bridge.idle();
  await f.receive('status', '/status', dm);
  assert.match(content(f.reply('status', 'text')).text, /会话：最新测试标题/);
  assert.equal((await click(f, card, 'model')).toast.type, 'success');
  await f.bridge.idle();
  const menu = f.calls.find(c => c.kind === 'reply' && c.request.data.content.includes('Second Model'));
  assert.match(menu.request.data.content, /最新测试标题/);
  await f.receive('return', '/back', dm);
  assert.equal((await f.state()).chats[dm.chatId].sessionId, undefined);
  assert.deepEqual(f.prompts, []);
});

test('[FAILURE-05] 标题投影为 ID 时仍读取会话头，投影失效后保留同一绑定的可读标题', async t => {
  const f = await watch(t, { ...binding, sessionTitle: binding.sessionId });
  const agent = f.agents[binding.sessionId];
  agent.session.header.title = '有效标题';
  const snapshot = f.services.sessionProjections.snapshot;
  f.services.sessionProjections.snapshot = (session, keys) => keys[0] === 'title'
    ? { values: { title: binding.sessionId } } : snapshot(session, keys);
  await fail(f);
  const [card] = created(f);
  for (const header of ['有效标题', '  ']) {
    agent.session.header.title = header;
    assert.equal((await click(f, card, 'switch')).toast.type, 'success');
    await f.bridge.idle();
    const chat = (await f.state()).chats[dm.chatId];
    assert.equal(chat.sessionTitle, '有效标题');
    assert.equal(chat.questionPrevious, undefined);
  }
});

test('[FAILURE-06] 桌面开始新轮次后旧卡不可再次重试', async t => {
  const f = await watch(t);
  await fail(f);
  const [card] = created(f);
  emit(f, 'turn/start', { turn: 2 });
  await f.bridge.idle();
  assert.equal((await click(f, card, 'retry')).toast.type, 'error');
  await f.bridge.idle();
  assert.deepEqual(f.prompts, []);
});

test('[FAILURE-07] 重试按宿主原生续执行协议只提交一次空内容，保留原会话', async t => {
  const f = await watch(t);
  await fail(f);
  const [card] = created(f);
  assert.equal((await click(f, card, 'retry')).toast.type, 'success');
  await f.bridge.idle();
  assert.equal(f.prompts.length, 1);
  const [request] = f.prompts;
  assert.equal(request.sessionId, binding.sessionId);
  assert.deepEqual(request.content, []);
  assert.equal(request.mode, 'queue');
  assert.equal(request.clientTimeZone, 'Asia/Shanghai');
  assert.match(request.requestId, /\S/);
  assert.equal((await click(f, card, 'retry')).toast.type, 'error');
  await f.bridge.idle();
  assert.equal(f.prompts.length, 1);
});

test('[FAILURE-08] 异常卡模型入口打开原会话的模型选择卡，不提交提示词', async t => {
  const f = await watch(t);
  await fail(f);
  const [card] = created(f);
  const before = f.calls.length;
  assert.equal((await click(f, card, 'model')).toast.type, 'success');
  await f.bridge.idle();
  const menus = f.calls.slice(before).filter(call => ['reply', 'create'].includes(call.kind)
    && call.request.data.msg_type === 'interactive' && call.request.data.content.includes('Second Model'));
  assert.equal(menus.length, 1);
  assert.match(menus[0].request.data.content, /Session A/);
  assert.match(menus[0].request.data.content, /select_static/);
  assert.deepEqual(f.prompts, []);
});

test('[FAILURE-09] 仅宿主续执行投影过期时也拒绝旧卡重试', async t => {
  const f = await watch(t);
  await fail(f);
  const [card] = created(f);
  f.continuation = null;
  assert.equal((await click(f, card, 'retry')).toast.type, 'error');
  await f.bridge.idle();
  assert.deepEqual(f.prompts, []);
});

test('[FAILURE-10] 飞书任务合并异常卡与失败回传，其他关注者仍收到独立通知', async t => {
  const f = await watch(t);
  await f.receive('second', '/watch', { openId: other });
  await f.receive('origin', '执行测试', dm);
  emit(f, 'turn/start', { turn: 1 });
  f.bridge.onClaimed(f.agents[binding.sessionId], { source: { rpcId: f.prompts.at(-1).requestId } }, 1);
  emit(f, 'turn/end', { turn: 1, reason: error('TIMEOUT') });
  await f.bridge.idle();
  assert.deepEqual(created(f).map(c => c.request.data.receive_id), [other]);
  const replies = f.calls.filter(c => c.kind === 'reply' && c.request.path.message_id === 'origin' && c.request.data.content.includes('TIMEOUT'));
  assert.equal(replies.length, 1);
  assert.ok(buttons(content(replies[0])).some(v => v.failureAction === 'ignore'));
  assert.doesNotMatch(replies[0].request.data.content, /synthetic-private-value/);
});

for (const partial of ['', '前两步已完成，等待第三步。']) {
  test(`[FAILURE-10] 合并回传只显示一次 HTTP 503，${partial ? '保留部分答复' : '无答复时不显示内部状态'}`, async t => {
    const f = await watch(t);
    f.config.replyFooterTemplate = '测试页脚';
    await f.receive('origin', '执行测试', dm);
    emit(f, 'turn/start', { turn: 1 });
    f.bridge.onClaimed(f.agents[binding.sessionId], { source: { rpcId: f.prompts.at(-1).requestId } }, 1);
    if (partial) emit(f, 'assistant/message', { turn: 1, message: { channel: 'final', content: [{ type: 'text', text: partial }] } });
    emit(f, 'turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'SERVER', status: 503 } } });
    await f.bridge.idle();
    const replies = f.calls.filter(c => c.kind === 'reply' && c.request.path.message_id === 'origin' && c.request.data.content.includes('HTTP 503'));
    assert.equal(replies.length, 1);
    const payload = replies[0].request.data.content;
    assert.equal(payload.split('上游服务异常（SERVER · HTTP 503）').length - 1, 1);
    assert.doesNotMatch(payload, /处理未完成：error/);
    assert.match(payload, /测试页脚/);
    if (partial) assert.equal(payload.split(partial).length - 1, 1);
    assert.match((await f.state()).outbox.at(-1).text, /HTTP 503/);
    assert.equal(created(f).length, 0);
  });
}

test('[FAILURE-11] 宿主拒绝重试、缺少模型和原会话关闭均给出反馈', async t => {
  const f = await watch(t);
  await fail(f);
  const [card] = created(f);
  f.services.sessionController.prompt = async () => ({ accepted: false });
  f.services.sessionController.modelCatalog = async () => ({ groups: [] });
  for (const [op, expected] of [['retry', '无法重试'], ['model', '暂无可用模型'], ['switch', '异常卡操作失败']]) {
    if (op === 'switch') delete f.agents[binding.sessionId];
    await click(f, card, op);
    await f.bridge.idle();
    assert.ok(f.calls.some(c => c.kind === 'reply' && c.request.data.content.includes(expected)), expected);
  }
  assert.equal((await f.bridge.onAction({ value: { failureToken: 42 } })).toast.type, 'error');
});

test('[FAILURE-12] 点击后撤权阻止重试，通知投递失败不妨碍后续轮次', async t => {
  const f = await watch(t);
  f.hooks.create = () => { throw Error('unavailable'); };
  await fail(f);
  f.hooks.create = () => ({ code: 0, data: {} });
  await fail(f, 2);
  delete f.hooks.create;
  const agent = f.agents[binding.sessionId];
  agent.model.current = () => { throw Error('unavailable'); };
  delete agent.session.header.title;
  await fail(f, 3);
  const card = created(f).at(-1);
  assert.match(card.request.data.content, /Session A/);
  await click(f, card, 'retry');
  f.config.allowOpenIds = other;
  await f.bridge.idle();
  assert.deepEqual(f.prompts, []);
});

test('[FAILURE-13] 飞书回执迟到时仍关闭旧卡，更新失败也不能再次操作', async t => {
  const f = await watch(t);
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  f.hooks.create = call => { started.resolve(call); return pending.promise; };
  f.hooks.patch = () => { throw Error('unavailable'); };
  const work = fail(f);
  const card = await started.promise;
  emit(f, 'turn/start', { turn: 2 });
  pending.resolve({ code: 0, data: card.receipt });
  await work;
  assert.ok(f.calls.some(c => c.kind === 'patch'));
  assert.equal((await click(f, card, 'retry')).toast.type, 'error');
});

test('[FAILURE-14] 子会话和宿主元数据故障不打断正常收尾', async t => {
  const f = await watch(t);
  const session = f.agents[binding.sessionId].session;
  session.header.origin = 'subagent';
  await fail(f);
  Object.defineProperty(session, 'header', { get() { throw Error('missing metadata'); } });
  await fail(f, 2);
  assert.deepEqual(created(f), []);
});

test('[FAILURE-10] 上一轮失败回传重发仍保留单份轮次标签和答复', async () => {
  const cards = [];
  const client = { im: { message: { reply: async request => {
    cards.push(request.data.content);
    if (cards.length === 1) throw Error('offline');
    return { code: 0, data: { message_id: 'ok' } };
  } } } };
  const jobs = [];
  const hub = createFailureNotifications({
    client: () => client, routes: sessionId => [{ sessionId, chatType: 'p2p', chatId: 'mine', openId: owner }],
    metadata: () => ({ title: 'test', workspace: 'sample', model: 'model' }), background: task => jobs.push(task),
  });
  hub.observe({}, 'session', 1, 1, 1, error('TIMEOUT'));
  const result = { sessionId: 'session', chatId: 'mine', turn: 1, messageId: 'msg', requestId: 'req', previousTurnLabel: true };
  hub.claim(result, '部分答复');
  await assert.rejects(hub.reply(result, '完整回传', '上一轮'));
  await hub.reply(result, '完整回传', '上一轮');
  await Promise.all(jobs);
  assert.equal(cards.length, 2);
  for (const card of cards) {
    for (const word of ['上一轮', '部分答复', 'TIMEOUT']) assert.equal(card.split(word).length - 1, 1);
  }
});

test('[FAILURE-15] 保留通知有上限，其他聊天不能认领，超长原回复继续走原分段投递', async () => {
  const client = {};
  const tasks = [];
  const hub = createFailureNotifications({
    client: () => client, routes: sessionId => [{ sessionId, chatType: 'p2p', chatId: 'mine', openId: owner }],
    metadata: () => ({ title: '', workspace: 'sample', model: '' }), background: task => tasks.push(task),
  });
  for (let i = 0; i < 513; i++) hub.observe({}, `id-${i}`, 1, 1, 1, error('UNKNOWN'));
  const result = { sessionId: 'id-512', turn: 1, chatId: 'mine' };
  hub.claim({ ...result, chatId: 'other' });
  hub.claim(result);
  assert.equal(hub.reply(result, '中文'.repeat(2000)), undefined);
  assert.equal(hub.reply({}, 'no match'), undefined);
  hub.clear();
  await Promise.all(tasks);
});

for (const mismatch of [{ chatId: 'other' }, { turn: 2 }]) {
  test(`[FAILURE-15] ${Object.keys(mismatch)[0]} 不匹配时短回复不能抢占原结果`, async () => {
    const replies = [];
    const client = { im: { message: { reply: async request => {
      replies.push(request.path.message_id);
      return { code: 0, data: { message_id: 'receipt' } };
    } } } };
    const tasks = [];
    const hub = createFailureNotifications({
      client: () => client, routes: sessionId => [{ sessionId, chatType: 'p2p', chatId: 'mine', openId: owner }],
      metadata: () => ({ title: 'test', workspace: 'sample', model: 'model' }), background: task => tasks.push(task),
    });
    hub.observe({}, 'session', 1, 1, 1, error('UNKNOWN'));
    const result = { sessionId: 'session', turn: 1, chatId: 'mine', messageId: 'msg', requestId: 'req' };
    const wrong = { ...result, ...mismatch };
    hub.claim(wrong);
    hub.claim(result);
    assert.equal(await hub.reply(wrong, '短答'), undefined);
    assert.deepEqual(replies, []);
    assert.equal(hub.reply(result, '中文'.repeat(2000)), undefined);
    await hub.reply(result, '短答');
    await Promise.all(tasks);
    assert.deepEqual(replies, ['msg']);
  });
}

for (const scenario of ['其他消息', '其他聊天', '新一轮开始后']) {
  test(`[FAILURE-06] ${scenario}不能使用原卡切换会话`, async t => {
    const f = await watch(t);
    await fail(f);
    const [card] = created(f);
    if (scenario === '新一轮开始后') {
      emit(f, 'turn/start', { turn: 2 });
      await f.bridge.idle();
    }
    const value = buttons(content(card)).find(button => button.failureAction === 'switch');
    assert.ok(value?.failureToken);
    const response = await f.bridge.onAction(normalizeAction({ operator: { open_id: owner }, context: {
      open_chat_id: scenario === '其他聊天' ? 'different' : dm.chatId,
      open_message_id: scenario === '其他消息' ? 'different' : card.receipt.message_id, chat_type: 'p2p',
    }, action: { value } }));
    assert.equal(response.toast.type, 'error');
    if (scenario !== '新一轮开始后') assert.equal((await click(f, card, 'switch')).toast.type, 'success');
    await f.bridge.idle();
  });
}
