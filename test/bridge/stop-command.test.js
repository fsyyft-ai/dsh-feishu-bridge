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
      message: { reply: transport('reply', () => ({ message_id: `reply-${calls.length}` })) },
      messageReaction: {
        create: transport('reaction', () => ({ reaction_id: `reaction-${calls.length}` })),
        delete: transport('deleteReaction'),
      },
    } },
    stop: transport('stop'),
  };
  const config = { allowOpenIds: 'owner', enableFeishuCard: false, appId: 'app', appSecret: 'test' };
  const transportOptions = reconnectable ? { connectFeishu: async () => ({ ...connection }) } : { connection };
  const bridge = createBridge({}, config, { statePath, ...transportOptions, services });
  t.after(async () => {
    await bridge.stop();
    await bridge.idle();
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(statePath, JSON.stringify(state));
  await bridge.start();
  return {
    agent, cancellations, prompts, bridge, config,
    readState: async () => JSON.parse(await readFile(statePath, 'utf8')),
    receive: (messageId, text) => bridge.receive({
      messageId, chatId: 'chat', openId: 'owner', senderType: 'user', messageType: 'text', content: { text },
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

test('/stop cancels the currently bound session and keeps queued Feishu messages', async t => {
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

test('/stop acknowledges the cancellation request without claiming the turn has ended', async t => {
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
