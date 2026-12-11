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

async function setup(t, {
  bound = true, status = 'idle', cancel = () => ({ accepted: true }), create, prompt, turnBoundaryOf, reconnectable = false,
  cards = false, patchResult = () => ({ code: 0 }), replyCode = () => 0, savedState,
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-bridge-stop-'));
  const statePath = join(dir, 'state.json');
  const state = { chats: bound ? { chat: { workspaceId: 'w', sessionId: 's' } } : {} };
  const calls = [];
  const prompts = [];
  const cancellations = [];
  const agent = { status, session: { id: 's' } };
  const otherAgent = { status: 'running', session: { id: 'other' } };
  const transport = (kind, response) => async request => {
    calls.push({ kind, request });
    return { code: 0, data: response?.() };
  };
  const services = {
    logger: { info() {}, error() {} },
    workspaceRegistry: { list: () => [{ id: 'w', title: 'Workspace', path: '/repo', sessionIds: ['s', 'other'] }] },
    sessionController: {
      create,
      list: async () => ({ items: [
        { sessionId: 's', title: 'Session', cwd: '/repo' },
        { sessionId: 'other', title: 'Other session', cwd: '/repo' },
      ] }),
      prompt: async request => {
        prompts.push(request);
        await prompt?.(request);
      },
      ...(cancel && { cancel: request => {
        cancellations.push(request);
        return cancel();
      } }),
    },
    agents: {
      get: id => id === 's' ? agent : id === 'other' ? otherAgent : undefined,
      turnBoundaryOf,
    },
  };
  const connection = {
    client: { im: {
      message: {
        reply: async request => {
          calls.push({ kind: 'reply', request });
          return { code: await replyCode(request), data: { message_id: `reply-${calls.length}` } };
        },
        patch: async request => {
          calls.push({ kind: 'patch', request });
          return patchResult();
        },
      },
      messageReaction: {
        create: transport('reaction', () => ({ reaction_id: `reaction-${calls.length}` })),
        delete: transport('deleteReaction'),
      },
    } },
    stop: transport('stop'),
  };
  const config = { allowOpenIds: 'owner', enableFeishuCard: cards, appId: 'app', appSecret: 'test' };
  const transportOptions = reconnectable ? { connectFeishu: async () => ({ ...connection }) } : { connection };
  const bridge = createBridge({}, config, { statePath, ...transportOptions, services });
  t.after(async () => {
    await bridge.stop();
    await bridge.idle();
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(statePath, JSON.stringify(savedState ?? state));
  await bridge.start();
  return {
    agent, otherAgent, calls, cancellations, prompts, bridge, config,
    readState: async () => JSON.parse(await readFile(statePath, 'utf8')),
    receive: (messageId, text, chatId = 'chat') => bridge.receive({
      messageId, chatId, openId: 'owner', senderType: 'user', messageType: 'text', content: { text },
    }),
    emit: (type, data, session = agent.session) => bridge.onEvent(session, { type, data }),
    otherSession: otherAgent.session,
    texts: messageId => calls.filter(({ kind, request }) => kind === 'reply' && request.path.message_id === messageId)
      .map(({ request }) => JSON.parse(request.data.content).text),
    emojis: messageId => calls.filter(({ kind, request }) => kind === 'reaction' && request.path.message_id === messageId)
      .map(({ request }) => request.data.reaction_type.emoji_type),
  };
}

test('/stop ignores a command from a replaced Feishu connection', async t => {
  let switched;
  const f = await setup(t, { reconnectable: true, status: 'running', turnBoundaryOf: () => {
    f.config.appId = 'replacement';
    switched = f.bridge.reconfigure();
    return { openTurnStartSeq: 1, lastTurn: 1 };
  } });
  await f.receive('old-connection', '/stop');
  await switched;
  assert.deepEqual(f.cancellations, []);
  assert.deepEqual(f.texts('old-connection'), []);
});

test('/stop tells an unbound chat to bind a session', async t => {
  const f = await setup(t, { bound: false, status: 'running' });
  await f.receive('stop', '/stop');
  assert.match(f.texts('stop').join('\n'), /还没有绑定会话|未绑定会话/);
  assert.deepEqual(f.cancellations, []);
  assert.deepEqual(f.prompts, []);
});

test('/stop leaves an idle bound session alone even when another session is running', async t => {
  const f = await setup(t);
  await f.receive('stop', '/stop');
  assert.match(f.texts('stop').join('\n'), /空闲|没有正在运行/);
  assert.deepEqual(f.cancellations, []);
  assert.deepEqual(f.prompts, []);
});

test('[STOP-02] /stop cancels the currently bound session and keeps queued Feishu messages', async t => {
  const f = await setup(t);
  await f.receive('active', '正在执行的请求');
  assert.equal(f.prompts.length, 1);
  f.agent.status = 'running';
  f.emit('turn/start', { turn: 1 });
  f.bridge.onClaimed(f.agent, { source: { rpcId: f.prompts[0].requestId } }, 1);
  await f.receive('queued-first', '排队请求一');
  await f.receive('queued-second', '排队请求二');

  await f.receive('stop', '/stop');
  await f.bridge.idle();
  assert.deepEqual(f.cancellations, [{ sessionId: 's' }]);
  assert.equal(f.prompts.length, 1, '取消请求接受后，当前轮仍在进行');
  assert.deepEqual(f.texts('active'), []);

  f.agent.status = 'idle';
  f.emit('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } });
  await f.bridge.idle();
  assert.match(f.texts('active').join('\n'), /当前轮已停止/);
  assert.ok(!f.emojis('active').includes('Done'));
  const [result] = (await f.readState()).outbox;
  assert.equal(result.messageId, 'active');
  assert.equal(result.failed, true);
  assert.equal(result.summary.status, '处理未完成');
  assert.equal(f.prompts.length, 2);
  assert.equal(f.prompts[1].sessionId, 's');
  assert.deepEqual(f.prompts[1].content, [{ type: 'text', text: '排队请求一' }]);
  f.emit('turn/start', { turn: 2 });
  f.bridge.onClaimed(f.agent, { source: { rpcId: f.prompts[1].requestId } }, 2);
  f.emit('turn/end', { turn: 2, reason: { kind: 'completed' } });
  await f.bridge.idle();
  assert.equal(f.prompts.length, 3);
  assert.equal(f.prompts[2].sessionId, 's');
  assert.deepEqual(f.prompts[2].content, [{ type: 'text', text: '排队请求二' }]);
  assert.equal(f.cancellations.length, 1);
});

test('a new Feishu message wakes an unclaimed inbox after /stop cancels a desktop turn', async t => {
  const f = await setup(t, { status: 'running' });
  f.emit('turn/start', { turn: 1 });
  await f.receive('host-queue', '排在宿主队列里');
  await f.receive('bridge-queue', '排在桥接队列里');
  await f.receive('stop', '/stop');
  f.agent.status = 'idle';
  f.emit('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } });
  await f.bridge.idle();
  assert.equal(f.prompts.length, 1, '取消后不重复提交宿主已经收下的消息');

  await f.receive('wake-up', '继续执行');
  assert.deepEqual(f.prompts.map(({ content }) => content[0].text), ['排在宿主队列里', '排在桥接队列里']);
  f.emit('turn/start', { turn: 2 });
  f.bridge.onClaimed(f.agent, { source: { rpcId: f.prompts[0].requestId } }, 2);
  f.emit('turn/end', { turn: 2, reason: { kind: 'completed' } });
  assert.equal(f.prompts.length, 2, '已提交到宿主的第二条仍保持顺序');
  f.emit('turn/start', { turn: 3 });
  f.bridge.onClaimed(f.agent, { source: { rpcId: f.prompts[1].requestId } }, 3);
  f.emit('turn/end', { turn: 3, reason: { kind: 'completed' } });
  await f.bridge.idle();
  assert.equal(f.prompts[2].content[0].text, '继续执行');
});

test('a failed wake can be retried on the next message after /stop', async t => {
  let attempts = 0;
  const f = await setup(t, { status: 'running', prompt: () => {
    if (++attempts === 2) throw new Error('temporarily unavailable');
  } });
  f.emit('turn/start', { turn: 1 });
  await f.receive('host-queue', '排在宿主队列里');
  await f.receive('stop', '/stop');
  f.agent.status = 'idle';
  f.emit('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } });
  await f.bridge.idle();
  await f.receive('failed-wake', '继续一');
  await f.receive('retry-wake', '继续二');
  assert.deepEqual(f.prompts.map(({ content }) => content[0].text), ['排在宿主队列里', '继续一', '继续二']);
});

test('[STOP-01] /stop acknowledges the cancellation request without claiming the turn has ended', async t => {
  const f = await setup(t, { status: 'running' });
  f.emit('turn/start', { turn: 1 });
  await f.receive('stop', '/stop');
  await f.bridge.idle();
  assert.deepEqual(f.cancellations, [{ sessionId: 's' }]);
  const [acknowledgement] = f.texts('stop');
  assert.match(acknowledgement, /已请求停止.*排队消息保留/);
  assert.doesNotMatch(acknowledgement, /已(?:经)?(?:停止|取消|中断|终止)|(?:停止|取消|中断|终止)成功/);
  assert.deepEqual(f.texts('stop'), [acknowledgement]);
  assert.ok(!f.emojis('stop').includes('Done'));
  await f.receive('stop-again', '/stop');
  assert.match(f.texts('stop-again').join('\n'), /已请求停止.*等待结束/);
  assert.deepEqual(f.cancellations, [{ sessionId: 's' }]);

  const reason = { kind: 'aborted', reason: { kind: 'user' } };
  f.emit('turn/end', { turn: 1, reason }, f.otherSession);
  f.emit('turn/end', { turn: 2, reason });
  await f.bridge.idle();
  assert.deepEqual(f.texts('stop'), [acknowledgement]);

  f.agent.status = 'idle';
  f.emit('turn/end', { turn: 1, reason });
  await f.bridge.idle();
  assert.match(f.texts('stop')[1], /当前轮已停止/);
  assert.deepEqual(f.prompts, []);
});

test('/stop bypasses a blocked prompt in the same chat', async t => {
  const entered = Promise.withResolvers();
  const blocked = Promise.withResolvers();
  const f = await setup(t, {
    status: 'running',
    prompt: () => { entered.resolve(); return blocked.promise; },
  });
  f.emit('turn/start', { turn: 1 });
  t.after(() => blocked.resolve());
  const active = f.receive('active', '尚待宿主接收的消息');
  await entered.promise;
  let deadline;
  const timeout = new Promise((_, reject) => {
    deadline = setTimeout(() => reject(new Error('/stop waited for the ordinary prompt')), 5000);
  });
  try {
    await Promise.race([f.receive('stop', '/stop'), timeout]);
    assert.deepEqual(f.cancellations, [{ sessionId: 's' }]);
    assert.match(f.texts('stop').join('\n'), /已请求停止/);
  } finally {
    clearTimeout(deadline);
    blocked.resolve();
    await active;
  }
});

test('/stop declines to cancel a replacement turn with the same turn number', async t => {
  let openTurnStartSeq = 10;
  const f = await setup(t, {
    status: 'running',
    turnBoundaryOf: () => ({ lastTurn: 1, openTurnStartSeq }),
  });
  const stop = f.receive('stop', '/stop');
  openTurnStartSeq = 20;
  await stop;
  assert.match(f.texts('stop').join('\n'), /轮次已结束或变化/);
  assert.deepEqual(f.cancellations, []);
});

test('/stop declines to cancel when the chat changes binding during the request', async t => {
  const creating = Promise.withResolvers();
  const created = Promise.withResolvers();
  const f = await setup(t, {
    status: 'running',
    create: () => { creating.resolve(); return created.promise; },
  });
  f.emit('turn/start', { turn: 1 });
  const binding = f.receive('new', '/new');
  await creating.promise;
  const stop = f.receive('stop', '/stop');
  created.resolve({ sessionId: 'other' });
  await Promise.all([binding, stop]);
  assert.match(f.texts('new').join('\n'), /已新建并绑定会话 other/);
  assert.match(f.texts('stop').join('\n'), /绑定会话已变化/);
  assert.deepEqual(f.cancellations, []);
});

test('/stop respects a host boundary with no open turn even if it received a turn/start', async t => {
  const f = await setup(t, {
    status: 'running',
    turnBoundaryOf: () => ({ lastTurn: 1, openTurnStartSeq: null }),
  });
  f.emit('turn/start', { turn: 1 });
  await f.receive('stop', '/stop');
  assert.match(f.texts('stop').join('\n'), /没有正在运行/);
  assert.deepEqual(f.cancellations, []);
});

test('/stop leaves a running agent alone when no turn has been observed and the host has no boundary', async t => {
  const f = await setup(t, { status: 'running' });
  await f.receive('stop', '/stop');
  assert.match(f.texts('stop').join('\n'), /没有正在运行/);
  assert.deepEqual(f.cancellations, []);
});

test('/stop does not send a completion reply to a sender whose authorization was revoked', async t => {
  const f = await setup(t, { status: 'running' });
  f.emit('turn/start', { turn: 1 });
  await f.receive('stop', '/stop');
  const acknowledgement = f.texts('stop');
  assert.match(acknowledgement[0], /已请求停止/);
  f.config.allowOpenIds = 'someone-else';
  f.emit('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } });
  await f.bridge.idle();
  assert.deepEqual(f.texts('stop'), acknowledgement);
});

test('/stop discards a pending confirmation when a different turn starts', async t => {
  const f = await setup(t, { status: 'running' });
  f.emit('turn/start', { turn: 1 });
  await f.receive('stop', '/stop');
  const acknowledgement = f.texts('stop');
  assert.match(acknowledgement[0], /已请求停止/);
  f.emit('turn/start', { turn: 2 });
  f.emit('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } });
  await f.bridge.idle();
  assert.deepEqual(f.texts('stop'), acknowledgement);
});

test('/stop shows usage for arguments and leaves the running turn alone', async t => {
  const f = await setup(t, { status: 'running' });
  f.emit('turn/start', { turn: 1 });
  await f.receive('stop', '/stop other');
  assert.match(f.texts('stop').join('\n'), /用法：\/stop/);
  assert.deepEqual(f.cancellations, []);
});

test('/stop does not report a naturally completed turn as stopped', async t => {
  const f = await setup(t, { status: 'running' });
  f.emit('turn/start', { turn: 1 });
  await f.receive('stop', '/stop');
  f.agent.status = 'idle';
  f.emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
  await f.bridge.idle();
  assert.deepEqual(f.cancellations, [{ sessionId: 's' }]);
  assert.doesNotMatch(f.texts('stop').join('\n'), /已停止|停止成功/);
});

test('/stop explains when the host does not expose session cancellation', async t => {
  const f = await setup(t, { status: 'running', cancel: null });
  f.emit('turn/start', { turn: 1 });
  await f.receive('stop', '/stop');
  assert.match(f.texts('stop').join('\n'), /不支持停止会话/);
  assert.deepEqual(f.prompts, []);
});

test('/stop reports when the host does not accept the cancellation request', async t => {
  const f = await setup(t, { status: 'running', cancel: () => ({ accepted: false }) });
  f.emit('turn/start', { turn: 1 });
  await f.receive('stop', '/stop');
  assert.deepEqual(f.cancellations, [{ sessionId: 's' }]);
  assert.match(f.texts('stop').join('\n'), /未确认接收停止请求/);
  assert.doesNotMatch(f.texts('stop').join('\n'), /已请求停止|已停止|停止成功/);
});

function helpButton(request, action, id) {
  const card = JSON.parse(request.data.content);
  return card.body.elements.flatMap(element => element.columns ?? []).flatMap(column => column.elements)
    .find(element => element.behaviors?.some(({ value }) => value.action === action && value.id === id));
}

async function openHelpStop(f) {
  await f.receive('help', '/help');
  const index = f.calls.findIndex(({ kind, request }) => kind === 'reply' && request.path.message_id === 'help' && request.data.msg_type === 'interactive');
  assert.ok(index >= 0, 'Help must reply with an interactive card');
  const initial = f.calls[index].request;
  const messageId = `reply-${index + 1}`;
  const event = { chatId: 'chat', messageId, sourceMessageId: 'help', openId: 'owner' };
  const click = (value, overrides) => f.bridge.onAction({ ...event, ...overrides, value });
  assert.equal((await click(helpButton(initial, 'help-tab', 'maintenance').behaviors[0].value)).toast.type, 'info');
  await f.bridge.idle();
  const getButton = (action = 'help-run', id = 'stop') => helpButton(f.calls.findLast(({ kind, request }) => kind === 'patch' && request.path.message_id === messageId).request, action, id);
  assert.equal(getButton().text.content, '停止');
  assert.equal(getButton().disabled, false);
  const clickStop = (overrides, value = getButton().behaviors[0].value) => click(value, overrides);
  const showSessions = () => click(helpButton(initial, 'help-tab', 'sessions').behaviors[0].value);
  return { click, clickStop, getButton, messageId, showSessions };
}

for (const bound of [true, false]) {
  test(`Help stop shares /stop feedback when ${bound ? 'idle' : 'unbound'}`, async t => {
    const f = await setup(t, { cards: true, bound });
    const { clickStop, messageId } = await openHelpStop(f);
    await f.receive('typed-stop', '/stop');
    assert.equal((await clickStop()).toast.type, 'info');
    await f.bridge.idle();
    assert.deepEqual(f.texts(messageId), f.texts('typed-stop'));
    assert.match(f.texts(messageId)[0], bound ? /没有正在运行/ : /还没有绑定会话/);
    assert.deepEqual(f.cancellations, []);
  });
}

test('Help stop bypasses a blocked prompt and reports confirmation on the card', async t => {
  const entered = Promise.withResolvers();
  const blocked = Promise.withResolvers();
  const cancelled = Promise.withResolvers();
  const f = await setup(t, {
    cards: true, status: 'running',
    prompt: () => { entered.resolve(); return blocked.promise; },
    cancel: () => { cancelled.resolve(); return { accepted: true }; },
  });
  const { clickStop, messageId } = await openHelpStop(f);
  f.emit('turn/start', { turn: 1 });
  const active = f.receive('active', '尚待宿主接收的消息');
  await entered.promise;
  let deadline;
  const timeout = new Promise((_, reject) => {
    deadline = setTimeout(() => reject(new Error('Help stop waited for the ordinary prompt')), 5000);
  });
  try {
    assert.equal((await clickStop()).toast.type, 'info');
    assert.deepEqual(f.cancellations, [], 'the callback is acknowledged before sending cancellation');
    await Promise.race([cancelled.promise, timeout]);
    assert.deepEqual(f.cancellations, [{ sessionId: 's' }]);
  } finally {
    clearTimeout(deadline);
    blocked.resolve();
    await active;
  }
  await f.bridge.idle();
  assert.match(f.texts(messageId)[0], /已请求停止.*排队消息保留/);
  f.agent.status = 'idle';
  f.emit('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } });
  await f.bridge.idle();
  assert.equal(f.texts(messageId)[1], '当前轮已停止。');
});

test('Help stop rejects other users, invalid card identities and stale revisions', async t => {
  const f = await setup(t, { cards: true, status: 'running' });
  const { clickStop, getButton, messageId } = await openHelpStop(f);
  const value = getButton().behaviors[0].value;
  f.emit('turn/start', { turn: 1 });
  f.config.allowOpenIds = 'owner,other';
  for (const overrides of [{ openId: 'other' }, { chatId: 'elsewhere' }, { messageId: 'different-card' }]) {
    assert.equal((await clickStop(overrides)).toast.type, 'error');
  }
  f.config.enableFeishuCard = false;
  assert.equal((await clickStop()).toast.type, 'error');
  f.config.enableFeishuCard = true;
  assert.equal((await clickStop(undefined, { ...value, revision: 'stale' })).toast.type, 'info');
  await f.bridge.idle();
  assert.match(f.texts(messageId).at(-1), /帮助卡已刷新/);
  assert.notEqual(getButton().behaviors[0].value.revision, value.revision);
  assert.deepEqual(f.cancellations, []);
  assert.equal((await clickStop()).toast.type, 'info');
  await f.bridge.idle();
  assert.deepEqual(f.cancellations, [{ sessionId: 's' }]);
});

test('Help stop rejects a binding that changed and returned to the shown session', async t => {
  const targets = ['other', 's'];
  let patchCode = 0;
  const f = await setup(t, {
    cards: true, status: 'running', create: () => ({ sessionId: targets.shift() }), patchResult: () => ({ code: patchCode }),
  });
  const { clickStop, messageId } = await openHelpStop(f);
  f.emit('turn/start', { turn: 1 });
  await f.receive('other-session', '/new');
  patchCode = 722;
  assert.equal((await clickStop()).toast.type, 'info');
  await f.bridge.idle();
  assert.match(f.texts(messageId).at(-1), /帮助卡刷新失败/);
  assert.deepEqual(f.cancellations, []);
  patchCode = 0;
  await f.receive('original-session', '/new');
  assert.equal((await f.readState()).chats.chat.sessionId, 's');
  assert.equal((await clickStop()).toast.type, 'info');
  await f.bridge.idle();
  assert.match(f.texts(messageId).at(-1), /操作目标已变化/);
  assert.deepEqual(f.cancellations, []);
});

test('Help stop cannot cancel the next turn if the clicked turn changes before execution', async t => {
  let openTurnStartSeq = 10;
  const f = await setup(t, {
    cards: true, status: 'running', turnBoundaryOf: () => ({ lastTurn: 1, openTurnStartSeq }),
  });
  const { clickStop, messageId } = await openHelpStop(f);
  const ack = clickStop();
  openTurnStartSeq = 20;
  assert.equal((await ack).toast.type, 'info');
  await f.bridge.idle();
  assert.match(f.texts(messageId).at(-1), /轮次已结束或变化/);
  assert.deepEqual(f.cancellations, []);
});

test('Help stop checks that authorization still holds after callback acknowledgement', async t => {
  const f = await setup(t, { cards: true, status: 'running' });
  const { clickStop, messageId } = await openHelpStop(f);
  f.emit('turn/start', { turn: 1 });
  assert.equal((await clickStop()).toast.type, 'info');
  f.config.allowOpenIds = 'other';
  await f.bridge.idle();
  assert.deepEqual(f.cancellations, []);
  assert.deepEqual(f.texts(messageId), []);
});

test('Help stop rejects a button from a tab that is no longer displayed', async t => {
  const f = await setup(t, { cards: true, status: 'running' });
  const { clickStop, getButton, messageId, showSessions } = await openHelpStop(f);
  const oldButton = getButton().behaviors[0].value;
  f.emit('turn/start', { turn: 1 });
  assert.equal((await showSessions()).toast.type, 'info');
  await f.bridge.idle();
  assert.equal((await clickStop(undefined, oldButton)).toast.type, 'info');
  await f.bridge.idle();
  assert.match(f.texts(messageId).at(-1), /帮助卡已刷新/);
  assert.deepEqual(f.cancellations, []);
});

test('Help stop reports failed command feedback delivery', async t => {
  let deliveries = 0;
  const f = await setup(t, { cards: true, replyCode: () => ++deliveries === 2 ? 722 : 0 });
  const { clickStop, messageId } = await openHelpStop(f);
  assert.equal((await clickStop()).toast.type, 'info');
  await f.bridge.idle();
  assert.deepEqual(f.texts(messageId), ['当前会话没有正在运行的轮次。', '命令已处理，结果发送失败。']);
});

test('Help stop skips a queued stale-card refresh if the owner loses authorization', async t => {
  const entered = Promise.withResolvers();
  const blocked = Promise.withResolvers();
  const f = await setup(t, { cards: true, prompt: () => { entered.resolve(); return blocked.promise; } });
  const { clickStop, getButton, messageId } = await openHelpStop(f);
  const active = f.receive('active', '尚待宿主接收的消息');
  await entered.promise;
  try {
    const stale = { ...getButton().behaviors[0].value, revision: 'stale' };
    assert.equal((await clickStop(undefined, stale)).toast.type, 'info');
    await new Promise(resolve => setImmediate(resolve));
    f.config.allowOpenIds = 'other';
  } finally {
    blocked.resolve();
    await active;
  }
  await f.bridge.idle();
  assert.deepEqual(f.texts(messageId), []);
  assert.equal(f.calls.filter(({ kind }) => kind === 'patch').length, 1);
});

test('[STOP-12] /status and Help 查看 report unstarted requests for the current chat across a binding change', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date() });
  const f = await setup(t, { cards: true });
  f.config.progressStyle = 'none';
  f.otherAgent.status = 'idle';
  const { click, getButton, messageId: cardId } = await openHelpStop(f);
  const button = getButton('help-open', 'status');
  assert.equal(button.text.content, '查看');
  assert.equal(button.disabled, false);
  const value = button.behaviors[0].value;

  async function checkStatus(commandId, expectedLines) {
    const callOffset = f.calls.length;
    const promptCount = f.prompts.length;
    await f.receive(commandId, '/status');
    assert.equal((await click(value)).toast.type, 'success');
    await f.bridge.idle();

    const replies = f.calls.slice(callOffset).filter(({ kind }) => kind === 'reply');
    assert.deepEqual(replies.map(({ request }) => request.path.message_id), [commandId, cardId]);
    const [typed, card] = replies.map(({ request }) => JSON.parse(request.data.content).text);
    assert.equal(card, typed);
    assert.deepEqual(typed.split('\n'), expectedLines);
    assert.equal(f.prompts.length, promptCount);
    assert.deepEqual(f.cancellations, []);
  }

  await checkStatus('status-idle', ['工作区：未选择', '会话：s', '状态：空闲', '排队：0 · 仅回传飞书请求']);
  await f.receive('bind-second-chat', '/switch s', 'second-chat');
  await f.receive('submitted', '已提交给宿主的请求');
  await f.receive('queued', '当前聊天的待处理请求');
  await f.receive('queued-other-chat', '另一个聊天的待处理请求', 'second-chat');
  assert.deepEqual(f.prompts.map(({ sessionId, content }) => ({ sessionId, content })), [
    { sessionId: 's', content: [{ type: 'text', text: '已提交给宿主的请求' }] },
  ]);
  await f.receive('status-other-chat', '/status', 'second-chat');
  assert.deepEqual(f.texts('status-other-chat'), ['工作区：未选择\n会话：Session\n状态：空闲\n排队：1 · 仅回传飞书请求']);
  await checkStatus('status-before-claim', ['工作区：未选择', '会话：s', '状态：空闲', '排队：2 · 仅回传飞书请求']);

  f.agent.status = 'running';
  f.emit('turn/start', { turn: 1 });
  f.bridge.onClaimed(f.agent, { source: { rpcId: f.prompts[0].requestId } }, 1);
  await checkStatus('status-after-claim', ['工作区：未选择', '会话：s', '状态：正在回复，新消息会排队', '排队：1 · 仅回传飞书请求']);

  await f.receive('switch-session', '/switch other');
  await checkStatus('status-after-switch', ['工作区：未选择', '会话：Other session', '状态：空闲', '排队：1 · 仅回传飞书请求']);

  await f.receive('unbind', '/unbind');
  await checkStatus('status-unbound', ['当前聊天还没有绑定会话。']);

  t.mock.timers.tick(10 * 60_000);
  const repliesBeforeStaleClick = f.calls.length;
  const response = await click(value);
  assert.equal(response.toast.type, 'error');
  assert.match(response.toast.content, /菜单已过期.*重新发送命令/);
  await f.bridge.idle();
  assert.equal(f.calls.length, repliesBeforeStaleClick);
  assert.equal(f.prompts.length, 1);
});

test('[STOP-03] the resumed request gets one final reply at its original message', async t => {
  const f = await setup(t);
  await f.receive('active', 'request A');
  f.agent.status = 'running';
  f.emit('turn/start', { turn: 1 });
  f.bridge.onClaimed(f.agent, { source: { rpcId: f.prompts[0].requestId } }, 1);
  await f.receive('queued', 'request B');
  await f.receive('stop', '/stop');
  assert.equal(f.prompts.length, 1, 'B must wait for the end of A');

  f.agent.status = 'idle';
  const stopped = { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } };
  f.emit('turn/end', stopped);
  await f.bridge.idle();
  assert.equal(f.prompts.length, 2);
  assert.equal(f.prompts[1].sessionId, 's');
  assert.deepEqual(f.prompts[1].content, [{ type: 'text', text: 'request B' }]);

  f.agent.status = 'running';
  f.emit('turn/start', { turn: 2 });
  f.bridge.onClaimed(f.agent, { source: { rpcId: f.prompts[1].requestId } }, 2);
  f.emit('assistant/message', {
    turn: 2, step: 1, stream: [], message: { channel: 'final', content: [{ type: 'text', text: 'unique B output' }] },
  });
  f.agent.status = 'idle';
  const completed = { turn: 2, reason: { kind: 'completed' } };
  f.emit('turn/end', completed);
  f.emit('turn/end', completed);
  await f.bridge.idle();
  const results = f.calls.filter(({ kind, request }) => kind === 'reply' && request.data.content.includes('unique B output'));
  assert.deepEqual(results.map(({ request }) => request.path.message_id), ['queued']);
  await f.receive('status', '/status');
  assert.match(f.texts('status').join('\n'), /排队：0/);
  assert.equal(f.prompts.length, 2);
});

for (const code of [0, 999]) {
  test(`[STOP-16] a ${code === 0 ? 'successful' : 'failed'} pending stop acknowledgement does not stall the queue`, { timeout: 5000 }, async t => {
    const ackStarted = Promise.withResolvers();
    const ackResult = Promise.withResolvers();
    const resumed = Promise.withResolvers();
    const f = await setup(t, {
      prompt: request => {
        if (request.content[0]?.text === 'request B') resumed.resolve();
      },
      replyCode: async request => {
        if (request.path.message_id === 'stop' && request.data.content.includes('已请求停止')) {
          ackStarted.resolve();
          return ackResult.promise;
        }
        return 0;
      },
    });
    t.after(() => ackResult.resolve(code));
    await f.receive('active', 'request A');
    f.agent.status = 'running';
    f.emit('turn/start', { turn: 1 });
    f.bridge.onClaimed(f.agent, { source: { rpcId: f.prompts[0].requestId } }, 1);
    await f.receive('queued', 'request B');
    const stopping = f.receive('stop', '/stop');
    try {
      await ackStarted.promise;
      assert.deepEqual(f.cancellations, [{ sessionId: 's' }]);
      assert.equal(f.prompts.length, 1);
      f.agent.status = 'idle';
      f.emit('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } });
      await resumed.promise;
      assert.equal(f.prompts.length, 2, 'B is submitted while the first stop acknowledgement is pending');
      assert.equal(f.prompts[1].sessionId, 's');
      assert.deepEqual(f.prompts[1].content, [{ type: 'text', text: 'request B' }]);
      assert.match(f.texts('stop').join('\n'), /已请求停止/);
      assert.doesNotMatch(f.texts('stop').join('\n'), /当前轮已停止/);
    } finally {
      ackResult.resolve(code);
      await stopping;
    }
    await f.bridge.idle();
    assert.equal(f.texts('stop').filter(text => text.includes('当前轮已停止')).length, code === 0 ? 1 : 0);
    assert.equal(f.prompts.length, 2);
  });
}

test('[STOP-13] recovery submits only the undispatched request to its original session after rebinding', async t => {
  const saved = await setup(t);
  await saved.receive('already-dispatched', 'request A');
  await saved.receive('undispatched', 'request B');
  assert.equal(saved.prompts.length, 1);
  const savedState = await saved.readState();
  await saved.bridge.stop();
  const originalRequest = savedState.pending.find(row => row.messageId === 'undispatched');
  assert.equal(originalRequest.sessionId, 's');
  savedState.chats.chat.sessionId = 'other';

  const recovered = await setup(t, { savedState });
  await recovered.bridge.idle();
  assert.deepEqual(recovered.prompts.map(({ sessionId, requestId, content }) => ({ sessionId, requestId, content })), [{
    sessionId: 's', requestId: originalRequest.requestId, content: originalRequest.content,
  }]);
  await recovered.receive('status', '/status');
  assert.match(recovered.texts('status').join('\n'), /会话：other/);
  assert.match(recovered.texts('status').join('\n'), /提交状态不明确/);
  assert.equal(recovered.prompts.length, 1);
});

test('[STOP-18] a host cancellation error leaves the active turn eligible for another stop', async t => {
  let attempts = 0;
  const f = await setup(t, { status: 'running', cancel: () => {
    if (++attempts === 1) throw new Error('synthetic cancellation failure');
    return { accepted: true };
  } });
  f.emit('turn/start', { turn: 1 });

  await f.receive('first-stop', '/stop');
  await f.bridge.idle();
  assert.deepEqual(f.cancellations, [{ sessionId: 's' }]);
  assert.deepEqual(f.texts('first-stop'), ['处理失败：synthetic cancellation failure']);

  await f.receive('second-stop', '/stop');
  assert.deepEqual(f.cancellations, [{ sessionId: 's' }, { sessionId: 's' }]);
  assert.deepEqual(f.texts('second-stop'), ['已请求停止当前轮，排队消息保留。']);
  assert.deepEqual(f.prompts, []);

  f.emit('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } });
  await f.bridge.idle();
  assert.deepEqual(f.texts('first-stop'), ['处理失败：synthetic cancellation failure']);
  assert.deepEqual(f.texts('second-stop'), ['已请求停止当前轮，排队消息保留。', '当前轮已停止。']);
});
