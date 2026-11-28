/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  arrayValues, errorCode, errorMessage, hostService, numberValue, readValue, record,
  requiredHostService, stringValue,
} from '../dist/bridge/host.js';
import * as bridgeTypes from '../dist/bridge/types.js';

test('type declarations do not expose unexpected runtime values', () => {
  assert.deepEqual(Object.keys(bridgeTypes), []);
});

test('bridge narrows external values without losing volatile getter receivers', () => {
  const object = { value: 'saved', get() { return this.value; } };
  const callable = () => {};
  assert.equal(record(object), object);
  assert.equal(record(callable), callable);
  assert.equal(record(null), undefined);
  assert.equal(record('saved'), undefined);
  assert.equal(readValue(object), 'saved');
  assert.equal(readValue('saved'), 'saved');
  assert.equal(readValue({ get: 'not a function' }).get, 'not a function');
  assert.equal(readValue(undefined), undefined);
  assert.equal(stringValue('saved'), 'saved');
  assert.equal(stringValue(1), undefined);
  assert.equal(numberValue(42), 42);
  assert.equal(numberValue('42'), undefined);
  const messages = ['one', 'two'];
  assert.equal(arrayValues(messages), messages);
  assert.deepEqual(arrayValues({ messages }), []);
  assert.equal(errorMessage(new Error('localized')), 'localized');
  assert.equal(errorMessage('raw'), 'raw');
  assert.equal(errorCode({ code: 14 }, 'UNKNOWN'), 14);
  assert.equal(errorCode({ code: '14' }, 'UNKNOWN'), 'UNKNOWN');
  assert.equal(errorCode(undefined, 'UNKNOWN'), 'UNKNOWN');
});

test('bridge accesses Cordis services by contract and reports missing methods', () => {
  const queried = [];
  const logger = { info() {} };
  const workspaceRegistry = { list() { return []; } };
  const sessionController = { list() { return { items: [] }; } };
  const agents = { get() {} };
  const ctx = {
    logger, workspaceRegistry, sessionController,
    get(name) {
      queried.push(name);
      return name === 'agents' ? agents : undefined;
    },
  };
  assert.equal(hostService(ctx, 'logger', 'info'), logger);
  assert.equal(hostService(ctx, 'workspaceRegistry', 'list'), workspaceRegistry);
  assert.equal(hostService(ctx, 'sessionController', 'list'), sessionController);
  assert.equal(requiredHostService(ctx, 'agents', 'get'), agents);
  assert.deepEqual(queried, ['agents']);
  assert.equal(hostService(ctx, 'logger', 'error'), undefined);
  assert.equal(hostService(ctx, 'sessions', 'flush'), undefined);
  assert.equal(hostService(ctx, 'agents', Symbol('invalid')), undefined);
  assert.throws(() => requiredHostService(ctx, 'attachments', 'readFileStream'), /attachments\.readFileStream/);
});
