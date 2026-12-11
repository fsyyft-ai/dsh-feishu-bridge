/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeAction } from '../dist/feishu.js';
import { binding, buttons, content, ok, other, owner, setupBridge } from './support/question-approval-bridge.js';

const approval = { id: 'approval-1', toolName: 'shell', callId: 'call-1' };
const created = (f, type) => f.calls.filter(call => call.kind === 'create' && call.request.data.msg_type === type);
const patches = (f, card) => f.calls.filter(call => call.kind === 'patch' && call.request.path.message_id === card.receipt.message_id);
const click = (f, card, decision, { openId = owner, chatId = card.receipt.chat_id, messageId = card.receipt.message_id, value } = {}) => {
  value ??= buttons(content(card)).find(button => button.action === 'approval-decide' && button.decision === decision);
  assert.ok(value);
  return f.bridge.onAction(normalizeAction({ operator: { open_id: openId }, context: {
    open_chat_id: chatId, open_message_id: messageId, chat_type: 'p2p',
  }, action: { value } }));
};

async function begin(f, { messageId = 'origin', chatType = 'group', sessionId = binding.sessionId } = {}) {
  await f.receive(messageId, '执行合成操作', { chatType });
  const request = f.prompts.at(-1);
  assert.equal(request.sessionId, sessionId);
  f.event('turn/start', { turn: 1 }, sessionId);
  f.bridge.onClaimed(f.agents[sessionId], { source: { rpcId: request.requestId } }, 1);
  f.event('tool/call', { turn: 1, step: 1, name: approval.toolName, callId: approval.callId,
    arguments: { command: 'printf APPROVAL_PROBE', workdir: '/workspace-a' } }, sessionId);
}

function requestApproval(f, props = {}) {
  const native = Promise.withResolvers();
  const hostSignal = new AbortController().signal;
  const request = { ...approval, agent: f.agents[binding.sessionId], signal: hostSignal,
    reason: '合成审批原因 token=synthetic-secret', ...props };
  let delegatedSignal;
  const outcome = f.bridge.onApproval(request, () => {
    delegatedSignal = request.signal;
    return native.promise;
  });
  const settle = winner => native.resolve(winner);
  return { outcome, hostSignal, request, settle, get delegatedSignal() { return delegatedSignal; } };
}

function answer(f, turn, text, sessionId) {
  f.event('assistant/message', { turn, message: { channel: 'final', content: [{ type: 'text', text }] } }, sessionId);
  f.event('turn/end', { turn, reason: { kind: 'completed' } }, sessionId);
}

test('[APPROVAL-01] 群任务仅向原发起人私发审批，拒绝后结果回复群内原消息', async t => {
  const f = await setupBridge(t, { config: { groupQuestionNotifications: true } });
  await f.receive('independent-watcher', '/watch', { chatType: 'group', openId: other });
  assert.deepEqual((await f.state()).questionState.subscriptions.map(row => [row.openId, row.sessionId]), [[other, binding.sessionId]]);
  await begin(f);
  f.event('approval/asked', approval);
  const current = requestApproval(f);
  try {
    await f.bridge.idle();
    const deliveries = created(f, 'interactive');
    assert.deepEqual(deliveries.map(call => [call.request.params.receive_id_type, call.request.data.receive_id]), [['open_id', owner]]);
    assert.equal(created(f, 'text').length, 0);
    const [card] = deliveries;
    assert.match(card.request.data.content, /printf APPROVAL_PROBE/);
    assert.match(card.request.data.content, /执行目录：\/workspace-a/);
    assert.match(card.request.data.content, /合成审批原因/);
    assert.doesNotMatch(card.request.data.content, /synthetic-secret/);
    assert.equal((await click(f, card, 'reject', { openId: other })).toast.type, 'error');
    assert.equal(current.delegatedSignal.aborted, false);
    const rejection = await click(f, card, 'reject');
    assert.deepEqual(rejection.toast, { type: 'success', content: '决定已提交。' });
    assert.deepEqual(patches(f, card), []);
    assert.equal(await current.outcome, 'rejected');
    assert.equal(current.delegatedSignal.aborted, true);
    assert.equal(current.hostSignal.aborted, false);
    assert.equal((await click(f, card, 'allow')).toast.type, 'error');
    answer(f, 1, '原群任务拒绝后的结果');
    await f.bridge.idle();
    assert.equal(patches(f, card).length, 1);
    assert.match(patches(f, card)[0].request.data.content, /已拒绝 · 飞书/);
    assert.deepEqual(buttons(content(patches(f, card)[0])), []);
    const resultReplies = f.calls.filter(call => call.kind === 'reply' && call.request.data.content.includes('原群任务拒绝后的结果'));
    assert.deepEqual(resultReplies.map(call => call.request.path.message_id), ['origin']);
  } finally { current.settle('cancelled'); }
});

