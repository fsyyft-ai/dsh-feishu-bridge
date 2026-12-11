/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { Config } from '../dist/index.js';
import { FEISHU_ONLY_REACTION_EMOJI_KEYS, REACTION_EMOJIS } from '../dist/reaction-emoji.js';

const artifact = fileURLToPath(new URL('../dist/client.js', import.meta.url));
const script = new Script(readFileSync(artifact, 'utf8'), { filename: artifact });
const packageName = '@fsyyft-ai/dsh-feishu-bridge';
const secretRef = 'DSH_FEISHU_BRIDGE_APP_SECRET';
const slotName = 'plugins.bundle.config';

// Model the React boundary. Render explicitly after events and flush effects after each render.
function createRenderer() {
  const hooks = [];
  const effects = [];
  let nextHook = 0;
  const react = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
    useState(initial) {
      const index = nextHook++;
      if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial;
      return [hooks[index], update => {
        hooks[index] = typeof update === 'function' ? update(hooks[index]) : update;
      }];
    },
    useRef(initial) {
      const index = nextHook++;
      return hooks[index] ??= { current: initial };
    },
    useEffect(effect, dependencies) {
      const index = nextHook++;
      const previous = hooks[index];
      if (previous && dependencies.every((value, i) => Object.is(value, previous.dependencies[i]))) return;
      effects.push(() => {
        previous?.dispose();
        hooks[index] = { dependencies, dispose: effect() };
      });
    },
  };
  return {
    react,
    render(component, props) {
      nextHook = 0;
      let root = component(props);
      while (typeof root.type === 'function') root = root.type(root.props);
      effects.splice(0).forEach(run => run());
      return root;
    },
    unmount() {
      for (const hook of hooks) hook?.dispose?.();
      hooks.length = 0;
    },
  };
}

function createForm(initial = { status: 'ready', writable: true, revision: 1 }) {
  let snapshot = initial;
  let listener;
  const calls = [];
  return {
    calls,
    mutator: async () => true,
    getSnapshot() { return snapshot; },
    subscribe(next) {
      assert.equal(listener, undefined);
      listener = next;
      return () => { listener = undefined; };
    },
    hasSubscriber() { return listener !== undefined; },
    publish(next) { snapshot = next; listener?.(); },
    async mutate(ops, revision) {
      calls.push({ ops: structuredClone(ops), revision });
      return this.mutator(ops, revision);
    },
  };
}

function setup(options = {}) {
  const renderer = createRenderer();
  const form = options.form ?? createForm();
  const operations = [];
  const cleanup = [];
  let httpFetch = () => assert.fail('diagnostics must be triggered manually');
  let registration;
  let component;
  let messages;
  let locale = options.locale ?? 'en';
  const window = {
    __ModuleLoader__: { load(value) { registration = value; } },
    fetch(url, init) { return httpFetch(url, init); },
  };
  script.runInNewContext({ window });
  assert.equal(registration.id, packageName);
  const plugin = registration.factory(id => {
    assert.equal(id, 'react');
    return renderer.react;
  });
  plugin.apply({
    effect(activate, label) { operations.push(['effect', label]); cleanup.push(activate()); },
    configForms: Object.hasOwn(options, 'configForms') ? options.configForms : {
      get(id) { operations.push(['getForm', id]); return form; },
    },
    remote: Object.hasOwn(options, 'remote') ? options.remote : { credentials: options.credentials },
    locale: {
      register(namespace, dictionaries) {
        operations.push(['locale', namespace]);
        messages = structuredClone(dictionaries);
        return () => operations.push(['unregisterLocale', namespace]);
      },
    },
    slots: {
      inject(name, activate) { operations.push(['injectSlot', name]); cleanup.push(activate()); },
      register(spec, view) {
        operations.push(['registerSlot', structuredClone(spec)]);
        component = view;
        return () => operations.push(['unregisterSlot', spec.name]);
      },
    },
  });
  const translate = key => {
    assert.ok(Object.hasOwn(messages[locale], key), `missing ${locale} translation for ${key}`);
    return messages[locale][key];
  };
  return {
    form, plugin, messages, translate, operations,
    locale(nextLocale) { locale = nextLocale; },
    render() { return renderer.render(component, { t: translate }); },
    fetch(next) { httpFetch = next; },
    dispose() { renderer.unmount(); cleanup.reverse().forEach(dispose => dispose()); },
  };
}

function nodes(root, predicate) {
  if (!root || typeof root !== 'object') return [];
  return [...(predicate(root) ? [root] : []), ...root.children.flatMap(node => nodes(node, predicate))];
}

