'use strict';

/**
 * Minimal fake Syncplay server for offline protocol tests.
 * Implements Hello / List / Set / State framing, but never auto-replies to
 * client State messages (the real server pushes state on a timer instead).
 */

const net = require('node:net');

class FakeSyncplayServer {
  constructor() {
    this.server = null;
    this.port = 0;
    this.clients = new Set();
    this.messages = [];
    this.playstate = { position: 0, paused: true, doSeek: false, setBy: 'server' };
    this.ping = null;
    this.waiters = [];
  }

  async start() {
    this.server = net.createServer((socket) => this.onClient(socket));
    await new Promise((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = this.server.address().port;
    return this.port;
  }

  async stop() {
    for (const client of this.clients) client.destroy();
    this.clients.clear();
    if (this.server) await new Promise((resolve) => this.server.close(resolve));
    this.server = null;
  }

  onClient(socket) {
    socket.buffer = '';
    this.clients.add(socket);
    socket.on('data', (chunk) => {
      socket.buffer += chunk.toString('utf8');
      let index;
      while ((index = socket.buffer.indexOf('\n')) >= 0) {
        let line = socket.buffer.slice(0, index);
        socket.buffer = socket.buffer.slice(index + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (!line.trim()) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        this.handle(socket, message);
      }
    });
    socket.on('error', () => {});
  }

  handle(socket, message) {
    this.messages.push(message);
    this.notifyWaiters(message);

    if (message.Hello) {
      socket.username = message.Hello.username;
      socket.room = message.Hello.room && message.Hello.room.name;
      this.send(socket, {
        Hello: {
          username: message.Hello.username,
          room: { name: socket.room || 'default' },
          version: '1.7.7',
          motd: 'fake server',
          features: { chat: true, readiness: true, managedRooms: true },
        },
      });
      this.send(socket, { List: {} });
      return;
    }

    if (message.Set) {
      // Echo the set back to every client, like a real server broadcast.
      this.broadcast({ Set: message.Set });
      return;
    }

    // State: record only. Tests drive state explicitly via pushState().
  }

  send(socket, message) {
    if (!socket.destroyed) socket.write(JSON.stringify(message) + '\r\n');
  }

  broadcast(message) {
    for (const client of this.clients) this.send(client, message);
  }

  pushState(playstate = {}, ping = null) {
    this.playstate = { ...this.playstate, ...playstate };
    const state = { playstate: { ...this.playstate } };
    if (ping) state.ping = ping;
    else state.ping = { latencyCalculation: Date.now() / 1000 };
    this.broadcast({ State: state });
  }

  waitForMessage(predicate, timeout = 2000) {
    const existing = this.messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.resolve !== wrapped);
        reject(new Error('Timed out waiting for server message'));
      }, timeout);
      const wrapped = (message) => {
        if (!predicate(message)) return false;
        clearTimeout(timer);
        this.waiters = this.waiters.filter((w) => w.resolve !== wrapped);
        resolve(message);
        return true;
      };
      this.waiters.push({ resolve: wrapped });
    });
  }

  notifyWaiters(message) {
    for (const waiter of [...this.waiters]) waiter.resolve(message);
  }
}

module.exports = { FakeSyncplayServer };