test('[APPROVAL-02] 恢复目标后接管同目标续轮审批，其他目标即使沿用回复路由也无审批资格', async t => {
  const f = await setupBridge(t);
  await begin(f);
  f.event('goal/change', { operation: 'resume', goal: { id: 'resumed-goal' } });
  f.event('turn/end', { turn: 1, reason: { kind: 'completed' } });
  await f.bridge.idle();
  function claimGoal(turn, goalId) {
    const input = { source: { kind: 'goal', goalId } };
    f.event('agent/inbox/spliced', { inserted: [input] });
    f.event('turn/start', { turn });
    f.bridge.onClaimed(f.agents[binding.sessionId], input, turn);
    f.event('tool/call', { turn, step: 1, name: approval.toolName, callId: approval.callId });
  }

  claimGoal(2, 'independent-goal');
  f.event('approval/asked', { ...approval, id: 'independent-approval' });
  const independent = requestApproval(f);
  independent.settle('allowed-once');
  assert.equal(await independent.outcome, 'allowed-once');
  await f.bridge.idle();
  assert.deepEqual(created(f, 'interactive'), []);
  assert.deepEqual(created(f, 'text'), []);
  f.event('turn/end', { turn: 2, reason: { kind: 'completed' } });
  await f.bridge.idle();

  claimGoal(3, 'resumed-goal');
  f.event('approval/asked', { ...approval, id: 'resumed-approval' });
  const resumed = requestApproval(f);
  try {
    await f.bridge.idle();
    assert.equal(created(f, 'interactive').length, 1);
    assert.equal(created(f, 'text').length, 0);
    const [card] = created(f, 'interactive');
    assert.equal(card.request.data.receive_id, owner);
    assert.equal((await click(f, card, 'allow')).toast.type, 'success');
    assert.equal(await resumed.outcome, 'allowed-once');
    answer(f, 3, '同目标续轮结果');
    await f.bridge.idle();
    const resultReplies = f.calls.filter(call => call.kind === 'reply' && call.request.data.content.includes('同目标续轮结果'));
    assert.deepEqual(resultReplies.map(call => call.request.path.message_id), ['origin']);
  } finally { resumed.settle('cancelled'); }
});

test('[APPROVAL-03] 同轮混入桌面指令使实时审批和文字提醒失去原任务归属', async t => {
  const f = await setupBridge(t);
  await begin(f);
  const active = requestApproval(f);
  try {
    await f.bridge.idle();
    const [prior] = created(f, 'interactive');
    assert.ok(prior);
    f.event('agent/inbox/spliced', { target: 'next-step', inserted: [{ source: { kind: 'user', rpcId: 'desktop-input' } }] });
    f.event('approval/asked', { ...approval, id: 'external-approval' });
    const external = requestApproval(f);
    external.settle('allowed-once');
    assert.equal(await external.outcome, 'allowed-once');
    assert.equal((await click(f, prior, 'allow')).toast.type, 'error');
    assert.equal(active.delegatedSignal.aborted, false);
    active.settle('rejected');
    assert.equal(await active.outcome, 'rejected');
    await f.bridge.idle();
    assert.deepEqual(created(f, 'interactive'), [prior]);
    assert.deepEqual(created(f, 'text'), []);
  } finally { active.settle('cancelled'); }
});

