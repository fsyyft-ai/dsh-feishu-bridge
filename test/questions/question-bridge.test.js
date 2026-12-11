/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeAction } from '../../dist/feishu.js';
import { binding, buttons, content, other, owner, setupBridge } from '../support/question-approval-bridge.js';

const question = { id: 'question', question: '选出标记', options: [{ label: '甲' }, { label: '乙' }] };
const destination = { chatId: 'destination', openId: owner, chatType: 'p2p', sessionId: 'session-b', sessionTitle: 'Session B' };
const savedQuestions = (subscriptions = []) => ({ questionState: { subscriptions, records: [], autoWatchSuppressions: [] } });
const subscriptions = async f => (await f.state()).questionState?.subscriptions ?? [];
const submit = (f, messageId, value, { chatId = 'chat', chatType = 'p2p', openId = owner, form } = {}) =>
  f.bridge.onAction(normalizeAction({ operator: { open_id: openId }, context: {
    open_chat_id: chatId, open_message_id: messageId, chat_type: chatType,
  }, action: { value, form_value: form } }));

async function tab(f, reply, id) {
  const { message_id } = reply.receipt;
  const value = buttons(content(reply)).find(button => button.action === 'help-tab' && button.id === id);
  assert.equal((await submit(f, message_id, value)).toast.type, 'info');
  await f.bridge.idle();
  return buttons(content(f.calls.findLast(call => call.kind === 'patch' && call.request.path.message_id === message_id)));
}

test('[QUESTION-01] 各消息入口首次交互独立关注其实际绑定', async t => {
  for (const [label, text, expectedSession, loadList] of [
    ['普通消息', '普通消息', binding.sessionId],
    ['文字状态', '/status', binding.sessionId],
    ['卡片会话列表', '/sessions', binding.sessionId],
    ['文字切换', '/switch session-b-peer', 'session-b-peer', true],
    ['文字新建', '/new', 'new-session'],
  ]) {
    await t.test(label, async t => {
      const f = await setupBridge(t);
      if (loadList) await f.receive('list', '/sessions', { openId: other });
      assert.deepEqual((await subscriptions(f)).filter(row => row.openId === owner), []);
      await f.receive('interaction', text);
      await f.bridge.idle();
      assert.equal((await f.state()).chats.chat.sessionId, expectedSession);
      assert.deepEqual((await subscriptions(f)).filter(row => row.openId === owner)
        .map(({ chatId, chatType, sessionId }) => ({ chatId, chatType, sessionId })), [{ chatId: 'chat', chatType: 'p2p', sessionId: expectedSession }]);
    });
  }
});

test('[QUESTION-01] 会话列表按钮切换和新建后关注新绑定', async t => {
  for (const action of ['switch', 'new']) {
    await t.test(action, async t => {
      const f = await setupBridge(t);
      await f.receive('list', '/sessions');
      const list = f.reply('list', 'interactive');
      const entity = f.calls.find(call => call.kind === 'card' && call.receipt.card_id === content(list).data.card_id);
      const value = buttons(JSON.parse(entity.request.data.data)).find(button => button.action === action
        && (action === 'new' || button.id === 'session-b-peer'));
      assert.ok(value);
      assert.deepEqual((await subscriptions(f)).map(row => row.sessionId), [binding.sessionId]);
      assert.notEqual((await submit(f, list.receipt.message_id, value, { openId: other })).toast.type, 'success');
      assert.deepEqual((await subscriptions(f)).map(row => row.sessionId), [binding.sessionId]);
      assert.notEqual((await submit(f, list.receipt.message_id, value)).toast.type, 'error');
      await f.bridge.idle();
      const expected = action === 'new' ? 'new-session' : 'session-b-peer';
      assert.equal((await f.state()).chats.chat.sessionId, expected);
      assert.deepEqual((await subscriptions(f)).map(row => row.sessionId), [binding.sessionId, expected]);
    });
  }
});

