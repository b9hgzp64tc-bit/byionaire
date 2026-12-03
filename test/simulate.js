'use strict';
// End-to-end test: spawns the server on :3999, creates a game as host, adds 12 bot players
// and plays every question. Exits non-zero if any check fails.

const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');

const PORT = 3999;
const URL = `http://localhost:${PORT}`;
const PASSWORD = 'test-password';
const N_BOTS = 12;
const QUESTIONS = require('../questions.json');

let failures = 0, checks = 0;
function check(cond, msg) { checks++; if (!cond) { failures++; console.error('  ✗ ' + msg); } }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const emit = (s, ev, ...args) => new Promise(res => s.emit(ev, ...args, res));
const connect = () => new Promise((res, rej) => {
  const s = io(URL, { transports: ['websocket'], reconnection: false, forceNew: true });
  s.once('connect', () => res(s)); s.once('connect_error', rej);
});

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST_PASSWORD: PASSWORD, READ_SECONDS: '0.15', ROUND_SECONDS: '0.15', SHUFFLE_QUESTIONS: 'true', SHUFFLE_ANSWERS: 'true',
      AUTO_ADVANCE: 'false', REVEAL_SECONDS: '0.3', BOARD_SECONDS: '0.3' },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const killServer = () => { try { server.kill(); } catch (e) { /* ignore */ } };
  process.on('exit', killServer);
  await new Promise((res, rej) => {
    server.stdout.on('data', d => { if (String(d).includes('running')) res(); });
    server.on('exit', code => rej(new Error('server exited with code ' + code)));
    setTimeout(() => rej(new Error('server did not start')), 8000);
  });
  console.log('Server started on :' + PORT);

  // ---- HTTP checks ----
  const qr = await fetch(`${URL}/qr/123456.png`);
  check(qr.status === 200 && qr.headers.get('content-type').includes('png'), 'QR route returns a PNG');
  check((await fetch(`${URL}/host`)).status === 200, '/host serves the host page');
  check((await fetch(`${URL}/`)).status === 200, '/ serves the player page');

  // ---- Host ----
  const host = await connect();
  let r = await emit(host, 'host:create', { password: 'wrong' });
  check(!r.ok, 'wrong host password is rejected');
  let hostState = null;
  const hostStates = [];
  host.on('host:state', s => { hostState = s; hostStates.push(s); });
  r = await emit(host, 'host:create', { password: PASSWORD });
  check(r.ok && /^\d{6}$/.test(r.pin) && r.hostToken, 'host creates a game with a 6-digit PIN');
  const { pin, hostToken } = r;
  r = await emit(host, 'host:next');
  check(!r.ok, 'cannot start with no players');

  // ---- Players ----
  const bots = [];
  for (let i = 0; i < N_BOTS; i++) {
    const s = await connect();
    const bot = { i, s, states: [], answers: {}, results: [] };
    s.on('player:state', st => bot.states.push(st));
    const name = i === 0 ? '  <b>Rudolph</b>\u0007 ' : `Bot ${i}`;
    r = await emit(s, 'player:join', { pin, name });
    check(r.ok, `bot ${i} joins`);
    bot.id = r.playerId; bot.name = r.name;
    bots.push(bot);
  }
  check(bots[0].name === 'bRudolph/b', `names are cleaned (got "${bots[0].name}")`);
  const dup = await connect();
  r = await emit(dup, 'player:join', { pin, name: 'BOT 3' });
  check(!r.ok, 'duplicate names are rejected regardless of case');
  r = await emit(dup, 'player:join', { pin: '000000', name: 'Nobody' });
  check(!r.ok, 'wrong PIN is rejected');
  r = await emit(dup, 'player:join', { pin, name: 'Grinch' });
  check(r.ok, 'extra player joins');
  r = await emit(host, 'host:kick', r.playerId);
  check(r.ok, 'host can remove a player');
  await sleep(100);
  check(hostState.playerCount === N_BOTS, `player count after kick is ${N_BOTS} (got ${hostState.playerCount})`);
  dup.close();

  // ---- Play ----
  const total = QUESTIONS.length;
  let roundIntros = 0, done = false, maxStreakSeen = 0;
  const slowQ = 3, dropBot = bots[5];
  const answeredFor = new Set();
  const revealedCorrect = [];

  const seen = new Set();
  host.on('host:state', async (s) => {
    // The server re-sends the same snapshot when players join or rejoin; act once per state.
    const key = s.state + ':' + s.qIndex;
    if (seen.has(key)) return;
    seen.add(key);
    if (s.state === 'round') roundIntros++;
    if (s.state === 'answering') {
      check(s.question.correct === null, `host does not get the answer early (Q${s.qIndex + 1})`);
      if (answeredFor.has(s.qIndex)) return;
      answeredFor.add(s.qIndex);
      // Ask the Audience before anyone has voted: refused, and not used up
      if (s.qIndex === 0) {
        const early = await emit(bots[7].s, 'player:audience');
        check(!early.ok && /Nobody/.test(early.error), 'Ask the Audience is refused before anyone has voted');
      }
      // every bot answers; on slowQ bot 11 doesn't, and the host stops the clock
      for (const bot of bots) {
        if (bot === dropBot && dropBot.dropped) continue;
        if (s.qIndex === slowQ && bot.i === 11) continue;
        // bot 4 waits on Q1 so others have voted before it asks the audience
        const wait = s.qIndex === 0 && bot.i === 4 ? 450 : 20 + Math.random() * 250;
        setTimeout(() => botAnswer(bot, s.qIndex), wait);
      }
      if (s.qIndex === slowQ) {
        setTimeout(async () => { const res = await emit(host, 'host:next'); check(res.ok, 'host stops the clock'); }, 700);
      }
    }
    if (s.state === 'reveal') {
      check(Array.isArray(s.distribution) && s.question.correct !== null, 'reveal includes answer + distribution');
      check(s.question.correct === shownCorrect(s.question), `revealed answer is the right one after shuffling (Q${s.qIndex + 1})`);
      revealedCorrect.push(s.question.correct);
      setTimeout(() => emit(host, 'host:next'), 20);
    }
    if (s.state === 'leaderboard') {
      for (const p of s.leaderboard) maxStreakSeen = Math.max(maxStreakSeen, p.streak);
      // disconnect/reconnect test
      if (s.qIndex === 4) { dropBot.dropped = true; dropBot.s.close(); }
      if (s.qIndex === 7) {
        const s2 = await connect();
        dropBot.s = s2;
        s2.on('player:state', st => dropBot.states.push(st));
        const res = await emit(s2, 'player:resume', { pin, playerId: dropBot.id });
        check(res.ok && res.name === dropBot.name, 'player can resume after disconnecting');
        dropBot.dropped = false;
        await sleep(30);
      }
      setTimeout(() => emit(host, 'host:next'), 20);
    }
    if (s.state === 'final') done = true;
  });

  async function botAnswer(bot, qIndex) {
    const st = bot.states[bot.states.length - 1];
    if (!st || st.state !== 'answering' || st.qIndex !== qIndex) return;
    check(st.question.correct === null, 'player does not get the answer early');
    const correct = shownCorrect(st.question);
    check(correct >= 0 && new Set(st.question.answers).size === 4, 'shuffled answers keep all four options');
    // Bot 1 uses 50:50 on its first answer and tries a removed answer
    if (bot.i === 1 && !bot.usedFifty) {
      bot.usedFifty = true;
      const f = await emit(bot.s, 'player:fifty');
      check(f.ok && f.hidden.length === 2 && !f.hidden.includes(correct), '50:50 removes two wrong answers');
      const bad = await emit(bot.s, 'player:answer', f.hidden[0]);
      check(!bad.ok, 'cannot pick an answer removed by 50:50');
      const again = await emit(bot.s, 'player:fifty');
      check(!again.ok, '50:50 only once per game');
    }
    // Bot 4 asks the audience on Q1 (everyone else has voted by then)
    if (bot.i === 4 && qIndex === 0) {
      const a = await emit(bot.s, 'player:audience');
      check(a.ok && a.votes > 0 && a.counts.length === 4 && a.counts.reduce((x, y) => x + y, 0) === a.votes, 'Ask the Audience returns the vote split');
      await sleep(30);
      const st2 = bot.states[bot.states.length - 1];
      check(st2.audience && st2.audience.votes === a.votes && st2.me.audienceUsed, 'audience votes are in the player view');
      check(bots[7].states[bots[7].states.length - 1].audience === null, 'other players do not see the audience votes');
      const again = await emit(bot.s, 'player:audience');
      check(!again.ok, 'Ask the Audience only once per game');
    }
    if (bot.i === 4 && qIndex === 1) {
      check(st.audience === null && st.me.audienceUsed, 'audience votes clear on the next question');
    }
    // bot 0 always right, bot 2 always wrong, others right ~70%
    let choice = correct;
    if (bot.i === 2 || (bot.i > 2 && Math.random() < 0.3)) choice = (correct + 1) % 4;
    const res = await emit(bot.s, 'player:answer', choice);
    check(res.ok, `bot ${bot.i} answer accepted`);
    bot.answers[qIndex] = choice;
    const twice = await emit(bot.s, 'player:answer', choice);
    check(!twice.ok, 'second answer is rejected');
  }
  const QUESTIONS_BY_TEXT = new Map(QUESTIONS.map(q => [q.question, q]));
  // Answers are shuffled per game, so find where the right answer's text ended up
  const shownCorrect = (shown) => { const q = QUESTIONS_BY_TEXT.get(shown.question); return shown.answers.indexOf(q.answers[q.correct]); };

  const start = Date.now();
  r = await emit(host, 'host:next');
  check(r.ok, 'host starts the game');
  while (!done && Date.now() - start < 120000) await sleep(50);
  check(done, 'game reached the final screen');
  await sleep(200);

  // ---- Final checks ----
  const fin = hostState;
  check(roundIntros === new Set(QUESTIONS.map(q => q.round)).size, `one intro per round (got ${roundIntros})`);
  const lb = fin.leaderboard;
  check(lb.length === N_BOTS, 'final leaderboard has every player');
  for (let i = 1; i < lb.length; i++) {
    check(lb[i - 1].score >= lb[i].score, 'leaderboard is sorted by score');
    if (lb[i - 1].score === lb[i].score) check(lb[i - 1].rank === lb[i].rank, 'tied players share a rank');
    else check(lb[i].rank === i + 1, 'rank after a tie skips correctly');
  }
  const order = hostStates.filter(s => s.state === 'answering').map(s => s.question.question);
  const doubleIdx = QUESTIONS.findIndex(q => q.double);
  check(order.length === total, `every question was played (${order.length}/${total})`);
  if (doubleIdx >= 0) check(order[order.length - 1] === QUESTIONS[doubleIdx].question, 'double question stays last after shuffling');
  check(maxStreakSeen >= 3, 'streaks build up');
  check(new Set(revealedCorrect).size >= 3, `right answers land on different letters (${revealedCorrect.map(i => 'ABCD'[i]).join('')})`);
  const fileOrder = QUESTIONS.map(q => q.question);
  check(order.join('|') !== fileOrder.join('|'), 'question order is shuffled');

  // Score maths for every bot, using the results the server sent at each reveal
  for (const bot of bots) {
    const reveals = new Map();
    for (const st of bot.states) if (st.state === 'reveal' && st.result) reveals.set(st.qIndex, st);
    let sum = 0, streak = 0, ok = true;
    for (let qi = 0; qi < total; qi++) {
      const st = reveals.get(qi);
      if (!st) { streak = 0; if (bot !== dropBot) ok = false; continue; } // offline: no answer, streak resets
      const q = QUESTIONS_BY_TEXT.get(st.question.question);
      const r = st.result;
      if (r.correct) {
        streak++;
        const mult = q.double ? 2 : 1;
        if (r.points < 500 * mult || r.points > 1000 * mult) ok = false;
        if (r.bonus !== Math.min(500, 100 * (streak - 1))) ok = false;
        sum += r.points + r.bonus;
      } else { streak = 0; if (r.points || r.bonus) ok = false; }
      if (r.correct !== (bot.answers[qi] === shownCorrect(st.question))) ok = false;
    }
    const me = lb.find(p => p.id === bot.id);
    check(ok, `bot ${bot.i}: points and streak bonuses follow the rules`);
    check(me && me.score === sum, `bot ${bot.i}: final score ${me && me.score} = sum of results ${sum}`);
  }
  const b0 = lb.find(p => p.id === bots[0].id), b2 = lb.find(p => p.id === bots[2].id);
  check(b0.score > 0 && b0.correct === total, `always-right bot got every question (${b0.correct}/${total})`);
  check(b2.score === 0, 'always-wrong bot scored 0');
  const b7 = bots[7].states[bots[7].states.length - 1];
  check(b7.me.audienceUsed === false, 'a refused Ask the Audience is not used up');
  const last = bots[3].states[bots[3].states.length - 1];
  check(last.state === 'final' && last.podium && last.podium.length === 3, 'players get the final podium');

  r = await emit(host, 'host:next');
  check(!r.ok, 'host:next after final is rejected');
  const hostB = await connect();
  r = await emit(hostB, 'host:resume', { pin, hostToken });
  check(r.ok, 'host can resume with the saved token');
  r = await emit(hostB, 'host:resume', { pin, hostToken: 'nope' });
  check(!r.ok, 'host resume with a bad token is rejected');

  // ---- Auto mode: a second game moves from reveal → leaderboard → next question by itself ----
  const hostC = await connect();
  const cStates = [];
  hostC.on('host:state', st => cStates.push(st));
  r = await emit(hostC, 'host:create', { password: PASSWORD });
  check(r.ok, 'second game created');
  await sleep(50);
  check(cStates.length && cStates[cStates.length - 1].auto === false, 'auto mode starts off when AUTO_ADVANCE=false');
  r = await emit(hostC, 'host:auto', true);
  check(r.ok && r.auto === true, 'host can switch auto mode on');
  const solo = await connect();
  const soloStates = [];
  solo.on('player:state', st => soloStates.push(st));
  r = await emit(solo, 'player:join', { pin: r.ok ? cStates[cStates.length - 1].pin : '', name: 'Solo' });
  check(r.ok, 'player joins the auto game');
  await emit(hostC, 'host:next'); // start: round intro → reading → answering run by themselves
  const waitFor = async (fn, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await sleep(20); } return false; };
  check(await waitFor(() => soloStates.some(st => st.state === 'answering' && st.qIndex === 0)), 'auto game reaches the first question');
  await emit(solo, 'player:answer', 0); // only player answered → reveal
  check(await waitFor(() => cStates.some(st => st.state === 'reveal' && st.qIndex === 0)), 'auto game reveals Q1');
  check(await waitFor(() => cStates.some(st => st.state === 'leaderboard' && st.qIndex === 0)), 'auto mode shows the leaderboard without the host');
  check(await waitFor(() => cStates.some(st => st.qIndex === 1)), 'auto mode moves on to the next question without the host');
  // Switch auto off during a reveal: it must stay put
  check(await waitFor(() => soloStates.some(st => st.state === 'answering' && st.qIndex === 1)), 'auto game reaches Q2');
  await emit(solo, 'player:answer', 0);
  check(await waitFor(() => cStates.some(st => st.state === 'reveal' && st.qIndex === 1)), 'auto game reveals Q2');
  r = await emit(hostC, 'host:auto', false);
  check(r.ok && r.auto === false, 'host can switch auto mode off');
  await sleep(700);
  check(cStates[cStates.length - 1].state === 'reveal', 'with auto off, the reveal waits for the host');
  await emit(hostC, 'host:end');
  solo.close(); hostC.close();

  for (const b of bots) b.s.close();
  host.close(); hostB.close();
  killServer();
  console.log(`\n${checks - failures}/${checks} checks passed in ${((Date.now() - start) / 1000).toFixed(1)}s`);
  process.exit(failures ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
