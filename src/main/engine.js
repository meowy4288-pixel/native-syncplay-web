'use strict';

/**
 * Syncplay protocol engine (pure Node, no Electron imports).
 *
 * Speaks the official Syncplay line-delimited JSON protocol over TCP/TLS.
 * The engine owns:
 *   - connection + handshake (Hello/Set/List/State/Error/Chat)
 *   - ping / RTT / forward-delay estimation
 *   - remote playstate -> local action decisions (rate nudge, then seek)
 *   - local player snapshots -> outgoing State reports
 *
 * It is intentionally transport-agnostic on the player side: the host app
 * feeds `playerSample()` / `playerAction()` and listens for `apply` events.
 */

const net = require('node:net');
const tls = require('node:tls');
const { EventEmitter } = require('node:events');

const PROTOCOL_VERSION = '1.2.255'; // version field (1.2.X compatibility)
const REAL_VERSION = '1.7.7'; // realversion field
const PING_MOVING_AVERAGE_WEIGHT = 0.85;
const STATE_INTERVAL_MS = 1000;
const KEEPALIVE_MIN_MS = 1200;
const HARD_SEEK_DRIFT = 1.0; // playing: seek above this many seconds
const PAUSED_SEEK_DRIFT = 0.4;
const SOFT_DRIFT = 0.12; // playing: rate-nudge above this
const RATE_RESET_DRIFT = 0.06;
const SLOW_RATE = 0.95;
const FAST_RATE = 1.05;
const STALL_AFTER_S = 1.5;
const STALL_MIN_ADVANCE = 0.05;
const MAX_DRIFT_FOR_NUDGE = 3.0;

