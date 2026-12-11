/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict';
import files, { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createBridge } from '../../dist/bridge.js';

const sessionId = 'bound-session';
const currentModel = { provider: 'primary', model: 'first' };
const secondModel = { provider: 'primary', model: 'second' };
const catalog = { groups: [
  { id: 'primary', name: 'Primary Provider', models: [
    { id: 'first', name: 'First Model' },
    { id: 'second', name: 'Second Model' },
    { id: 'third', name: 'Third Model' },
    { id: 'fourth', name: 'Fourth Model' },
    { id: 'fifth', name: 'Fifth Model' },
    { id: 'sixth', name: 'Sixth Model' },
  ] },
  { id: 'secondary', name: 'Secondary Provider', models: [{ id: 'seventh', name: 'Seventh Model' }] },
] };

async function setup(t, { bound = true, cards = true, models = catalog, initial = currentModel, savedTitle, listedSessions = true, openId = 'owner', start = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-bridge-model-'));
  const statePath = join(dir, 'state.json');
  const replies = [];
  const patches = [];
  const selections = [];
  const validations = [];
  const providerLookups = [];
  const privateCards = [];
  const profileSelections = [];
  const prompts = [];
  const hooks = {};
  let current = initial;
  const agent = {
    status: 'idle',
    session: { id: sessionId },
    model: {
      current: () => current ?? undefined,
      select: selection => {
        selections.push(selection);
        current = selection;
      },
    },
  };
  const llm = {
    listModels(provider) {
      providerLookups.push(provider);
      if (hooks.listModels) return hooks.listModels(provider);
      return models.groups.find(group => group.id === provider)?.models ?? [];
    },
    resolveCallConfig(selection) {
      validations.push(selection);
      return hooks.validate ? hooks.validate(selection) : selection;
    },
    selectModel: (...args) => profileSelections.push(args),
  };
  const services = {
    agents: {
      get: id => id === sessionId ? (hooks.resolveAgent ? hooks.resolveAgent() : agent) : undefined,
    },
    llm,
  };
  const host = {
    workspaceRegistry: {
      list: () => [{ id: 'workspace', title: 'Workspace', path: '/workspace', sessionIds: [sessionId] }],
    },
    sessionController: {
      list: async () => ({ items: listedSessions ? [{ sessionId, title: 'Bound Session', cwd: '/workspace' }] : [] }),
      state: async () => ({ pendingInput: [] }),
      modelCatalog: async () => hooks.catalog ? hooks.catalog() : models,
      selectModel: (...args) => profileSelections.push(args),
      prompt: (...args) => prompts.push(args),
    },
    get: name => services[name],
  };
  const connection = { stop: async () => {}, client: { im: { message: {
    create: async request => {
      const messageId = `private-${privateCards.length + 1}`;
      privateCards.push({ messageId, content: JSON.parse(request.data.content) });
      return { code: 0, data: { message_id: messageId } };
    },
    reply: async request => {
      const override = await hooks.reply?.(request);
      if (override) return override;
      const messageId = `reply-${replies.length + 1}`;
      replies.push({ messageId, request, content: JSON.parse(request.data.content) });
      return { code: 0, data: { message_id: messageId } };
    },
    patch: async request => {
      patches.push({ messageId: request.path.message_id, content: JSON.parse(request.data.content) });
      return hooks.patch?.(request) ?? { code: 0 };
    },
  } } } };
  await writeFile(statePath, JSON.stringify({
    chats: bound ? {
      chat: { workspaceId: 'workspace', sessionId, sessionTitle: savedTitle },
      'other-chat': { workspaceId: 'workspace', sessionId },
    } : {},
  }));
  const config = { enableFeishuCard: cards, allowOpenIds: `${openId}, other` };
  const bridge = createBridge(host, config, { statePath, connection });
  t.after(async () => {
    await bridge.stop();
    await bridge.idle();
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(profileSelections, [], 'model commands never change the profile default');
    assert.deepEqual(prompts, [], 'model commands never become session prompts');
  });
  if (start) await bridge.start();
  return {
    agent, bridge, config, hooks, host, services, patches, replies, selections, validations, providerLookups, privateCards,
    statePath,
    readState: async () => JSON.parse(await readFile(statePath, 'utf8')),
    receive: (messageId, text = '/models', chatId = 'chat') => bridge.receive({
      messageId, chatId, chatType: 'p2p', openId, senderType: 'user', messageType: 'text', content: { text },
    }),
    click: (messageId, value, overrides = {}) => {
      const event = { messageId, chatId: 'chat', openId, value };
      if (value?.action === 'model-select') {
        const { id, ...callbackValue } = value;
        event.value = callbackValue;
        event.option = id;
      }
      return bridge.onAction({ ...event, ...overrides });
    },
    cards: origin => replies.filter(({ request }) => request.path.message_id === origin && request.data.msg_type === 'interactive'),
    texts: origin => replies.filter(({ request }) => request.path.message_id === origin && request.data.msg_type === 'text')
      .map(({ content }) => content.text),
  };
}

function cardElements(element) {
  const children = [...(element.elements ?? []), ...(element.columns ?? []), ...(element.actions ?? [])];
  return [element, ...children.flatMap(cardElements)];
}

const callbackValue = element => element.behaviors?.find(behavior => behavior.type === 'callback')?.value;

function buttons(card) {
  assert.equal(card.schema, '2.0');
  return cardElements(card.body).flatMap(element => {
    if (element.tag === 'button') return [{ ...element, value: callbackValue(element) }];
    if (element.tag === 'select_static') {
      const value = callbackValue(element);
      return element.options.map(option => ({
        text: option.text,
        disabled: element.initial_option === option.value,
        value: { ...value, id: option.value },
      }));
    }
    return [];
  });
}

const actions = (card, action) => buttons(card).flatMap(button => button.value?.action === action ? [button.value] : []);

async function openModel(fixture, origin = 'model-command') {
  await fixture.receive(origin);
  await fixture.bridge.idle();
  const cards = fixture.cards(origin);
  assert.equal(cards.length, 1);
  return cards[0];
}

async function textModel(fixture, origin, command, chatId) {
  await fixture.receive(origin, command, chatId);
  await fixture.bridge.idle();
  assert.deepEqual(fixture.cards(origin), []);
  const texts = fixture.texts(origin);
  assert.equal(texts.length, 1);
  return texts[0];
}

test('/model without arguments replies with usage without opening a picker', async t => {
  const f = await setup(t);
  assert.equal(await textModel(f, 'model-usage', '/model'),
    '用法：/model <模型名称或序号>。发送 /models 查看可用模型。');
  assert.deepEqual(f.selections, []);
});

test('/model switches by a display name with spaces without a picker or enabled cards', async t => {
  const f = await setup(t, { cards: false });
  assert.equal(await textModel(f, 'direct-name', '/model Second Model'),
    '已切换到 Primary Provider / Second Model。');
  assert.deepEqual(f.selections, [secondModel]);
  assert.deepEqual(f.validations, [secondModel]);

  assert.equal(await textModel(f, 'same-model', '/model Second Model'),
    '当前已使用 Primary Provider / Second Model。');
  assert.deepEqual(f.selections, [secondModel]);
  assert.deepEqual(f.patches, []);
});

test('DSH RC model catalog powers both the picker and name lookup without the legacy method', async t => {
  const f = await setup(t);
  delete f.host.sessionController.modelCatalog;
  let reads = 0;
  const controller = {
    async catalog() {
      assert.equal(this, controller);
      reads++;
      return catalog;
    },
  };
  f.services.modelController = controller;
  const picker = await openModel(f, 'rc-picker');
  assert.match(JSON.stringify(picker.content), /Second Model/);

  f.host.sessionController.modelCatalog = async () => assert.fail('the modern catalog takes precedence');
  assert.equal(await textModel(f, 'rc-name', '/model Second Model'), '已切换到 Primary Provider / Second Model。');
  assert.deepEqual(f.selections, [secondModel]);
  assert.equal(reads, 2);

  controller.catalog = async () => { throw new Error('catalog unavailable'); };
  f.host.sessionController.modelCatalog = async () => catalog;
  assert.match(await textModel(f, 'rc-failed', '/model Third Model'), /无法读取可用模型/);
  assert.deepEqual(f.selections, [secondModel]);
});

test('/model reports ambiguous names with provider/model IDs and accepts a qualified ID', async t => {
  const f = await setup(t, { models: { groups: [
    catalog.groups[0],
    { ...catalog.groups[1], models: [{ id: 'seventh', name: 'Second Model' }] },
  ] } });
  const feedback = await textModel(f, 'ambiguous-name', '/model Second Model');
  assert.match(feedback, /\/model primary\/second\b/);
  assert.match(feedback, /\/model secondary\/seventh\b/);
  assert.deepEqual(f.selections, []);

  assert.equal(await textModel(f, 'qualified-id', '/model secondary/seventh'),
    '已切换到 Secondary Provider / Second Model。');
  assert.deepEqual(f.selections, [{ provider: 'secondary', model: 'seventh' }]);
});

test('/model guides unknown names and invalid or unlisted numbers to /models', async t => {
  const f = await setup(t);
  assert.match(await textModel(f, 'unknown-name', '/model No Such Model'), /\/models\b/);
  assert.match(await textModel(f, 'missing-list', '/model 2'), /\/models\b/);
  await openModel(f);
  assert.match(await textModel(f, 'zero-index', '/model 0'), /\/models\b/);
  assert.match(await textModel(f, 'out-of-range', '/model 8'), /\/models\b/);
  assert.deepEqual(f.selections, []);
});

test('/model uses the last successfully sent numbers for the current chat', async t => {
  const f = await setup(t);
  await openModel(f, 'first-picker');
  const group = catalog.groups[0];
  f.hooks.catalog = () => ({ groups: [catalog.groups[1], group] });
  f.hooks.reply = request => {
    if (request.data.msg_type === 'interactive') throw new Error('temporary Feishu failure');
  };
  await f.receive('failed-picker');
  await f.bridge.idle();
  assert.deepEqual(f.cards('failed-picker'), []);
  assert.match(f.texts('failed-picker').join('\n'), /发送失败/);
  delete f.hooks.reply;

  assert.match(await textModel(f, 'other-chat-number', '/model 2', 'other-chat'), /\/models\b/);
  assert.deepEqual(f.selections, []);
  assert.equal(await textModel(f, 'first-list-number', '/model 2'),
    '已切换到 Primary Provider / Second Model。');

  await openModel(f, 'second-picker');
  assert.equal(await textModel(f, 'second-list-number', '/model 2'),
    '已切换到 Primary Provider / First Model。');
  assert.deepEqual(f.selections, [secondModel, currentModel]);
});

for (const [label, receipt] of [['missing', {}], ['blank', { message_id: '  \t' }]]) {
  test(`/models rejects a ${label} card receipt and keeps the previous model numbers`, async t => {
    const f = await setup(t);
    await openModel(f, 'confirmed-picker');
    f.hooks.catalog = () => ({ groups: [catalog.groups[1], catalog.groups[0]] });
    let attempts = 0;
    f.hooks.reply = request => {
      if (request.data.msg_type === 'interactive') {
        attempts++;
        return { code: 0, data: receipt };
      }
    };
    await f.receive('unconfirmed-picker');
    await f.bridge.idle();
    assert.equal(attempts, 1);
    assert.match(f.texts('unconfirmed-picker').join('\n'), /发送失败/);
    assert.equal(await textModel(f, 'confirmed-number', '/model 2'), '已切换到 Primary Provider / Second Model。');
    assert.deepEqual(f.selections, [secondModel]);
  });
}

test('/model maps the numbers from the picker opened through /help', async t => {
  const f = await setup(t);
  await openModel(f, 'previous-picker');
  f.hooks.catalog = () => ({ groups: [catalog.groups[1], catalog.groups[0]] });
  await f.receive('help-list', '/help');
  const [help] = f.cards('help-list');
  assert.ok(help);
  const shortcut = actions(help.content, 'help-open').find(value => value.id === 'model');
  assert.ok(shortcut);
  assert.notEqual((await f.click(help.messageId, shortcut)).toast.type, 'error');
  await f.bridge.idle();
  const [original, picker] = f.cards('help-list');
  assert.equal(original, help);
  assert.ok(picker);
  const dropdown = cardElements(picker.content.body).find(element => element.tag === 'select_static');
  assert.equal(dropdown?.options[0].text.content, '1. Secondary Provider / Seventh Model');
  assert.equal(await textModel(f, 'help-list-number', '/model 1'),
    '已切换到 Secondary Provider / Seventh Model。');
  assert.deepEqual(f.selections, [{ provider: 'secondary', model: 'seventh' }]);
});

test('/model skips an unavailable numbered candidate without renumbering the list', async t => {
  const f = await setup(t);
  await openModel(f);
  const [group, other] = catalog.groups;
  const remaining = group.models.filter(model => model.id !== 'second');
  f.hooks.catalog = () => ({ groups: [{ ...group, models: remaining }, other] });
  f.hooks.listModels = provider => provider === group.id ? remaining : other.models;
  assert.equal(await textModel(f, 'removed-number', '/model 2'),
    '该模型已不可用，请重新发送 /models。');
  assert.deepEqual(f.selections, []);

  assert.equal(await textModel(f, 'preserved-number', '/model 3'),
    '已切换到 Primary Provider / Third Model。');
  assert.deepEqual(f.selections, [{ provider: 'primary', model: 'third' }]);
});

test('/model requires a new list after the chat unbinds and rebinds to the same session', async t => {
  const f = await setup(t);
  await openModel(f);
  await f.receive('unbind-text-number', '/unbind');
  await f.receive('rebind-text-number', '/switch 1');
  await f.bridge.idle();
  assert.match(f.texts('rebind-text-number').join('\n'), /会话：Bound Session/);
  assert.match(await textModel(f, 'stale-text-number', '/model 2'), /\/models\b/);
  assert.deepEqual(f.selections, []);

  await openModel(f, 'rebound-picker');
  assert.equal(await textModel(f, 'rebound-text-number', '/model 2'),
    '已切换到 Primary Provider / Second Model。');
  assert.deepEqual(f.selections, [secondModel]);
});

for (const [label, options, prepare, expected] of [
  ['the chat has no bound session', { bound: false }, () => {}, /绑定.*会话/],
  ['the host lacks the catalog API', {}, f => { delete f.host.sessionController.modelCatalog; }, /不支持.*读取.*模型/],
  ['the host catalog fails', {}, f => {
    f.hooks.catalog = () => { throw new Error('private diagnostic from host'); };
  }, /无法读取.*模型/],
  ['the owner loses access during validation', {}, f => {
    f.hooks.validate = () => { f.config.allowOpenIds = 'other'; };
  }, /无权/],
  ['the session starts running during validation', {}, f => {
    f.hooks.validate = () => { f.agent.status = 'running'; };
  }, /正在运行/],
]) {
  test(`/model leaves the session unchanged when ${label}`, async t => {
    const f = await setup(t, options);
    prepare(f);
    const feedback = await textModel(f, 'direct-model-error', '/model Second Model');
    assert.match(feedback, expected);
    assert.doesNotMatch(feedback, /private diagnostic/);
    assert.deepEqual(f.selections, []);
  });
}

test('the model picker renders all candidates in one static dropdown without pagination', async t => {
  const f = await setup(t);
  const { content } = await openModel(f);
  const elements = cardElements(content.body);
  const dropdowns = elements.filter(element => element.tag === 'select_static');
  assert.equal(dropdowns.length, 1);
  const [dropdown] = dropdowns;
  const value = callbackValue(dropdown);
  assert.equal(typeof value?.token, 'string');
  assert.ok(value.token);
  assert.deepEqual(dropdown.behaviors, [{ type: 'callback', value: { action: 'model-select', token: value.token } }]);
  assert.deepEqual(dropdown.options.map(option => option.value), ['0', '1', '2', '3', '4', '5', '6']);
  assert.deepEqual(dropdown.options.map(option => option.text.content), [
    '1. Primary Provider / First Model（当前）',
    '2. Primary Provider / Second Model',
    '3. Primary Provider / Third Model',
    '4. Primary Provider / Fourth Model',
    '5. Primary Provider / Fifth Model',
    '6. Primary Provider / Sixth Model',
    '7. Secondary Provider / Seventh Model',
  ]);
  for (const option of dropdown.options) {
    assert.equal(option.text?.tag, 'plain_text');
    assert.equal(typeof option.text.content, 'string');
    assert.equal(option.disabled, undefined);
  }
  assert.equal(dropdown.initial_option, '0');

  const renderedButtons = elements.filter(element => element.tag === 'button');
  assert.ok(renderedButtons.every(element => !element.behaviors?.some(behavior =>
    behavior.type === 'callback' && behavior.value?.action === 'model-select')));
  assert.ok(elements.every(element => callbackValue(element)?.action !== 'model-page'));
  assert.doesNotMatch(JSON.stringify(content), /上一页|下一页|1 \/ 2/);
});

test('the model dropdown follows the DSH provider and model order and labels DeepSeek account models', async t => {
  const f = await setup(t, { models: { groups: [
    catalog.groups[1],
    { id: 'deepseek-official', name: 'DeepSeek Official', models: [{ id: 'official', name: 'Official Model' }] },
    { ...catalog.groups[0], models: [catalog.groups[0].models[1], catalog.groups[0].models[0]] },
    { id: 'deepseek-account', name: 'Original Account', models: [
      { id: 'account-v2', name: 'Account V2' },
      { id: 'account-v1', name: 'Account V1' },
    ] },
  ] } });
  const { content } = await openModel(f);
  const dropdowns = cardElements(content.body).filter(element => element.tag === 'select_static');
  assert.equal(dropdowns.length, 1);
  const [dropdown] = dropdowns;
  assert.deepEqual(dropdown.options.map(option => option.text.content), [
    '1. DeepSeek 账号 / Account V2',
    '2. DeepSeek 账号 / Account V1',
    '3. DeepSeek Official / Official Model',
    '4. Secondary Provider / Seventh Model',
    '5. Primary Provider / Second Model',
    '6. Primary Provider / First Model（当前）',
  ]);
  assert.equal(dropdown.initial_option, dropdown.options[5].value);
});

test('/models selects only on the bound session and refreshes its card after acknowledging', async t => {
  const f = await setup(t);
  const { messageId, content } = await openModel(f);
  assert.match(JSON.stringify(content), /First Model/);
  const current = buttons(content).find(button => button.value?.action === 'model-select' && button.value.id === '0');
  assert.equal(current?.disabled, true, 'the current model is the initial option');
  const select = actions(content, 'model-select').find(value => value.id === '1');
  assert.ok(select?.token);
  assert.deepEqual(select, { action: 'model-select', token: select.token, id: '1' });

  const priorValidationCount = f.validations.length;
  const response = await f.click(messageId, select);
  assert.notEqual(response.toast.type, 'error');
  assert.equal(response.card, undefined);
  assert.deepEqual(f.patches, [], 'the model card PATCH starts after the callback returns');
  await f.bridge.idle();
  assert.deepEqual(f.selections, [secondModel]);
  assert.deepEqual(f.validations.slice(priorValidationCount), [secondModel]);
  assert.deepEqual(f.patches.map(patch => patch.messageId), [messageId]);
  assert.match(JSON.stringify(f.patches[0].content), /Second Model/);
  assert.equal(f.patches[0].content.schema, '2.0');
  assert.match(JSON.stringify(f.patches[0].content), /已切换/);
  assert.deepEqual(actions(f.patches[0].content, 'model-select'), []);
  assert.ok(cardElements(f.patches[0].content.body).every(element => element.tag !== 'select_static'));

  const another = actions(content, 'model-select').find(value => value.id === '2');
  assert.equal((await f.click(messageId, another)).toast.type, 'error');
  assert.equal((await f.click(messageId, { action: 'model-page', token: select.token, page: 1 })).toast.type, 'error');
  await f.click(messageId, select);
  await f.bridge.idle();
  assert.deepEqual(f.selections, [secondModel], 'a repeated click does not write the same model again');
});

test('the model picker selects a different provider directly from the original dropdown', async t => {
  const f = await setup(t);
  const { messageId, content } = await openModel(f);
  const dropdowns = cardElements(content.body).filter(element => element.tag === 'select_static');
  assert.equal(dropdowns.length, 1);
  const [dropdown] = dropdowns;
  assert.match(dropdown.options.find(option => option.value === '5')?.text.content ?? '', /Sixth Model/);
  assert.match(dropdown.options.find(option => option.value === '6')?.text.content ?? '', /Seventh Model/);
  assert.equal(dropdown.initial_option, '0');
  assert.deepEqual(f.selections, []);
  assert.deepEqual(f.patches, []);

  const select = actions(content, 'model-select').find(value => value.id === '6');
  assert.ok(select?.token);
  const priorValidationCount = f.validations.length;
  const priorLookupCount = f.providerLookups.length;
  const response = await f.click(messageId, select);
  assert.notEqual(response.toast.type, 'error');
  assert.deepEqual(f.patches, [], 'the model card PATCH starts after the callback returns');
  await f.bridge.idle();
  const selection = { provider: 'secondary', model: 'seventh' };
  assert.deepEqual(f.selections, [selection]);
  assert.deepEqual(f.validations.slice(priorValidationCount), [selection]);
  assert.ok(f.providerLookups.slice(priorLookupCount).includes('secondary'));
  assert.deepEqual(f.patches.map(patch => patch.messageId), [messageId]);
  assert.match(JSON.stringify(f.patches[0].content), /已切换.*Seventh Model/);

  const another = actions(content, 'model-select').find(value => value.id === '1');
  assert.equal((await f.click(messageId, another)).toast.type, 'error');
  await f.bridge.idle();
  assert.deepEqual(f.selections, [selection]);
  assert.deepEqual(f.patches.map(patch => patch.messageId), [messageId]);
});

test('the help model shortcut explains why the picker cannot open', async t => {
  const f = await setup(t);
  await f.receive('help-command', '/help');
  const [help] = f.cards('help-command');
  f.agent.status = 'running';
  const shortcut = actions(help.content, 'help-open').find(value => value.id === 'model');
  await f.click(help.messageId, shortcut);
  await f.bridge.idle();
  assert.match(f.texts(help.messageId).join('\n'), /正在运行/);
  assert.deepEqual(f.cards('help-command'), [help]);
});

test('model selection shares the host image admission lock and rechecks card settings', async t => {
  const f = await setup(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const guard = {
    async serializeImageAdmission(agent, select) {
      assert.equal(agent, f.agent);
      assert.equal(this, guard);
      entered.resolve();
      await release.promise;
      return select();
    },
  };
  f.host.sessionController.agents = guard;
  const { messageId, content } = await openModel(f);
  const select = actions(content, 'model-select').find(value => value.id === '1');
  await f.click(messageId, select);
  await entered.promise;
  assert.deepEqual(f.selections, []);
  f.config.enableFeishuCard = false;
  release.resolve();
  await f.bridge.idle();
  assert.deepEqual(f.selections, []);
  assert.match(f.texts(messageId).join('\n'), /菜单已过期|无权操作/);
});

test('the help model shortcut sends a separate picker and keeps the original help card usable', async t => {
  const f = await setup(t);
  await f.receive('help-command', '/help');
  const [help] = f.cards('help-command');
  assert.ok(help);
  const shortcut = actions(help.content, 'help-open').find(value => value.id === 'model');
  assert.ok(shortcut);
  assert.notEqual((await f.click(help.messageId, shortcut)).toast.type, 'error');
  await f.bridge.idle();
  const replies = f.cards('help-command');
  assert.equal(replies.length, 2);
  const [original, picker] = replies;
  assert.equal(original, help);
  assert.ok(actions(picker.content, 'model-select').length);
  assert.notEqual(picker.messageId, help.messageId);
  assert.deepEqual(f.patches, []);

  const questions = actions(help.content, 'help-tab').find(value => value.id === 'questions');
  assert.notEqual((await f.click(help.messageId, questions)).toast.type, 'error');
  await f.bridge.idle();
  assert.deepEqual(f.patches.map(patch => patch.messageId), [help.messageId]);
});

test('a picker with one provider includes all its models and omits page controls', async t => {
  const f = await setup(t, { models: { groups: [catalog.groups[0]] } });
  const { content } = await openModel(f);
  assert.equal(cardElements(content.body).filter(element => element.tag === 'select_static').length, 1);
  assert.equal(actions(content, 'model-select').length, 6);
  assert.deepEqual(actions(content, 'model-page'), []);
});

test('long provider and model names fit within the Feishu option text limit', async t => {
  const providerName = 'Provider '.repeat(12).trim();
  const modelName = 'Model '.repeat(20).trim();
  const f = await setup(t, { models: { groups: [
    { id: 'primary', name: providerName, models: [
      { id: 'first', name: modelName }, { id: 'second', name: `${modelName} 2` },
    ] },
  ] } });
  const { content } = await openModel(f);
  const choices = buttons(content).filter(button => button.value?.action === 'model-select');
  assert.equal(choices.length, 2);
  assert.ok(choices.every(button => button.text.content.length <= 100));
  assert.match(choices[0].text.content, /^1\. /);
  assert.match(choices[1].text.content, /^2\. /);
  assert.equal(choices[0].disabled, true);
  assert.match(choices[0].text.content, /当前/);
});

test('the picker rejects clicks from a different owner, chat, or card and rejects stale choices', async t => {
  const f = await setup(t);
  const { messageId, content } = await openModel(f);
  const select = actions(content, 'model-select').find(value => value.id === '1');
  assert.ok(select);
  for (const overrides of [{ openId: 'other' }, { chatId: 'other-chat' }, { messageId: 'other-card' }]) {
    assert.equal((await f.click(messageId, select, overrides)).toast.type, 'error');
  }
  const stale = await f.click(messageId, { ...select, token: 'expired-model-token' });
  assert.equal(stale.toast.type, 'error');
  assert.match(stale.toast.content, /失效|过期|重新|找不到|无效/);
  await f.bridge.idle();
  assert.deepEqual(f.selections, []);
  assert.deepEqual(f.patches, []);
});

test('the picker stays stale after the chat unbinds and then returns to the same session', async t => {
  const f = await setup(t);
  const { messageId, content } = await openModel(f);
  const select = actions(content, 'model-select').find(value => value.id === '1');
  assert.ok(select);
  await f.receive('unbind-command', '/unbind');
  await f.bridge.idle();
  const unbound = await f.click(messageId, select);
  assert.equal(unbound.toast.type, 'error');
  assert.match(unbound.toast.content, /失效|过期|重新|会话|绑定/);

  await f.receive('switch-command', '/switch 1');
  await f.bridge.idle();
  assert.match(f.texts('switch-command').join('\n'), /会话：Bound Session/);
  const rebound = await f.click(messageId, select);
  assert.equal(rebound.toast.type, 'error');
  assert.match(rebound.toast.content, /失效|过期|重新|会话|绑定/);
  assert.deepEqual(f.selections, []);
  assert.deepEqual(f.patches, []);

  const fresh = await openModel(f, 'fresh-picker');
  const freshSelect = actions(fresh.content, 'model-select').find(value => value.id === '1');
  assert.notEqual(freshSelect.token, select.token);
  await f.click(fresh.messageId, freshSelect);
  await f.bridge.idle();
  assert.deepEqual(f.selections, [secondModel]);
  assert.deepEqual(f.patches.map(patch => patch.messageId), [fresh.messageId]);
});

test('the picker rejects legacy pagination events and invalid model choices', async t => {
  const f = await setup(t);
  const { messageId, content } = await openModel(f);
  const [current, validChoice] = actions(content, 'model-select');
  const priorValidationCount = f.validations.length;
  for (const page of [0, 1, -1, 99, 0.5, undefined]) {
    assert.equal((await f.click(messageId, { action: 'model-page', token: current.token, page })).toast.type, 'error');
  }
  assert.equal((await f.click(messageId, { ...current, id: '99' })).toast.type, 'error');
  assert.equal((await f.click(messageId, validChoice, { value: validChoice, option: undefined })).toast.type, 'error');
  assert.equal((await f.click(messageId, current)).toast.type, 'error');
  await f.bridge.idle();
  assert.equal(f.validations.length, priorValidationCount);
  assert.deepEqual(f.selections, []);
  assert.deepEqual(f.patches, []);
});

for (const [label, initial, expected] of [
  ['outside the catalog', { provider: 'legacy-provider', model: 'legacy-model' }, /legacy-provider.*legacy-model/],
  ['unknown', null, /当前模型.*未知/],
]) {
  test(`the picker describes the current model when it is ${label}`, async t => {
    const f = await setup(t, { initial });
    const { content } = await openModel(f);
    assert.match(JSON.stringify(content), expected);
    const candidates = buttons(content).filter(button => button.value?.action === 'model-select');
    assert.equal(candidates.length, 7);
    assert.ok(candidates.every(button => !button.disabled));
  });
}

test('the picker rejects a model removed by its provider after rendering', async t => {
  const f = await setup(t);
  const { messageId, content } = await openModel(f);
  const select = actions(content, 'model-select').find(value => value.id === '1');
  assert.ok(select);
  const priorLookups = f.providerLookups.length;
  f.hooks.listModels = () => [{ id: 'first', name: 'First Model' }];
  const response = await f.click(messageId, select);
  await f.bridge.idle();
  assert.ok(f.providerLookups.slice(priorLookups).includes('primary'));
  assert.match([response.toast.content, ...f.texts(messageId)].join('\n'), /失效|可用|失败|重新|变化/);
  assert.deepEqual(f.selections, []);
  assert.deepEqual(f.patches, []);
});

test('a rejected legacy pagination event leaves the original dropdown selectable', async t => {
  const f = await setup(t);
  const { messageId, content } = await openModel(f);
  const select = actions(content, 'model-select').find(value => value.id === '1');
  assert.ok(select?.token);
  f.hooks.patch = () => ({ code: 10001, msg: 'temporary Feishu failure' });
  const priorReplyCount = f.replies.length;
  const priorValidationCount = f.validations.length;
  const response = await f.click(messageId, { action: 'model-page', token: select.token, page: 1 });
  assert.equal(response.toast.type, 'error');
  assert.equal(response.card, undefined);
  await f.bridge.idle();
  assert.equal(f.replies.length, priorReplyCount);
  assert.equal(f.validations.length, priorValidationCount);
  assert.deepEqual(f.patches, []);
  assert.deepEqual(f.selections, []);

  delete f.hooks.patch;
  assert.notEqual((await f.click(messageId, select)).toast.type, 'error');
  await f.bridge.idle();
  assert.deepEqual(f.selections, [secondModel]);
  assert.deepEqual(f.patches.map(patch => patch.messageId), [messageId]);
});

test('a repeated model click retries a failed card PATCH without selecting again', async t => {
  const f = await setup(t);
  const { messageId, content } = await openModel(f);
  const select = actions(content, 'model-select').find(value => value.id === '1');
  assert.ok(select);
  f.hooks.patch = () => ({ code: 10001, msg: 'temporary Feishu failure' });
  await f.click(messageId, select);
  await f.bridge.idle();
  assert.deepEqual(f.selections, [secondModel]);
  assert.deepEqual(f.patches.map(patch => patch.messageId), [messageId]);
  delete f.hooks.patch;
  await f.click(messageId, select);
  await f.bridge.idle();
  assert.deepEqual(f.selections, [secondModel]);
  assert.deepEqual(f.patches.map(patch => patch.messageId), [messageId, messageId]);
  assert.match(JSON.stringify(f.patches.at(-1).content), /已切换.*Second Model/);
});

test('a stale PATCH retry is rejected after the current model changes through another entry', async t => {
  const f = await setup(t);
  const { messageId, content } = await openModel(f);
  const select = actions(content, 'model-select').find(value => value.id === '1');
  f.hooks.patch = () => ({ code: 10001, msg: 'temporary Feishu failure' });
  await f.click(messageId, select);
  await f.bridge.idle();
  assert.deepEqual(f.selections, [secondModel]);

  const priorFeedbackCount = f.texts(messageId).length;
  const externalSelection = { provider: 'primary', model: 'third' };
  f.agent.model.select(externalSelection);
  delete f.hooks.patch;
  const response = await f.click(messageId, select);
  await f.bridge.idle();
  assert.match([response.toast.content, ...f.texts(messageId).slice(priorFeedbackCount)].join('\n'), /变化|变更|失效|重新发送/);
  assert.deepEqual(f.selections, [secondModel, externalSelection]);
  assert.deepEqual(f.patches.map(patch => patch.messageId), [messageId]);
});

test('disabling cards after the picker opens blocks selection and rejects legacy pagination', async t => {
  const f = await setup(t);
  const { messageId, content } = await openModel(f);
  const select = actions(content, 'model-select').find(value => value.id === '1');
  f.config.enableFeishuCard = false;
  const response = await f.click(messageId, select);
  await f.bridge.idle();
  assert.match([response.toast.content, ...f.texts(messageId)].join('\n'), /卡片/);
  const legacy = await f.click(messageId, { action: 'model-page', token: select.token, page: 1 });
  assert.equal(legacy.toast.type, 'error');
  await f.bridge.idle();
  assert.deepEqual(f.selections, []);
  assert.deepEqual(f.patches, []);
});

test('a session becoming busy before selection keeps the running model', async t => {
  const f = await setup(t);
  const { messageId, content } = await openModel(f);
  const select = actions(content, 'model-select').find(value => value.id === '1');
  assert.ok(select);
  f.agent.status = 'running';
  const response = await f.click(messageId, select);
  await f.bridge.idle();
  assert.match([response.toast.content, ...f.texts(messageId)].join('\n'), /忙|运行|空闲/);
  assert.deepEqual(f.selections, []);
});

for (const [label, options, status, feedback] of [
  ['the chat has no bound session', { bound: false }, 'idle', /绑定|选择.*会话/],
  ['the session is busy', {}, 'running', /忙|运行|空闲/],
  ['the model catalog is empty', { models: { groups: [] } }, 'idle', /没有.*模型|暂无.*模型|无可用模型/],
  ['interactive cards are disabled', { cards: false }, 'idle', /卡片/],
]) {
  test(`/models explains why it cannot open the picker when ${label}`, async t => {
    const f = await setup(t, options);
    f.agent.status = status;
    await f.receive('model-unavailable');
    await f.bridge.idle();
    assert.match(f.texts('model-unavailable').join('\n'), feedback);
    assert.deepEqual(f.cards('model-unavailable'), []);
    assert.deepEqual(f.selections, []);
  });
}

for (const [label, fail, feedback] of [
  ['the host cannot read the model catalog', f => {
    f.hooks.catalog = () => { throw new Error('private diagnostic from host'); };
  }, /无法|失败|重试/],
  ['the host lacks the catalog API', f => { delete f.host.sessionController.modelCatalog; }, /不支持.*模型/],
  ['the session cannot select models', f => { delete f.agent.model; }, /不支持.*模型/],
  ['the session is a subagent', f => { f.agent.session.header = { origin: 'subagent' }; }, /不支持.*模型/],
  ['Feishu cannot send the card', f => {
    f.hooks.reply = request => {
      if (request.data.msg_type === 'interactive') throw new Error('private diagnostic from Feishu');
    };
  }, /失败|重试/],
]) {
  test(`/models explains the failure when ${label}`, async t => {
    const f = await setup(t);
    fail(f);
    await f.receive('model-error');
    await f.bridge.idle();
    const text = f.texts('model-error').join('\n');
    assert.match(text, feedback);
    assert.doesNotMatch(text, /private diagnostic/);
    assert.deepEqual(f.cards('model-error'), []);
    assert.deepEqual(f.selections, []);
  });
}

test('stopping the bridge during catalog lookup prevents a late model card reply', async t => {
  const f = await setup(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.hooks.catalog = async () => {
    entered.resolve();
    await release.promise;
    return catalog;
  };
  const receiving = f.receive('catalog-during-stop');
  await entered.promise;
  const stopping = f.bridge.stop();
  release.resolve();
  await Promise.all([receiving, stopping]);
  assert.deepEqual(f.replies, []);
});

for (const [options, title] of [
  [{ savedTitle: 'Saved Session Title' }, 'Saved Session Title'],
  [{ listedSessions: false }, sessionId],
]) {
  test(`the model card can identify the session as ${title}`, async t => {
    const f = await setup(t, options);
    const { content } = await openModel(f);
    assert.match(JSON.stringify(content), new RegExp(`会话.*${title}`));
  });
}

for (const [label, feedback, prepare] of [
  ['the owner loses access during model validation', /过期|无权/, f => {
    f.hooks.validate = () => { f.config.allowOpenIds = 'other'; };
  }],
  ['the host replaces the Agent during model validation', /会话状态已变化/, f => {
    f.hooks.validate = () => {
      const replacement = { ...f.agent };
      f.hooks.resolveAgent = () => replacement;
    };
  }],
  ['the session starts running during model validation', /运行|忙/, f => {
    f.hooks.validate = () => { f.agent.status = 'running'; };
  }],
  ['the session no longer supports selection', /不支持/, f => { delete f.agent.model; }],
  ['the session changes to a subagent', /不支持/, f => { f.agent.session.header = { origin: 'subagent' }; }],
  ['the host cannot validate a provider call', /不支持/, f => { delete f.services.llm.resolveCallConfig; }],
  ['the host cannot list provider models', /不支持/, f => { delete f.services.llm.listModels; }],
]) {
  test(`selection keeps the model unchanged when ${label}`, async t => {
    const f = await setup(t);
    const { messageId, content } = await openModel(f);
    const select = actions(content, 'model-select').find(value => value.id === '1');
    prepare(f);
    const response = await f.click(messageId, select);
    await f.bridge.idle();
    assert.match([response.toast.content, ...f.texts(messageId)].join('\n'), feedback);
    assert.deepEqual(f.selections, []);
    assert.deepEqual(f.patches, []);
  });
}

test('host validation failure leaves the model unchanged and gives a safe explanation', async t => {
  const f = await setup(t);
  const { messageId, content } = await openModel(f);
  const select = actions(content, 'model-select').find(value => value.id === '1');
  assert.ok(select);
  f.hooks.validate = () => { throw new Error('private diagnostic from host'); };
  const response = await f.click(messageId, select);
  await f.bridge.idle();
  const feedback = [response.toast.content, ...f.texts(messageId)].join('\n');
  assert.match(feedback, /失败|无效|不可用|不能|无法|重试/);
  assert.doesNotMatch(feedback, /private diagnostic/);
  assert.deepEqual(f.selections, []);
  assert.deepEqual(f.patches, []);
});

test('[MODEL-02] a truncated option still selects the complete provider and model IDs', async t => {
  const longModel = 'model-with-long-id-'.repeat(8);
  const f = await setup(t, { models: { groups: [{ ...catalog.groups[0], models: [
    catalog.groups[0].models[0], { id: longModel, name: longModel },
  ] }] } });
  const { messageId, content } = await openModel(f);
  const choice = buttons(content).find(button => button.value?.id === '1');
  assert.match(choice.text.content, /…$/u);
  assert.ok(choice.text.content.length <= 100);
  assert.equal((await f.click(messageId, choice.value)).toast.type, 'info');
  await f.bridge.idle();
  const expected = { provider: 'primary', model: longModel };
  assert.deepEqual(f.validations, [expected]);
  assert.deepEqual(f.selections, [expected]);
  assert.equal(f.patches[0].messageId, messageId);
});

test('[MODEL-03] both entries prefer the modern catalog and only use legacy when it is absent', async t => {
  const f = await setup(t);
  const reads = [];
  let broken = false;
  f.services.modelController = { async catalog() {
    reads.push('modern');
    if (broken) throw new Error('catalog internals');
    return catalog;
  } };
  f.hooks.catalog = () => { reads.push('legacy'); return catalog; };
  await openModel(f, 'modern-picker');
  assert.match(await textModel(f, 'modern-name', '/model Second Model'), /已切换到/);
  broken = true;
  assert.equal(await textModel(f, 'broken-modern-picker', '/models'), '无法打开模型选择卡，请重试。');
  assert.equal(await textModel(f, 'broken-modern-name', '/model First Model'), '无法读取可用模型，请重试。');
  assert.deepEqual(reads, Array(4).fill('modern'));
  assert.deepEqual(f.selections, [secondModel]);

  delete f.services.modelController;
  await openModel(f, 'legacy-picker');
  assert.match(await textModel(f, 'legacy-name', '/model First Model'), /已切换到/);
  assert.deepEqual(reads.slice(4), ['legacy', 'legacy']);
  assert.deepEqual(f.selections, [secondModel, currentModel]);
});

test('[MODEL-04] selection acknowledges before host validation and updates only the bound Agent', { timeout: 5_000 }, async t => {
  const f = await setup(t);
  const otherInitial = { provider: 'secondary', model: 'seventh' };
  let otherCurrent = otherInitial;
  const otherSelect = t.mock.fn(selection => { otherCurrent = selection; });
  const otherAgent = { model: { current: () => otherCurrent, select: otherSelect } };
  const getAgent = f.services.agents.get;
  f.services.agents.get = id => id === 'unrelated-session' ? otherAgent : getAgent(id);
  const { messageId, content } = await openModel(f);
  const [, select, alternate] = actions(content, 'model-select');
  const validating = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.hooks.validate = () => { validating.resolve(); return release.promise; };
  try {
    assert.equal((await f.click(messageId, select)).toast.type, 'info');
    assert.deepEqual(f.providerLookups, []);
    assert.deepEqual(f.validations, []);
    assert.deepEqual(f.selections, []);
    assert.deepEqual(f.patches, []);
    await validating.promise;
    assert.deepEqual(f.validations, [secondModel]);
    assert.deepEqual(f.selections, []);
    assert.deepEqual(f.patches, []);
    const duplicate = f.click(messageId, select);
    const different = f.click(messageId, alternate);
    release.resolve();
    assert.equal((await duplicate).toast.type, 'info');
    assert.match((await different).toast.content, /模型已选择/);
    await f.bridge.idle();
  } finally {
    release.resolve();
  }
  assert.deepEqual(f.validations, [secondModel]);
  assert.deepEqual(f.selections, [secondModel]);
  assert.deepEqual(f.agent.model.current(), secondModel);
  assert.deepEqual(otherAgent.model.current(), otherInitial);
  assert.equal(otherSelect.mock.callCount(), 0);
  assert.ok(f.patches.length > 0);
  for (const patch of f.patches) {
    assert.equal(patch.messageId, messageId);
    assert.equal(patch.content.header.title.content, '已切换模型');
    assert.equal(cardElements(patch.content.body).some(element => element.tag === 'select_static'), false);
  }
});

test('[MODEL-05] text normalizes complete labels and prefers a qualified ID over a colliding name', async t => {
  const f = await setup(t, { cards: false, models: { groups: [catalog.groups[0], {
    ...catalog.groups[1], models: [{ id: 'seventh', name: 'primary/second' }],
  }] } });
  for (const [id, query, expected] of [
    ['normalized-name', 'sEcOnD   MoDeL', secondModel],
    ['normalized-title', 'PRIMARY   PROVIDER  /  FIRST MODEL', currentModel],
    ['qualified', 'PRIMARY/SECOND', secondModel],
    ['bare-model-id', 'FIRST', currentModel],
  ]) {
    assert.match(await textModel(f, id, `/model ${query}`), /^已切换到/);
    assert.deepEqual(f.agent.model.current(), expected);
  }
  assert.match(await textModel(f, 'partial-title', '/model Primary Provider / Second'), /没有找到这个模型/);
  assert.deepEqual(f.selections, [secondModel, currentModel, secondModel, currentModel]);
});

test('[MODEL-08] the actual picker token can be used just before expiry but is rejected at ten minutes', async t => {
  const start = 1_000_000;
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const f = await setup(t);
  const { messageId, content } = await openModel(f);
  const [, select] = actions(content, 'model-select');
  t.mock.timers.setTime(start + 599_999);
  assert.equal((await f.click(messageId, select)).toast.type, 'info');
  await f.bridge.idle();
  assert.deepEqual(f.selections, [secondModel]);
  assert.equal(f.patches.length, 1);

  t.mock.timers.setTime(start + 600_000);
  assert.match((await f.click(messageId, select)).toast.content, /菜单已过期/);
  assert.deepEqual(f.selections, [secondModel]);
  assert.equal(f.patches.length, 1);
});

test('[MODEL-11] a turn starting during pending validation leaves the card available for an idle retry', { timeout: 5_000 }, async t => {
  const f = await setup(t);
  const picker = await openModel(f);
  const [, select] = actions(picker.content, 'model-select');
  const validating = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.hooks.validate = () => { validating.resolve(); return release.promise; };
  try {
    assert.equal((await f.click(picker.messageId, select)).toast.type, 'info');
    await validating.promise;
    f.agent.status = 'running';
    release.resolve();
    await f.bridge.idle();
  } finally {
    release.resolve();
  }
  assert.deepEqual(f.texts(picker.messageId), ['会话正在运行，请等本轮结束后再切换模型。']);
  assert.deepEqual(f.selections, []);
  assert.deepEqual(f.patches, []);
  f.agent.status = 'idle';
  assert.equal((await f.click(picker.messageId, select)).toast.type, 'info');
  await f.bridge.idle();
  assert.deepEqual(f.selections, [secondModel]);
  assert.deepEqual(f.patches.map(patch => patch.messageId), [picker.messageId]);
});

test('[MODEL-12] text and picker selections on the same Agent share the Host admission order across chats', { timeout: 5_000 }, async t => {
  const f = await setup(t);
  const requests = [];
  const cardQueued = Promise.withResolvers();
  const bothQueued = Promise.withResolvers();
  const release = Promise.withResolvers();
  // Stand in for image admission already holding the Host lock for this Agent.
  let queue = release.promise;
  f.host.sessionController.agents = {
    serializeImageAdmission(agent, select) {
      requests.push(agent);
      cardQueued.resolve();
      if (requests.length === 2) bothQueued.resolve();
      queue = queue.then(select);
      return queue;
    },
  };
  const picker = await openModel(f);
  const [, select] = actions(picker.content, 'model-select');
  try {
    assert.equal((await f.click(picker.messageId, select)).toast.type, 'info');
    // The card ACK precedes entry to the Host lock. Wait for that entry before queuing text.
    await cardQueued.promise;
    assert.deepEqual(requests, [f.agent]);
    const text = f.receive('other-chat-selection', '/model Third Model', 'other-chat');
    await bothQueued.promise;
    assert.deepEqual(requests, [f.agent, f.agent]);
    assert.deepEqual(f.validations, []);
    assert.deepEqual(f.selections, []);
    release.resolve();
    await text;
    await f.bridge.idle();
  } finally {
    release.resolve();
  }
  const thirdModel = { provider: 'primary', model: 'third' };
  assert.deepEqual(f.validations, [secondModel, thirdModel]);
  assert.deepEqual(f.selections, [secondModel, thirdModel]);
  assert.match(f.texts('other-chat-selection')[0], /已切换到.*Third Model/);
});

for (const entry of ['text', 'card']) {
  test(`[MODEL-15] a pending question switch waits behind ${entry} model validation in the same chat`, { timeout: 5_000 }, async t => {
    const f = await setup(t, { openId: 'ou_owner' });
    const questionSessionId = 'question-session';
    const questionModel = { provider: 'secondary', model: 'seventh' };
    const questionSelect = t.mock.fn();
    const questionAgent = {
      status: 'idle', session: { id: questionSessionId, cwd: '/workspace', header: { title: 'Question Session' } },
      model: { current: () => questionModel, select: questionSelect },
    };
    const operations = [];
    const selectModel = f.agent.model.select;
    t.mock.method(f.agent.model, 'select', selection => {
      operations.push('write original model');
      selectModel(selection);
    });
    const getAgent = f.services.agents.get;
    f.services.agents.get = id => {
      if (id !== questionSessionId) return getAgent(id);
      operations.push('resolve question session for binding');
      return questionAgent;
    };
    f.host.sessionController.list = async () => ({ items: [
      { sessionId, title: 'Bound Session', cwd: '/workspace' },
      { sessionId: questionSessionId, title: 'Question Session', cwd: '/workspace' },
    ] });
    const desktop = Promise.withResolvers();
    await f.receive('list-to-watch', '/list');
    await f.receive('watch-question-session', '/watch 2');
    const waiting = f.bridge.onQuestion({ agent: questionAgent, wait: { callId: 'question-call' }, questions: [
      { id: 'q', question: 'Continue?', options: [{ label: 'Yes' }] },
    ] }, () => desktop.promise);
    const validating = Promise.withResolvers();
    const release = Promise.withResolvers();
    try {
      await f.bridge.idle();
      const [pendingCard] = f.privateCards;
      assert.ok(pendingCard);
      const [switchQuestion] = actions(pendingCard.content, 'question-switch');
      assert.ok(switchQuestion);
      const picker = entry === 'card' ? await openModel(f) : undefined;
      operations.length = 0;
      f.hooks.validate = () => { validating.resolve(); return release.promise; };
      const selection = picker
        ? f.click(picker.messageId, actions(picker.content, 'model-select')[1])
        : f.receive('select-by-text', '/model Second Model');
      await validating.promise;
      let switched = false;
      const switching = f.click(pendingCard.messageId, switchQuestion).then(result => { switched = true; return result; });
      await new Promise(setImmediate);
      assert.equal(switched, false);
      assert.deepEqual(operations, [], 'the new binding has not begun');
      assert.equal((await f.readState()).chats.chat.sessionId, sessionId);
      assert.deepEqual(f.selections, []);

      release.resolve();
      await selection;
      assert.equal((await switching).toast.type, 'success');
      assert.deepEqual(operations, ['write original model', 'resolve question session for binding']);
      assert.equal((await f.readState()).chats.chat.sessionId, questionSessionId);
      assert.deepEqual(f.agent.model.current(), secondModel);
      assert.deepEqual(questionAgent.model.current(), questionModel);
      assert.equal(questionSelect.mock.callCount(), 0);
    } finally {
      release.resolve();
      desktop.resolve({ answers: [{ id: 'q', selected: ['Yes'] }] });
      await waiting;
    }
  });
}

test('[MODEL-01] help and command open the same choices under their respective messages', async t => {
  const f = await setup(t);
  const direct = await openModel(f, 'model-direct');
  await f.receive('help-entry', '/help');
  const [help] = f.cards('help-entry');
  const open = actions(help.content, 'help-open').find(value => value.id === 'model');
  assert.ok(open);
  assert.notEqual((await f.click(help.messageId, open)).toast.type, 'error');
  await f.bridge.idle();
  const [original, fromHelp] = f.cards('help-entry');
  assert.equal(original, help);
  assert.notEqual(direct.messageId, fromHelp.messageId);
  const picker = card => cardElements(card.body).find(element => element.tag === 'select_static');
  const expected = picker(direct.content);
  const actual = picker(fromHelp.content);
  assert.deepEqual(actual.options, expected.options);
  assert.equal(actual.initial_option, expected.initial_option);
  assert.deepEqual(f.cards(help.messageId), []);
  const tab = actions(help.content, 'help-tab').find(value => value.id === 'maintenance');
  assert.equal((await f.click(help.messageId, tab)).toast.type, 'info');
  await f.bridge.idle();
  assert.deepEqual(f.patches.map(patch => patch.messageId), [help.messageId]);
});

for (const entry of ['text', 'card']) {
  test(`[MODEL-15] ${entry} selection is rejected when a pending state restore replaces its binding`, { timeout: 5_000 }, async t => {
    const f = await setup(t, { start: false });
    const read = files.readFile;
    const reading = Promise.withResolvers();
    const restoreState = Promise.withResolvers();
    const validating = Promise.withResolvers();
    const releaseValidation = Promise.withResolvers();
    const replacement = JSON.stringify({ chats: {
      chat: { workspaceId: 'workspace', sessionId: entry === 'text' ? 'new-binding' : sessionId },
    } });
    let stateReads = 0;
    const mockRead = t.mock.method(files, 'readFile', (path, ...args) => {
      if (path === f.statePath && ++stateReads === 1) {
        reading.resolve();
        return restoreState.promise;
      }
      return read(path, ...args);
    });
    syncBuiltinESMExports();
    const slowStart = f.bridge.start();
    try {
      await reading.promise;
      await f.bridge.start();
      const picker = entry === 'card' ? await openModel(f) : undefined;
      f.hooks.validate = () => { validating.resolve(); return releaseValidation.promise; };
      const request = picker
        ? f.click(picker.messageId, actions(picker.content, 'model-select')[1])
        : f.receive('stale-selection', '/model Second Model');
      await validating.promise;
      restoreState.resolve(replacement);
      await slowStart;
      releaseValidation.resolve();
      await request;
      await f.bridge.idle();

      const messageId = picker?.messageId ?? 'stale-selection';
      const command = picker ? '/models' : '/model';
      assert.deepEqual(f.texts(messageId), [`当前绑定的会话已变更，请重新发送 ${command}。`]);
      assert.deepEqual(f.validations, [secondModel]);
      assert.deepEqual(f.selections, []);
      assert.deepEqual(f.agent.model.current(), currentModel);
      assert.deepEqual(f.patches, []);
    } finally {
      restoreState.resolve(replacement);
      releaseValidation.resolve();
      mockRead.mock.restore();
      syncBuiltinESMExports();
      await slowStart;
    }
  });
}
