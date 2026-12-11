/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import { run } from 'node:test';

const [scenarioId, ...files] = process.argv.slice(2);
if (!/^[A-Z][A-Z0-9]*-\d{2,}$/.test(scenarioId ?? '') || files.length === 0) {
  console.error('用法：npm run test:scenario -- <场景编号> <测试文件> [更多测试文件]');
  process.exit(1);
}

const pattern = new RegExp(`^\\[${scenarioId}\\] `);
let passed = 0;
let failed = 0;
let skipped = 0;
let todo = 0;
let summary;
for await (const { type, data } of run({ files, testNamePatterns: [pattern] })) {
  if (type === 'test:summary' && !data.file) summary = data;
  if (type !== 'test:pass' && type !== 'test:fail') continue;

  if (!pattern.test(data.name)) {
    if (type === 'test:fail') console.error(data.name, data.details.error);
    continue;
  }

  if (data.skip) {
    skipped++;
    console.log(`SKIP ${data.name}`);
  } else if (data.todo) {
    todo++;
    console.log(`TODO ${data.name}`);
  } else if (type === 'test:fail') {
    failed++;
    console.error(`FAIL ${data.name}`, data.details.error);
  } else {
    passed++;
    console.log(`PASS ${data.name}`);
  }
}

console.log(`${scenarioId}：通过 ${passed}，失败 ${failed}，跳过 ${skipped}，待办 ${todo}。`);
if (!summary?.success) {
  console.error(`${scenarioId}：测试执行失败。`);
  process.exitCode = 1;
} else if (passed === 0) {
  console.error(`${scenarioId}：没有实际通过的匹配用例，请检查编号、测试文件和跳过状态。`);
  process.exitCode = 1;
}
