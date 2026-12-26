'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const express = require('express');
const { AppError, errorHandler } = require('../src/common/errors');
const { normalizeBodyError, reqIntPos, reqStr, reqCode } = require('../src/common/validate');

function validationError(field) {
  return (err) => err instanceof AppError && err.status === 400 && err.code === 'VALIDATION'
    && err.details.fields.includes(field);
}

test('reqIntPos accepts safe integers and trimmed decimal digits, preserves optional and zero rules', () => {
  assert.equal(reqIntPos({ id: ' 0042 ' }, 'id'), 42);
  assert.equal(reqIntPos({ id: Number.MAX_SAFE_INTEGER }, 'id'), Number.MAX_SAFE_INTEGER);
  assert.equal(reqIntPos({ id: '0' }, 'id', { allowZero: true }), 0);
  assert.equal(reqIntPos({ id: '   ' }, 'id', { optional: true }), undefined);
  assert.throws(() => reqIntPos({ id: 0 }, 'id'), validationError('id'));
  assert.throws(() => reqIntPos(null, 'id'), validationError('id'));
});

test('reqIntPos rejects coercion, non-decimal notation and unsafe integers', () => {
  for (const id of [true, false, [], [1], {}, -1, 1.2, '2.0', '1e3', '0xff', '9007199254740993', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => reqIntPos({ id }, 'id', { allowZero: true, optional: true }), validationError('id'));
  }
});

test('text fields preserve numeric codes and reject arrays, objects and booleans', () => {
  assert.equal(reqCode({ code: 123 }), '123');
  assert.equal(reqStr({ status: ' new ' }, 'status', { enum: ['new'] }), 'new');
  assert.equal(reqStr(undefined, 'note', { optional: true }), undefined);
  for (const code of [['A'], {}, false, true]) {
    assert.throws(() => reqCode({ code }), validationError('code'));
  }
});

// Feed the actual Express parsers in memory without loading the server or opening a socket.
test('body parser errors keep the API envelope and omit input data', async () => {
  assert.equal(normalizeBodyError.length, 4);
  for (const [parser, type, body, status] of [
    [express.json(), 'application/json', '{"private":', 400],
    [express.json({ limit: 2 }), 'application/json', '["private"]', 413],
    [express.raw({ limit: 2 }), 'application/octet-stream', 'private', 413],
    [express.json(), 'application/json; charset=ascii', '["private"]', 415],
  ]) {
    const req = Readable.from([Buffer.from(body)], { objectMode: false });
    req.headers = { 'content-type': type, 'content-length': String(Buffer.byteLength(body)) };
    const err = await new Promise((resolve) => parser(req, {}, resolve));
    assert.ok(err);
    const res = {
      status(code) { this.statusCode = code; return this; },
      json(payload) { return payload; },
    };
    const payload = normalizeBodyError(err, req, res, (mapped) => errorHandler(mapped, req, res, assert.fail));
    assert.equal(res.statusCode, status);
    assert.equal(payload.ok, false);
    assert.equal(payload.error.code, 'VALIDATION');
    assert.doesNotMatch(JSON.stringify(payload), /private/);
  }
});

test('other errors pass through unchanged', () => {
  const err = new Error('unexpected');
  assert.equal(normalizeBodyError(err, {}, {}, (e) => e), err);
});
