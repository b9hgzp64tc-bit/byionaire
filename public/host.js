/* Host (big screen) page */
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const screen = $('#screen');
  const controls = $('#controls');
  const nextBtn = $('#nextBtn');
  const STORE = 'byi:host';

  const socket = io({ transports: ['websocket', 'polling'] });
  let view = null;          // last host:state snapshot
  let screenKey = '';       // which screen is currently drawn
  let timerEnd = 0, timerTotal = 1, lastSecond = null;
  let knownPlayers = new Set();
  let lastAnswered = 0;
  let nextLabel = '';
  const autoBtn = $('#autoBtn');

  Sky.init(1);

  function saved() { try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { return null; } }
  function save(v) { try { v ? localStorage.setItem(STORE, JSON.stringify(v)) : localStorage.removeItem(STORE); } catch (e) { /* ignore */ } }

  function toast(msg) {
    const t = document.createElement('div');
    t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 3000);
  }

  // ---------- Login ----------
  function showLogin(err) {
    view = null; screenKey = 'login';
    controls.classList.add('hidden');
    screen.innerHTML = `
      <div class="host-login center">
        ${logoHTML('lg')}
        <form class="panel" id="loginForm" autocomplete="off">
          <input class="input" id="pw" type="password" placeholder="Host password" aria-label="Host password" autofocus>
          <button class="btn" type="submit">Create game</button>
          <div class="error" id="loginErr">${esc(err || '')}</div>
        </form>
      </div>`;
    $('#loginForm').addEventListener('submit', (e) => {
      e.preventDefault();
      Sfx.unlock();
      socket.emit('host:create', { password: $('#pw').value }, (res) => {
        if (!res || !res.ok) { $('#loginErr').textContent = (res && res.error) || 'Could not create game'; return; }
        save({ pin: res.pin, hostToken: res.hostToken });
        Sfx.play('bells');
      });
    });
  }

  // ---------- Socket ----------
  socket.on('connect', () => {
    const s = saved();
    if (s && s.pin && s.hostToken) {
      socket.emit('host:resume', s, (res) => { if (!res || !res.ok) { save(null); showLogin(); } });
    } else if (!view) showLogin();
  });
  socket.on('disconnect', () => toast('Connection lost – reconnecting…'));
  socket.on('host:replaced', () => { screenKey = ''; controls.classList.add('hidden'); screen.innerHTML = `<div class="center" style="flex:1"><h1>This game is now open on another screen.</h1><button class="btn" onclick="location.reload()">Take it back</button></div>`; });
  socket.on('host:state', render);
  socket.on('host:answered', ({ count }) => {
    if (!view) return;
    view.answeredCount = count;
    const n = $('#answeredN');
    if (n) n.textContent = count;
    if (count > lastAnswered) Sfx.play('lock');
    lastAnswered = count;
  });

  // ---------- Render ----------
  function render(v) {
    const prev = view;
    view = v;
    timerEnd = performance.now() + (v.remainingMs || 0);
    timerTotal = Math.max(1, v.phaseMs || 1);
    controls.classList.remove('hidden');
    $('#pinMini').textContent = v.pin;
    updateNextButton(v);

    const screenType = ({ lobby: 'lobby', round: 'round', reading: 'q', answering: 'q', reveal: 'q', leaderboard: 'board', final: 'final' })[v.state];
    const key = screenType + ':' + v.qIndex;
    if (key !== screenKey) {
      screenKey = key;
      if (screenType === 'lobby') drawLobby(v);
      else if (screenType === 'round') drawRound(v);
      else if (screenType === 'q') drawQuestion(v);
      else if (screenType === 'board') drawBoard(v);
      else drawFinal(v);
    }
    if (screenType === 'lobby') updateLobby(v);
    if (screenType === 'q') updateQuestion(v, prev);
    // Tension music while the clock runs
    if (v.state === 'answering') { if (!prev || prev.state !== 'answering' || prev.qIndex !== v.qIndex) { Sfx.stopBed(); Sfx.startBed(); } }
    else Sfx.stopBed();
  }

  function updateNextButton(v) {
    const last = v.qIndex + 1 >= v.total;
    const label = {
      lobby: 'Start the game', round: 'Skip intro', reading: 'Show answers', answering: 'Stop the clock',
      reveal: 'Leaderboard', leaderboard: last ? 'Final results' : 'Next question', final: 'New game'
    }[v.state];
    nextLabel = label + (v.state === 'final' ? '' : '  ▶');
    nextBtn.textContent = nextLabel;
    autoBtn.textContent = v.auto ? 'Auto: on' : 'Auto: off';
    autoBtn.classList.toggle('on', v.auto);
    nextBtn.disabled = v.state === 'lobby' && v.playerCount === 0;
    $('#endBtn').classList.toggle('hidden', v.state === 'final' || v.state === 'lobby');
  }

  // Lobby
  function joinStepsHTML(v) {
    // Two-step join when the laptop runs its own Wi-Fi: 1) join the Wi-Fi, 2) open the game
    return `
      ${logoHTML('sm')}
      <div class="steps">
        <div class="stepcard">
          <div class="stepnum">1</div>
          <div class="steptitle">Join the Wi-Fi</div>
          <div class="qr"><img src="/qr/wifi.png" alt="QR code to join the Wi-Fi"></div>
          <div class="wifi-name">${esc(v.wifi.name)}</div>
          ${v.wifi.password ? `<div class="wifi-pw">Password: <b>${esc(v.wifi.password)}</b></div>` : ''}
        </div>
        <div class="stepcard">
          <div class="stepnum">2</div>
          <div class="steptitle">Scan to play</div>
          <div class="qr"><img src="/qr/${encodeURIComponent(v.pin)}.png" alt="QR code to join the game"></div>
          <div class="wifi-name">${esc(v.joinHost)}</div>
          <div class="wifi-pw">PIN <b class="gold">${esc(v.pin)}</b></div>
        </div>
      </div>
      <div class="hint">Phone says “No internet”? Choose to stay connected, or turn off mobile data.</div>`;
  }

  function drawLobby(v) {
    knownPlayers = new Set();
    if (v.wifi) {
      screen.innerHTML = `
      <div class="lobby">
        <div class="lobby-left">${joinStepsHTML(v)}</div>
        <div class="lobby-right">
          <h2>Players <span class="count" id="pCount">0</span></h2>
          <div class="chips" id="chips"><div class="empty">Waiting for players to join…</div></div>
        </div>
      </div>`;
      bindKick();
      return;
    }
    screen.innerHTML = `
      <div class="lobby">
        <div class="lobby-left">
          ${logoHTML('md')}
          <div class="joinbox">
            <div class="how">Scan the code or go to</div>
            <div class="url">${esc(v.joinHost)}</div>
            <div class="how" style="margin-top:.6em">Game PIN</div>
            <div class="pin">${esc(v.pin)}</div>
          </div>
          <div class="qr"><img src="/qr/${encodeURIComponent(v.pin)}.png" alt="QR code to join the game"></div>
        </div>
        <div class="lobby-right">
          <h2>Players <span class="count" id="pCount">0</span></h2>
          <div class="chips" id="chips"><div class="empty">Waiting for players to join…</div></div>
        </div>
      </div>`;
    bindKick();
  }

  function bindKick() {
    $('#chips').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-kick]');
      if (!b) return;
      const name = b.parentElement.querySelector('span').textContent;
      if (confirm(`Remove ${name} from the game?`)) socket.emit('host:kick', b.dataset.kick, () => {});
    });
  }

  function updateLobby(v) {
    const chips = $('#chips');
    if (!chips) return;
    $('#pCount').textContent = v.playerCount;
    const ids = new Set(v.players.map(p => p.id));
    chips.querySelectorAll('.chip').forEach(c => { if (!ids.has(c.dataset.id)) c.remove(); });
    let added = false;
    for (const p of v.players) {
      let c = chips.querySelector(`.chip[data-id="${CSS.escape(p.id)}"]`);
      if (!c) {
        c = document.createElement('div');
        c.className = 'chip'; c.dataset.id = p.id;
        c.innerHTML = `<span>${esc(p.name)}</span><button type="button" data-kick="${esc(p.id)}" title="Remove player">✕</button>`;
        chips.appendChild(c);
        if (!knownPlayers.has(p.id)) added = true;
        knownPlayers.add(p.id);
      }
      c.classList.toggle('off', !p.connected);
    }
    const empty = chips.querySelector('.empty');
    if (v.players.length && empty) empty.remove();
    if (!v.players.length && !empty) chips.innerHTML = '<div class="empty">Waiting for players to join…</div>';
    if (added) Sfx.play('join');
  }

  // Round intro
  function drawRound(v) {
    const r = v.round;
    screen.innerHTML = `
      <div class="round-intro center">
        <div class="r-num rise">Round ${r.number} of ${r.count}</div>
        <div class="r-name zoom">${esc(r.name)}</div>
        <div class="r-sub rise" style="animation-delay:.6s">${r.size} question${r.size === 1 ? '' : 's'}</div>
      </div>`;
    Sfx.play('boom');
    setTimeout(() => Sfx.play('whoosh'), 250);
  }

  // Question
  function ladderHTML(v) {
    const r = v.round;
    let rungs = '';
    for (let i = r.size; i >= 1; i--) {
      const qi = v.qIndex - (r.question - i);
      const cls = i === r.question ? 'now' : i < r.question ? 'done' : '';
      const dbl = v.question && v.question.double && i === r.question ? ' <span class="x2">×2</span>' : '';
      rungs += `<div class="rung ${cls}"><span>${i}</span><span>Q${qi + 1}${dbl}</span></div>`;
    }
    return `<aside class="ladder"><h3>${esc(r.name)}</h3>${rungs}
      <div class="rounds">${Array.from({ length: r.count }, (_, i) => `<div class="${i + 1 === r.number ? 'now' : ''}">Round ${i + 1}</div>`).join('')}</div></aside>`;
  }

  function drawQuestion(v) {
    const q = v.question;
    lastAnswered = v.answeredCount;
    screen.innerHTML = `
      <div class="q-wrap">
        <div class="q-main">
          <div class="q-top">
            <div class="q-meta">
              <div class="qn">Question ${v.qIndex + 1} of ${v.total} · Round ${v.round.number}</div>
              <div class="cat">${esc(q.category)}</div>
              ${q.double ? '<div><span class="badge double">Double points</span></div>' : ''}
            </div>
            <div class="timer" id="timer">
              <svg viewBox="0 0 100 100"><circle class="track" cx="50" cy="50" r="44"/><circle class="bar" id="timerBar" cx="50" cy="50" r="44" stroke-dasharray="276.46" stroke-dashoffset="0"/></svg>
              <div class="num" id="timerNum"></div>
            </div>
            <div class="aud-host hidden" id="audHost"></div>
            <div class="answered-box"><div class="n"><span id="answeredN">${v.answeredCount}</span><span class="muted" style="font-size:.5em"> / <span id="connN">${v.connectedCount}</span></span></div><div class="t">answered</div></div>
          </div>
          <div class="hexrow q-question pop"><div class="hexline"></div><div class="hexbox"><div class="in">${esc(q.question)}</div></div></div>
          <div class="reading-msg" id="readingMsg">Get ready…</div>
          <div class="q-answers" id="answers">
            ${[0, 1, 2, 3].map(i => `<div class="hexrow"><div class="hexline"></div><div class="hexbox" data-i="${i}"><div class="in"><span class="l">${LETTERS[i]}:</span><span class="t"></span></div></div></div>`).join('')}
          </div>
        </div>
        ${ladderHTML(v)}
      </div>`;
    Sfx.play('whoosh');
  }

  function updateQuestion(v, prev) {
    const q = v.question;
    const boxes = screen.querySelectorAll('#answers .hexbox');
    $('#readingMsg').classList.toggle('hidden', v.state !== 'reading');
    $('#connN').textContent = v.connectedCount;
    $('#answeredN').textContent = v.answeredCount;
    $('#timer').classList.toggle('hidden', v.state !== 'answering');

    if (q.answers) {
      boxes.forEach((b, i) => {
        const t = b.querySelector('.t');
        if (!t.textContent) {
          t.textContent = q.answers[i];
          setTimeout(() => b.classList.add('show'), 120 * i);
        }
      });
    }
    if (q.correct != null && v.distribution) {
      const firstReveal = !prev || prev.state === 'answering' || prev.qIndex !== v.qIndex;
      const votes = v.distribution.reduce((a, b) => a + b, 0);
      const showResult = () => {
        boxes.forEach((b, i) => {
          b.classList.add('show');
          b.classList.toggle('correct', i === q.correct);
          b.classList.toggle('dim', i !== q.correct);
          if (firstReveal && i === q.correct) b.classList.add('flash');
        });
        // How the room voted (drawn once per question so the bars don't re-animate on repeat snapshots)
        const aud = $('#audHost');
        if (aud && !aud.dataset.q) {
          aud.dataset.q = String(v.qIndex);
          aud.innerHTML = `<div class="aud-title">How the room voted</div>${audienceHTML(v.distribution, q.correct)}
            <div class="aud-votes">${votes} vote${votes === 1 ? '' : 's'}</div>`;
          aud.classList.remove('hidden');
        }
      };
      if (firstReveal && v.state === 'reveal') {
        // Drum roll: pause on the locked-in look, then reveal
        Sfx.play('reveal');
        setTimeout(() => { showResult(); Sfx.play('correct'); }, 900);
      } else showResult();
    }
  }

  // Leaderboard
  function rowsHTML(list) {
    return list.map((p, i) => {
      const mv = p.prevRank && p.prevRank !== p.rank
        ? (p.prevRank > p.rank ? `<span class="mv up">▲${p.prevRank - p.rank}</span>` : `<span class="mv down">▼${p.rank - p.prevRank}</span>`)
        : '<span class="mv"></span>';
      const streak = p.streak >= 3 ? `<span class="streak">🔥${p.streak}</span>` : '';
      return `<div class="row ${p.rank === 1 ? 'top1' : ''}" style="animation-delay:${i * 0.07}s">
        <span class="rk">${ordinal(p.rank)}</span>${mv}
        <span class="nm">${esc(p.name)}${streak}</span>
        <span class="gain">${p.gained ? '+' + fmt(p.gained) : ''}</span>
        <span class="sc">${fmt(p.score)}</span></div>`;
    }).join('');
  }

  function drawBoard(v) {
    const last = v.qIndex + 1 >= v.total;
    const roundEnd = v.round && v.round.question === v.round.size;
    const title = last ? 'Before the final results…' : roundEnd ? `End of Round ${v.round.number}` : 'Leaderboard';
    screen.innerHTML = `<div class="board"><h1 class="pop">${esc(title)}</h1><div class="rows">${rowsHTML(v.leaderboard || [])}</div></div>`;
    Sfx.play('bells');
  }

  // Final
  function drawFinal(v) {
    const lb = v.leaderboard || [];
    const pod = [lb[1], lb[0], lb[2]];
    const cls = ['p2', 'p1', 'p3'];
    screen.innerHTML = `
      <div class="final">
        <h1 class="pop">And the BYIONAIRE is…</h1>
        <div class="podium">
          ${pod.map((p, i) => p ? `<div class="step ${cls[i]} r${Math.min(3, p.rank)}"><div class="who">${esc(p.name)}</div><div class="pts">${fmt(p.score)}</div><div class="block">${ordinal(p.rank)}</div></div>` : '<div class="step"></div>').join('')}
        </div>
        <div class="rest">${lb.slice(3, 30).map(p => `<span>${ordinal(p.rank)} ${esc(p.name)} · ${fmt(p.score)}</span>`).join('')}</div>
      </div>`;
    Sfx.play('boom');
    setTimeout(() => { Sfx.play('fanfare'); Sky.confetti(260); }, 2500);
    setTimeout(() => Sky.confetti(200), 4000);
  }

  // ---------- Timer loop ----------
  function tick() {
    requestAnimationFrame(tick);
    if (view && view.auto && (view.state === 'reveal' || view.state === 'leaderboard') && view.remainingMs) {
      const s = Math.ceil(Math.max(0, timerEnd - performance.now()) / 1000);
      const txt = `${nextLabel}  ${s}s`;
      if (nextBtn.textContent !== txt) nextBtn.textContent = txt;
    }
    if (!view || view.state !== 'answering') { lastSecond = null; return; }
    const left = Math.max(0, timerEnd - performance.now());
    const bar = $('#timerBar'), num = $('#timerNum'), box = $('#timer');
    if (!bar) return;
    bar.setAttribute('stroke-dashoffset', String(276.46 * (1 - left / timerTotal)));
    const sec = Math.ceil(left / 1000);
    if (sec !== lastSecond) {
      num.textContent = sec;
      box.classList.toggle('low', sec <= 5);
      if (lastSecond !== null && sec <= 5 && sec > 0) { Sfx.play(sec % 2 ? 'tick' : 'tock'); Sfx.intensify(); }
      lastSecond = sec;
    }
  }
  requestAnimationFrame(tick);

  // ---------- Controls ----------
  function doNext() {
    if (!view) return;
    Sfx.unlock();
    if (view.state === 'final') { save(null); location.reload(); return; }
    nextBtn.disabled = true;
    socket.emit('host:next', (res) => {
      nextBtn.disabled = false;
      if (res && !res.ok && res.error) toast(res.error);
    });
  }
  nextBtn.addEventListener('click', doNext);
  $('#endBtn').addEventListener('click', () => {
    if (confirm('End the game now and show the final results?')) socket.emit('host:end', () => {});
  });
  const muteBtn = $('#muteBtn');
  function toggleMute() {
    Sfx.muted = !Sfx.muted;
    muteBtn.textContent = Sfx.muted ? 'Sound off' : 'Sound on';
    if (Sfx.muted) Sfx.stopBed(); else if (view && view.state === 'answering') Sfx.startBed();
  }
  function toggleAuto() {
    if (!view) return;
    socket.emit('host:auto', !view.auto, (res) => { if (res && !res.ok && res.error) toast(res.error); });
  }
  autoBtn.addEventListener('click', toggleAuto);
  muteBtn.addEventListener('click', toggleMute);
  function toggleFs() {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
  }
  $('#fsBtn').addEventListener('click', toggleFs);
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea') || e.repeat) return;
    if (e.target.closest('button') && (e.key === ' ' || e.key === 'Enter')) return; // the button handles its own click
    if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowRight') { e.preventDefault(); if (!nextBtn.disabled) doNext(); }
    else if (e.key === 'm' || e.key === 'M') toggleMute();
    else if (e.key === 'a' || e.key === 'A') toggleAuto();
    else if (e.key === 'f' || e.key === 'F') toggleFs();
  });
  document.addEventListener('pointerdown', () => Sfx.unlock(), { once: true });
})();
