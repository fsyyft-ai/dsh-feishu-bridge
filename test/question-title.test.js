/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeAction } from '../dist/feishu.js';
import { binding, buttons, content, owner, setupBridge } from './support/question-approval-bridge.js';

const sessionId = 'session-b';

async function switchPending(t, { plan, projection, header, watched, current }) {
  const subscription = { chatId: 'chat', openId: owner, chatType: 'p2p', sessionId, sessionTitle: watched };
  const f = await setupBridge(t, {
    chats: current ? { chat: { sessionId, sessionTitle: current, workspaceId: 'wb', workspaceTitle: 'Workspace B', questionPrevious: binding } } : {},
    state: { questionState: { subscriptions: [subscription], records: [], autoWatchSuppressions: [] } },
  });
  const agent = f.agents[sessionId];
  agent.session.header = header ? { title: header } : {};
  agent.model = { current: () => ({ provider: 'primary', model: 'first' }) };
  f.services.sessionController.modelCatalog = async () => ({ groups: [{ id: 'primary', name: 'Primary', models: [
    { id: 'first', name: 'First Model' }, { id: 'second', name: 'Second Model' },
  ] }] });
  f.services.sessionProjections = { snapshot: (session, keys) => ({
    values: session.id === sessionId && keys.includes('title') ? { title: projection } : {},
  }) };
  const question = { id: 'choice', question: '选择', options: [{ label: '甲' }, { label: '乙' }] };
  if (plan) Object.assign(question, { detail: '合成计划', intent: { kind: 'plan-review', approve: '乙' } });
  f.bridge.onQuestion({ agent, questions: [question], ...(plan ? {} : { wait: { callId: 'ask' } }) }, () => new Promise(() => {}));
  await f.bridge.idle();
  await f.receive('pending', '/pending');
  const list = f.reply('pending', 'interactive');
  const value = buttons(content(list)).find(button => button.action === 'question-switch');
  assert.ok(value);
  const result = await f.bridge.onAction(normalizeAction({ operator: { open_id: owner }, context: {
    open_chat_id: 'chat', open_message_id: list.receipt.message_id, chat_type: 'p2p',
  }, action: { value } }));
  assert.equal(result.toast.type, 'success');
  await f.bridge.idle();
  return f;
}

for (const [scenario, options, expected] of [
  ['普通问答缺少会话头标题时使用投影', { projection: '测试会话乙', watched: '旧关注标题' }, '测试会话乙'],
  ['计划评审缺少会话头标题时使用投影', { plan: true, projection: '新计划标题', watched: '旧计划标题' }, '新计划标题'],
  ['投影优先于旧会话头', { projection: '已重命名', header: '初始标题' }, '已重命名'],
  ['同一会话修正历史误存的 ID', { current: sessionId, projection: '修正后标题' }, '修正后标题'],
  ['同一会话保留有效绑定标题', { current: '原绑定标题', watched: '旧关注标题' }, '原绑定标题'],
  ['缺少投影时使用会话头', { header: '会话头标题', watched: '旧关注标题' }, '会话头标题'],
  ['没有宿主标题时使用关注标题', { watched: '关注时标题' }, '关注时标题'],
  ['所有标题均缺失时回退到 ID', {}, sessionId],
]) {
  test(`[QUESTION-04] ${scenario}，状态和模型菜单一致且可返回`, async t => {
    const f = await switchPending(t, options);
    const chat = (await f.state()).chats.chat;
    assert.deepEqual([chat.sessionId, chat.sessionTitle, chat.questionPrevious], [sessionId, expected, binding]);
    await f.receive('status', '/status');
    assert.ok(content(f.reply('status', 'text')).text.split('\n').includes(`会话：${expected}`));
    await f.receive('models', '/models');
    const menu = f.reply('models', 'interactive').request.data.content;
    assert.ok(menu.includes('Second Model'));
    assert.ok(menu.includes(expected));
    await f.receive('back', '/back');
    const restored = (await f.state()).chats.chat;
    assert.deepEqual([restored.sessionId, restored.sessionTitle, restored.workspaceId, restored.questionPrevious],
      [binding.sessionId, binding.sessionTitle, binding.workspaceId, undefined]);
    assert.deepEqual(f.prompts, []);
  });
}
