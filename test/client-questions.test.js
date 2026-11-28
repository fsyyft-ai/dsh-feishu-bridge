/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Script } from 'node:vm';

const artifact = new URL('../dist/client.js', import.meta.url);
const script = new Script(readFileSync(artifact, 'utf8'), { filename: artifact.pathname });

function mountSettings(initial = {}) {
  const hooks = [];
  const mutations = [];
  const disposers = [];
  let snapshot = { status: 'ready', writable: true, revision: 7, value: { ...initial } };
  let listener;
  let nextHook = 0;
  let registration;
  let dictionaries;
  let slot;
  const form = {
    getSnapshot() { return snapshot; },
    subscribe(update) {
      listener = update;
      return () => { listener = undefined; };
    },
    async mutate(ops, revision) {
      assert.equal(revision, snapshot.revision);
      mutations.push(structuredClone(ops));
      const value = { ...snapshot.value };
      for (const { op, path: [key], value: setting } of ops) {
        assert.equal(op, 'set');
        value[key] = setting;
      }
      snapshot = { ...snapshot, value, revision: revision + 1 };
      listener?.();
      return true;
    },
  };
  const react = {
    createElement(type, props, ...children) { return { type, props, children }; },
    useState(initial) {
      const index = nextHook++;
      if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial;
      return [hooks[index], update => {
        hooks[index] = typeof update === 'function' ? update(hooks[index]) : update;
      }];
    },
    useRef(initial) { return hooks[nextHook++] ??= { current: initial }; },
    useEffect(effect) {
      const index = nextHook++;
      if (!(index in hooks)) {
        hooks[index] = true;
        disposers.push(effect());
      }
    },
  };
  script.runInNewContext({ window: { __ModuleLoader__: { load(value) { registration = value; } } } });
  registration.factory(() => react).apply({
    configForms: { get() { return form; } },
    locale: { register(_namespace, messages) { dictionaries = messages; return () => {}; } },
    slots: {
      inject(_name, setup) { return setup(); },
      register(_options, component) { slot = component; return () => {}; },
    },
    effect(setup) { disposers.push(setup()); },
  });

  return {
    mutations,
    snapshot: () => snapshot,
    render(locale = 'en') {
      nextHook = 0;
      const element = slot({ t: key => dictionaries[locale][key] });
      return element.type(element.props);
    },
    dispose() { disposers.reverse().forEach(dispose => dispose()); },
  };
}

function findField(element, name) {
  if (!element || typeof element !== 'object') return undefined;
  if (element.type === 'input' && element.props.name === name) return element;
  for (const child of element.children) {
    const match = findField(child, name);
    if (match) return match;
  }
}

function textOf(element) {
  if (!element || typeof element !== 'object') return element ?? '';
  return element.children.map(textOf).join('');
}

test('notification controls display defaults and localized text for legacy snapshots', t => {
  const ui = mountSettings();
  t.after(() => ui.dispose());
  const english = ui.render('en');
  const chinese = ui.render('zh');
  for (const tree of [english, chinese]) {
    const startup = findField(tree, 'startupNotification');
    const groups = findField(tree, 'groupQuestionNotifications');
    assert.equal(startup.props.type, 'checkbox');
    assert.equal(groups.props.type, 'checkbox');
    assert.equal(startup.props.checked, true);
    assert.equal(groups.props.checked, false);
  }
  assert.match(textOf(english), /Startup private notification.*five-minute/);
  assert.match(textOf(english), /Group question notifications.*subscribed group chats/);
  assert.match(textOf(chinese), /启动私聊通知.*5 分钟/);
  assert.match(textOf(chinese), /群聊待答通知.*已订阅的群聊/);
});

test('saves changed notification booleans with the Host revision and reads them on remount', async t => {
  const ui = mountSettings();
  t.after(() => ui.dispose());
  const form = ui.render();
  findField(form, 'startupNotification').props.onChange({ target: { checked: false } });
  findField(form, 'groupQuestionNotifications').props.onChange({ target: { checked: true } });
  assert.deepEqual(ui.mutations, []);

  await ui.render().props.onSubmit({ preventDefault() {} });
  assert.deepEqual(ui.mutations, [[
    { op: 'set', path: ['startupNotification'], value: false },
    { op: 'set', path: ['groupQuestionNotifications'], value: true },
  ]]);
  assert.equal(ui.snapshot().revision, 8);

  const reloaded = mountSettings(ui.snapshot().value);
  t.after(() => reloaded.dispose());
  const tree = reloaded.render();
  assert.equal(findField(tree, 'startupNotification').props.checked, false);
  assert.equal(findField(tree, 'groupQuestionNotifications').props.checked, true);
});
