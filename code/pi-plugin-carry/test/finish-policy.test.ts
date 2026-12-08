import assert from 'node:assert/strict';
import test from 'node:test';
import {isFinalSuccessfulToolCall} from '../finish-policy.ts';

const finish = {name: 'carry_memory_finish'};
const read = {name: 'carry_memory_read'};
const result = (toolName: string, isError = false) => ({toolName, isError});

test('accepts one successful finish as the final tool call', () => {
  assert.equal(isFinalSuccessfulToolCall(
    [read, finish],
    [result('carry_memory_read'), result('carry_memory_finish')],
    'carry_memory_finish',
  ), true);
});

test('rejects any tool call after finish', () => {
  assert.equal(isFinalSuccessfulToolCall(
    [finish, read],
    [result('carry_memory_finish'), result('carry_memory_read')],
    'carry_memory_finish',
  ), false);
});

test('rejects duplicate finish calls', () => {
  assert.equal(isFinalSuccessfulToolCall(
    [finish, finish],
    [result('carry_memory_finish'), result('carry_memory_finish')],
    'carry_memory_finish',
  ), false);
});

test('rejects a failed finish result', () => {
  assert.equal(isFinalSuccessfulToolCall(
    [finish],
    [result('carry_memory_finish', true)],
    'carry_memory_finish',
  ), false);
});

test('rejects a missing tool result', () => {
  assert.equal(isFinalSuccessfulToolCall(
    [read, finish],
    [result('carry_memory_read')],
    'carry_memory_finish',
  ), false);
});

test('rejects a turn without finish', () => {
  assert.equal(isFinalSuccessfulToolCall(
    [read],
    [result('carry_memory_read')],
    'carry_memory_finish',
  ), false);
});