function node(root, predicate) {
  const matches = nodes(root, predicate);
  assert.equal(matches.length, 1);
  return matches[0];
}

function field(root, name) { return node(root, el => ['input', 'select', 'textarea'].includes(el.type) && el.props.name === name); }
function domainRadios(root) { return nodes(root, el => el.type === 'input' && el.props.name === 'domain' && el.props.type === 'radio'); }
function checkedDomain(root) {
  const checked = domainRadios(root).filter(el => el.props.checked);
  assert.equal(checked.length, 1);
  return checked[0].props.value;
}
function text(root) {
  if (!root || typeof root !== 'object') return root ?? '';
  return root.children.map(text).join('');
}
function diagnostics(root) { return nodes(root, el => el.type === 'dd').map(text); }
function button(root, label) { return node(root, el => el.type === 'button' && text(el) === label); }
function update(ui, name, target) { field(ui.render(), name).props.onChange({ target }); }
function chooseDomain(ui, value) {
  const option = domainRadios(ui.render()).find(el => el.props.value === value);
  assert.ok(option);
  option.props.onChange({ target: { value, checked: true } });
}
function submit(ui) {
  let prevented = false;
  const result = ui.render().props.onSubmit({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  return result;
}
function refresh(ui) { return button(ui.render(), ui.translate('refreshDiagnostics')).props.onClick(); }
function deferred() {
  let resolve;
  const promise = new Promise(accept => { resolve = accept; });
  return { promise, resolve };
}

function assertFeedback(ui, label, role = 'alert') {
  const root = ui.render();
  assert.ok(nodes(root, el => el.props.role === role && text(el) === ui.translate(label)).length, label);
  return root;
}

test('classic registration binds the package slot, namespaced locale and Host config form', () => {
  const ui = setup();
  assert.deepEqual(Array.from(ui.plugin.inject), ['slots', 'configForms', 'locale', 'remote', 'remote.credentials']);
  assert.deepEqual(ui.operations, [
    ['effect', 'feishu-bridge.locale'], ['locale', packageName], ['injectSlot', slotName],
    ['registerSlot', { name: slotName, key: packageName, locale: packageName }],
  ]);
  assert.deepEqual(Object.keys(ui.messages.zh).sort(), Object.keys(ui.messages.en).sort());
  for (const locale of ['en', 'zh']) {
    const meta = JSON.parse(readFileSync(new URL(`../locale/${locale}.json`, import.meta.url), 'utf8')).meta;
    assert.ok(meta.title.length > 0);
    assert.match(meta.description, /\/compact/);
  }
  assert.equal(ui.form.hasSubscriber(), false);
  assert.equal(ui.render().type, 'form');
  assert.deepEqual(ui.operations.at(-1), ['getForm', 'dsh-feishu-bridge']);
  assert.equal(ui.form.hasSubscriber(), true);
  ui.locale('zh');
  assert.equal(button(ui.render(), '保存').props.disabled, false);
  ui.dispose();
  assert.equal(ui.form.hasSubscriber(), false);
  assert.deepEqual(ui.operations.slice(-2), [['unregisterSlot', slotName], ['unregisterLocale', packageName]]);
});

test('missing settings services or forms render the localized unavailable message', () => {
  for (const configForms of [undefined, { get: () => undefined }, { get() { throw new Error('private details'); } }]) {
    const ui = setup({ configForms });
    const root = ui.render();
    assert.equal(root.type, 'p');
    assert.equal(root.props.role, 'status');
    assert.equal(text(root), ui.translate('unavailable'));
  }
});

test('form defaults, Host overrides and field options are visible with the secret masked', () => {
  const ui = setup();
  const root = ui.render();
  for (const [name, expected] of Object.entries({
    appId: '', allowOpenIds: '', ackEmoji: 'Get', reactionEmoji: 'OnIt', doneEmoji: 'Done',
    progressStyle: 'card', progressVisibleLimit: 10, compactTimeoutSeconds: 300,
  })) assert.equal(field(root, name).props.value, expected, name);
  for (const [name, expected] of Object.entries({ enableFeishuCard: true, groupReplyAll: true, injectSender: false })) {
    assert.equal(field(root, name).props.checked, expected, name);
  }
  assert.deepEqual(domainRadios(root).map(el => el.props.value), ['feishu', 'lark']);
  assert.deepEqual(nodes(root, el => el.type === 'select' && el.props.name === 'domain'), []);
  assert.equal(checkedDomain(root), 'feishu');
  assert.deepEqual(field(root, 'progressStyle').children.map(el => el.props.value), ['card', 'none']);
  assert.deepEqual(diagnostics(root), Array(4).fill(ui.translate('unverified')));
  assert.equal(root.props.noValidate, true);
  assert.ok(text(root).includes(ui.translate('replyToTrigger')));
  assert.ok(text(root).includes(ui.translate('outputScope')));
  ui.form.publish({ status: 'ready', writable: true, revision: 2, value: {
    appId: 'Host app', appSecret: 'never-render-this-secret', domain: 'lark', injectSender: true, enableFeishuCard: false,
    compactTimeoutSeconds: 0, ackEmoji: '', allowOpenIds: null,
  } });
  const updated = ui.render();
  assert.equal(field(updated, 'appId').props.value, 'Host app');
  assert.equal(checkedDomain(updated), 'lark');
  assert.equal(field(updated, 'appId').props.autoComplete, 'off');
  assert.equal(field(updated, 'appSecret').props.type, 'password');
  assert.equal(field(updated, 'appSecret').props.autoComplete, 'new-password');
  assert.equal(field(updated, 'appSecret').props.value, '');
  assert.equal(field(updated, 'injectSender').props.checked, true);
  assert.equal(field(updated, 'enableFeishuCard').props.checked, false);
  assert.equal(field(updated, 'compactTimeoutSeconds').props.value, 0);
  assert.equal(field(updated, 'ackEmoji').props.value, '');
  assert.equal(field(updated, 'allowOpenIds').props.value, '');
  assert.doesNotMatch(JSON.stringify(updated), /never-render-this-secret/);
});

test('renders each localized official reaction Key and saves only keys or the empty off value', async () => {
  const ui = setup({ locale: 'zh' });
  const fields = ['ackEmoji', 'reactionEmoji', 'doneEmoji'];
  const root = ui.render();
  const emojiGuide = node(root, el => el.type === 'a' && text(el) === '查看飞书官方表情清单');
  assert.equal(emojiGuide.props.href, 'https://open.feishu.cn/document/server-docs/im-v1/message-reaction/emojis-introduce');
  assert.equal(emojiGuide.props.target, '_blank');
  const experience = node(root, el => el.type === 'fieldset' && el.children.some(child => child === emojiGuide));
  assert.ok(fields.every(name => field(experience, name).type === 'select'));
  const keys = REACTION_EMOJIS.map(([key]) => key);
  assert.equal(new Set(keys).size, 182);
  assert.equal(FEISHU_ONLY_REACTION_EMOJI_KEYS.size, 17);
  for (const name of fields) {
    const control = field(root, name);
    assert.equal(control.type, 'select');
    assert.equal(text(control.children[0]), '关闭');
    assert.equal(control.children[0].props.value, '');
    assert.deepEqual(control.children.slice(-keys.length).map(el => el.props.value), keys);
    for (const [key, chinese] of REACTION_EMOJIS) {
      const option = control.children.find(el => el.props.value === key);
      assert.equal(text(option), `${key}（${chinese}）`);
    }
  }
  ui.locale('en');
  const [key, , english] = REACTION_EMOJIS.find(([value]) => value === 'Get');
  const options = field(ui.render(), 'ackEmoji').children;
  assert.equal(text(options.find(el => el.props.value === key)), `${key} (${english})`);
  assert.ok(options.some(el => el.props.value === 'THUMBSUP'));
  assert.ok(field(ui.render(), 'doneEmoji').children.some(el => el.props.value === 'DONE'));

  update(ui, 'ackEmoji', { value: 'THUMBSUP' });
  update(ui, 'reactionEmoji', { value: '' });
  update(ui, 'doneEmoji', { value: 'DONE' });
  await submit(ui);
  assert.deepEqual(ui.form.calls, [{ revision: 1, ops: [
    { op: 'set', path: ['ackEmoji'], value: 'THUMBSUP' },
    { op: 'set', path: ['reactionEmoji'], value: '' },
    { op: 'set', path: ['doneEmoji'], value: 'DONE' },
  ] }]);
});

test('filters the Lark emoji catalog and preserves saved or unsaved keys outside it', async () => {
  const ui = setup({ form: createForm({ status: 'ready', writable: true, revision: 3, value: { ackEmoji: 'LegacyKey' } }) });
  const [feishuOnly] = FEISHU_ONLY_REACTION_EMOJI_KEYS;
  const root = ui.render();
  assert.equal(field(root, 'ackEmoji').props.value, 'LegacyKey');
  assert.equal(field(root, 'doneEmoji').props.value, 'Done');
  assert.ok(field(root, 'ackEmoji').children.some(el => el.props.value === feishuOnly));
  update(ui, 'ackEmoji', { value: feishuOnly });
  chooseDomain(ui, 'lark');
  const lark = ui.render();
  assert.equal(checkedDomain(lark), 'lark');
  assert.equal(field(lark, 'ackEmoji').props.value, feishuOnly);
  assert.ok(field(lark, 'ackEmoji').children.some(el => el.props.value === 'LegacyKey'));
  assert.ok(field(lark, 'ackEmoji').children.some(el => el.props.value === feishuOnly));
  assert.deepEqual(field(lark, 'reactionEmoji').children.slice(1).map(el => el.props.value),
    REACTION_EMOJIS.map(([key]) => key).filter(key => !FEISHU_ONLY_REACTION_EMOJI_KEYS.has(key)));
  update(ui, 'ackEmoji', { value: 'LegacyKey' });
  await submit(ui);
  assert.deepEqual(ui.form.calls[0].ops, [
    { op: 'set', path: ['ackEmoji'], value: 'LegacyKey' },
    { op: 'set', path: ['domain'], value: 'lark' },
  ]);
});

test('Host log level schema defaults legacy configs to INFO and exposes all three levels as volatile values', () => {
  const legacy = Config({ appId: 'cli_existing', domain: 'lark' });
  assert.equal(legacy.appId.get(), 'cli_existing');
  assert.equal(legacy.domain.get(), 'lark');
  assert.equal(legacy.logLevel.get(), 'INFO');
  for (const logLevel of ['WARN', 'INFO', 'DEBUG']) {
    assert.equal(Config({ logLevel }).logLevel.get(), logLevel);
  }
  for (const logLevel of ['debug', 'ERROR']) {
    assert.throws(() => Config({ logLevel }), /logLevel/);
  }
});

test('Web settings hide the startup footer and only save the edited setting', async () => {
  const form = createForm({ status: 'ready', writable: true, revision: 7, value: {
    appId: 'cli_example', startupFooterMarkdown: 'A custom profile footer',
  } });
  const ui = setup({ form });
  assert.doesNotMatch(JSON.stringify(ui.render()), /startupFooterMarkdown|A custom profile footer/);
  update(ui, 'ackEmoji', { value: 'OK' });
  await submit(ui);
  assert.deepEqual(form.calls, [{ ops: [{ op: 'set', path: ['ackEmoji'], value: 'OK' }], revision: 7 }]);
  ui.dispose();
});

test('reply footer shows the default template and available variables in both languages', () => {
  const ui = setup();
  const template = '{MODEL} · {USAGE}  · {CONTEXTWINDOW} · 《{SESSION}》  · {SESSIONID} · {WORKSPACE} · {TIME} · {DURATION}  · {HOSTNAME}';
  for (const locale of ['en', 'zh']) {
    ui.locale(locale);
    const root = ui.render();
    const control = field(root, 'replyFooterTemplate');
    assert.equal(control.props.value, template);
    const label = node(root, el => el.type === 'label' && el.children.includes(control));
    assert.equal(label.children[0], ui.translate('replyFooterTemplate'));
    const hint = text(label.children[2]);
    assert.match(hint, locale === 'en' ? /Leave blank to disable/ : /留空关闭/);
    assert.deepEqual(hint.match(/\{[A-Z]+\}/g), [...template.match(/\{[A-Z]+\}/g), '{WORKSPACENAME}', '{INPUTTOKENS}']);
  }
  ui.form.publish({ status: 'ready', writable: false, revision: 2, value: { replyFooterTemplate: '' } });
  const disabled = field(ui.render(), 'replyFooterTemplate');
  assert.equal(disabled.props.value, '');
  assert.equal(disabled.props.disabled, true);
  ui.dispose();
});

test('reply footer saves a custom template verbatim and persists an empty string to disable', async () => {
  const ui = setup();
  ui.form.mutator = async ([op], revision) => {
    ui.form.publish({ status: 'ready', writable: true, revision: revision + 1, value: { replyFooterTemplate: op.value } });
    return true;
  };
  const custom = '  《{SESSION}》 · {MODEL}  ';
  for (const value of [custom, '', '   ']) {
    update(ui, 'replyFooterTemplate', { value });
    await submit(ui);
    assert.equal(field(assertFeedback(ui, 'saved'), 'replyFooterTemplate').props.value, value);
  }
  assert.deepEqual(ui.form.calls, [custom, '', '   '].map((value, index) => ({
    revision: index + 1, ops: [{ op: 'set', path: ['replyFooterTemplate'], value }],
  })));
  ui.dispose();
});

test('invalid reply footer drafts block both configuration and credential writes', async () => {
  const form = createForm({ status: 'ready', writable: true, revision: 1, value: {} });
  const ui = setup({ form, credentials: { set: () => assert.fail('invalid templates must block credential writes') } });
  update(ui, 'appSecret', { value: 'pending secret' });
  update(ui, 'appId', { value: 'pending app id' });
  for (const value of [1, '{UNKNOWN}', '{MODEL', '{MODEL}}', '\t', '{MODEL}\n{USAGE}', 'x'.repeat(513), '${MODEL}']) {
    update(ui, 'replyFooterTemplate', { value });
    await submit(ui);
    const root = assertFeedback(ui, 'invalidReplyFooterTemplate');
    const control = field(root, 'replyFooterTemplate');
    assert.equal(control.props.value, value);
    assert.equal(control.props['aria-invalid'], true);
    assert.equal(field(root, 'appId').props.value, 'pending app id');
  }
  assert.deepEqual(ui.form.calls, []);
  update(ui, 'replyFooterTemplate', { value: '{MODEL}' });
  assert.equal(field(ui.render(), 'replyFooterTemplate').props['aria-invalid'], false);
  ui.dispose();
});

test('an invalid manual reply footer configuration does not block unrelated edits', async () => {
  const form = createForm({ status: 'ready', writable: true, revision: 1, value: { replyFooterTemplate: '${MODEL}' } });
  const ui = setup({ form });
  update(ui, 'appId', { value: 'cli_other' });
  await submit(ui);
  assertFeedback(ui, 'saved');
  assert.deepEqual(ui.form.calls, [{ revision: 1, ops: [{ op: 'set', path: ['appId'], value: 'cli_other' }] }]);
  ui.dispose();
});

test('localized log level selection defaults to INFO and saves all three levels with the current revision', async () => {
  const ui = setup();
  for (const locale of ['en', 'zh']) {
    ui.locale(locale);
    const root = ui.render();
    const control = field(root, 'logLevel');
    assert.equal(control.type, 'select');
    assert.equal(control.props.value, 'INFO');
    assert.deepEqual(control.children.map(option => [option.props.value, text(option)]), [
      ['WARN', ui.translate('WARN')], ['INFO', ui.translate('INFO')], ['DEBUG', ui.translate('DEBUG')],
    ]);
    const label = node(root, el => el.type === 'label' && el.children.includes(control));
    const hint = text(label.children[2]);
    assert.equal(label.children[0], ui.translate('logLevel'));
    assert.equal(hint, ui.translate('logLevelHint'));
    assert.match(hint, /debug\.log/);
    assert.match(hint, /feishu-messages\.log/);
    assert.match(hint, locale === 'en' ? /sensitive/ : /敏感信息/);
  }

  ui.form.mutator = async ([op], revision) => {
    ui.form.publish({ status: 'ready', writable: true, revision: revision + 1, value: { logLevel: op.value } });
    return true;
  };
  for (const logLevel of ['WARN', 'DEBUG', 'INFO']) {
    update(ui, 'logLevel', { value: logLevel });
    await submit(ui);
    assert.equal(field(assertFeedback(ui, 'saved'), 'logLevel').props.value, logLevel);
  }
  assert.deepEqual(ui.form.calls, [
    { revision: 1, ops: [{ op: 'set', path: ['logLevel'], value: 'WARN' }] },
    { revision: 2, ops: [{ op: 'set', path: ['logLevel'], value: 'DEBUG' }] },
    { revision: 3, ops: [{ op: 'set', path: ['logLevel'], value: 'INFO' }] },
  ]);
  ui.dispose();
});

test('loading, unavailable, and read-only snapshots block saves and update without remounting', async () => {
  const form = createForm({ status: 'loading', writable: false, value: null });
  const ui = setup({ form });
  assert.equal(button(assertFeedback(ui, 'loading'), ui.translate('save')).props.disabled, true);
  await submit(ui);
  form.publish({ status: 'ready', writable: true, revision: 1, value: { appId: 'previous' } });
  update(ui, 'appId', { value: 'draft' });
  form.publish({ status: 'unavailable', writable: false });
  const unavailable = assertFeedback(ui, 'unavailable');
  assert.equal(button(unavailable, ui.translate('reload')).props.disabled, true);
  await submit(ui);
  form.publish({ status: 'ready', writable: false, revision: 2, value: { appId: 'read-only' } });
  const readOnly = assertFeedback(ui, 'readOnly');
  assert.equal(field(readOnly, 'appId').props.disabled, true);
  assert.equal(button(readOnly, ui.translate('reload')).props.disabled, false);
  await submit(ui);
  button(readOnly, ui.translate('reload')).props.onClick();
  assert.equal(field(ui.render(), 'appId').props.value, 'read-only');
  assert.deepEqual(form.calls, []);
});

test('a stale draft preserves edits and its revision until reload clears them', async () => {
  const ui = setup();
  update(ui, 'appId', { value: 'my draft' });
  update(ui, 'appSecret', { value: 'my stored draft secret' });
  ui.form.publish({ status: 'ready', writable: true, revision: 2, value: { appId: 'other editor' } });
  let root = assertFeedback(ui, 'conflict');
  assert.equal(field(root, 'appId').props.value, 'my draft');
  assert.equal(field(root, 'appSecret').props.value, 'my stored draft secret');
  chooseDomain(ui, 'lark');
  await submit(ui);
  root = assertFeedback(ui, 'conflict');
  assert.equal(checkedDomain(root), 'lark');
  assert.deepEqual(ui.form.calls, []);
  button(root, ui.translate('reload')).props.onClick();
  root = assertFeedback(ui, 'reloaded');
  assert.equal(field(root, 'appId').props.value, 'other editor');
  assert.equal(field(root, 'appSecret').props.value, '');
  assert.equal(checkedDomain(root), 'feishu');
});

test('validates both inclusive integer ranges and skips empty saves', async () => {
  const ui = setup();
  await submit(ui);
  assertFeedback(ui, 'noChanges');
  update(ui, 'appSecret', { value: '   ' });
  await submit(ui);
  assertFeedback(ui, 'noChanges');
  for (const [key, invalid, message] of [
    ['progressVisibleLimit', ['', '0', '65', '3.5'], 'invalidProgressLimit'],
    ['compactTimeoutSeconds', ['', '-1', '2147484', '1.5'], 'invalidCompactTimeout'],
  ]) {
    for (const value of invalid) {
      update(ui, key, { value });
      assert.equal(field(ui.render(), key).props.value, value === '' ? '' : Number(value));
      await submit(ui);
      assertFeedback(ui, message);
    }
    update(ui, key, { value: key === 'progressVisibleLimit' ? '1' : '0' });
  }
  assert.deepEqual(ui.form.calls, []);
  await submit(ui);
  assertFeedback(ui, 'saved');
  assert.deepEqual(ui.form.calls[0].ops.map(op => op.value), [1, 0]);
  update(ui, 'progressVisibleLimit', { value: '64' });
  update(ui, 'compactTimeoutSeconds', { value: '2147483' });
  await submit(ui);
  assertFeedback(ui, 'saved');
  assert.deepEqual(ui.form.calls[1].ops.map(op => op.value), [64, 2147483]);
});

test('saves raw credentials before trimmed settings with an optimistic revision and blocks duplicate actions', async () => {
  const writes = [];
  const pending = deferred();
  const ui = setup({ credentials: { set(ref, value) { writes.push([ref, value]); return pending.promise; } } });
  ui.form.mutator = async () => { writes.push(['settings']); return true; };
  update(ui, 'appSecret', { value: ' preserve whitespace ' });
  update(ui, 'appId', { value: ' cli_dev ' });
  update(ui, 'enableFeishuCard', { checked: false });
  chooseDomain(ui, 'lark');
  update(ui, 'progressStyle', { value: 'none' });
  update(ui, 'progressVisibleLimit', { value: '25' });
  const first = submit(ui);
  let root = assertFeedback(ui, 'saving');
  assert.equal(root.props['aria-busy'], true);
  assert.equal(button(root, ui.translate('saving')).props.disabled, true);
  assert.equal(button(root, ui.translate('reload')).props.disabled, true);
  button(root, ui.translate('reload')).props.onClick();
  await submit(ui);
  assert.deepEqual(writes, [[secretRef, ' preserve whitespace ']]);
  assert.deepEqual(ui.form.calls, []);
  pending.resolve({ ok: true });
  await first;
  root = assertFeedback(ui, 'saved');
  assert.equal(root.props['aria-busy'], false);
  assert.equal(field(root, 'appSecret').props.value, '');
  assert.deepEqual(nodes(root, el => text(el) === ui.translate('reloadHint')), []);
  assert.deepEqual(writes, [[secretRef, ' preserve whitespace '], ['settings']]);
  assert.deepEqual(ui.form.calls, [{ revision: 1, ops: [
    { op: 'set', path: ['appId'], value: 'cli_dev' },
    { op: 'set', path: ['enableFeishuCard'], value: false },
    { op: 'set', path: ['domain'], value: 'lark' },
    { op: 'set', path: ['progressStyle'], value: 'none' },
    { op: 'set', path: ['progressVisibleLimit'], value: 25 },
  ] }]);

  update(ui, 'appSecret', { value: 'only the secret' });
  await submit(ui);
  assertFeedback(ui, 'saved');
  assert.equal(ui.form.calls.length, 1);
  assert.deepEqual(writes.at(-1), [secretRef, 'only the secret']);
});

test('missing and failed credential writes retain the draft and suppress remote error text', async () => {
  const secret = 'raw confidential value';
  for (const [remote, label] of [
    [undefined, 'credentialsUnavailable'],
    [{ credentials: {} }, 'credentialsUnavailable'],
    [{ credentials: { set: async () => undefined } }, 'secretSaveFailed'],
    [{ credentials: { set: async () => ({ ok: false, error: secret }) } }, 'secretSaveFailed'],
    [{ credentials: { set: async () => { throw new Error(secret); } } }, 'secretSaveFailed'],
  ]) {
    const ui = setup({ remote });
    update(ui, 'appSecret', { value: secret });
    update(ui, 'appId', { value: 'unapplied draft' });
    await submit(ui);
    const root = assertFeedback(ui, label);
    assert.equal(field(root, 'appSecret').props.value, secret);
    assert.equal(field(root, 'appId').props.value, 'unapplied draft');
    assert.ok(!text(root).includes(secret));
    assert.deepEqual(ui.form.calls, []);
  }
});

test('a revision change during credential storage still fences the pending settings mutation', async () => {
  const pending = deferred();
  const ui = setup({ credentials: { set: () => pending.promise } });
  update(ui, 'appId', { value: 'draft' });
  update(ui, 'appSecret', { value: 'pending secret' });
  const save = submit(ui);
  ui.form.publish({ status: 'ready', writable: true, revision: 2, value: { appId: 'concurrent update' } });
  ui.form.mutator = async (_ops, expectedRevision) => expectedRevision === ui.form.getSnapshot().revision;
  pending.resolve({ ok: true });
  await save;
  const root = assertFeedback(ui, 'secretSaveFailed');
  assert.deepEqual(ui.form.calls, [{ revision: 1, ops: [{ op: 'set', path: ['appId'], value: 'draft' }] }]);
  assert.equal(field(root, 'appId').props.value, 'draft');
  assert.equal(field(root, 'appSecret').props.value, 'pending secret');
  assertFeedback(ui, 'conflict');
});

test('[CONFIG-05] reload after a partial save keeps the stored credential and discards the stale draft', async () => {
  const credentials = new Map([[secretRef, 'old-secret']]);
  const pending = deferred();
  const writes = [];
  const ui = setup({ credentials: { async set(ref, value) {
    await pending.promise;
    writes.push([ref, value]);
    credentials.set(ref, value);
    return { ok: true };
  } } });
  const snapshot = { status: 'ready', writable: true, revision: 2, value: { appId: 'other editor', domain: 'lark' } };
  ui.form.mutator = async (ops, expectedRevision) => {
    if (expectedRevision !== ui.form.getSnapshot().revision) return false;
    return ops.every(op => op.path[0] === 'allowOpenIds');
  };
  try {
    update(ui, 'appId', { value: 'stale app' });
    update(ui, 'appSecret', { value: 'new-secret' });
    const saving = submit(ui);
    ui.form.publish(snapshot);
    assert.equal(credentials.get(secretRef), 'old-secret');
    assert.deepEqual(ui.form.calls, []);
    pending.resolve();
    await saving;
    const failed = assertFeedback(ui, 'secretSaveFailed');
    assertFeedback(ui, 'conflict');
    assert.equal(field(failed, 'appSecret').props.value, 'new-secret');
    assert.deepEqual(ui.form.calls, [{ revision: 1, ops: [{ op: 'set', path: ['appId'], value: 'stale app' }] }]);
    assert.equal(credentials.get(secretRef), 'new-secret');

    button(failed, ui.translate('reload')).props.onClick();
    const reloaded = assertFeedback(ui, 'reloaded');
    assert.equal(field(reloaded, 'appId').props.value, 'other editor');
    assert.equal(checkedDomain(reloaded), 'lark');
    assert.equal(field(reloaded, 'appSecret').props.value, '');
    assert.equal(credentials.get(secretRef), 'new-secret');

    update(ui, 'allowOpenIds', { value: 'ou_owner' });
    await submit(ui);
    assertFeedback(ui, 'saved');
    assert.deepEqual(ui.form.calls.at(-1), { revision: 2, ops: [{ op: 'set', path: ['allowOpenIds'], value: 'ou_owner' }] });
    assert.deepEqual(writes, [[secretRef, 'new-secret']]);
    assert.equal(credentials.get(secretRef), 'new-secret');
  } finally {
    pending.resolve();
    ui.dispose();
  }
});

test('Host mutation failures retain drafts and distinguish partial credential saves', async () => {
  for (const withSecret of [false, true]) {
    for (const mutator of [async () => false, async () => { throw new Error('confidential error'); }]) {
      const ui = setup({ credentials: { set: async () => ({ ok: true }) } });
      ui.form.mutator = mutator;
      if (withSecret) update(ui, 'appSecret', { value: 'new secret' });
      update(ui, 'allowOpenIds', { value: ' ou_1,ou_2 ' });
      await submit(ui);
      const root = assertFeedback(ui, withSecret ? 'secretSaveFailed' : 'saveFailed');
      assert.ok(!text(root).includes('confidential error'));
      assert.equal(field(root, 'allowOpenIds').props.value, ' ou_1,ou_2 ');
      assert.equal(field(root, 'appSecret').props.value, withSecret ? 'new secret' : '');
      assert.equal(ui.form.calls[0].ops[0].value, 'ou_1,ou_2');
      ui.form.mutator = async () => true;
      await submit(ui);
      assertFeedback(ui, 'saved');
    }
  }
});

test('manual diagnostics use a single same-origin request and display only typed status and UTC timestamps', async () => {
  const ui = setup();
  const request = deferred();
  let fetches = 0;
  ui.fetch((url, init) => {
    assert.equal(url, '/api/feishu-bridge/status');
    assert.deepEqual(structuredClone(init), { credentials: 'same-origin', cache: 'no-store' });
    fetches++;
    return request.promise;
  });
  ui.render();
  assert.equal(fetches, 0);
  const first = refresh(ui);
  const root = assertFeedback(ui, 'diagnosticLoading', 'status');
  assert.equal(button(root, ui.translate('refreshDiagnostics')).props.disabled, true);
  await refresh(ui);
  assert.equal(fetches, 1);
  request.resolve({ ok: true, json: async () => ({ ok: true, value: {
    configured: true, online: false, lastInboundAt: '2026-11-11T07:04:03+08:00', lastOutboundAt: 1999,
    secret: 'do not display remote secret',
  } }) });
  await first;
  const loaded = assertFeedback(ui, 'diagnosticUpdated', 'status');
  assert.deepEqual(diagnostics(loaded), [ui.translate('configured'), ui.translate('offline'),
    '2026-11-10 23:04:03', '1970-01-01 00:00:01']);
  assert.ok(!text(loaded).includes('do not display remote secret'));

  const check = async (value, expected) => {
    ui.fetch(async () => ({ ok: true, json: async () => ({ ok: true, value }) }));
    await refresh(ui);
    assert.deepEqual(diagnostics(ui.render()), expected.map(ui.translate));
  };
  await check({ configured: false, online: true, lastInboundAt: '', lastOutboundAt: 'date???' },
    ['notConfigured', 'online', 'noRecord', 'noRecord']);
  await check({ configured: 'yes', online: 1, lastInboundAt: {}, lastOutboundAt: null },
    ['unverified', 'unverified', 'noRecord', 'noRecord']);
});

test('failed or malformed diagnostic responses clear the last snapshot and allow retry', async () => {
  const ui = setup();
  for (const response of [
    () => { throw new Error('secret network detail'); },
    async () => ({ ok: false }),
    async () => ({ ok: true, json: async () => { throw new Error('secret parse detail'); } }),
    async () => ({ ok: true, json: async () => undefined }),
    async () => ({ ok: true, json: async () => null }),
    async () => ({ ok: true, json: async () => ({ ok: false, value: { online: true } }) }),
    async () => ({ ok: true, json: async () => ({ ok: true, value: null }) }),
    async () => ({ ok: true, json: async () => ({ ok: true, value: 'secret payload' }) }),
  ]) {
    ui.fetch(async () => ({ ok: true, json: async () => ({ ok: true, value: { online: true } }) }));
    await refresh(ui);
    assert.equal(diagnostics(ui.render())[1], ui.translate('online'));
    ui.fetch(response);
    await refresh(ui);
    const root = assertFeedback(ui, 'diagnosticFailed');
    assert.deepEqual(diagnostics(root), Array(4).fill(ui.translate('unverified')));
    assert.doesNotMatch(text(root), /secret (network detail|parse detail|payload)/);
    assert.equal(button(root, ui.translate('refreshDiagnostics')).props.disabled, false);
  }
});
