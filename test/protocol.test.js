'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { FakeSyncplayServer } = require('./fake-server');
const { SyncplayEngine, PingTracker } = require('../src/main/engine');

function waitForState(engine, predicate, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      engine.off('state', handler);
      reject(new Error('Timed out waiting for engine state'));
    }, timeout);
    const handler = (state) => {
      if (!predicate(state)) return;
      clearTimeout(timer);
      engine.off('state', handler);
      resolve(state);
    };
    engine.on('state', handler);
  });
}

function waitForApply(engine, predicate, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      engine.off('apply', handler);
      reject(new Error('Timed out waiting for apply'));
    }, timeout);
    const handler = (payload) => {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      engine.off('apply', handler);
      resolve(payload);
    };
    engine.on('apply', handler);
  });
}

test('handshake: sends Hello and announces the current file', async (t) => {
  const server = new FakeSyncplayServer();
  const port = await server.start();
  const engine = new SyncplayEngine({
    settings: { host: '127.0.0.1', port, username: 'alice', room: 'room-a', password: '' },
  });
  t.after(async () => {
    engine.disconnect();
    await server.stop();
  });

  engine.connect();
  await waitForState(engine, (state) => state.logged);

  const hello = await server.waitForMessage((m) => m.Hello);
  assert.equal(hello.Hello.username, 'alice');
  assert.equal(hello.Hello.room.name, 'room-a');
  assert.equal(hello.Hello.version, '1.2.255');
  assert.equal(hello.Hello.realversion, '1.7.7');
  assert.equal(hello.Hello.features.readiness, true);

  engine.playerSample({
    position: 12.5,
    paused: true,
    buffering: false,
    duration: 120,
    rate: 1,
    title: 'Test Video',
    mediaKey: 'test-key',
    readyState: 4,
    seekableEnd: 120,
  });

  const setFile = await server.waitForMessage((m) => m.Set && m.Set.file, 5000);
  assert.equal(setFile.Set.file.name, 'Test Video');
  assert.equal(setFile.Set.file.duration, 120);
  assert.equal(setFile.Set.file.size, 0);

  const list = await server.waitForMessage((m) => m.List !== undefined);
  assert.ok(list);
});

test('remote pause+seek is applied to the player', async (t) => {
  const server = new FakeSyncplayServer();
  const port = await server.start();
  const engine = new SyncplayEngine({
    settings: { host: '127.0.0.1', port, username: 'bob', room: 'room-b' },
  });
  t.after(async () => {
    engine.disconnect();
    await server.stop();
  });

  engine.connect();
  await waitForState(engine, (state) => state.logged);

  engine.playerSample({
    position: 30,
    paused: false,
    buffering: false,
    duration: 300,
    rate: 1,
    title: 'Movie',
    mediaKey: 'movie',
  });

  const applied = waitForApply(engine, (payload) => payload.type === 'pause+seek');
  server.pushState({ position: 10, paused: true, setBy: 'alice' });
  const payload = await applied;
  assert.equal(payload.paused, true);
  assert.equal(payload.position, 10);
});

test('playing drift nudges rate instead of seeking', async (t) => {
  const server = new FakeSyncplayServer();
  const port = await server.start();
  const engine = new SyncplayEngine({
    settings: { host: '127.0.0.1', port, username: 'carol', room: 'room-c' },
  });
  t.after(async () => {
    engine.disconnect();
    await server.stop();
  });

  engine.connect();
  await waitForState(engine, (state) => state.logged);

  engine.playerSample({
    position: 100.6,
    paused: false,
    buffering: false,
    duration: 300,
    rate: 1,
    title: 'Movie',
    mediaKey: 'movie',
  });

  const applied = waitForApply(engine, (payload) => payload.type === 'rate-slow');
  server.pushState({ position: 100, paused: false, setBy: 'alice' });
  const payload = await applied;
  assert.ok(payload.rate < 1);
  assert.equal(payload.position, null);
});

test('buffering player does not drag the room backwards', async (t) => {
  const server = new FakeSyncplayServer();
  const port = await server.start();
  const engine = new SyncplayEngine({
    settings: { host: '127.0.0.1', port, username: 'dave', room: 'room-d' },
  });
  t.after(async () => {
    engine.disconnect();
    await server.stop();
  });

  engine.connect();
  await waitForState(engine, (state) => state.logged);

  // Playing sample, then a stalled/buffering sample at the same position.
  engine.playerSample({ position: 50, paused: false, buffering: false, duration: 300, rate: 1, title: 'M', mediaKey: 'm' });
  await new Promise((r) => setTimeout(r, 50));
  engine.playerSample({ position: 50, paused: false, buffering: true, duration: 300, rate: 1, title: 'M', mediaKey: 'm' });

  // Ask for a state report; while buffering it must contain ping but no playstate.
  engine.sendState(false);
  const stateMessage = await server.waitForMessage((m) => m.State && m.State.ping);
  assert.equal(stateMessage.State.playstate, undefined);
});

test('PingTracker computes RTT and forward delay', () => {
  const tracker = new PingTracker();
  const sentAt = Date.now() / 1000 - 0.05; // 50 ms ago
  tracker.receive(sentAt, 0.01);
  assert.ok(tracker.rtt >= 0.04 && tracker.rtt <= 0.2, `rtt=${tracker.rtt}`);
  assert.ok(tracker.fd > 0);
  assert.ok(tracker.fd <= tracker.avrRtt / 2 + tracker.rtt + 1e-6);
});
