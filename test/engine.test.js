'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { decideAction, SOFT_DRIFT, HARD_SEEK_DRIFT } = require('../src/main/engine');

const playing = (position, extra = {}) => ({ position, paused: false, buffering: false, rate: 1, ...extra });
const paused = (position, extra = {}) => ({ position, paused: true, buffering: false, rate: 1, ...extra });

test('pause change applies even with tiny drift', () => {
  const action = decideAction(playing(10), { position: 10.05, paused: true, doSeek: false });
  assert.equal(action.type, 'pause');
  assert.equal(action.paused, true);
});

test('play change applies', () => {
  const action = decideAction(paused(10), { position: 10.2, paused: false, doSeek: false });
  assert.equal(action.type, 'play');
  assert.equal(action.paused, false);
});

test('pause change with big drift seeks as well', () => {
  const action = decideAction(playing(10), { position: 20, paused: true, doSeek: false });
  assert.equal(action.type, 'pause+seek');
  assert.equal(action.position, 20);
});

test('large drift while playing hard-seeks', () => {
  const action = decideAction(playing(10), { position: 10 + HARD_SEEK_DRIFT + 0.2, paused: false, doSeek: false });
  assert.equal(action.type, 'seek');
  assert.equal(action.position, 11.2);
});

test('explicit doSeek always seeks', () => {
  const action = decideAction(playing(10), { position: 10.05, paused: false, doSeek: true });
  assert.equal(action.type, 'seek');
});

test('small positive drift slows down', () => {
  const action = decideAction(playing(10.5), { position: 10, paused: false, doSeek: false });
  assert.equal(action.type, 'rate-slow');
  assert.ok(action.rate < 1);
});

test('small negative drift speeds up', () => {
  const action = decideAction(playing(9.5), { position: 10, paused: false, doSeek: false });
  assert.equal(action.type, 'rate-fast');
  assert.ok(action.rate > 1);
});

test('drift inside soft threshold does nothing', () => {
  const action = decideAction(playing(10.05), { position: 10, paused: false, doSeek: false });
  assert.equal(action.type, 'none');
});

test('rate is reset once converged', () => {
  const action = decideAction(playing(10.02, { rate: 0.95 }), { position: 10, paused: false, doSeek: false });
  assert.equal(action.type, 'rate-reset');
  assert.equal(action.rate, 1);
});

test('buffering player holds while remote plays', () => {
  const action = decideAction(
    { position: 5, paused: false, buffering: true, rate: 1 },
    { position: 20, paused: false, doSeek: false }
  );
  assert.equal(action.type, 'none');
  assert.equal(action.reason, 'buffering');
});

test('buffering player still obeys a remote pause', () => {
  const action = decideAction(
    { position: 5, paused: false, buffering: true, rate: 1 },
    { position: 5, paused: true, doSeek: false }
  );
  assert.equal(action.type, 'pause');
});

test('paused player seeks when far from paused target', () => {
  const action = decideAction(paused(5), { position: 9, paused: true, doSeek: false });
  assert.equal(action.type, 'seek');
  assert.equal(action.position, 9);
});

test('moderate drift uses a rate nudge rather than a seek', () => {
  const action = decideAction(playing(9.8), { position: 10, paused: false, doSeek: false });
  assert.equal(action.type, 'rate-fast');
  assert.ok(action.rate > 1);
});