test('[QUESTION-02] 文字和帮助卡解绑只清绑定，保留已有关注及取关抑制', async t => {
  for (const state of ['existing', 'cold-command', 'cold-help', 'suppressed']) {
    await t.test(state, async t => {
      const f = await setupBridge(t, { state: savedQuestions(), config: { groupQuestionNotifications: false } });
      if (state === 'existing') await f.receive('seed', '/watch');
      if (state === 'suppressed') await f.receive('seed', '/unwatch');
      const { questionState: before } = await f.state();
      assert.equal(before.subscriptions.length, Number(state === 'existing'));
      assert.equal(before.autoWatchSuppressions.length, Number(state === 'suppressed'));
      if (state === 'cold-help') {
        // Prepare the menu while the group question route is disabled, so opening help cannot add a watch.
        await f.receive('help', '/help', { chatType: 'group' });
        const help = f.reply('help', 'interactive');
        assert.deepEqual(await subscriptions(f), []);
        f.config.groupQuestionNotifications = true;
        await f.bridge.reconfigure();
        const value = buttons(content(help)).find(button => button.action === 'help-run' && button.id === 'unbind');
        assert.equal((await submit(f, help.receipt.message_id, value, { chatType: 'group' })).toast.type, 'info');
      } else await f.receive('unbind', '/unbind');
      await f.bridge.idle();
      const { chats, questionState: after } = await f.state();
      assert.deepEqual([chats.chat.sessionId, chats.chat.workspaceId], [undefined, binding.workspaceId]);
      assert.deepEqual(after.subscriptions, before.subscriptions);
      assert.deepEqual(after.autoWatchSuppressions, before.autoWatchSuppressions);
    });
  }
});

test('[QUESTION-03] 开启群待答仍先检查提及，同群授权用户不能代答', async t => {
  const f = await setupBridge(t, { config: { groupQuestionNotifications: true, groupReplyAll: false } });
  await f.receive('unmentioned', '/watch', { chatType: 'group' });
  assert.deepEqual(await subscriptions(f), []);
  assert.equal(f.calls.length, 0);
  await f.receive('mentioned', '/watch', { chatType: 'group', mentions: [{ key: '@bot', id: { open_id: 'ou_bot' } }] });
  assert.deepEqual((await subscriptions(f)).map(row => [row.chatId, row.openId, row.chatType]), [['chat', owner, 'group']]);
  const result = f.bridge.onQuestion({ agent: f.agents[binding.sessionId], questions: [question], wait: { callId: 'group-ask' } }, () => new Promise(() => {}));
  await f.bridge.idle();
  const delivery = f.calls.find(call => call.kind === 'create');
  assert.deepEqual([delivery.request.params.receive_id_type, delivery.request.data.receive_id], ['chat_id', 'chat']);
  const value = buttons(content(delivery)).find(button => button.action === 'question-answer');
  const choose = { q0_choice: '0' };
  assert.equal((await submit(f, delivery.receipt.message_id, value, { openId: other, chatType: 'group', form: choose })).toast.type, 'error');
  assert.equal((await submit(f, delivery.receipt.message_id, value, { chatType: 'group', form: choose })).toast.type, 'success');
  assert.deepEqual(await result, { answers: [{ id: question.id, selected: ['甲'] }] });
});

