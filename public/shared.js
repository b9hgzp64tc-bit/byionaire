/* Shared helpers for host and player pages: esc(), logoHTML(), audienceHTML(), Sky, Sfx, LETTERS, ordinal(), fmt() */
(function (w) {
  'use strict';

  const LETTERS = ['A', 'B', 'C', 'D'];

  // Escape user text before it goes into innerHTML
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function ordinal(n) {
    if (n == null) return '';
    const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }

  // 12345 -> "12,345"
  function fmt(n) { return Number(n || 0).toLocaleString('en-GB'); }

  // Ask the Audience bar chart. counts = votes for A–D; correct = index to highlight (or null).
  function audienceHTML(counts, correct) {
    const total = counts.reduce((a, b) => a + b, 0);
    const bars = counts.map((n, i) => {
      const pct = total ? Math.round(100 * n / total) : 0;
      const cls = correct == null ? '' : i === correct ? 'correct' : 'dim';
      return `<div class="aud-col ${cls}"><span class="aud-pct">${pct}%</span>
        <div class="aud-track"><div class="aud-bar" style="height:${pct}%;animation-delay:${i * 0.12}s"></div></div>
        <span class="aud-l">${LETTERS[i]}</span></div>`;
    }).join('');
    return `<div class="aud-chart" role="img" aria-label="Audience votes: ${counts.map((n, i) => `${LETTERS[i]} ${n}`).join(', ')}">${bars}</div>`;
  }

  function logoHTML(size) {
    return `<div class="logo ${size || ''}" aria-label="Who Wants To Be A BYIONAIRE">
      <div class="logo-ring"><div class="logo-inner">
        <span class="logo-small">Who wants to be a</span>
        <span class="logo-big">BYIONAIRE</span>
        <span class="logo-star">&#10022;</span>
      </div></div>
    </div>`;
  }

  // ---------- Sky: snow + confetti on a fixed canvas ----------
  const Sky = {
    canvas: null, ctx: null, flakes: [], bits: [], running: false, density: 1,
    init(density) {
      if (this.canvas) return;
      this.density = density || 1;
      const c = document.createElement('canvas');
      c.className = 'sky';
      document.body.prepend(c);
      this.canvas = c; this.ctx = c.getContext('2d');
      const resize = () => {
        const dpr = Math.min(2, w.devicePixelRatio || 1);
        c.width = innerWidth * dpr; c.height = innerHeight * dpr;
        c.style.width = innerWidth + 'px'; c.style.height = innerHeight + 'px';
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      };
      resize(); addEventListener('resize', resize);
      const n = Math.round(Math.min(140, innerWidth / 12) * this.density);
      for (let i = 0; i < n; i++) this.flakes.push(this.flake(true));
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) { this.running = true; requestAnimationFrame(t => this.tick(t)); }
    },
    flake(anywhere) {
      return { x: Math.random() * innerWidth, y: anywhere ? Math.random() * innerHeight : -10, r: 0.8 + Math.random() * 2.6,
        s: 0.3 + Math.random() * 0.9, d: Math.random() * Math.PI * 2, o: 0.35 + Math.random() * 0.5 };
    },
    confetti(count) {
      const colors = ['#f6c544', '#ffffff', '#e2453c', '#2fbf71', '#5aa9ff', '#ff8a1f'];
      for (let i = 0; i < (count || 160); i++) {
        this.bits.push({ x: innerWidth / 2 + (Math.random() - 0.5) * innerWidth * 0.6, y: innerHeight * 0.35,
          vx: (Math.random() - 0.5) * 14, vy: -6 - Math.random() * 12, g: 0.28 + Math.random() * 0.1,
          w: 6 + Math.random() * 8, h: 4 + Math.random() * 6, a: Math.random() * 6, va: (Math.random() - 0.5) * 0.4,
          c: colors[(Math.random() * colors.length) | 0], life: 0 });
      }
      if (!this.running && this.canvas) { this.running = true; requestAnimationFrame(t => this.tick(t)); }
    },
    tick() {
      const ctx = this.ctx; if (!ctx) return;
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      ctx.fillStyle = '#fff';
      for (const f of this.flakes) {
        f.d += 0.01; f.y += f.s; f.x += Math.sin(f.d) * 0.4;
        if (f.y > innerHeight + 5) Object.assign(f, this.flake(false));
        ctx.globalAlpha = f.o; ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      this.bits = this.bits.filter(b => b.y < innerHeight + 40 && b.life < 400);
      for (const b of this.bits) {
        b.life++; b.vy += b.g; b.vx *= 0.99; b.x += b.vx; b.y += b.vy; b.a += b.va;
        ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.a); ctx.fillStyle = b.c;
        ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h * Math.abs(Math.cos(b.a * 2))); ctx.restore();
      }
      requestAnimationFrame(t => this.tick(t));
    }
  };

  // ---------- Sfx: sounds made with WebAudio (no audio files) ----------
  const Sfx = {
    ctx: null, muted: false, bed: null,
    unlock() {
      if (!this.ctx) { try { this.ctx = new (w.AudioContext || w.webkitAudioContext)(); } catch (e) { return; } }
      if (this.ctx.state === 'suspended') this.ctx.resume();
    },
    tone(freq, start, dur, type, vol, slideTo) {
      const ctx = this.ctx; if (!ctx || this.muted) return;
      const t = ctx.currentTime + (start || 0);
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol || 0.2, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + dur + 0.05);
    },
    // ---------- Tension music for the answering phase (original, generated live) ----------
    // A dark minor drone through a slowly moving filter, a heartbeat-style bass pulse and a soft high
    // ping every bar. intensify() opens the filter and lifts the volume for the last few seconds.
    startBed() {
      const ctx = this.ctx;
      if (!ctx || this.muted || this.bed) return;
      const t = ctx.currentTime;
      const out = ctx.createGain();
      out.gain.setValueAtTime(0.0001, t);
      out.gain.exponentialRampToValueAtTime(0.55, t + 1.5);
      out.connect(ctx.destination);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.setValueAtTime(420, t); lp.Q.value = 5;
      lp.connect(out);
      const nodes = [];
      // Drone: A minor voicing (A2, C3, E3) with slight detune for width
      [[110, -7], [110, 7], [130.81, 4], [164.81, -3]].forEach(([f, d]) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = d; g.gain.value = 0.045;
        o.connect(g).connect(lp); o.start(t); nodes.push(o);
      });
      // Slow filter sweep so the drone breathes
      const lfo = ctx.createOscillator(), depth = ctx.createGain();
      lfo.frequency.value = 0.2; depth.gain.value = 160;
      lfo.connect(depth).connect(lp.frequency); lfo.start(t); nodes.push(lfo);
      const bed = { out, lp, nodes, n: 0, next: t + 0.3, beat: 60 / 92 };
      // Look-ahead scheduler for the pulse
      bed.timer = setInterval(() => {
        while (bed.next < ctx.currentTime + 0.3) { this.pulse(bed, bed.next); bed.next += bed.beat; bed.n++; }
      }, 100);
      this.bed = bed;
    },
    pulse(bed, at) {
      const ctx = this.ctx, step = bed.n % 8;
      // Heartbeat: a strong beat then a softer one, with the bass dropping a step on the second half of each phrase
      const base = step < 4 ? 55 : 49;
      const thump = (when, vol) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine';
        o.frequency.setValueAtTime(base * 2, when); o.frequency.exponentialRampToValueAtTime(base, when + 0.12);
        g.gain.setValueAtTime(0.0001, when); g.gain.exponentialRampToValueAtTime(vol, when + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, when + 0.35);
        o.connect(g).connect(bed.out); o.start(when); o.stop(when + 0.4);
      };
      thump(at, 0.5);
      thump(at + bed.beat * 0.28, 0.22);
      // Soft high ping at the start of each bar
      if (step % 4 === 0) {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'triangle'; o.frequency.value = step === 0 ? 880 : 784;
        g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.05, at + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, at + 0.8);
        o.connect(g).connect(bed.out); o.start(at); o.stop(at + 0.85);
      }
    },
    intensify() {
      const b = this.bed; if (!b || b.hot) return;
      b.hot = true;
      const t = this.ctx.currentTime;
      b.lp.frequency.cancelScheduledValues(t);
      b.lp.frequency.setValueAtTime(b.lp.frequency.value, t);
      b.lp.frequency.linearRampToValueAtTime(1600, t + 4);
      b.out.gain.cancelScheduledValues(t);
      b.out.gain.setValueAtTime(b.out.gain.value, t);
      b.out.gain.linearRampToValueAtTime(0.75, t + 4);
      b.beat = 60 / 120; // heartbeat speeds up
    },
    stopBed() {
      const b = this.bed; if (!b) return;
      this.bed = null;
      clearInterval(b.timer);
      const t = this.ctx.currentTime;
      b.out.gain.cancelScheduledValues(t);
      b.out.gain.setValueAtTime(Math.max(0.0001, b.out.gain.value), t);
      b.out.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      b.nodes.forEach(o => { try { o.stop(t + 0.4); } catch (e) { /* already stopped */ } });
      setTimeout(() => { try { b.out.disconnect(); } catch (e) { /* ignore */ } }, 600);
    },
    play(name) {
      if (!this.ctx || this.muted) return;
      switch (name) {
        case 'tick': this.tone(1200, 0, 0.05, 'square', 0.04); break;
        case 'tock': this.tone(800, 0, 0.06, 'square', 0.05); break;
        case 'join': this.tone(660, 0, 0.12, 'triangle', 0.12); this.tone(990, 0.08, 0.16, 'triangle', 0.12); break;
        case 'lock': this.tone(220, 0, 0.25, 'sawtooth', 0.08); this.tone(330, 0, 0.25, 'triangle', 0.08); break;
        case 'whoosh': this.tone(200, 0, 0.5, 'sine', 0.15, 900); break;
        case 'boom': this.tone(110, 0, 0.9, 'sine', 0.35, 40); this.tone(220, 0, 0.5, 'triangle', 0.1, 80); break;
        case 'reveal':
          this.tone(392, 0, 0.18, 'triangle', 0.16); this.tone(523, 0.15, 0.18, 'triangle', 0.16);
          this.tone(659, 0.3, 0.18, 'triangle', 0.16); this.tone(784, 0.45, 0.6, 'triangle', 0.18); break;
        case 'correct': this.tone(523, 0, 0.15, 'triangle', 0.18); this.tone(784, 0.12, 0.35, 'triangle', 0.18); break;
        case 'wrong': this.tone(300, 0, 0.25, 'sawtooth', 0.1, 200); this.tone(180, 0.2, 0.45, 'sawtooth', 0.1, 110); break;
        case 'bells':
          [1047, 1319, 1568, 2093].forEach((f, i) => { this.tone(f, i * 0.09, 0.6, 'sine', 0.08); this.tone(f * 2.01, i * 0.09, 0.3, 'sine', 0.02); });
          break;
        case 'fanfare':
          [[523, 0], [523, 0.15], [523, 0.3], [659, 0.45], [784, 0.7], [659, 0.95], [784, 1.1], [1047, 1.3]]
            .forEach(([f, t]) => { this.tone(f, t, 0.3, 'square', 0.06); this.tone(f / 2, t, 0.3, 'triangle', 0.08); });
          break;
      }
    }
  };

  w.LETTERS = LETTERS; w.esc = esc; w.ordinal = ordinal; w.fmt = fmt; w.logoHTML = logoHTML; w.audienceHTML = audienceHTML; w.Sky = Sky; w.Sfx = Sfx;
})(window);
