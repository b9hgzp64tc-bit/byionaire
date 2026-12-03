'use strict';
// Who Wants To Be A BYIONAIRE – game engine, HTTP and sockets.
// All state lives in memory (the `games` Map). Restarting the server wipes games in progress.

const path = require('path');
const fs = require('fs');
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

// ---------- Config ----------
// Optional settings.json next to server.js (handy when running from a laptop). Real environment variables win.
const SETTINGS_KEYS = ['PORT', 'HOST_PASSWORD', 'ANSWER_SECONDS', 'READ_SECONDS', 'ROUND_SECONDS', 'SHUFFLE_QUESTIONS', 'SHUFFLE_ANSWERS', 'AUTO_ADVANCE', 'REVEAL_SECONDS', 'BOARD_SECONDS',
  'PUBLIC_URL', 'MAX_PLAYERS', 'WIFI_NAME', 'WIFI_PASSWORD'];
(function loadSettings() {
  const file = path.join(__dirname, 'settings.json');
  if (!fs.existsSync(file)) return;
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { console.error(`settings.json could not be read: ${e.message}`); process.exit(1); }
  for (const k of SETTINGS_KEYS) {
    if (data[k] !== undefined && data[k] !== null && data[k] !== '' && process.env[k] === undefined) process.env[k] = String(data[k]);
  }
})();

const PORT = Number(process.env.PORT) || 3000;
const HOST_PASSWORD = process.env.HOST_PASSWORD || 'byionaire';
const ANSWER_SECONDS = Number(process.env.ANSWER_SECONDS) || 20;
const READ_SECONDS = numEnv('READ_SECONDS', 4);
const ROUND_SECONDS = numEnv('ROUND_SECONDS', 5);
// Both on unless set to 0/false/no/off. Answer shuffling matters: in questions.json the right answer is rarely C or D.
const onUnlessOff = name => !/^(0|false|no|off)$/i.test(process.env[name] || '');
const SHUFFLE_QUESTIONS = onUnlessOff('SHUFFLE_QUESTIONS');
const SHUFFLE_ANSWERS = onUnlessOff('SHUFFLE_ANSWERS');
// Auto mode: after a reveal, show the answer for REVEAL_SECONDS, then the leaderboard for BOARD_SECONDS, then carry on.
// This is the starting setting for new games; the host can switch it on/off at any time.
const AUTO_ADVANCE = onUnlessOff('AUTO_ADVANCE');
const REVEAL_SECONDS = numEnv('REVEAL_SECONDS', 7);
const BOARD_SECONDS = numEnv('BOARD_SECONDS', 8);
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const MAX_PLAYERS = Number(process.env.MAX_PLAYERS) || 300;
const WIFI_NAME = process.env.WIFI_NAME || '';
const WIFI_PASSWORD = process.env.WIFI_PASSWORD || '';
const QUESTIONS_FILE = process.env.QUESTIONS_FILE || path.join(__dirname, 'questions.json');

// ---------- Scoring ----------
const MAX_POINTS = 1000;        // instant correct answer
const MIN_POINTS = 500;         // correct answer on the buzzer
const STREAK_STEP = 100;        // +100 × (streak − 1)
const STREAK_CAP = 500;
const ALL_ANSWERED_DELAY = 600; // ms pause before reveal once everyone has answered
const GAME_TTL_MS = 8 * 60 * 60 * 1000;

function numEnv(name, def) {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : def;
}

