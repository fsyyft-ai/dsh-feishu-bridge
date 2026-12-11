/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { Config, SECRET_REF, activateHost, apply, inject, name } from '../dist/index.js';
import { welcomeMarkdown } from '../dist/welcome-message.js';

function harness({ resolve = async () => undefined, projections, ...bridgeOverrides } = {}) {
  const events = new Map();
  const calls = [];
  const effects = [];
  let statusRoute;
  let bridgeOptions;
  const context = {
    get(service) { return service === 'sessionProjections' ? projections : undefined; },
    credentials: { resolve },
    tools: {
      register(tool) {
        calls.push(['register', tool.name]);
        return () => calls.push(['unregister', tool.name]);
      },
    },
    connection: {
      fetch: {
        register(route) {
          statusRoute = route;
          return () => calls.push(['unregister', route.path]);
        },
      },
    },
    effect(setup, label) { effects.push([label, setup()]); },
    on(event, handler, options) {
      assert.deepEqual(options, event === 'user-questions/request' || event === 'approval/request'
        ? { global: true, prepend: true } : { global: true });
      events.set(event, handler);
      return () => calls.push(['dispose', event]);
    },
  };
  const bridge = {
    nativeSend() {},
    nativeSendStatus() {},
    async start() { calls.push(['start', bridgeOptions.readConfig()]); },
    async stop() { calls.push(['stop']); },
    async reconfigure() { calls.push(['reconfigure', bridgeOptions.readConfig()]); },
    onClaimed(...args) { calls.push(['claimed', ...args]); },
    onStream(payload) { calls.push(['stream', payload]); },
    onEvent(...args) { calls.push(['event', ...args]); },
    onApproval(request, next) { calls.push(['approval', request]); return next(); },
    onQuestion(request, next) { calls.push(['question', request]); return next(); },
    onQuestionProjection(session) { calls.push(['projection', session]); },
    diagnostics() { return { version: bridgeOptions.version, online: true }; },
    ...bridgeOverrides,
  };
  return {
    context, events, calls, effects,
    get route() { return statusRoute; },
    makeBridge(ctx, config, options) {
      assert.equal(ctx, context);
      bridgeOptions = options;
      return bridge;
    },
  };
}

test('host publishes its schema and loads the Cordis plugin', async t => {
  assert.equal(name, 'dsh-feishu-bridge');
  assert.ok(inject.includes('credentials'));
  assert.ok(inject.includes('sessionController'));
  assert.equal(typeof Config, 'function');
  const log = t.mock.method(console, 'error', () => {});
  const runtime = harness({ resolve: async () => { throw Error('credential backend unavailable'); } });
  const stop = apply(runtime.context, {});
  await setImmediate();
  assert.match(log.mock.calls[0].arguments[0], /启动失败/);
  await stop();
});

test('host exposes diagnostics, forwards events, reloads changed settings and cleans up', async () => {
  let credential = { value: 'current' };
  const runtime = harness({ resolve: async ref => {
    assert.equal(ref, SECRET_REF);
    return credential;
  } });
  const appId = { get: () => 'app' };
  const stop = activateHost(runtime.context, { appId, appSecret: 'legacy' }, runtime.makeBridge);
  await setImmediate();
  const config = key => runtime.calls.filter(([event]) => event === key).at(-1)?.[1];
  assert.deepEqual(config('start'), { appId, appSecret: 'current' });
  assert.equal(runtime.route.path, '/api/feishu-bridge/status');
  assert.deepEqual(runtime.route.methods, ['GET']);
  assert.deepEqual(runtime.effects.map(([label]) => label), ['feishu-bridge.native-send-tool', 'feishu-bridge.diagnostics']);
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(await (await runtime.route.fetch()).json(), { ok: true, value: { version, online: true } });

  runtime.events.get('agent/inbox/claimed')({ agent: 'agent', message: 'message', turn: 2 });
  runtime.events.get('agent/assistant-stream')('payload');
  runtime.events.get('session/event')('session', 'event');
  assert.deepEqual(runtime.calls.slice(-3), [['claimed', 'agent', 'message', 2], ['stream', 'payload'], ['event', 'session', 'event']]);
  runtime.events.get('settings/document-updated')('unrelated');
  runtime.events.get('credentials/reference-updated')('unrelated');
  await setImmediate();
  assert.equal(config('reconfigure'), undefined);

  runtime.events.get('settings/document-updated')(name);
  await setImmediate();
  assert.equal(config('reconfigure').appSecret, 'current');
  credential = {};
  runtime.events.get('credentials/reference-updated')(SECRET_REF);
  await setImmediate();
  assert.equal(config('reconfigure').appSecret, 'legacy');

  await stop();
  const after = runtime.calls.length;
  runtime.events.get('settings/document-updated')(name);
  runtime.events.get('credentials/reference-updated')(SECRET_REF);
  await setImmediate();
  assert.equal(runtime.calls.length, after);
  assert.deepEqual(runtime.calls.filter(([event]) => event === 'dispose').map(([, event]) => event).sort(), [...runtime.events.keys()].sort());
  assert.ok(runtime.calls.some(([event]) => event === 'stop'));
  for (const [, dispose] of runtime.effects) dispose();
});

