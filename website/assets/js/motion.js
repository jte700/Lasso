/* Shared motion for the site's canvas heroes (Loop's logo, loop-mark.js; the MCP intro,
   mcp-intro.js), after the launch films in trailer/bento: springs and hops from anim.js, the
   mascot drawn and moved as in the films (jelly follow-through, breathing, blinks), and a stage:
   a canvas over the whole hero, so things come in from the page's edges, with the films' motion
   blur (while things move fast, each frame averages five moments across a half-frame shutter).
   A stage starts its scene once the page has arrived, replays it when its box is pressed, and
   with reduced motion draws the finished frame once. Every moment of a scene is a pure function
   of time, so any frame can be drawn on its own. */
(() => {
  'use strict';

  // ------------------------------------------------------------------ time
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, t) => a + (b - a) * t;
  const prog = (t, t0, t1) => clamp((t - t0) / (t1 - t0));
  const wrap = (v, p) => ((v % p) + p) % p;
  const ease = {
    inQuad: (t) => t * t,
    inCubic: (t) => t * t * t,
    outCubic: (t) => 1 - (1 - t) ** 3,
    inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
    outQuart: (t) => 1 - (1 - t) ** 4,
    outQuint: (t) => 1 - (1 - t) ** 5,
    outExpo: (t) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t)),
    inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
    // A hop leaves quickly and lands faster, so the landing reads as an impact.
    hop: (t) => t * (0.55 + 0.45 * t),
  };
  const SPR = {
    pop: { k: 300, c: 14 },
    snap: { k: 250, c: 17 },
    look: { k: 230, c: 24 },
    glide: { k: 260, c: 32.2 },
    settle: { k: 150, c: 24.5 },
  };
  // The step response of a damped spring at rest: 0 before it starts, settling on 1.
  function spring(t, { k, c }) {
    if (t <= 0) return 0;
    const w0 = Math.sqrt(k);
    const z = c / (2 * w0);
    if (z < 1) {
      const wd = w0 * Math.sqrt(1 - z * z);
      return 1 - Math.exp(-z * w0 * t) * (Math.cos(wd * t) + ((z * w0) / wd) * Math.sin(wd * t));
    }
    return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
  }
  // A value that springs from one target to the next: steps are [time, target].
  function chain(t, v0, steps, p = SPR.snap) {
    let v = v0;
    let prev = v0;
    for (const [ti, vi] of steps) { v += (vi - prev) * spring(t - ti, p); prev = vi; }
    return v;
  }
  const look2 = (t, steps) => [chain(t, 0, steps.map(([ti, v]) => [ti, v[0]]), SPR.look), chain(t, 0, steps.map(([ti, v]) => [ti, v[1]]), SPR.look)];
  // 1 means open; each time in the list closes the eyes briefly.
  function blink(t, times, d = 0.14) {
    let v = 1;
    for (const b of times) {
      const p = (t - b) / d;
      if (p > 0 && p < 1) v = Math.min(v, 1 - Math.sin(Math.PI * p) * 0.92);
    }
    return v;
  }
  // A point on a hop from a to b, its arc rising h above the line between them.
  const hop = (p, a, b, h) => [lerp(a[0], b[0], p), lerp(a[1], b[1], p) - h * 4 * p * (1 - p)];
  // The wobble of a landing: squash, then a few dying bounces.
  function thud(t, t0, f = 2.6, d = 7) {
    if (t < t0) return 0;
    const q = t - t0;
    return Math.exp(-d * q) * Math.cos(2 * Math.PI * f * q) * (1 - Math.exp(-q / 0.025));
  }
  // A damped kick that starts at t0 and dies away.
  function kick(t, t0, f = 3, d = 7) {
    if (t < t0) return 0;
    const q = t - t0;
    return Math.exp(-d * q) * Math.sin(2 * Math.PI * f * q);
  }
  function hash(n) {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  }

  // ------------------------------------------------------------------ the mascot
  const SKY = '#8ec5f4';
  const EYE = '#0b1a28';
  const SIT = 0.355; // from a mascot's centre to its feet, as a share of its size
  const M = (o) => ({ x: 480, y: 270, s: 60, rot: 0, sx: 1, sy: 1, o: 1, look: [0, 0], blink: 1, happy: 0, origin: [0.5, 0.86], color: SKY, ...o });
  function leap(st, t, t0, t1, a, b, h, s0, s1, spin = 0) {
    const p = ease.hop(prog(t, t0, t1));
    [st.x, st.y] = hop(p, a, b, h);
    st.s = lerp(s0, s1, p);
    if (spin) { st.rot = spin * p; st.origin = [0.5, 0.5]; }
    return st;
  }
  function land(st, t, t0, amt = 0.16) {
    const q = thud(t, t0, 2.6, 7) * amt;
    st.sx *= 1 + q; st.sy *= 1 - q;
    return st;
  }

  // Once a scene has played out, a mascot keeps living: a blink every few seconds, a new place to
  // look, and now and then a small happy hop. v is the time since that began; life gives each
  // mascot its own rhythm: { hop: seconds into each nine, blink: [period, offset], look: [period,
  // offset], last: the look it was left with, range: how far it looks about }.
  function lookTarget(seed, k, last, range) {
    if (k < 0) return last;
    return [(hash(k * 3 + seed * 17 + 1) * 2 - 1) * range[0], (hash(k * 3 + seed * 17 + 2) * 2 - 1) * range[1]];
  }
  function idle(st, v, seed, life) {
    if (v < 0 || st.o < 0.5) return st;
    if (life.hop != null) {
      const c = wrap(v - life.hop, life.every || 9);
      const crouch = Math.sin(Math.PI * prog(c, 0, 0.1));
      const air = Math.sin(Math.PI * prog(c, 0.1, 0.38));
      st.y -= st.s * 0.25 * air;
      const q = thud(c, 0.38, 2.6, 8) * 0.16 - 0.1 * crouch;
      st.sx *= 1 + q; st.sy *= 1 - q;
      if (v > life.hop) st.happy = c > 0.04 && c < 0.9 ? 1 : 0;
    }
    const [bp, bo] = life.blink;
    const b = wrap(v - bo, bp);
    if (v > bo && b < 0.14) st.blink = Math.min(st.blink, 1 - Math.sin(Math.PI * b / 0.14) * 0.92);
    const [lp, lo] = life.look;
    if (v > lo) {
      const k = Math.floor((v - lo) / lp);
      const range = life.range || [3.2, 1.4];
      const a = lookTarget(seed, k - 1, life.last, range);
      const z = lookTarget(seed, k, life.last, range);
      const p = spring(v - lo - k * lp, SPR.look);
      st.look = [lerp(a[0], z[0], p), lerp(a[1], z[1], p)];
    }
    return st;
  }

  // Follow-through, as in the films: each body is a jelly whose mass trails its path through an
  // underdamped spring; its lean and the turn of its head come from a critically damped velocity.
  const DT = 1 / 120;
  const KN = 56;
  const W0 = 17;
  const ZETA = 0.55;
  const WD = W0 * Math.sqrt(1 - ZETA * ZETA);
  const WC = 15;
  const KER = [];
  const VK = [];
  for (let k = 0; k <= KN + 1; k++) {
    const tk = k * DT;
    KER.push(Math.exp(-ZETA * W0 * tk) * Math.sin(WD * tk));
    VK.push((tk + DT / 2) * Math.exp(-WC * tk));
  }
  function jelly(t, st, raw) {
    const P = [st];
    for (let k = 1; k <= KN + 1; k++) P.push(raw(Math.max(0, t - k * DT)));
    let n = KN + 1;
    for (let k = 1; k <= KN + 1; k++) {
      const a = P[k - 1];
      const b = P[k];
      if (b.o < 0.5 || Math.hypot(a.x - b.x, a.y - b.y) > 0.5 * Math.max(a.s, 30) || Math.abs(a.s - b.s) > 0.3 * Math.max(a.s, 30)) { n = k - 1; break; }
    }
    const at = (k) => P[Math.min(k, n)];
    let mx = 0; let my = 0; let mw = 0;
    let vx = 0; let vy = 0; let vw = 0;
    for (let k = 0; k <= KN; k++) {
      const q = at(k);
      mx += q.x * KER[k]; my += q.y * KER[k]; mw += KER[k];
      const r = at(k + 1);
      vx += ((q.x - r.x) / DT) * VK[k]; vy += ((q.y - r.y) / DT) * VK[k]; vw += VK[k];
    }
    mx /= mw; my /= mw; vx /= vw; vy /= vw;
    const sz = Math.max(st.s, 24);
    const speed = Math.hypot(vx, vy);
    if (speed > 1e-3) {
      const ux = vx / speed;
      const uy = vy / speed;
      const along = ((st.x - mx) * ux + (st.y - my) * uy) / sz;
      const sure = Math.min(1, speed / (sz * 0.6));
      const a = (along > 0 ? Math.min(0.5, along * 0.7) : Math.max(-0.2, along * 0.6)) * sure;
      st.deform = { a, th: Math.atan2(uy, ux) };
    }
    st.rot += Math.max(-12, Math.min(12, (vx / sz) * 1.1));
    st.look = [st.look[0] + Math.max(-3.5, Math.min(3.5, (vx / sz) * 0.35)), st.look[1]];
  }
  // A mascot as drawn at time T: its raw path, eyes that blink across a change of expression,
  // follow-through, breathing and a slow sway (phase sets each one's own rhythm).
  const happyAt = (raw, t) => (raw(t).happy ?? 0) > 0.5;
  function live(raw, T, phase = 0) {
    const st = raw(T);
    const h0 = happyAt(raw, T - 0.08);
    if (h0 !== happyAt(raw, T + 0.08)) {
      let ts = T - 0.08;
      while (ts < T + 0.08 && happyAt(raw, ts) === h0) ts += 0.01;
      const p = clamp((T - (ts - 0.07)) / 0.14);
      st.blink = Math.min(st.blink, 1 - 0.92 * Math.sin(Math.PI * p));
    }
    if (st.o > 0.5) jelly(T, st, raw);
    const t = T + 23.04;
    const br = Math.sin(2 * Math.PI * 1.15 * t + phase);
    st.sy *= 1 + 0.022 * br;
    st.sx *= 1 - 0.014 * br;
    st.rot += 2.2 * Math.sin(2 * Math.PI * 0.55 * t + 0.8 + phase);
    return st;
  }

  // The kit's mascot, in its 100 by 100 box: the body, and the hat over it.
  const BODY = new Path2D('M25 40L75 40L75 65C75 78 65 86 50 86C35 86 25 78 25 65Z');
  const HAT = new Path2D('M33 18C37 15 42 22 50 22C58 22 63 15 67 18C71 21 72 29 74 34C78 36 82 33 85 31C89 28 92 32 90 37C87 43 80 46 75 47L25 47C20 46 13 43 10 37C8 32 11 28 15 31C18 33 22 36 26 34C28 29 29 21 33 18Z');
  // A rounded rectangle, its corners no rounder than half its sides.
  function roundRect(ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  // Where a mascot's drawing box goes: as the films' CSS, translate to the box, then about the
  // transform origin a stretch along the path (centred on the body; a squash keeps the feet
  // planted), the turn and the squash.
  function placeMascot(ctx, m) {
    const { s } = m;
    const [ox, oy] = m.origin;
    ctx.translate(m.x - s / 2 + ox * s, m.y - s / 2 + oy * s);
    const d = m.deform;
    if (d && Math.abs(d.a) > 0.002) {
      const k = 1 + d.a;
      const off = d.a > 0 ? (0.505 - oy) * s : 0;
      ctx.translate(0, off);
      ctx.rotate(d.th);
      ctx.scale(k, 1 / Math.sqrt(k));
      ctx.rotate(-d.th);
      ctx.translate(0, -off);
    }
    ctx.rotate((m.rot * Math.PI) / 180);
    ctx.scale(m.sx, m.sy);
    ctx.translate(-ox * s, -oy * s);
    ctx.scale(s / 100, s / 100);
  }
  // A point given in the mascot's own 100 by 100 box, where it is drawn on the stage.
  function mascotPoint(m, px, py) {
    const g = new DOMMatrix();
    const fake = { translate: (x, y) => g.translateSelf(x, y), rotate: (a) => g.rotateSelf((a * 180) / Math.PI), scale: (x, y) => g.scaleSelf(x, y) };
    placeMascot(fake, m);
    const p = g.transformPoint({ x: px, y: py });
    return [p.x, p.y];
  }
  function drawMascot(ctx, m) {
    if (m.o <= 0.002 || m.s <= 0.5) return;
    ctx.save();
    ctx.globalAlpha *= Math.min(1, m.o);
    placeMascot(ctx, m);
    // A turn of the head swings the eyes across the face; the hat, further back, moves less.
    const turn = Math.max(-1.3, Math.min(1.3, m.look[0] / 4));
    const ly = m.look[1] * 1.5;
    ctx.fillStyle = m.color;
    ctx.fill(BODY);
    ctx.save();
    ctx.translate(turn * 2.6, -ly * 0.25);
    ctx.fill(HAT);
    ctx.restore();
    const half = 8.5 * (1 - 0.16 * Math.abs(turn));
    const happy = m.happy > 0.5;
    ctx.fillStyle = EYE;
    ctx.strokeStyle = EYE;
    ctx.lineWidth = 3.83;
    ctx.lineCap = 'round';
    for (const side of [-1, 1]) {
      const ex = 50 + side * half + turn * 8.5;
      // The eye on the side the head turns toward is further round the face, so it narrows.
      const near = side * turn > 0 ? 1 - 0.3 * Math.abs(turn) : 1 - 0.06 * Math.abs(turn);
      if (happy) {
        const aw = 4.59 * near;
        ctx.beginPath();
        ctx.moveTo(ex - aw, 61.75 + ly);
        ctx.quadraticCurveTo(ex, 52.63 + ly, ex + aw, 61.75 + ly);
        ctx.stroke();
      } else {
        const w = 6.38 * near;
        const h = Math.max(1.8, 17.54 * m.blink);
        roundRect(ctx, ex - w / 2, 60 - h / 2 + ly, w, h, 3.19);
        ctx.fill();
      }
    }
    ctx.restore();
  }
  // A generous box round a mascot, for the stage's bounds.
  const mascotBounds = (m, add) => m.o > 0.002 && m.s > 0.5 && add(m.x, m.y - 0.1 * m.s, 1.5 * m.s * Math.max(1, m.sx, m.sy));

  // ------------------------------------------------------------------ the stage
  // o: { mark (the box in the page), box ({ x, y, w, h }: the stage units it stands for),
  //      fonts (to wait for), lead (seconds after arrival before the scene starts), out (how long
  //      a replay's exit takes), fast (u => whether the scene still moves fast at u), rest (the u
  //      drawn with reduced motion), prepare (after fonts), theme (css of the box, on a change of
  //      light or dark), scene ((T, at) => { draw(ctx), bounds(add) }) }
  // at(T) gives the build playing at T: { u: seconds since it began, out: when its exit began }.
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const SUB = 5;
  const STEP = 1 / 480;
  const clock = () => performance.now() / 1000;
  function stage(o) {
    const { mark, box: BOX } = o;
    const hero = mark.closest('.page-hero') || mark.parentElement;
    const canvas = document.createElement('canvas');
    canvas.className = 'motion-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    hero.prepend(canvas);
    const ctx = canvas.getContext('2d');
    let blurCanvas = null;
    let bctx = null;
    let dpr = 1;
    let view = null; // stage units to canvas pixels
    let last = null; // the canvas pixels drawn on last frame
    let ready = false;
    let builds = [];
    const buildAt = (T) => {
      for (let k = builds.length - 1; k >= 0; k--) if (builds[k].start <= T) return builds[k];
      return builds[0];
    };
    const at = (T) => {
      const b = buildAt(T);
      return b ? { u: T - b.start, out: b.out } : null;
    };

    function layout() {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      const hr = hero.getBoundingClientRect();
      const mr = mark.getBoundingClientRect();
      const w = Math.round(hr.width * dpr);
      const h = Math.round(hr.height * dpr);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      if (blurCanvas && (blurCanvas.width !== w || blurCanvas.height !== h)) { blurCanvas.width = w; blurCanvas.height = h; }
      const k = mr.width / BOX.w;
      mark.style.setProperty('--k', k.toFixed(4));
      view = { k: k * dpr, x: (mr.left - hr.left - BOX.x * k) * dpr, y: (mr.top - hr.top - BOX.y * k) * dpr };
      last = { x: 0, y: 0, w, h };
    }
    function toCanvas(b) {
      if (!(b[2] > b[0])) return null;
      const x = Math.max(0, Math.floor(b[0] * view.k + view.x) - 2);
      const y = Math.max(0, Math.floor(b[1] * view.k + view.y) - 2);
      const r = Math.min(canvas.width, Math.ceil(b[2] * view.k + view.x) + 2);
      const btm = Math.min(canvas.height, Math.ceil(b[3] * view.k + view.y) + 2);
      return r > x && btm > y ? { x, y, w: r - x, h: btm - y } : null;
    }
    const union = (a, b) => {
      if (!a) return b;
      if (!b) return a;
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
    };
    const toStage = (c) => c.setTransform(view.k, 0, 0, view.k, view.x, view.y);

    function draw(T) {
      const b = builds[builds.length - 1];
      const fast = !still && b && (T < b.start || o.fast(T - b.start));
      const n = fast ? SUB : 1;
      const scenes = [];
      const bx = [Infinity, Infinity, -Infinity, -Infinity];
      const add = (x, y, r) => {
        bx[0] = Math.min(bx[0], x - r); bx[1] = Math.min(bx[1], y - r);
        bx[2] = Math.max(bx[2], x + r); bx[3] = Math.max(bx[3], y + r);
      };
      for (let k = 0; k < n; k++) { const sc = o.scene(T - k * STEP, at); scenes.push(sc); sc.bounds(add); }
      const rect = toCanvas(bx);
      const wipe = union(last, rect);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (wipe) ctx.clearRect(wipe.x, wipe.y, wipe.w, wipe.h);
      last = rect;
      if (!rect) return;
      if (n === 1) {
        ctx.save();
        ctx.beginPath(); ctx.rect(rect.x, rect.y, rect.w, rect.h); ctx.clip();
        toStage(ctx);
        scenes[0].draw(ctx);
        ctx.restore();
        return;
      }
      if (!blurCanvas) {
        blurCanvas = document.createElement('canvas');
        blurCanvas.width = canvas.width;
        blurCanvas.height = canvas.height;
        bctx = blurCanvas.getContext('2d');
      }
      // Adding each moment at a fifth of its strength averages them (colours are premultiplied).
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 1 / n;
      for (const sc of scenes) {
        bctx.setTransform(1, 0, 0, 1, 0, 0);
        bctx.clearRect(rect.x, rect.y, rect.w, rect.h);
        bctx.save();
        bctx.beginPath(); bctx.rect(rect.x, rect.y, rect.w, rect.h); bctx.clip();
        toStage(bctx);
        sc.draw(bctx);
        bctx.restore();
        ctx.drawImage(blurCanvas, rect.x, rect.y, rect.w, rect.h, rect.x, rect.y, rect.w, rect.h);
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    }

    let visible = false;
    let raf = 0;
    const tick = () => {
      raf = 0;
      draw(clock());
      if (visible && !document.hidden) raf = requestAnimationFrame(tick);
    };
    const run = () => { if (!raf && ready && visible && !document.hidden && !still) raf = requestAnimationFrame(tick); };
    function redraw() {
      if (!ready) return;
      layout();
      if (still) draw(builds[0].start + o.rest);
      else if (!raf) draw(clock());
    }
    const readTheme = () => o.theme && o.theme(getComputedStyle(mark));
    function begin() {
      ready = true;
      readTheme();
      if (o.prepare) o.prepare();
      layout();
      // With reduced motion the build is placed far enough back that it has finished.
      builds = [{ start: still ? -10 - o.rest : clock() + (o.lead ?? 0.45), out: null }];
      if (still) redraw(); else run();
    }

    // Pressing the box sends the scene off (the scene draws that from at().out) and plays it again.
    const play = mark.querySelector('[data-replay]');
    if (play) {
      if (still) play.hidden = true;
      play.addEventListener('click', () => {
        if (!ready || still) return;
        const T = clock();
        const b = builds[builds.length - 1];
        // While the last press is still sending things off, another does nothing.
        if (T < b.start) return;
        b.out = T - b.start;
        builds = [b, { start: T + (o.out ?? 0.42), out: null }];
        run();
      });
    }

    new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1].isIntersecting;
      run();
    }).observe(hero);
    document.addEventListener('visibilitychange', run);
    document.addEventListener('lasso:theme', () => { readTheme(); redraw(); });
    new ResizeObserver(redraw).observe(hero);
    new ResizeObserver(redraw).observe(mark);

    // The scene waits until the page has arrived, then a beat, so it is seen from its start.
    // Coming from another page of the site, the page fades in (a view transition) and the scene
    // begins after that fade; on a first visit it begins once the page is shown. If the page was
    // revealed before this script ran, a short wait stands in for the fade.
    const arrived = new Promise((done) => {
      addEventListener('pagereveal', (e) => {
        if (e.viewTransition) e.viewTransition.finished.then(done, done);
        else done();
      }, { once: true });
      setTimeout(done, 450);
    });
    // Its fonts are waited for, but not for long; if they come after all, the scene measures again.
    const fonts = document.fonts ? Promise.all((o.fonts || []).map((f) => document.fonts.load(f))) : Promise.resolve();
    const fontsOrTimeout = Promise.race([fonts, new Promise((done) => setTimeout(done, 2500))]).catch(() => {});
    Promise.all([fontsOrTimeout, arrived]).then(() => {
      begin();
      if (document.fonts) document.fonts.ready.then(() => { if (o.prepare) o.prepare(); redraw(); });
    });
    // drawAt draws the frame for a given moment at once, for checking a scene by hand.
    const handle = { at, redraw, drawAt: (T) => { if (ready) draw(T); } };
    stages.push(handle);
    return handle;
  }
  const stages = [];

  window.LassoMotion = {
    clamp, lerp, prog, wrap, ease, SPR, spring, chain, look2, blink, hop, thud, kick, hash,
    SKY, EYE, SIT, BODY, HAT, M, leap, land, idle, live, drawMascot, placeMascot, mascotPoint, mascotBounds, roundRect, stage, stages, still,
  };
})();