// ---------- Questions ----------
function loadQuestions(file) {
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { throw new Error(`questions.json could not be read: ${e.message}`); }
  if (!Array.isArray(data) || data.length === 0) throw new Error('questions.json must be a non-empty array');
  let seenDouble = false;
  data.forEach((q, i) => {
    const where = `question ${i + 1}`;
    if (!q || typeof q !== 'object') throw new Error(`${where}: must be an object`);
    if (typeof q.question !== 'string' || !q.question.trim()) throw new Error(`${where}: "question" is missing`);
    if (q.category !== undefined && typeof q.category !== 'string') throw new Error(`${where}: "category" must be text`);
    if (q.round !== undefined && (typeof q.round !== 'string' || !q.round.trim())) throw new Error(`${where}: "round" must be text`);
    if (!Array.isArray(q.answers) || q.answers.length !== 4 || q.answers.some(a => typeof a !== 'string' || !a.trim()))
      throw new Error(`${where}: needs exactly 4 non-empty answers`);
    if (new Set(q.answers.map(a => a.trim().toLowerCase())).size !== 4) throw new Error(`${where}: answers must be different`);
    if (!Number.isInteger(q.correct) || q.correct < 0 || q.correct > 3) throw new Error(`${where}: "correct" must be 0–3`);
    if (q.time !== undefined && (!Number.isFinite(q.time) || q.time < 5 || q.time > 120)) throw new Error(`${where}: "time" must be 5–120 seconds`);
    if (q.double !== undefined && typeof q.double !== 'boolean') throw new Error(`${where}: "double" must be true or false`);
    if (q.double) seenDouble = true;
    else if (seenDouble) throw new Error(`${where}: double questions must come last`);
  });
  // Rounds must be contiguous blocks
  const order = [];
  data.forEach(q => { const r = q.round || 'The Quiz'; if (order[order.length - 1] !== r) order.push(r); });
  if (new Set(order).size !== order.length) throw new Error('questions in the same round must be next to each other');
  return data;
}

const QUESTIONS = loadQuestions(QUESTIONS_FILE);

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// Build the order for one game. Shuffling happens within each round; double questions stay last.
// Answers are shuffled per question too, with `correct` remapped to the new position.
function buildQuestionList() {
  const rounds = [];
  for (const q of QUESTIONS) {
    const name = q.round || 'The Quiz';
    if (!rounds.length || rounds[rounds.length - 1].name !== name) rounds.push({ name, qs: [] });
    rounds[rounds.length - 1].qs.push(q);
  }
  const list = [];
  rounds.forEach((r, ri) => {
    let qs = r.qs;
    if (SHUFFLE_QUESTIONS) qs = shuffle(qs.filter(q => !q.double)).concat(qs.filter(q => q.double));
    qs.forEach((q, qi) => {
      const order = SHUFFLE_ANSWERS ? shuffle([0, 1, 2, 3]) : [0, 1, 2, 3];
      list.push({
        ...q,
        answers: order.map(i => q.answers[i]),
        correct: order.indexOf(q.correct),
        category: q.category || r.name,
        time: q.time || ANSWER_SECONDS,
        double: !!q.double,
        roundName: r.name, roundIndex: ri, roundCount: rounds.length, inRound: qi, roundSize: qs.length
      });
    });
  });
  return list;
}

// ---------- Helpers ----------
const games = new Map();
const token = (n = 16) => crypto.randomBytes(n).toString('hex');

function newPin() {
  for (let i = 0; i < 1000; i++) {
    const pin = String(crypto.randomInt(100000, 1000000));
    if (!games.has(pin)) return pin;
  }
  throw new Error('Could not create a game PIN');
}

function cleanName(raw) {
  return String(raw == null ? '' : raw)
    .replace(/[<>\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16)
    .trim();
}

function safeCb(cb) {
  return (payload) => { if (typeof cb === 'function') { try { cb(payload); } catch (_) { /* ignore */ } } };
}

// The computer's address on the local network. Prefers the macOS Internet Sharing network (bridge100),
// then Wi-Fi/Ethernet (en0, en1…), so phones on the laptop's own Wi-Fi get the right address.
function lanAddresses() {
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if ((a.family === 'IPv4' || a.family === 4) && !a.internal && !a.address.startsWith('169.254.')) list.push({ name, address: a.address });
    }
  }
  const score = n => (/^bridge/.test(n) ? 0 : /^(en|eth|wlan|wl)/.test(n) ? 1 : 2);
  return list.sort((a, b) => score(a.name) - score(b.name) || a.name.localeCompare(b.name));
}

function baseUrlFrom(headers) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const proto = String(headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  let host = String(headers['x-forwarded-host'] || headers.host || `localhost:${PORT}`).split(',')[0].trim();
  // If the host screen was opened as localhost, phones can't use that address – swap in the network address.
  const m = host.match(/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i);
  if (m) {
    const lan = lanAddresses()[0];
    if (lan) host = lan.address + (m[2] || '');
  }
  return `${proto}://${host}`;
}