test('[FOLLOW-15] the running host observes revocation and restoration as separate settings updates', async () => {
  const runtime = harness();
  const config = { allowOpenIds: 'ou_owner' };
  const stop = activateHost(runtime.context, config, runtime.makeBridge);
  try {
    await setImmediate();
    const update = runtime.events.get('settings/document-updated');
    config.allowOpenIds = '';
    update(name);
    config.allowOpenIds = 'ou_owner';
    update(name);
    await setImmediate();
    assert.deepEqual(runtime.calls.filter(([event]) => event === 'reconfigure').map(([, snapshot]) => snapshot.allowOpenIds),
      ['', 'ou_owner']);
  } finally {
    await stop();
  }
});

test('host routes live approvals into the bridge ahead of downstream answerers', async () => {
  const runtime = harness();
  const stop = activateHost(runtime.context, {}, runtime.makeBridge);
  const request = { agent: { id: 's' }, toolName: 'edit' };
  assert.equal(await runtime.events.get('approval/request')(request, async () => 'rejected'), 'rejected');
  assert.ok(runtime.calls.some(([kind, received]) => kind === 'approval' && received === request));
  await stop();
  assert.ok(runtime.calls.some(([kind, event]) => kind === 'dispose' && event === 'approval/request'));
});

test('host delegates question waterfall and follows question projections until shutdown', async () => {
  let projection;
  let disposed = false;
  const runtime = harness({ projections: { onChanged(listener) {
    projection = listener;
    return () => { disposed = true; };
  } } });
  const stop = activateHost(runtime.context, {}, runtime.makeBridge);
  const session = { id: 'a' };
  const request = { agent: { session }, questions: [] };
  const answer = { answers: [] };
  assert.equal(await runtime.events.get('user-questions/request')(request, async () => answer), answer);
  runtime.events.get('agent/created')({ agent: { session }, source: 'resume' });
  projection(session, 'ignored');
  projection(session, 'userQuestions');
  assert.deepEqual(runtime.calls.filter(([event]) => event === 'projection' || event === 'question'),
    [['question', request], ['projection', session], ['projection', session]]);
  assert.equal(Config({}).startupNotification.get(), true);
  assert.equal(Config({}).groupQuestionNotifications.get(), false);
  await stop();
  assert.equal(disposed, true);
});

test('shutdown while credentials are loading cancels deferred startup and reloads', async () => {
  const credential = Promise.withResolvers();
  const runtime = harness({ resolve: () => credential.promise });
  const stop = activateHost(runtime.context, {}, runtime.makeBridge);
  runtime.events.get('settings/document-updated')(name);
  runtime.events.get('credentials/reference-updated')(SECRET_REF);
  const stopped = stop();
  credential.resolve(undefined);
  await stopped;
  await setImmediate();
  assert.ok(runtime.calls.every(([event]) => !['start', 'reconfigure'].includes(event)));
});

test('host handles listener failures and asynchronous reload failures', async t => {
  const log = t.mock.method(console, 'error', () => {});
  let reload = false;
  const runtime = harness({
    resolve: async () => {
      if (reload) throw Error('read failed');
      return null;
    },
    onStream() { throw Error('stream failed'); },
    onEvent() { throw 'event failed'; },
    async reconfigure() { throw Error('reconfigure failed'); },
  });
  const stop = activateHost(runtime.context, {}, runtime.makeBridge);
  await setImmediate();
  assert.deepEqual(runtime.calls.find(([event]) => event === 'start'), ['start', { appSecret: '' }]);
  runtime.events.get('agent/assistant-stream')({});
  runtime.events.get('session/event')({}, {});
  runtime.events.get('settings/document-updated')(name);
  await setImmediate();
  reload = true;
  runtime.events.get('credentials/reference-updated')(SECRET_REF);
  await setImmediate();
  assert.deepEqual(log.mock.calls.map(call => call.arguments[0]), [
    '[feishu-bridge] 流式监听失败: stream failed',
    '[feishu-bridge] 会话监听失败: event failed',
    '[feishu-bridge] 凭据更新失败，请重试保存',
  ]);
  await stop();
});

test('host warns about unexpected claim and settings callback failures without writing their payloads', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const runtime = harness({
    onClaimed() { throw new Error('private-claim-detail'); },
    async reconfigure() { throw new Error('private-reconfigure-detail'); },
  });
  const stop = activateHost(runtime.context, {}, runtime.makeBridge);
  await setImmediate();
  runtime.events.get('agent/inbox/claimed')({});
  runtime.events.get('settings/document-updated')(name);
  await setImmediate();
  await stop();
  assert.deepEqual(warn.mock.calls.map(({ arguments: [message] }) => message), [
    '[feishu-bridge] AGENT_CLAIM_LISTENER_FAILED',
    '[feishu-bridge] SETTINGS_RECONFIGURE_FAILED',
  ]);
});