function nowSec() {
  return Date.now() / 1000;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Decide what to do with the local player given the authoritative remote state.
 *
 * Sign convention: drift = localPos - targetPos. Positive = we are ahead.
 * Exported for unit tests.
 */
function decideAction(local, remote, opts = {}) {
  const hardSeek = opts.hardSeek ?? HARD_SEEK_DRIFT;
  const pausedSeek = opts.pausedSeek ?? PAUSED_SEEK_DRIFT;
  const softDrift = opts.softDrift ?? SOFT_DRIFT;
  const resetDrift = opts.resetDrift ?? RATE_RESET_DRIFT;

  const localPaused = !!local.paused;
  const targetPaused = !!remote.paused;
  const drift = local.position - remote.position;
  const absDrift = Math.abs(drift);

  // While our player is buffering/stalled we cannot meaningfully chase the
  // remote position. Hold still; the host will resync when playback resumes.
  if (local.buffering && !targetPaused) {
    return { type: 'none', reason: 'buffering', drift };
  }

  if (targetPaused !== localPaused) {
    if (remote.doSeek || absDrift > pausedSeek) {
      return { type: 'pause+seek', drift, position: remote.position, paused: targetPaused, rate: 1 };
    }
    return { type: targetPaused ? 'pause' : 'play', drift, position: remote.position, paused: targetPaused, rate: 1 };
  }

  if (remote.doSeek) {
    return { type: 'seek', drift, position: remote.position, paused: targetPaused, rate: 1 };
  }

  if (targetPaused) {
    if (absDrift > pausedSeek) {
      return { type: 'seek', drift, position: remote.position, paused: true, rate: 1 };
    }
    return { type: 'none', drift };
  }

  if (absDrift > hardSeek) {
    return { type: 'seek', drift, position: remote.position, paused: false, rate: 1 };
  }

  if (absDrift > softDrift && absDrift <= MAX_DRIFT_FOR_NUDGE) {
    return {
      type: drift > 0 ? 'rate-slow' : 'rate-fast',
      drift,
      rate: drift > 0 ? SLOW_RATE : FAST_RATE,
    };
  }

  if (Math.abs((local.rate ?? 1) - 1) > 0.001 && absDrift < resetDrift) {
    return { type: 'rate-reset', drift, rate: 1 };
  }

  return { type: 'none', drift };
}

class PingTracker {
  constructor() {
    this.rtt = 0;
    this.avrRtt = 0;
    this.fd = 0;
  }

  /** Called with the echoed client timestamp and the server's own RTT value. */
  receive(clientTimestamp, serverRtt) {
    if (!clientTimestamp) return;
    const rtt = nowSec() - clientTimestamp;
    const senderRtt = Number(serverRtt) || 0;
    if (rtt < 0 || senderRtt < 0) return;
    this.rtt = rtt;
    if (!this.avrRtt) this.avrRtt = rtt;
    this.avrRtt = this.avrRtt * PING_MOVING_AVERAGE_WEIGHT + rtt * (1 - PING_MOVING_AVERAGE_WEIGHT);
    if (senderRtt < rtt) this.fd = this.avrRtt / 2 + (rtt - senderRtt);
    else this.fd = this.avrRtt / 2;
  }
}

class SyncplayEngine extends EventEmitter {
  constructor(options = {}) {
    super();
    this.settings = {
      host: 'syncplay.pl',
      port: 8995,
      tls: false,
      room: 'syncplay-web',
      username: 'user-' + Math.random().toString(36).slice(2, 8),
      password: '',
      ...(options.settings || {}),
    };
    this.roomName = this.settings.room;

    this.socket = null;
    this.buffer = '';
    this.wantConnected = false;
    this.connected = false; // TCP established
    this.logged = false; // Hello completed
    this.lastError = '';
    this.status = 'idle'; // idle | connecting | connected | reconnecting
    this.reconnectTimer = null;
    this.keepaliveTimer = null;
    this.reconnectDelay = 3000;

    this.ping = new PingTracker();
    this.pendingLatencyEcho = null;

    this.clientIgnore = 0;
    this.serverIgnore = 0;
    this.hadFirstState = false;

    this.global = { position: 0, paused: true, lastUpdate: 0, setBy: null };
    this.users = {}; // roomName -> username -> {file, isReady, controller, features}
    this.leader = null;
    this.leaderMode = false;

    this.local = null; // latest accepted sample
    this.localAt = 0; // seconds (engine clock) when sample was received
    this.localRate = 1;
    this.stall = { position: null, at: 0, stalled: false };
    this.lastFile = null;
    this.lastFileKey = null;
    this.lastStateSentAt = 0;
    this.lastAppliedAt = 0;
    this.lastDecision = { type: 'none', drift: 0 };
    this.applyCount = 0;
    this.seekCount = 0;
    this.nudgeCount = 0;
    this.leaderAnnounceTicks = 0;
    this.chatMessages = [];
  }

  // ---------------------------------------------------------------- connection

  updateSettings(patch = {}) {
    const next = { ...this.settings, ...patch };
    const requiresReconnect =
      this.logged &&
      (next.host !== this.settings.host ||
        Number(next.port) !== Number(this.settings.port) ||
        !!next.tls !== !!this.settings.tls ||
        next.username !== this.settings.username ||
        next.password !== this.settings.password ||
        next.room !== this.settings.room);
    this.settings = next;
    this.roomName = next.room;
    if (requiresReconnect && this.wantConnected) this.connect();
    this.emitState();
  }

  connect() {
    this.wantConnected = true;
    this.closeSocket();
    this.tlsPending = false;
    this.tlsStarted = false;
    this.lastError = '';
    this.status = 'connecting';
    this.logged = false;
    this.connected = false;
    this.hadFirstState = false;
    this.clientIgnore = 0;
    this.serverIgnore = 0;
    this.global = { position: 0, paused: true, lastUpdate: 0, setBy: null };
    this.users = {};
    this.leader = null;
    this.stall = { position: null, at: 0, stalled: false };
    this.lastFile = null;
    this.chatMessages = [];
    this.emitState();

    const { host, port, tls: useTls } = this.settings;
    this.log('info', `Connecting to ${useTls ? 'tls' : 'tcp'}://${host}:${port}`);

    let socket;
    try {
      // Always open a plain TCP socket first. Official Syncplay servers use
      // STARTTLS over the same port (default 8999): Hello-less TLS negotiation,
      // then the normal Hello. Direct TLS is kept as a compatibility fallback.
      socket = net.connect({ host, port: Number(port) });
    } catch (err) {
      this.fail(`Connect failed: ${err.message}`);
      return;
    }
    this.socket = socket;
    socket.setNoDelay(true);
    socket.setTimeout(15000, () => {
      this.fail('Connection timed out');
      socket.destroy();
    });

    socket.on('connect', () => {
      socket.setTimeout(0);
      this.connected = true;
      this.status = 'connected';
      this.reconnectDelay = 3000;
      if (this.settings.tls) {
        this.tlsPending = true;
        this.log('info', 'TCP connected, negotiating STARTTLS');
        this.send({ TLS: { startTLS: 'send' } });
      } else {
        this.log('info', 'TCP connected, sending Hello');
        this.sendHello();
      }
      this.startKeepalive();
      this.emitState();
    });

    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('error', (err) => {
      this.lastError = err.message || String(err);
      this.log('error', `Socket error: ${this.lastError}`);
    });
    socket.on('close', () => {
      const wasLogged = this.logged;
      this.connected = false;
      this.logged = false;
      this.status = 'idle';
      this.stopKeepalive();
      if (wasLogged) this.log('warn', 'Disconnected from server');
      this.emitState();
      if (this.wantConnected) this.scheduleReconnect();
    });
  }

  disconnect() {
    this.wantConnected = false;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.closeSocket();
    this.status = 'idle';
    this.connected = false;
    this.logged = false;
    this.lastError = '';
    this.emitState();
  }

  closeSocket() {
    this.stopKeepalive();
    if (this.socket) {
      const s = this.socket;
      this.socket = null;
      s.removeAllListeners();
      s.on('error', () => {});
      try {
        s.destroy();
      } catch {
        /* ignore */
      }
    }
    this.buffer = '';
  }

  scheduleReconnect() {
    clearTimeout(this.reconnectTimer);
    this.status = 'reconnecting';
    this.log('info', `Reconnecting in ${Math.round(this.reconnectDelay / 1000)}s`);
    this.emitState();
    this.reconnectTimer = setTimeout(() => {
      if (!this.wantConnected) return;
      this.connect();
    }, this.reconnectDelay);
    this.reconnectDelay = Math.min(this.reconnectDelay * 1.5, 15000);
  }

  startKeepalive() {
    this.stopKeepalive();
    this.keepaliveTimer = setInterval(() => {
      if (!this.logged) return;
      const age = Date.now() - this.lastStateSentAt;
      if (age >= KEEPALIVE_MIN_MS) this.sendState();
    }, STATE_INTERVAL_MS);
  }

  stopKeepalive() {
    clearInterval(this.keepaliveTimer);
    this.keepaliveTimer = null;
  }

  fail(message) {
    this.lastError = message;
    this.log('error', message);
    this.emitState();
    this.closeSocket();
    this.connected = false;
    this.logged = false;
    this.status = 'idle';
    if (this.wantConnected) this.scheduleReconnect();
  }

  // ------------------------------------------------------------------ protocol

  send(obj) {
    if (!this.socket || this.socket.destroyed) return false;
    const line = JSON.stringify(obj);
    try {
      this.socket.write(line + '\r\n');
      return true;
    } catch (err) {
      this.log('error', `Write failed: ${err.message}`);
      return false;
    }
  }

  sendHello() {
    const hello = {
      username: this.settings.username,
      room: { name: this.settings.room },
      version: PROTOCOL_VERSION,
      realversion: REAL_VERSION,
      features: {
        sharedPlaylists: false,
        chat: true,
        uiMode: 'GUI',
        featureList: true,
        readiness: true,
        managedRooms: false,
        persistentRooms: false,
      },
    };
    if (this.settings.password) hello.password = this.settings.password;
    this.send({ Hello: hello });
  }

  onData(chunk) {
    this.buffer += chunk.toString('utf8');
    // Accept both CRLF (official) and bare LF, in case a proxy rewrites lines.
    let index;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      let line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        this.log('warn', `Unparseable line: ${line.slice(0, 200)}`);
        continue;
      }
      try {
        this.handleMessage(message);
      } catch (err) {
        this.log('error', `Handler error: ${err.message}`);
      }
    }
    if (this.buffer.length > 1024 * 1024) {
      this.log('warn', 'Incoming buffer too large; dropping connection');
      this.buffer = '';
      if (this.socket) this.socket.destroy();
    }
  }

  handleMessage(message) {
    if (message.TLS) return this.handleTLS(message.TLS);
    if (message.Hello) return this.handleHello(message.Hello);
    if (message.Set) return this.handleSet(message.Set);
    if (message.List) return this.handleList(message.List);
    if (message.State) return this.handleState(message.State);
    if (message.Error) return this.handleError(message.Error);
    if (message.Chat) return this.handleChat(message.Chat);
  }

  handleTLS(message) {
    const answer = message.startTLS;
    if (answer === 'true') {
      if (!this.tlsPending || !this.socket || this.socket.destroyed) {
        this.log('warn', 'Unexpected STARTTLS response');
        return;
      }
      this.log('info', 'Server accepted STARTTLS, upgrading socket');
      this.upgradeToTls();
      return;
    }
    if (answer === 'false') {
      if (this.settings.tls) {
        this.fail('Server does not support TLS/STARTTLS');
      } else {
        this.sendHello();
      }
      return;
    }
  }

  upgradeToTls() {
    const plain = this.socket;
    this.tlsPending = false;
    // Detach plain-socket listeners before handing the socket to TLS; leaving
    // them attached can consume handshake bytes or double-handle close/error.
    plain.removeAllListeners('data');
    plain.removeAllListeners('error');
    plain.removeAllListeners('close');
    plain.removeAllListeners('timeout');
    try {
      const secure = tls.connect({
        socket: plain,
        servername: this.settings.host,
        rejectUnauthorized: true,
      });
      this.socket = secure;
      secure.setNoDelay(true);
      secure.setTimeout(15000, () => {
        if (this.tlsStarted) return;
        this.fail('TLS handshake timed out');
        secure.destroy();
      });
      secure.on('secureConnect', () => {
        if (this.socket !== secure) return;
        secure.setTimeout(0);
        this.tlsStarted = true;
        this.log('info', 'TLS established, sending Hello');
        this.sendHello();
        this.emitState();
      });
      secure.on('data', (chunk) => this.onData(chunk));
      secure.on('error', (err) => {
        this.lastError = err.message || String(err);
        this.log('error', `TLS error: ${this.lastError}`);
      });
      secure.on('close', () => {
        if (this.socket !== secure) return;
        const wasLogged = this.logged;
        this.connected = false;
        this.logged = false;
        this.status = 'idle';
        this.stopKeepalive();
        if (wasLogged) this.log('warn', 'Disconnected from server');
        this.emitState();
        if (this.wantConnected) this.scheduleReconnect();
      });
    } catch (err) {
      this.fail(`TLS upgrade failed: ${err.message}`);
    }
  }

  handleHello(hello) {
    if (hello.username) this.settings.username = hello.username;
    if (hello.room && hello.room.name) this.roomName = hello.room.name;
    this.logged = true;
    this.status = 'connected';
    this.lastError = '';
    this.hadFirstState = false;
    this.log('info', `Joined room "${this.roomName}" as "${this.settings.username}"`);
    this.send({ List: null });
    this.sendCurrentFile();
    if (this.leaderMode && this.leader) this.sendLeaderControl('set', this.leader);
    this.emitState();
  }

  handleSet(set) {
    if (set.room && set.room.name) {
      this.roomName = set.room.name;
    }
    if (set.file) {
      this.lastFile = set.file;
    }
    if (set.user) {
      let sawJoin = false;
      for (const [username, user] of Object.entries(set.user)) {
        const room = user.room && user.room.name ? user.room.name : this.roomName;
        if (!this.users[room]) this.users[room] = {};
        if (user.event && user.event.left) {
          delete this.users[room][username];
          if (this.leader === username) this.leader = null;
        } else {
          this.users[room][username] = {
            ...(this.users[room][username] || {}),
            file: user.file ?? this.users[room][username]?.file ?? null,
            controller: user.controller ?? this.users[room][username]?.controller ?? false,
          };
          if (user.event && user.event.joined) {
            this.users[room][username].isReady = null;
            sawJoin = true;
          }
        }
      }
      if (sawJoin && this.leaderMode && this.leader === this.settings.username) {
        this.sendLeaderControl('set', this.leader);
      }
    }
    if (set.ready) {
      const room = this.roomName;
      if (!this.users[room]) this.users[room] = {};
      const name = set.ready.username;
      if (name) {
        if (!this.users[room][name]) this.users[room][name] = {};
        this.users[room][name].isReady = !!set.ready.isReady;
      }
    }
    if (set.features && set.features.username) {
      const room = this.roomName;
      if (this.users[room] && this.users[room][set.features.username]) {
        this.users[room][set.features.username].features = set.features.features;
      }
    }
    this.emitState();
  }

  handleList(list) {
    this.users = {};
    for (const [room, roomUsers] of Object.entries(list || {})) {
      this.users[room] = {};
      for (const [username, user] of Object.entries(roomUsers || {})) {
        this.users[room][username] = {
          file: user.file && Object.keys(user.file).length ? user.file : null,
          controller: !!user.controller,
          isReady: user.isReady,
          features: user.features || {},
        };
      }
    }
    this.emitState();
  }

  handleError(error) {
    const message = error && error.message ? error.message : String(error);
    this.lastError = message;
    this.log('error', `Server error: ${message}`);
    this.emitState();
  }

  handleChat(chat) {
    const text = typeof chat === 'string' ? chat : chat && chat.message;
    const from = typeof chat === 'object' && chat ? (chat.username || chat.name || null) : null;
    if (typeof text !== 'string') return;

    // If the server is echoing back a message we just sent locally, do not create a
    // second chat entry for it. The local send already added a local:true entry with
    // the same text+from; the server echo would otherwise produce an identical-looking
    // second line in the renderer (the "typing alone looks like two people repeating
    // the message" bug). Refresh the local entry's timestamp so its time stays current.
    if (from && this.chatMessages.length) {
      const now = Date.now();
      const localHit = this.chatMessages.find(
        (m) => m.local && m.text === text && m.from === from && now - (m.at || 0) < 8000
      );
      if (localHit) {
        localHit.at = now;
        this.emitState();
        return;
      }
    }

    if (text.startsWith('__sw__:')) {
      let payload;
      try {
        payload = JSON.parse(text.slice('__sw__:'.length));
      } catch {
        return;
      }
      if (!payload || payload.type !== 'sw-leader') return;
      if (!this.leaderMode) return;
      if (payload.action === 'set') {
        this.leader = payload.target || null;
      } else if (payload.action === 'claim') {
        this.leader = payload.by || null;
      } else if (payload.action === 'pass' && payload.target) {
        this.leader = payload.target;
      } else if (payload.action === 'release') {
        if (this.leader === payload.by) this.leader = null;
      }
      this.emitState();
      return;
    }

    const msg = {
      at: Date.now(),
      from: from || 'unknown',
      text: text.slice(0, 500),
      local: false,
    };
    this.chatMessages.push(msg);
    if (this.chatMessages.length > 200) this.chatMessages.shift();
    this.emit('chat', msg);
    this.emitState();
  }

  sendChat(text) {
    if (!this.logged) return false;
    const clean = String(text || '').trim().slice(0, 500);
    if (!clean) return false;
    this.send({ Chat: clean });
    const msg = { at: Date.now(), from: this.settings.username, text: clean, local: true };
    this.chatMessages.push(msg);
    if (this.chatMessages.length > 200) this.chatMessages.shift();
    this.emit('chat', msg);
    this.emitState();
    return true;
  }

  // ------------------------------------------------------------------- ping

  handleState(state) {
    // Ignore bookkeeping comes first (official protocol order).
    if (state.ignoringOnTheFly) {
      const ignore = state.ignoringOnTheFly;
      if (ignore.server !== undefined) {
        this.serverIgnore = ignore.server;
        this.clientIgnore = 0;
      } else if (ignore.client !== undefined && ignore.client === this.clientIgnore) {
        this.clientIgnore = 0;
      }
    }

    let messageAge = 0;
    if (state.ping) {
      if (state.ping.latencyCalculation) {
        this.pendingLatencyEcho = state.ping.latencyCalculation;
      }
      if (state.ping.clientLatencyCalculation) {
        this.ping.receive(state.ping.clientLatencyCalculation, state.ping.serverRtt);
      }
      messageAge = this.ping.fd;
    }

    if (state.playstate && state.playstate.paused !== undefined) {
      this.applyRemotePlaystate(state.playstate, messageAge);
    }

    // Official clients answer every server State with their own State.
    const echo = this.pendingLatencyEcho;
    this.pendingLatencyEcho = null;
    this.sendState(false, null, echo);
    this.emitState();
  }

  applyRemotePlaystate(playstate, messageAge) {
    const paused = !!playstate.paused;
    let target = Number(playstate.position) || 0;
    if (!paused) target += messageAge;
    const setBy = playstate.setBy || null;
    const doSeek = !!playstate.doSeek;

    this.global = { position: target, paused, lastUpdate: nowSec(), setBy };
    if (!this.hadFirstState) this.hadFirstState = true;

    // Our own just-sent change is still in flight; don't fight the echo.
    if (this.clientIgnore > 0) return;

    const local = this.localPlayback();
    if (!local) return;

    // Our own change coming back: it is already applied locally.
    if (setBy && setBy === this.settings.username && !doSeek) {
      const drift = Math.abs(local.position - target);
      if (drift < HARD_SEEK_DRIFT) return;
    }

    const decision = decideAction(local, { position: target, paused, doSeek });
    this.lastDecision = decision;
    if (decision.type === 'none') return;

    this.applyCount += 1;
    if (decision.type === 'seek' || decision.type === 'pause+seek') this.seekCount += 1;
    if (decision.type === 'rate-slow' || decision.type === 'rate-fast') this.nudgeCount += 1;
    this.lastAppliedAt = nowSec();

    this.emit('apply', {
      type: decision.type,
      drift: decision.drift,
      position: ['seek', 'pause+seek', 'pause', 'play', 'resync'].includes(decision.type)
        ? decision.position ?? target
        : null,
      paused: decision.paused ?? paused,
      rate: decision.rate ?? 1,
      force: !!doSeek,
      source: 'remote',
    });

    // Optimistically track the target so our next report matches.
    if (decision.type === 'rate-slow' || decision.type === 'rate-fast' || decision.type === 'rate-reset') {
      this.localRate = decision.rate ?? 1;
      if (this.local) this.local.rate = this.localRate;
    } else {
      this.local = {
        ...(this.local || {}),
        position: decision.position ?? target,
        paused: decision.paused ?? paused,
        buffering: false,
        rate: decision.rate ?? 1,
      };
      this.localAt = nowSec();
      this.localRate = decision.rate ?? 1;
    }
  }

  // ------------------------------------------------------------ local player

  /** Latest local playback, extrapolated to "now". */
  localPlayback() {
    if (!this.local) return null;
    const elapsed = Math.max(0, nowSec() - this.localAt);
    const rate = this.localRate || 1;
    let position = this.local.position;
    if (!this.local.paused && !this.local.buffering) position += elapsed * rate;
    if (Number.isFinite(this.local.duration) && this.local.duration > 0) {
      position = clamp(position, 0, this.local.duration);
    }
    return {
      position,
      paused: !!this.local.paused,
      buffering: !!this.local.buffering,
      rate,
      duration: this.local.duration,
      mediaKey: this.local.mediaKey,
    };
  }

  /**
   * Feed a player snapshot from the page adapter (about 4x/second).
   * `sample` = { position, paused, buffering, duration, rate, mediaKey, title, src }
   */
  playerSample(sample) {
    if (!sample || !Number.isFinite(sample.position)) return;
    const at = Number.isFinite(sample.at) ? sample.at / 1000 : nowSec();
    const wasBuffering = !!(this.local && this.local.buffering);
    this.local = {
      position: sample.position,
      paused: !!sample.paused,
      buffering: !!sample.buffering,
      duration: Number(sample.duration) || 0,
      readyState: Number(sample.readyState) || 0,
      seekableEnd: Number(sample.seekableEnd) || 0,
      rate: Number(sample.rate) || 1,
      mediaKey: sample.mediaKey || '',
      title: sample.title || '',
      src: sample.src || '',
    };
    this.localAt = at;
    this.localRate = this.local.rate;

    // Stall detection: playing but the clock is not moving.
    const pos = sample.position;
    if (!sample.paused && !sample.buffering) {
      if (this.stall.position === null) {
        this.stall = { position: pos, at, stalled: false };
      } else {
        const advanced = Math.abs(pos - this.stall.position);
        const elapsed = at - this.stall.at;
        if (elapsed >= STALL_AFTER_S) {
          if (advanced < STALL_MIN_ADVANCE) {
            if (!this.stall.stalled) {
              this.stall.stalled = true;
              this.log('warn', 'Local playback stalled (buffering?) - holding reports');
            }
          } else {
            const wasStalled = this.stall.stalled;
            this.stall = { position: pos, at, stalled: false };
            if (wasStalled) {
              this.log('info', 'Local playback resumed - resyncing');
              if (this.logged) this.resync('resume');
            }
          }
        }
      }
    } else {
      this.stall = { position: pos, at, stalled: false };
    }

    if (wasBuffering && !this.local.buffering && this.logged) {
      const localNow = this.localPlayback();
      const drift = Math.abs(localNow.position - this.getGlobalPosition());
      if (drift > 0.3 || localNow.paused !== this.global.paused) this.resync('buffer-end');
    }

    this.maybeSendFile();
    this.emitState();
  }

  isLocallyStalled() {
    return !!(this.local && (this.local.buffering || this.stall.stalled));
  }

  /** Called when the active video/frame goes away (navigation, SPA swap). */
  playerDetached() {
    this.local = null;
    this.localAt = 0;
    this.localRate = 1;
    this.stall = { position: null, at: 0, stalled: false };
    this.lastFileKey = null;
    this.emitState();
  }

  /**
   * Feed an explicit user action (play/pause/seek) from the adapter.
   * Sends a state change immediately and waits for the server echo before
   * accepting further remote states (ignoringOnTheFly).
   */
  playerAction(action, sample) {
    if (sample) this.playerSample(sample);
    if (!this.logged) return;
    if (this.leaderMode && this.leader && this.leader !== this.settings.username) {
      this.log('warn', `Not driving: ${this.leader} is the current leader`);
      return;
    }
    const doSeek = action === 'seek';
    this.sendState(true, doSeek);
  }

  resync(reason = 'manual') {
    if (!this.logged) return;
    const local = this.localPlayback();
    if (!local) return;
    const target = this.getGlobalPosition();
    this.emit('apply', {
      type: 'resync',
      position: target,
      paused: this.global.paused,
      rate: 1,
      force: true,
      reason,
    });
    this.lastAppliedAt = nowSec();
    this.local = {
      ...(this.local || {}),
      position: target,
      paused: this.global.paused,
      buffering: false,
      rate: 1,
    };
    this.localAt = nowSec();
    this.localRate = 1;
    this.sendState(true, true, null, { position: target, paused: this.global.paused });
  }

  getGlobalPosition() {
    if (!this.global.lastUpdate) return 0;
    let position = this.global.position;
    if (!this.global.paused) position += nowSec() - this.global.lastUpdate;
    return position;
  }

  maybeSendFile() {
    if (!this.logged || !this.local) return;
    const readyState = this.local.readyState ?? 1;
    if (readyState < 2) return; // wait for media metadata (real duration)
    const duration = Math.round((Number(this.local.duration) || 0) * 1000) / 1000;
    const name = (this.local.title || this.local.src || 'web-video').slice(0, 200);
    const key = `${name}|${duration}|${this.local.mediaKey}`;
    if (key === this.lastFileKey) return;
    this.lastFileKey = key;
    const file = { name, duration, size: 0 };
    this.lastFile = file;
    this.log('info', `Announcing file: ${name} (${duration}s)`);
    this.send({ Set: { file } });
  }

  sendCurrentFile() {
    if (!this.local) return;
    const readyState = this.local.readyState ?? 1;
    if (readyState < 2) return;
    const duration = Math.round((Number(this.local.duration) || 0) * 1000) / 1000;
    const name = (this.local.title || this.local.src || 'web-video').slice(0, 200);
    this.lastFileKey = `${name}|${duration}|${this.local.mediaKey}`;
    this.lastFile = { name, duration, size: 0 };
    this.send({ Set: { file: this.lastFile } });
  }

  sendReady(isReady) {
    if (!this.logged) return;
    this.send({ Set: { ready: { isReady: !!isReady, manuallyInitiated: true } } });
  }

  // ------------------------------------------------------------------ states

  sendState(stateChange = false, doSeek = null, latencyEcho = null, override = null) {
    if (!this.logged) return;
    const state = { ping: {} };

    // Official rule: include playstate unless we are waiting for our own
    // state-change echo (and the server is not overriding us).
    const canReport = this.clientIgnore === 0 || this.serverIgnore !== 0;
    const local = override || this.localPlayback();
    const stalled = !override && this.isLocallyStalled();

    let playstate = null;
    if (canReport && local) {
      if (!stalled) {
        playstate = { position: local.position, paused: local.paused };
      } else if (local.paused) {
        // A paused buffering player is still authoritative about being paused.
        playstate = { position: local.position, paused: true };
      }
      if (playstate && doSeek) playstate.doSeek = true;
    }
    if (playstate) state.playstate = playstate;

    if (latencyEcho) state.ping.latencyCalculation = latencyEcho;
    state.ping.clientLatencyCalculation = nowSec();
    state.ping.clientRtt = this.ping.rtt;

    if (stateChange) this.clientIgnore += 1;
    if (this.serverIgnore || this.clientIgnore) {
      state.ignoringOnTheFly = {};
      if (this.serverIgnore) {
        state.ignoringOnTheFly.server = this.serverIgnore;
        this.serverIgnore = 0;
      }
      if (this.clientIgnore) state.ignoringOnTheFly.client = this.clientIgnore;
    }

    this.send({ State: state });
    this.lastStateSentAt = Date.now();

    if (this.leaderMode && this.leader === this.settings.username) {
      this.leaderAnnounceTicks = (this.leaderAnnounceTicks + 1) % 10;
      if (this.leaderAnnounceTicks === 0) this.sendLeaderControl('set', this.leader);
    }
  }

  // ------------------------------------------------------------------ leader

  setLeaderMode(enabled) {
    this.leaderMode = !!enabled;
    if (!this.leaderMode) this.leader = null;
    this.emitState();
  }

  claimLeader() {
    if (!this.logged) return;
    this.leader = this.settings.username;
    this.sendLeaderControl('claim');
    this.emitState();
  }

  passLeader(target) {
    if (!this.logged || this.leader !== this.settings.username || !target) return;
    this.leader = target;
    this.sendLeaderControl('pass', target);
    this.emitState();
  }

  releaseLeader() {
    if (!this.logged || this.leader !== this.settings.username) return;
    this.leader = null;
    this.sendLeaderControl('release');
    this.emitState();
  }

  sendLeaderControl(action, target = null) {
    const payload = { type: 'sw-leader', action, by: this.settings.username, target, ts: Date.now() };
    this.send({ Chat: '__sw__:' + JSON.stringify(payload) });
  }

  // ------------------------------------------------------------------ output

  log(level, message) {
    this.emit('log', { level, message, ts: Date.now() });
  }

  snapshot() {
    const roomUsers = this.users[this.roomName] || {};
    return {
      status: this.status,
      connected: this.connected,
      logged: this.logged,
      lastError: this.lastError,
      settings: { ...this.settings, password: this.settings.password ? '***' : '' },
      room: this.roomName,
      users: Object.entries(roomUsers).map(([name, user]) => ({
        name,
        isReady: user.isReady,
        controller: !!user.controller,
        file: user.file || null,
        isMe: name === this.settings.username,
      })),
      leader: this.leader,
      leaderMode: this.leaderMode,
      global: { position: this.getGlobalPosition(), paused: this.global.paused, setBy: this.global.setBy },
      local: this.localPlayback(),
      stalled: this.isLocallyStalled(),
      ping: { rtt: this.ping.rtt, avrRtt: this.ping.avrRtt, fd: this.ping.fd },
      file: this.lastFile,
      stats: {
        applies: this.applyCount,
        seeks: this.seekCount,
        nudges: this.nudgeCount,
        decision: this.lastDecision,
      },
      clientIgnore: this.clientIgnore,
      chat: this.chatMessages.slice(-100),
    };
  }

  emitState() {
    this.emit('state', this.snapshot());
  }
}

module.exports = {
  SyncplayEngine,
  PingTracker,
  decideAction,
  PROTOCOL_VERSION,
  REAL_VERSION,
  HARD_SEEK_DRIFT,
  PAUSED_SEEK_DRIFT,
  SOFT_DRIFT,
};