// Standard Wi-Fi QR format understood by iPhone and Android cameras
function wifiQrText() {
  const e = v => String(v).replace(/([\\;,:"])/g, '\\$1');
  return WIFI_PASSWORD ? `WIFI:T:WPA;S:${e(WIFI_NAME)};P:${e(WIFI_PASSWORD)};;` : `WIFI:T:nopass;S:${e(WIFI_NAME)};;`;
}

const playersOf = g => Array.from(g.players.values());
const currentQ = g => (g.qIndex >= 0 ? g.questions[g.qIndex] : null);
const remainingMs = g => (g.phaseEndsAt ? Math.max(0, g.phaseEndsAt - Date.now()) : 0);
const touch = g => { g.lastActivity = Date.now(); };

function ranked(g) {
  const list = playersOf(g).sort((a, b) => b.score - a.score || a.joinOrder - b.joinOrder);
  let rank = 0, prev = null;
  list.forEach((p, i) => { if (p.score !== prev) { rank = i + 1; prev = p.score; } p.rank = rank; });
  return list;
}

function clearTimer(g) { if (g.timer) { clearTimeout(g.timer); g.timer = null; } }
// How long the current phase lasts when auto mode is on (0 = wait for the host)
function autoMs(g, state) {
  if (!g.auto) return 0;
  return state === 'reveal' ? REVEAL_SECONDS * 1000 : state === 'leaderboard' ? BOARD_SECONDS * 1000 : 0;
}

function setPhase(g, state, ms, next) {
  clearTimer(g);
  if (g.allAnsweredTimer) { clearTimeout(g.allAnsweredTimer); g.allAnsweredTimer = null; }
  g.state = state;
  g.phaseMs = ms || 0;
  g.phaseEndsAt = ms ? Date.now() + ms : 0;
  if (ms && next) g.timer = setTimeout(() => { g.timer = null; next(); }, ms);
}

// ---------- Game flow ----------
// lobby → round (intro, first question of each round) → reading → answering → reveal → leaderboard → … → final

function startQuestion(g, i) {
  g.qIndex = i;
  g.answers = new Map();
  g.hidden = new Map();
  g.audience = new Map();
  g.distribution = null;
  for (const p of g.players.values()) p.lastResult = null;
  const q = currentQ(g);
  const prev = i > 0 ? g.questions[i - 1] : null;
  if ((!prev || prev.roundIndex !== q.roundIndex) && ROUND_SECONDS > 0) {
    setPhase(g, 'round', ROUND_SECONDS * 1000, () => startReading(g));
    broadcast(g);
  } else startReading(g);
}

function startReading(g) {
  if (READ_SECONDS > 0) {
    setPhase(g, 'reading', READ_SECONDS * 1000, () => startAnswering(g));
    broadcast(g);
  } else startAnswering(g);
}

function startAnswering(g) {
  const q = currentQ(g);
  g.answerStart = Date.now();
  g.answerLimit = q.time * 1000;
  setPhase(g, 'answering', g.answerLimit, () => reveal(g));
  broadcast(g);
}

function reveal(g) {
  if (g.state !== 'answering') return;
  const q = currentQ(g);
  const before = new Map(ranked(g).map(p => [p.id, p.rank]));
  const dist = [0, 0, 0, 0];
  for (const p of g.players.values()) {
    const a = g.answers.get(p.id);
    if (a) dist[a.choice]++;
    p.prevRank = before.get(p.id);
    if (a && a.choice === q.correct) {
      const frac = Math.min(1, Math.max(0, a.ms / g.answerLimit));
      let points = Math.round(MAX_POINTS - (MAX_POINTS - MIN_POINTS) * frac);
      if (q.double) points *= 2;
      p.streak += 1;
      const bonus = Math.min(STREAK_CAP, STREAK_STEP * (p.streak - 1));
      p.score += points + bonus;
      p.correctCount += 1;
      p.lastResult = { correct: true, choice: a.choice, points, bonus, ms: a.ms };
    } else {
      p.streak = 0;
      p.lastResult = { correct: false, choice: a ? a.choice : null, points: 0, bonus: 0, ms: a ? a.ms : null };
    }
  }
  g.distribution = dist;
  ranked(g);
  setPhase(g, 'reveal', autoMs(g, 'reveal'), () => next(g));
  broadcast(g);
}

function finish(g) {
  ranked(g);
  setPhase(g, 'final', 0);
  broadcast(g);
}

function next(g) {
  switch (g.state) {
    case 'lobby':
      if (g.players.size === 0) return { ok: false, error: 'Wait for at least one player to join' };
      startQuestion(g, 0); break;
    case 'round': startReading(g); break;
    case 'reading': startAnswering(g); break;
    case 'answering': reveal(g); break;
    case 'reveal': setPhase(g, 'leaderboard', autoMs(g, 'leaderboard'), () => next(g)); broadcast(g); break;
    case 'leaderboard':
      if (g.qIndex + 1 < g.questions.length) startQuestion(g, g.qIndex + 1); else finish(g);
      break;
    default: return { ok: false, error: 'The game is over' };
  }
  return { ok: true };
}

function checkAllAnswered(g) {
  if (g.state !== 'answering' || g.allAnsweredTimer) return;
  const connected = playersOf(g).filter(p => p.connected);
  if (!connected.length || !connected.every(p => g.answers.has(p.id))) return;
  const q = g.qIndex;
  g.allAnsweredTimer = setTimeout(() => {
    g.allAnsweredTimer = null;
    if (g.state === 'answering' && g.qIndex === q) reveal(g);
  }, ALL_ANSWERED_DELAY);
}

// ---------- Views ----------
function roundInfo(q) {
  return q ? { number: q.roundIndex + 1, count: q.roundCount, name: q.roundName, question: q.inRound + 1, size: q.roundSize } : null;
}

function leaderboard(g, n) {
  return ranked(g).slice(0, n).map(p => ({
    id: p.id, name: p.name, score: p.score, rank: p.rank, prevRank: p.prevRank || null,
    streak: p.streak, correct: p.correctCount, connected: p.connected,
    gained: p.lastResult ? p.lastResult.points + p.lastResult.bonus : 0
  }));
}

function hostView(g) {
  const q = currentQ(g);
  const showAnswers = ['answering', 'reveal', 'leaderboard'].includes(g.state);
  const revealed = ['reveal', 'leaderboard'].includes(g.state);
  return {
    pin: g.pin,
    joinUrl: `${g.baseUrl}/?pin=${g.pin}`,
    joinHost: g.baseUrl.replace(/^https?:\/\//, ''),
    wifi: WIFI_NAME ? { name: WIFI_NAME, password: WIFI_PASSWORD } : null,
    state: g.state,
    auto: !!g.auto,
    qIndex: g.qIndex,
    total: g.questions.length,
    round: roundInfo(q),
    remainingMs: remainingMs(g),
    phaseMs: g.phaseMs,
    playerCount: g.players.size,
    connectedCount: playersOf(g).filter(p => p.connected).length,
    answeredCount: g.answers ? g.answers.size : 0,
    players: playersOf(g).sort((a, b) => a.joinOrder - b.joinOrder).map(p => ({ id: p.id, name: p.name, connected: p.connected, score: p.score })),
    question: q && g.state !== 'round' ? {
      category: q.category, question: q.question, double: q.double, time: q.time,
      answers: showAnswers ? q.answers : null,
      correct: revealed ? q.correct : null
    } : null,
    distribution: revealed ? g.distribution : null,
    leaderboard: ['reveal', 'leaderboard', 'final'].includes(g.state) ? leaderboard(g, g.state === 'final' ? 50 : 10) : null
  };
}

function playerView(g, p, list = ranked(g)) {
  const q = currentQ(g);
  const a = g.answers && g.answers.get(p.id);
  const revealed = ['reveal', 'leaderboard', 'final'].includes(g.state);
  const ahead = revealed ? list.filter(o => o.rank < p.rank).pop() : null;
  return {
    pin: g.pin,
    state: g.state,
    qIndex: g.qIndex,
    total: g.questions.length,
    round: roundInfo(q),
    remainingMs: remainingMs(g),
    phaseMs: g.phaseMs,
    playerCount: g.players.size,
    me: {
      id: p.id, name: p.name, score: p.score, streak: p.streak, fiftyUsed: p.fiftyUsed, audienceUsed: p.audienceUsed,
      rank: g.state === 'lobby' ? null : p.rank, correctCount: p.correctCount,
      behind: ahead ? { name: ahead.name, by: ahead.score - p.score } : null
    },
    question: q && ['reading', 'answering', 'reveal', 'leaderboard'].includes(g.state) ? {
      category: q.category, question: q.question, double: q.double,
      answers: g.state === 'reading' ? null : q.answers,
      correct: revealed ? q.correct : null
    } : null,
    answered: !!a,
    myChoice: a ? a.choice : null,
    hidden: (g.hidden && g.hidden.get(p.id)) || [],
    audience: (g.state === 'answering' && g.audience && g.audience.get(p.id)) || null,
    result: revealed && g.state !== 'final' ? p.lastResult : null,
    podium: g.state === 'final' ? leaderboard(g, 3) : null
  };
}

function sendHost(g) { if (g.hostSocketId) io.to(g.hostSocketId).emit('host:state', hostView(g)); }
function sendPlayer(g, p, list) { if (p.socketId && p.connected) io.to(p.socketId).emit('player:state', playerView(g, p, list)); }
function broadcast(g) {
  touch(g);
  sendHost(g);
  const list = ranked(g);
  for (const p of g.players.values()) sendPlayer(g, p, list);
}

// ---------- HTTP ----------
const app = express();
app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], maxAge: 0 }));
app.get('/host', (req, res) => res.sendFile(path.join(__dirname, 'public', 'host.html')));
app.get('/healthz', (req, res) => res.json({ ok: true, games: games.size }));
app.get('/qr/:pin.png', async (req, res, next) => {
  const pin = String(req.params.pin);
  if (!/^\d{6}$/.test(pin)) return next();
  const url = `${baseUrlFrom(req.headers)}/?pin=${pin}`;
  try {
    const png = await QRCode.toBuffer(url, { type: 'png', width: 600, margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0b1440', light: '#ffffff' } });
    res.set('Cache-Control', 'no-store').type('png').send(png);
  } catch (e) { res.status(500).end(); }
});

app.get('/qr/wifi.png', async (req, res) => {
  if (!WIFI_NAME) return res.status(404).end();
  try {
    const png = await QRCode.toBuffer(wifiQrText(), { type: 'png', width: 600, margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0b1440', light: '#ffffff' } });
    res.set('Cache-Control', 'no-store').type('png').send(png);
  } catch (e) { res.status(500).end(); }
});

const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 20000, maxHttpBufferSize: 1e4 });

// ---------- Sockets ----------
io.on('connection', (socket) => {
  // socket.data: { pin, role: 'host'|'player', playerId }
  const game = () => games.get(socket.data.pin);

  function attachHost(g) {
    if (g.hostSocketId && g.hostSocketId !== socket.id) {
      const old = io.sockets.sockets.get(g.hostSocketId);
      if (old) { old.data.role = null; old.emit('host:replaced'); }
    }
    g.hostSocketId = socket.id;
    socket.data = { pin: g.pin, role: 'host' };
  }

  function hostGame() {
    const g = game();
    return g && socket.data.role === 'host' && g.hostSocketId === socket.id ? g : null;
  }

  function playerOf() {
    const g = game();
    if (!g || socket.data.role !== 'player') return [null, null];
    const p = g.players.get(socket.data.playerId);
    return p && p.socketId === socket.id ? [g, p] : [null, null];
  }

  socket.on('host:create', (data, cb) => {
    const reply = safeCb(cb);
    const pw = data && typeof data.password === 'string' ? data.password : '';
    const a = Buffer.from(crypto.createHash('sha256').update(pw).digest('hex'));
    const b = Buffer.from(crypto.createHash('sha256').update(HOST_PASSWORD).digest('hex'));
    if (!crypto.timingSafeEqual(a, b)) return reply({ ok: false, error: 'Wrong password' });
    const g = {
      pin: newPin(), hostToken: token(), hostSocketId: null,
      baseUrl: baseUrlFrom(socket.handshake.headers),
      players: new Map(), joinCounter: 0,
      questions: buildQuestionList(),
      state: 'lobby', qIndex: -1, auto: AUTO_ADVANCE, answers: new Map(), hidden: new Map(), audience: new Map(),
      timer: null, allAnsweredTimer: null, phaseEndsAt: 0, phaseMs: 0, lastActivity: Date.now()
    };
    games.set(g.pin, g);
    attachHost(g);
    reply({ ok: true, pin: g.pin, hostToken: g.hostToken });
    sendHost(g);
  });

  socket.on('host:resume', (data, cb) => {
    const reply = safeCb(cb);
    const g = data && games.get(String(data.pin));
    if (!g || typeof data.hostToken !== 'string' || data.hostToken !== g.hostToken) return reply({ ok: false, error: 'Game not found' });
    attachHost(g);
    touch(g);
    reply({ ok: true, pin: g.pin });
    sendHost(g);
  });

  socket.on('host:next', (cb) => {
    const reply = safeCb(cb);
    const g = hostGame();
    if (!g) return reply({ ok: false, error: 'Not the host' });
    reply(next(g));
  });

  socket.on('host:auto', (on, cb) => {
    const reply = safeCb(cb);
    const g = hostGame();
    if (!g) return reply({ ok: false, error: 'Not the host' });
    g.auto = !!on;
    // Restart or cancel the countdown for the screen that is showing now
    if (g.state === 'reveal' || g.state === 'leaderboard') {
      if (g.auto) setPhase(g, g.state, autoMs(g, g.state), () => next(g));
      else setPhase(g, g.state, 0);
    }
    reply({ ok: true, auto: g.auto });
    broadcast(g);
  });

  socket.on('host:end', (cb) => {
    const reply = safeCb(cb);
    const g = hostGame();
    if (!g) return reply({ ok: false, error: 'Not the host' });
    if (g.state === 'answering') reveal(g);
    finish(g);
    reply({ ok: true });
  });

  socket.on('host:kick', (playerId, cb) => {
    const reply = safeCb(cb);
    const g = hostGame();
    if (!g) return reply({ ok: false, error: 'Not the host' });
    const p = g.players.get(String(playerId));
    if (!p) return reply({ ok: false, error: 'Player not found' });
    g.players.delete(p.id);
    if (g.answers) g.answers.delete(p.id);
    if (p.socketId) {
      io.to(p.socketId).emit('player:kicked');
      const s = io.sockets.sockets.get(p.socketId);
      if (s) s.data = {};
    }
    reply({ ok: true });
    checkAllAnswered(g);
    broadcast(g);
  });

  socket.on('player:join', (data, cb) => {
    const reply = safeCb(cb);
    const g = data && games.get(String(data.pin || '').trim());
    if (!g) return reply({ ok: false, error: 'No game with that PIN' });
    if (g.state === 'final') return reply({ ok: false, error: 'That game has finished' });
    if (g.players.size >= MAX_PLAYERS) return reply({ ok: false, error: 'The game is full' });
    const name = cleanName(data.name);
    if (!name) return reply({ ok: false, error: 'Please enter a name' });
    const lower = name.toLowerCase();
    if (playersOf(g).some(p => p.name.toLowerCase() === lower)) return reply({ ok: false, error: 'That name is taken, try another' });
    const p = {
      id: token(12), name, score: 0, streak: 0, correctCount: 0, fiftyUsed: false, audienceUsed: false,
      joinOrder: g.joinCounter++, socketId: socket.id, connected: true, lastResult: null, prevRank: null, rank: null
    };
    g.players.set(p.id, p);
    socket.data = { pin: g.pin, role: 'player', playerId: p.id };
    reply({ ok: true, pin: g.pin, playerId: p.id, name });
    broadcast(g);
  });

  socket.on('player:resume', (data, cb) => {
    const reply = safeCb(cb);
    const g = data && games.get(String(data.pin));
    const p = g && g.players.get(String(data.playerId));
    if (!p) return reply({ ok: false, error: 'Game not found' });
    if (p.socketId && p.socketId !== socket.id) {
      const old = io.sockets.sockets.get(p.socketId);
      if (old) old.data = {};
    }
    p.socketId = socket.id;
    p.connected = true;
    socket.data = { pin: g.pin, role: 'player', playerId: p.id };
    reply({ ok: true, pin: g.pin, playerId: p.id, name: p.name });
    sendPlayer(g, p);
    sendHost(g);
  });

  socket.on('player:answer', (choice, cb) => {
    const reply = safeCb(cb);
    const [g, p] = playerOf();
    if (!g) return reply({ ok: false, error: 'Not in a game' });
    if (g.state !== 'answering') return reply({ ok: false, error: 'Too late!' });
    if (!Number.isInteger(choice) || choice < 0 || choice > 3) return reply({ ok: false, error: 'Invalid answer' });
    if (g.answers.has(p.id)) return reply({ ok: false, error: 'Already answered' });
    if ((g.hidden.get(p.id) || []).includes(choice)) return reply({ ok: false, error: 'That answer was removed' });
    g.answers.set(p.id, { choice, ms: Date.now() - g.answerStart });
    touch(g);
    reply({ ok: true });
    sendPlayer(g, p);
    if (g.hostSocketId) io.to(g.hostSocketId).emit('host:answered', { count: g.answers.size });
    checkAllAnswered(g);
  });

  socket.on('player:fifty', (cb) => {
    const reply = safeCb(cb);
    const [g, p] = playerOf();
    if (!g) return reply({ ok: false, error: 'Not in a game' });
    if (g.state !== 'answering') return reply({ ok: false, error: 'Use it while the clock is running' });
    if (p.fiftyUsed) return reply({ ok: false, error: '50:50 already used' });
    if (g.answers.has(p.id)) return reply({ ok: false, error: 'Already answered' });
    const q = currentQ(g);
    const wrong = shuffle([0, 1, 2, 3].filter(i => i !== q.correct)).slice(0, 2).sort();
    g.hidden.set(p.id, wrong);
    p.fiftyUsed = true;
    reply({ ok: true, hidden: wrong });
    sendPlayer(g, p);
  });

  // Ask the Audience: once per game, shows how everyone else has voted on this question so far.
  socket.on('player:audience', (cb) => {
    const reply = safeCb(cb);
    const [g, p] = playerOf();
    if (!g) return reply({ ok: false, error: 'Not in a game' });
    if (g.state !== 'answering') return reply({ ok: false, error: 'Use it while the clock is running' });
    if (p.audienceUsed) return reply({ ok: false, error: 'Ask the Audience already used' });
    if (g.answers.has(p.id)) return reply({ ok: false, error: 'Already answered' });
    const counts = [0, 0, 0, 0];
    for (const [id, a] of g.answers) if (id !== p.id && g.players.has(id)) counts[a.choice]++;
    const votes = counts.reduce((a, b) => a + b, 0);
    // Don't use up the lifeline when there is nothing to show yet
    if (!votes) return reply({ ok: false, error: 'Nobody has voted yet – try again in a moment' });
    p.audienceUsed = true;
    g.audience.set(p.id, { counts, votes });
    reply({ ok: true, counts, votes });
    sendPlayer(g, p);
  });

  socket.on('disconnect', () => {
    const g = game();
    if (!g) return;
    if (socket.data.role === 'host' && g.hostSocketId === socket.id) { g.hostSocketId = null; return; }
    if (socket.data.role === 'player') {
      const p = g.players.get(socket.data.playerId);
      if (p && p.socketId === socket.id) {
        p.connected = false;
        sendHost(g);
        checkAllAnswered(g);
      }
    }
  });
});

// Clean up abandoned games
setInterval(() => {
  const now = Date.now();
  for (const [pin, g] of games) {
    if (now - g.lastActivity > GAME_TTL_MS) { clearTimer(g); games.delete(pin); }
  }
}, 10 * 60 * 1000).unref();

server.listen(PORT, () => {
  console.log(`BYIONAIRE running on http://localhost:${PORT}  (host screen: /host, ${QUESTIONS.length} questions)`);
  const lan = lanAddresses();
  if (!PUBLIC_URL && lan.length) {
    console.log(`\n  Open the host screen at:  http://localhost:${PORT}/host`);
    console.log(`  Phones will join at:      http://${lan[0].address}:${PORT}   (${lan[0].name})`);
    if (lan.length > 1) console.log(`  Other addresses: ${lan.slice(1).map(a => `${a.address} (${a.name})`).join(', ')}`);
  }
  if (WIFI_NAME) console.log(`  Wi-Fi shown in the lobby: ${WIFI_NAME}`);
  console.log('');
  if (HOST_PASSWORD === 'byionaire' && process.env.NODE_ENV === 'production') console.warn('WARNING: HOST_PASSWORD is still the default. Change it!');
});

module.exports = { server, loadQuestions, cleanName };