test('host persists the default startup footer once and preserves raw profile settings', async () => {
  const runtime = harness();
  const entry = { options: { config: { appId: 'existing', injectSender: true } } };
  let edits = 0;
  runtime.context.fiber = { entry };
  const editor = {
    async edit(target, change) {
      assert.equal(target, entry);
      edits++;
      target.options.config = change(target.options.config);
    },
  };
  runtime.context.get = service => service === 'configEditor' ? editor : undefined;

  const stop = activateHost(runtime.context, Config(entry.options.config), runtime.makeBridge);
  assert.equal(edits, 0);
  await setImmediate();
  assert.equal(edits, 1);
  assert.deepEqual(entry.options.config, { appId: 'existing', injectSender: true, startupFooterMarkdown: welcomeMarkdown });
  await stop();

  for (const configured of [welcomeMarkdown, '[Custom](https://example.com)', '', '  ']) {
    entry.options.config.startupFooterMarkdown = configured;
    const config = Config(entry.options.config);
    assert.equal(config.startupFooterMarkdown.get(), configured);
    const stop = activateHost(runtime.context, config, runtime.makeBridge);
    await setImmediate();
    assert.equal(edits, 1);
    assert.equal(entry.options.config.startupFooterMarkdown, configured);
    await stop();
  }
});

test('a concurrent footer edit wins and shutdown cancels deferred initialization', async () => {
  const runtime = harness();
  const entry = { options: {} };
  const newer = { startupFooterMarkdown: 'Saved while the plugin was loading' };
  let pendingEdit;
  runtime.context.fiber = { entry };
  runtime.context.get = service => service === 'configEditor' ? {
    async edit(target, change) {
      assert.equal(target, entry);
      pendingEdit = change;
    },
  } : undefined;
  const stop = activateHost(runtime.context, {}, runtime.makeBridge);
  await setImmediate();
  assert.throws(() => pendingEdit(newer), value => typeof value === 'symbol');
  assert.throws(() => pendingEdit({ __jsExpr: '({ appId: "dynamic" })' }), value => typeof value === 'symbol');
  await stop();
  assert.throws(() => pendingEdit({ appId: 'kept' }), value => typeof value === 'symbol');

  pendingEdit = undefined;
  await activateHost(runtime.context, {}, runtime.makeBridge)();
  await setImmediate();
  assert.equal(pendingEdit, undefined);
});

test('whole-config expressions keep ownership of their profile settings', async () => {
  const runtime = harness();
  const rawExpression = { __jsExpr: '({ appId: "dynamic" })' };
  runtime.context.fiber = { entry: { options: { config: rawExpression } } };
  const lookup = [];
  runtime.context.get = key => { lookup.push(key); return undefined; };
  const stop = activateHost(runtime.context, Config({ appId: 'dynamic' }), runtime.makeBridge);
  await setImmediate();
  assert.ok(!lookup.includes('configEditor'));
  assert.equal(runtime.calls.find(([event]) => event === 'start')[1].startupFooterMarkdown.get(), welcomeMarkdown);
  await stop();
});

test('startup proceeds with the default footer when profile persistence is unavailable', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  for (const editor of [undefined, { async edit() { throw Error('private profile data'); } }]) {
    const runtime = harness();
    runtime.context.fiber = { entry: { options: {} } };
    runtime.context.get = service => service === 'configEditor' ? editor : undefined;
    const stop = activateHost(runtime.context, Config({}), runtime.makeBridge);
    await setImmediate();
    assert.equal(runtime.calls.find(([event]) => event === 'start')[1].startupFooterMarkdown.get(), welcomeMarkdown);
    assert.match(warn.mock.calls.at(-1).arguments[0], /仍使用内置默认文案/);
    assert.doesNotMatch(warn.mock.calls.at(-1).arguments[0], /private profile data/);
    await stop();
  }
});

test('a hot install initializes the footer outside the inherited HMR transaction', async () => {
  const runtime = harness();
  const executing = new AsyncLocalStorage();
  const entry = { options: { config: { injectSender: true } } };
  const editor = {
    async edit(target, change) {
      assert.equal(executing.getStore(), undefined);
      assert.equal(target, entry);
      target.options.config = change(target.options.config);
    },
  };
  runtime.context.fiber = { entry };
  runtime.context.get = service => ({ hmr: { executing }, configEditor: editor })[service];
  const stop = executing.run(true, () => activateHost(runtime.context, {}, runtime.makeBridge));
  await setImmediate();
  assert.deepEqual(entry.options.config, { injectSender: true, startupFooterMarkdown: welcomeMarkdown });
  await stop();
});
