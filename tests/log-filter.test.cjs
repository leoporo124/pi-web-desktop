'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { filterLogs, levelOptions } = require('../frontend/src/utils/log-filter.ts');

const text = '[INFO] ready\n[WARN] one\n[WARNING] two\n[ERROR] failure\n[FATAL] fatal\nPi Web listening\n[None] original stdout\n';

test('log levels use Chinese labels without changing filter values', () => {
  assert.deepEqual(levelOptions.map(option => option.label), ['全部', '信息', '警告', '错误', '致命', '无级别']);
  assert.deepEqual(levelOptions.map(option => option.value), ['ALL', 'INFO', 'WARN', 'ERROR', 'FATAL', 'None']);
});

test('log filter preserves all output and matches levels including warning aliases', () => {
  assert.equal(filterLogs(text, 'ALL'), text);
  assert.equal(filterLogs(text, 'unexpected'), text);
  assert.equal(filterLogs(text, 'WARN'), '[WARN] one\n[WARNING] two');
  for (const level of ['INFO', 'ERROR', 'FATAL']) assert.equal(filterLogs(text, level), text.split('\n').find(line => line.startsWith(`[${level}]`)));
  assert.equal(filterLogs('[warning] lowercase', 'WARN'), '[warning] lowercase');
});

test('no-level filter includes raw upstream output as well as legacy None tags', () => {
  assert.equal(filterLogs(text, 'None'), 'Pi Web listening\n[None] original stdout');
  assert.equal(filterLogs('', 'None'), '');
  assert.equal(filterLogs('just text\n[plugin] raw message', 'None'), 'just text\n[plugin] raw message');
});