test('[APPROVAL-04] 关卡文字按审批 ID 去重，正文只带安全会话 ID 后缀', async t => {
  const sessionId = 'private-prefix-987654321012';
  const f = await setupBridge(t, {
    chats: { chat: { ...binding, sessionId } }, config: { enableFeishuCard: false },
  });
  f.agents[sessionId] = { ...f.agents[binding.sessionId], id: sessionId, session: { id: sessionId } };
  await begin(f, { sessionId });
  const reviewed = { ...approval, reason: '合成审批原因', arguments: { command: 'SYNTHETIC_ARGUMENT' } };
  for (const id of [approval.id, approval.id, 'approval-2']) f.event('approval/asked', { ...reviewed, id }, sessionId);
  await f.bridge.idle();
  assert.deepEqual(created(f, 'interactive'), []);
  const notices = created(f, 'text');
  assert.equal(notices.length, 2);
  assert.notEqual(notices[0].request.data.uuid, notices[1].request.data.uuid);
  for (const { request } of notices) {
    assert.deepEqual([request.params.receive_id_type, request.data.receive_id], ['open_id', owner]);
    assert.deepEqual(JSON.parse(request.data.content), { text: 'DSH 会话（987654321012）有待处理的权限审批，请打开对应会话查看。' });
  }
  answer(f, 1, '关卡任务结果', sessionId);
  await f.bridge.idle();
  assert.match(content(f.reply('origin', 'text')).text, /关卡任务结果/);
});

test('[APPROVAL-05] 实时审批只接管调用 ID 和工具名均匹配的文字提醒', async t => {
  const f = await setupBridge(t);
  await begin(f);
  f.event('approval/asked', approval);
  f.event('approval/asked', { ...approval, id: 'different-call', callId: 'call-2' });
  f.event('approval/asked', { ...approval, id: 'different-tool', toolName: 'read' });
  const current = requestApproval(f);
  try {
    await f.bridge.idle();
    assert.equal(created(f, 'interactive').length, 1);
    const notices = created(f, 'text');
    assert.equal(notices.length, 2);
    assert.deepEqual(notices.map(call => call.request.data.receive_id), [owner, owner]);
    assert.notEqual(notices[0].request.data.uuid, notices[1].request.data.uuid);
    current.settle('rejected');
    assert.equal(await current.outcome, 'rejected');
  } finally { current.settle('cancelled'); }
});

test('[APPROVAL-07] 同轮两张原卡中的 token 不能串用或替另一审批结算', async t => {
  const f = await setupBridge(t);
  await begin(f);
  const first = requestApproval(f);
  const second = requestApproval(f, { id: 'approval-2', callId: 'call-2' });
  try {
    await f.bridge.idle();
    assert.equal(created(f, 'interactive').length, 2);
    const [a, b] = created(f, 'interactive');
    const [allowA] = buttons(content(a));
    assert.equal((await click(f, b, 'allow', { value: allowA })).toast.type, 'error');
    assert.equal(first.delegatedSignal.aborted, false);
    assert.equal(second.delegatedSignal.aborted, false);
    assert.equal((await click(f, b, 'reject')).toast.type, 'success');
    assert.equal(await second.outcome, 'rejected');
    assert.equal(first.delegatedSignal.aborted, false);
    assert.equal((await click(f, a, 'allow')).toast.type, 'success');
    assert.equal(await first.outcome, 'allowed-once');
    await f.bridge.idle();
    assert.match(patches(f, a)[0].request.data.content, /已允许本次 · 飞书/);
    assert.match(patches(f, b)[0].request.data.content, /已拒绝 · 飞书/);
  } finally {
    first.settle('cancelled');
    second.settle('cancelled');
  }
});

test('[APPROVAL-10] 撤权、关卡和连接替换均让已投递审批卡失效，保留宿主等待', async t => {
  for (const cause of ['revoke', 'disable', 'reconnect']) {
    await t.test(cause, async t => {
      const f = await setupBridge(t, { reconnect: true, config: { appId: 'fixture-app', appSecret: 'fixture-secret' } });
      await begin(f);
      const current = requestApproval(f);
      try {
        await f.bridge.idle();
        const [card] = created(f, 'interactive');
        assert.ok(card);
        if (cause === 'revoke') f.config.allowOpenIds = other;
        if (cause === 'disable') f.config.enableFeishuCard = false;
        if (cause === 'reconnect') f.config.appSecret = 'replacement-secret';
        await f.bridge.reconfigure();
        await f.bridge.idle();
        assert.equal((await click(f, card, 'allow')).toast.type, 'error');
        assert.equal(current.delegatedSignal.aborted, false);
        const [closed] = patches(f, card);
        assert.equal(closed.connectionNumber, card.connectionNumber);
        assert.match(closed.request.data.content, /请求已失效/);
        assert.deepEqual(buttons(content(closed)), []);
        if (cause === 'reconnect') {
          await f.receive('replacement', '/status');
          assert.equal(f.reply('replacement', 'text').connectionNumber, 1);
        }
        current.settle('allowed-once');
        assert.equal(await current.outcome, 'allowed-once');
      } finally { current.settle('cancelled'); }
    });
  }
});

