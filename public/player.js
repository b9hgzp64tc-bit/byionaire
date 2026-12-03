/* Player (phone) page */
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const app = $('#app');
  const conn = $('#conn');
  const STORE = 'byi:player';

  const socket = io({ transports: ['websocket', 'polling'] });
  let view = null;
  let drawnKey = '';
  let timerEnd = 0, timerTotal = 1;
  let pending = false; // waiting for an answer ack

  Sky.init(0.5);

  function saved() { try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { return null; } }
  function save(v) { try { v ? localStorage.setItem(STORE, JSON.stringify(v)) : localStorage.removeItem(STORE); } catch (e) { /* ignore */ } }
  const buzz = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch (e) { /* ignore */ } };
  const urlPin = () => (new URLSearchParams(location.search).get('pin') || '').replace(/\D/g, '').slice(0, 6);

  // ---------- Join ----------
  function showJoin(err, keepName) {
    view = null; drawnKey = 'join';
    const s = saved();
    const pin = urlPin() || (s && s.pin) || '';
    const name = keepName || (s && s.name) || '';
    app.innerHTML = `
      <div class="p-join">
        ${logoHTML('md purple')}
        <form id="joinForm" autocomplete="off" novalidate>
          <input class="input pin-in" id="pin" inputmode="numeric" pattern="[0-9]*" maxlength="6" placeholder="Game PIN" aria-label="Game PIN" value="${esc(pin)}">
          <input class="input" id="name" maxlength="16" placeholder="Your name" aria-label="Your name" value="${esc(name)}" autocapitalize="words" enterkeyhint="go">
          <button class="btn" type="submit" id="joinBtn">Let's play!</button>
          <div class="error" id="joinErr">${esc(err || '')}</div>
        </form>
      </div>`;
    const pinIn = $('#pin'), nameIn = $('#name');
    (pin ? nameIn : pinIn).focus();
    pinIn.addEventListener('input', () => { pinIn.value = pinIn.value.replace(/\D/g, '').slice(0, 6); });
    $('#joinForm').addEventListener('submit', (e) => {
      e.preventDefault();
      Sfx.unlock();
      const p = pinIn.value.trim(), n = nameIn.value.trim();
      if (p.length !== 6) { $('#joinErr').textContent = 'The PIN has 6 digits'; pinIn.focus(); return; }
      if (!n) { $('#joinErr').textContent = 'Please enter your name'; nameIn.focus(); return; }
      $('#joinBtn').disabled = true;
      socket.emit('player:join', { pin: p, name: n }, (res) => {
        $('#joinBtn') && ($('#joinBtn').disabled = false);
        if (!res || !res.ok) { $('#joinErr').textContent = (res && res.error) || 'Could not join'; return; }
        save({ pin: res.pin, playerId: res.playerId, name: res.name });
        if (urlPin()) history.replaceState(null, '', '/');
        buzz(30);
      });
    });
  }

  // ---------- Socket ----------
  socket.on('connect', () => {
    conn.classList.add('hidden');
    const s = saved();
    if (s && s.pin && s.playerId) {
      if (urlPin() && urlPin() !== s.pin) { showJoin(); return; } // scanned a different game's QR code
      socket.emit('player:resume', { pin: s.pin, playerId: s.playerId }, (res) => {
        if (!res || !res.ok) { save({ pin: urlPin() || '', name: s.name }); showJoin(); }
      });
    } else if (!view) showJoin();
  });
  socket.on('disconnect', () => conn.classList.remove('hidden'));
  socket.on('player:kicked', () => {
    const s = saved();
    save(null);
    view = null; drawnKey = 'kicked';
    app.innerHTML = `<div class="p-msg"><div class="emoji">👋</div><h1>You were removed from the game</h1><button class="btn" id="again">Join again</button></div>`;
    $('#again').addEventListener('click', () => showJoin('', s && s.name));
  });
  socket.on('player:state', render);

  // ---------- Render ----------
  function header(v) {
    return `<header class="p-head"><span class="nm">${esc(v.me.name)}</span><span class="sc" id="myScore">${fmt(v.me.score)} pts</span></header>`;
  }

  function render(v) {
    const prev = view;
    view = v;
    timerEnd = performance.now() + (v.remainingMs || 0);
    timerTotal = Math.max(1, v.phaseMs || 1);
    const key = [v.state, v.qIndex, v.answered, v.hidden.join(','), v.audience ? 'aud' : ''].join(':');
    if (key === drawnKey && !pending) { const sc = $('#myScore'); if (sc) sc.textContent = fmt(v.me.score) + ' pts'; return; }
    drawnKey = key;
    pending = false;
    const body = ({
      lobby: lobbyHTML, round: roundHTML, reading: readingHTML, answering: answeringHTML,
      reveal: resultHTML, leaderboard: resultHTML, final: finalHTML
    })[v.state](v);
    app.innerHTML = header(v) + `<main class="p-body">${body}</main>` + `<footer class="p-foot">PIN ${esc(v.pin)}</footer>`;
    if (v.state === 'answering' && !v.answered) bindAnswers(v);
    // Feedback when the answer is revealed
    if (v.state === 'reveal' && (!prev || prev.state !== 'reveal')) {
      const r = v.result;
      if (r && r.correct) { Sfx.play('correct'); buzz([40, 60, 40]); Sky.confetti(60); }
      else { Sfx.play('wrong'); buzz(250); }
    }
    if (v.state === 'final' && (!prev || prev.state !== 'final')) {
      if (v.me.rank && v.me.rank <= 3) { Sky.confetti(220); Sfx.play('fanfare'); }
      buzz([60, 80, 60, 80, 200]);
    }
    if (v.state === 'round' && (!prev || prev.state !== 'round')) buzz(40);
  }

  function lobbyHTML(v) {
    return `<div class="p-msg">${logoHTML('sm purple')}
      <h1>You're in!</h1>
      <h2>Look for <b class="gold">${esc(v.me.name)}</b> on the big screen</h2>
      <div class="spinner" style="margin-top:1rem"></div>
      <h2 style="font-size:1rem">${v.playerCount} player${v.playerCount === 1 ? '' : 's'} so far · waiting for the host to start</h2></div>`;
  }

  function roundHTML(v) {
    const r = v.round;
    return `<div class="p-msg"><h2>Round ${r.number} of ${r.count}</h2><h1 class="gold zoom">${esc(r.name)}</h1><h2>${r.size} questions</h2></div>`;
  }

  function qHead(v, withLogo = true) {
    const q = v.question;
    return `${withLogo ? `<div class="p-logo">${logoHTML('xs purple')}</div>` : ''}<div class="p-cat">Q${v.qIndex + 1} of ${v.total} · ${esc(q.category)} ${q.double ? '<span class="badge double">×2</span>' : ''}</div>
      <div class="p-q">${esc(q.question)}</div>`;
  }

  function readingHTML(v) {
    return `${qHead(v)}<div class="p-msg"><div class="spinner"></div><h2>Get ready…</h2>
      ${lifelineTip(v.me)}</div>`;
  }

  function lifelineTip(me) {
    const left = [!me.fiftyUsed && '50:50', !me.audienceUsed && 'Ask the Audience'].filter(Boolean);
    return left.length ? `<h2 style="font-size:.95rem">Lifelines left this game: ${left.join(' and ')}</h2>` : '';
  }

  // The 2×2 answer grid. opts: interactive (buttons), pick (my answer), correct (after the reveal), hideGone (hide 50:50 removals)
  function answersHTML(v, opts) {
    const hidden = new Set(opts.hideGone ? v.hidden : []);
    return `<div class="p-answers" id="answers">${v.question.answers.map((a, i) => {
      let cls = 'ans';
      if (hidden.has(i)) cls += ' gone';
      if (opts.correct != null) cls += i === opts.correct ? ' correct' : i === opts.pick ? ' wrong' : ' dim';
      else if (opts.pick != null) cls += i === opts.pick ? ' selected' : ' dim';
      const inner = `<span class="l">${LETTERS[i]}:</span><span class="t">${esc(a)}</span>`;
      return opts.interactive
        ? `<button type="button" class="${cls}" data-i="${i}" ${hidden.has(i) ? 'disabled tabindex="-1" aria-hidden="true"' : ''}>${inner}</button>`
        : `<div class="${cls}">${inner}</div>`;
    }).join('')}</div>`;
  }

  function answeringHTML(v) {
    if (v.answered) {
      return `${qHead(v)}${answersHTML(v, { pick: v.myChoice, hideGone: true })}
        <div class="p-msg p-locked"><h1>Locked in!</h1><h2>Fingers crossed…</h2></div>`;
    }
    return `${qHead(v)}
      <div class="p-tools">
        <button class="btn small" id="fifty" type="button" ${v.me.fiftyUsed ? 'disabled' : ''}>50:50</button>
        <button class="btn small" id="audience" type="button" ${v.me.audienceUsed ? 'disabled' : ''} aria-label="Ask the Audience">👥 Ask</button>
        <div class="p-timebar" id="tbar"><div id="tfill"></div></div><span class="p-time" id="tnum"></span>
      </div>
      ${v.audience ? `<div class="p-aud pop"><div class="p-aud-t">The audience says… <span class="muted">(${v.audience.votes} vote${v.audience.votes === 1 ? '' : 's'} so far)</span></div>${audienceHTML(v.audience.counts, null)}</div>` : ''}
      ${answersHTML(v, { interactive: true, hideGone: true })}
      <div class="error" id="ansErr"></div>`;
  }

  function bindAnswers(v) {
    $('#answers').addEventListener('click', (e) => {
      const b = e.target.closest('button.ans');
      if (!b || b.disabled || pending) return;
      const choice = Number(b.dataset.i);
      pending = true;
      b.classList.add('selected');
      app.querySelectorAll('#answers button').forEach(x => { x.disabled = true; if (x !== b) x.classList.add('dim'); });
      Sfx.unlock(); Sfx.play('lock'); buzz(30);
      socket.emit('player:answer', choice, (res) => {
        if (res && res.ok) return; // the server sends a fresh player:state
        pending = false;
        drawnKey = '';
        if (view) render(view);
        const err = $('#ansErr');
        if (err) err.textContent = (res && res.error) || 'Could not send answer';
      });
    });
    const f = $('#fifty');
    if (f) f.addEventListener('click', () => {
      f.disabled = true;
      socket.emit('player:fifty', (res) => {
        if (!res || !res.ok) { const err = $('#ansErr'); if (err) err.textContent = (res && res.error) || '50:50 failed'; }
      });
    });
    const au = $('#audience');
    if (au) au.addEventListener('click', () => {
      au.disabled = true;
      Sfx.unlock(); buzz(30);
      socket.emit('player:audience', (res) => {
        if (res && res.ok) return; // the server sends a fresh player:state with the votes
        if (view && !view.me.audienceUsed && $('#audience')) $('#audience').disabled = false; // not used up, e.g. nobody has voted yet
        const err = $('#ansErr'); if (err) err.textContent = (res && res.error) || 'Ask the Audience failed';
      });
    });
  }

  function resultHTML(v) {
    const r = v.result, q = v.question;
    let box;
    if (r && r.correct) {
      box = `<div class="result good pop"><h1>🎉 Correct!</h1>
        <div class="pts">+${fmt(r.points)}${q && q.double ? ' <span class="badge double">×2</span>' : ''}</div>
        ${r.bonus ? `<div class="bonus">🔥 Streak bonus +${fmt(r.bonus)}</div>` : ''}</div>`;
    } else if (r && r.choice != null) {
      box = `<div class="result bad pop"><h1>❄️ Not this time</h1><h2>The right answer is in green</h2></div>`;
    } else {
      box = `<div class="result none pop"><h1>⏰ Out of time</h1><h2>The right answer is in green</h2></div>`;
    }
    const grid = q && q.correct != null ? qHead(v, false) + answersHTML(v, { correct: q.correct, pick: r ? r.choice : null }) : '';
    const behind = v.me.behind ? `<h2 style="font-size:1rem">${fmt(v.me.behind.by)} pts behind ${esc(v.me.behind.name)}</h2>` : (v.me.rank === 1 ? '<h2 style="font-size:1rem">You\'re in the lead! 👑</h2>' : '');
    return `${grid}<div class="p-msg p-res">${box}
      <div class="stat"><div><b>${ordinal(v.me.rank)}</b><span>place</span></div><div><b>${fmt(v.me.score)}</b><span>points</span></div><div><b>${v.me.streak}</b><span>streak</span></div></div>
      ${behind}</div>`;
  }

  function finalHTML(v) {
    const pod = (v.podium || []).map(p => `<div>${ordinal(p.rank)} · <b>${esc(p.name)}</b> · ${fmt(p.score)}</div>`).join('');
    const msg = v.me.rank === 1 ? 'You are the BYIONAIRE!' : v.me.rank <= 3 ? 'On the podium!' : 'Thanks for playing!';
    return `<div class="p-msg">${logoHTML('sm purple')}
      <h2>You finished</h2><div class="big pop">${ordinal(v.me.rank)}</div>
      <h1>${msg}</h1>
      <div class="stat"><div><b>${fmt(v.me.score)}</b><span>points</span></div><div><b>${v.me.correctCount}/${v.total}</b><span>correct</span></div></div>
      <div class="panel" style="margin-top:1rem;width:100%;display:grid;gap:.4rem">${pod}</div>
      <h2 style="font-size:1rem;margin-top:.5rem">Merry Christmas! 🎄</h2></div>`;
  }

  // ---------- Timer bar ----------
  function tick() {
    requestAnimationFrame(tick);
    if (!view || view.state !== 'answering') return;
    const fill = $('#tfill'), num = $('#tnum');
    if (!fill) return;
    const left = Math.max(0, timerEnd - performance.now());
    fill.style.width = (100 * left / timerTotal) + '%';
    const sec = Math.ceil(left / 1000);
    if (num.textContent !== String(sec)) num.textContent = sec;
    $('#tbar').classList.toggle('low', sec <= 5);
  }
  requestAnimationFrame(tick);
})();