test('[QUESTION-04] 命令和帮助卡的非空列表各自绑定回执，返回后原题仍送到原会话', async t => {
  const f = await setupBridge(t, { state: savedQuestions([{ ...destination, chatId: 'chat' }]) });
  const agent = f.agents[destination.sessionId];
  const pending = f.bridge.onQuestion({ agent, questions: [question], wait: { callId: 'other-session' } }, () => new Promise(() => {}));
  await f.bridge.idle();
  const delivery = f.calls.find(call => call.kind === 'create');
  await f.receive('pending-command', '/pending');
  const commandList = f.reply('pending-command', 'interactive');
  await f.receive('help-command', '/help');
  const help = f.reply('help-command', 'interactive');
  const helpButtons = await tab(f, help, 'questions');
  const pendingButton = helpButtons.find(button => button.action === 'help-open' && button.id === 'pending');
  assert.equal((await submit(f, help.receipt.message_id, pendingButton)).toast.type, 'success');
  const helpList = f.reply(help.receipt.message_id, 'interactive');
  assert.ok(helpList);
  assert.match(content(f.reply('pending-command', 'text')).text, /待回答：1 个/);
  assert.match(content(f.reply(help.receipt.message_id, 'text')).text, /待回答：1 个/);
  const [commandSwitch] = buttons(content(commandList));
  const [helpSwitch] = buttons(content(helpList));
  assert.notEqual(commandSwitch.token, helpSwitch.token);
  assert.equal((await submit(f, commandList.receipt.message_id, helpSwitch)).toast.type, 'error');
  assert.equal((await submit(f, helpList.receipt.message_id, commandSwitch)).toast.type, 'error');
  assert.equal((await submit(f, helpList.receipt.message_id, helpSwitch, { openId: other })).toast.type, 'error');
  assert.equal((await f.state()).chats.chat.sessionId, binding.sessionId);
  assert.equal((await submit(f, commandList.receipt.message_id, commandSwitch)).toast.type, 'success');
  assert.equal((await submit(f, helpList.receipt.message_id, helpSwitch)).toast.type, 'success');
  const selected = (await f.state()).chats.chat;
  assert.deepEqual([selected.sessionId, selected.workspaceId, selected.questionPrevious], [destination.sessionId, 'wb', binding]);
  await f.receive('back', '/back');
  const currentBinding = async () => {
    const { sessions, workspaces, ...current } = (await f.state()).chats.chat;
    return current;
  };
  assert.deepEqual(await currentBinding(), binding);
  await f.receive('back-again', '/back');
  assert.match(content(f.reply('back-again', 'text')).text, /没有可返回/);
  const value = buttons(content(delivery)).find(button => button.action === 'question-answer');
  assert.equal((await submit(f, delivery.receipt.message_id, value, { form: { q0_choice: '0' } })).toast.type, 'success');
  assert.deepEqual(await pending, { answers: [{ id: question.id, selected: ['甲'] }] });
  assert.deepEqual(await currentBinding(), binding);
});

test('[QUESTION-05] 实际题卡回调保留多选、自填和跳过，拒绝空表单及伪造字段', async t => {
  const f = await setupBridge(t);
  await f.receive('watch', '/watch');
  const questions = [{ ...question, multiSelect: true }, { id: 'custom', question: '自填', allowCustom: true }, { ...question, id: 'skip' }];
  const pending = f.bridge.onQuestion({ agent: f.agents[binding.sessionId], questions, wait: { callId: 'multiselect' } }, () => new Promise(() => {}));
  await f.bridge.idle();
  const delivery = f.calls.find(call => call.kind === 'create');
  assert.match(delivery.request.data.content, /multi_select_static/);
  const value = buttons(content(delivery)).find(button => button.action === 'question-answer');
  const click = form => submit(f, delivery.receipt.message_id, value, { form });
  assert.equal((await click({})).toast.type, 'error');
  assert.equal((await click({ q0_choice: ['0'], q99_custom: '伪造' })).toast.type, 'error');
  assert.equal((await click({ q0_choice: ['0', '0'] })).toast.type, 'error');
  assert.equal((await click({ q0_choice: ['1', '0'], q1_custom: '  补充  ' })).toast.type, 'success');
  assert.deepEqual(await pending, { answers: [
    { id: question.id, selected: ['乙', '甲'] }, { id: 'custom', selected: [], custom: '补充' }, { id: 'skip', selected: [] },
  ] });
  assert.equal((await click({ q0_choice: ['1'] })).toast.type, 'error');
});