test('[APPROVAL-13] 飞书结算后收卡更新阻塞，原任务仍先回复且重试只更新原卡', { timeout: 3500 }, async t => {
  const f = await setupBridge(t);
  await begin(f, { chatType: 'p2p' });
  const current = requestApproval(f);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const replied = Promise.withResolvers();
  const abort = () => release.resolve();
  t.signal.addEventListener('abort', abort, { once: true });
  let attempts = 0;
  try {
    await f.bridge.idle();
    const [card] = created(f, 'interactive');
    f.hooks.patch = async call => {
      if (++attempts > 1) return ok();
      started.resolve(call);
      await release.promise;
      return { code: 230020 };
    };
    f.hooks.reply = call => {
      if (call.request.path.message_id === 'origin' && call.request.data.content.includes('收卡更新期间的原任务结果')) replied.resolve(call);
      return ok(call.receipt);
    };
    assert.equal((await click(f, card, 'allow')).toast.type, 'success');
    assert.equal(attempts, 0);
    assert.equal(await current.outcome, 'allowed-once');
    assert.equal((await started.promise).request.path.message_id, card.receipt.message_id);
    answer(f, 1, '收卡更新期间的原任务结果');
    assert.match((await replied.promise).request.data.content, /收卡更新期间的原任务结果/);
    assert.equal(attempts, 1);
    assert.equal((await click(f, card, 'reject')).toast.type, 'error');
    release.resolve();
    await f.bridge.idle();
    const updates = patches(f, card);
    assert.equal(updates.length, 2);
    assert.deepEqual(updates[0].request, updates[1].request);
    assert.match(updates[1].request.data.content, /已允许本次 · 飞书/);
    assert.equal(f.reply(card.receipt.message_id, 'interactive'), undefined);
  } finally {
    t.signal.removeEventListener('abort', abort);
    release.resolve();
    current.settle('cancelled');
  }
});

test('[APPROVAL-14] 同一会话换原任务发起人后，旧审批卡无法决定新一轮', async t => {
  const f = await setupBridge(t, { chats: { second: binding } });
  await begin(f, { messageId: 'origin-a' });
  const old = requestApproval(f);
  await f.receive('origin-b', '第二条合成操作', { chatId: 'second', openId: other });
  try {
    await f.bridge.idle();
    const [oldCard] = created(f, 'interactive');
    assert.equal(oldCard.request.data.receive_id, owner);
    answer(f, 1, '第一轮的结果');
    await f.bridge.idle();
    assert.equal(f.prompts.length, 2);
    const newTurn = 2;
    f.event('turn/start', { turn: newTurn });
    f.bridge.onClaimed(f.agents[binding.sessionId], { source: { rpcId: f.prompts[1].requestId } }, newTurn);
    const fresh = requestApproval(f);
    try {
      await f.bridge.idle();
      assert.equal(created(f, 'interactive').length, 2);
      const newCard = created(f, 'interactive')[1];
      assert.equal(newCard.request.data.receive_id, other);
      assert.equal((await click(f, oldCard, 'allow')).toast.type, 'error');
      assert.equal((await click(f, newCard, 'allow')).toast.type, 'error');
      assert.equal(old.delegatedSignal.aborted, false);
      assert.equal(fresh.delegatedSignal.aborted, false);
      assert.equal((await click(f, newCard, 'reject', { openId: other })).toast.type, 'success');
      assert.equal(await fresh.outcome, 'rejected');
      old.settle('cancelled');
      assert.equal(await old.outcome, 'cancelled');
      answer(f, newTurn, '第二轮的结果');
      await f.bridge.idle();
      assert.match(patches(f, oldCard)[0].request.data.content, /请求已失效/);
      assert.match(patches(f, newCard)[0].request.data.content, /已拒绝 · 飞书/);
      const resultReplies = f.calls.filter(call => call.kind === 'reply' && /第[一二]轮的结果/.test(call.request.data.content));
      assert.deepEqual(resultReplies.map(call => [call.request.path.message_id, call.request.data.content.match(/第[一二]轮的结果/)[0]]),
        [['origin-a', '第一轮的结果'], ['origin-b', '第二轮的结果']]);
    } finally { fresh.settle('cancelled'); }
  } finally { old.settle('cancelled'); }
});
