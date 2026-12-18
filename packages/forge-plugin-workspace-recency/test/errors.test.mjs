import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ERROR_CODES,
  MAX_FAILURE_MESSAGE_LENGTH,
  describeFailure,
  sanitizeFailureMessage,
  WorkspaceRecencyError,
} from '../src/errors.mjs';

test('sanitizeFailureMessage removes newlines, paths and opaque identifiers', () => {
  const raw = [
    'write failed at C:\\synthetic\\secret\\workspace\\file.json',
    'and /synthetic/secret/session.txt plus packages/private/module.mjs',
    'for \\\\server\\share\\file.bin and session sess_9f8e7d6c5b4a3210',
    'uuid 123e4567-e89b-12d3-a456-426614174000',
  ].join('\n');
  const sanitized = sanitizeFailureMessage(raw);
  assert.doesNotMatch(sanitized, /[\r\n\u0000-\u001f\u007f]/u);
  assert.doesNotMatch(sanitized, /synthetic|secret|file\.json|session\.txt|server|share|sess_9f8e7d6c5b4a3210|123e4567/u);
  assert.doesNotMatch(sanitized, /[\\/]/u);
  assert.match(sanitized, /write failed at <path>/u);
  assert.match(sanitized, /<id>/u);
  assert.ok(sanitized.length > 0);
});

test('sanitizeFailureMessage bounds long messages and trims whitespace', () => {
  const sanitized = sanitizeFailureMessage(`   ${'detail '.repeat(80)}  `);
  assert.ok(sanitized.length <= MAX_FAILURE_MESSAGE_LENGTH);
  assert.equal(sanitized.endsWith('…'), true);
  assert.equal(sanitizeFailureMessage(undefined), '');
  assert.equal(sanitizeFailureMessage(null), '');
});

test('describeFailure keeps unknown exception names and fixes the error code', () => {
  const error = Object.assign(new Error('durable write failed'), { name: 'HostStorageFailure' });
  const failure = describeFailure(error, ERROR_CODES.REORDER_FAILED);
  assert.deepEqual(failure, {
    code: ERROR_CODES.REORDER_FAILED,
    name: 'HostStorageFailure',
    message: 'durable write failed',
  });

  const object = describeFailure({ name: 'OpaqueHostError', message: 'failed at /synthetic/path/file' }, ERROR_CODES.REORDER_FAILED);
  assert.equal(object.name, 'OpaqueHostError');
  assert.equal(object.message, 'failed at <path>');
  assert.equal(object.code, ERROR_CODES.REORDER_FAILED);

  const primitive = describeFailure('raw failure', ERROR_CODES.REORDER_FAILED);
  assert.equal(primitive.name, 'Error');
  assert.equal(primitive.message, 'raw failure');

  const nameless = describeFailure(Object.assign(new Error('x'), { name: '' }), ERROR_CODES.REORDER_FAILED);
  assert.equal(nameless.name, 'Error');
  assert.deepEqual(describeFailure(null, ERROR_CODES.REORDER_FAILED), {
    code: ERROR_CODES.REORDER_FAILED,
    name: 'Error',
    message: '',
  });
});

test('WorkspaceRecencyError carries a fixed code and identifiable name', () => {
  const error = new WorkspaceRecencyError(ERROR_CODES.HOST_CAPABILITY_UNAVAILABLE, 'missing host capability');
  assert.equal(error.name, 'WorkspaceRecencyError');
  assert.equal(error.code, ERROR_CODES.HOST_CAPABILITY_UNAVAILABLE);
  assert.match(error.message, /missing host capability/u);
});