test('[QUESTION-13] 关闭通用卡片后普通题、计划评审和待答列表仍送达', async t => {
  const f = await setupBridge(t);
  await f.receive('watch', '/watch');
  f.config.enableFeishuCard = false;
  await f.bridge.reconfigure();
  await f.receive('help', '/help');
  assert.ok(f.reply('help', 'text'));
  assert.equal(f.reply('help', 'interactive'), undefined);
  const agent = f.agents[binding.sessionId];
  const native = Promise.withResolvers();
  const ordinary = f.bridge.onQuestion({ agent, questions: [question], wait: { callId: 'ordinary' } }, () => native.promise);
  const review = f.bridge.onQuestion({ agent, questions: [{ ...question, detail: '合成计划', intent: { kind: 'plan-review', approve: '乙' } }] }, () => native.promise);
  await f.bridge.idle();
  const deliveries = f.calls.filter(call => call.kind === 'create');
  assert.equal(deliveries.length, 2);
  assert.ok(deliveries.every(call => call.request.params.receive_id_type === 'open_id' && call.request.data.receive_id === owner));
  assert.deepEqual(deliveries.map(call => buttons(content(call)).some(button => button.action === 'question-plan-approve')), [false, true]);
  await f.receive('pending', '/pending');
  assert.equal(buttons(content(f.reply('pending', 'interactive'))).filter(button => button.action === 'question-switch').length, 2);
  assert.match(content(f.reply('pending', 'text')).text, /待回答：2 个/);
  native.resolve(undefined);
  await Promise.all([ordinary, review]);
});

test('[QUESTION-18] 两个受关注会话使用相同调用 ID 时独立结算和收卡', async t => {
  const f = await setupBridge(t, { state: savedQuestions([{ ...destination, chatId: 'chat' }]) });
  await f.receive('watch', '/watch');
  const request = (sessionId, label) => ({ agent: f.agents[sessionId], wait: { callId: 'shared-id' }, questions: [
    { id: question.id, question: label, options: [{ label }] },
  ] });
  const native = Promise.withResolvers();
  const first = f.bridge.onQuestion(request(binding.sessionId, '案一'), () => native.promise);
  const second = f.bridge.onQuestion(request(destination.sessionId, '案二'), () => native.promise);
  try {
    await f.bridge.idle();
    const original = f.calls.filter(call => call.kind === 'create');
    assert.equal(original.length, 2);
    const firstCard = original.find(call => call.request.data.content.includes('案一'));
    const secondCard = original.find(call => call.request.data.content.includes('案二'));
    const firstValue = buttons(content(firstCard)).find(button => button.action === 'question-answer');
    const secondValue = buttons(content(secondCard)).find(button => button.action === 'question-answer');
    const form = { q0_choice: '0' };
    assert.notEqual(firstValue.token, secondValue.token);
    assert.equal((await submit(f, secondCard.receipt.message_id, firstValue, { form })).toast.type, 'error');
    assert.equal((await submit(f, firstCard.receipt.message_id, firstValue, { form })).toast.type, 'success');
    assert.deepEqual(await first, { answers: [{ id: question.id, selected: ['案一'] }] });
    await f.bridge.idle();
    assert.deepEqual(f.calls.filter(call => call.kind === 'patch').map(call => call.request.path.message_id), [firstCard.receipt.message_id]);
    assert.equal((await submit(f, secondCard.receipt.message_id, secondValue, { form })).toast.type, 'success');
    assert.deepEqual(await second, { answers: [{ id: question.id, selected: ['案二'] }] });
    await f.bridge.idle();
    assert.deepEqual(f.calls.filter(call => call.kind === 'patch').map(call => call.request.path.message_id),
      [firstCard.receipt.message_id, secondCard.receipt.message_id]);
  } finally { native.resolve(undefined); }
});
