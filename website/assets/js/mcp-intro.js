/* The MCP page's opening, in the Loop film's motion language. "Lasso" tumbles in a letter at a
   time; the mascot leaps in and crashes into its last letter, flattening against it as a knock
   runs back through the word. It bounces up, and at the top of the bounce a scan line runs down
   it and it turns into characters. From the point of impact a second scan sweeps back across the
   word and turns that into characters too, while the word slides over and MCP forms beside it out
   of characters spilled from the crash. The mascot lands on the M. Afterwards it breathes, blinks
   and looks about, characters flicker now and then, and when it hops a ripple of scrambled
   glyphs runs out from its feet through the word. Pressing it scatters everything and plays it
   again. Drawn on motion.js's stage; the characters are sampled from the letters' and the
   mascot's own outlines: edges become slashes and bars by their direction, the insides denser
   glyphs toward their shaded side. */
(() => {
  'use strict';

  const mark = document.querySelector('[data-mcp-intro]');
  const K = window.LassoMotion;
  if (!mark || !K) return;
  const { clamp, lerp, prog, wrap, ease, spring, look2, blink, kick, thud, hash, hop, M, leap, land, idle, live, drawMascot, placeMascot, mascotBounds } = K;

  // ------------------------------------------------------------------ moments
  const T_HIT = 0.92; // the mascot hits the o
  const T_LAND = 1.66; // and lands on the M
  const SCAN = [1.1, 1.46]; // its scan line runs down it at the top of the bounce
  const WAVE = { t: 0.95, speed: 950 }; // the word's scan, sweeping back from the crash
  const IDLE = 2.6;

  // ------------------------------------------------------------------ the word
  const WORD = 'Lasso MCP';
  const FS = 120;
  const FONT = `800 ${FS}px Figtree, system-ui, sans-serif`;
  const TRACK = -3;
  const BASE_Y = 372;
  // A character cell, in stage units, the same for the word and the mascot.
  const CW = 5;
  const CH = CW / 0.58;
  let letters = []; // { ch, adv, cxA (its centre in "Lasso" alone), cxF (in "Lasso MCP"), mcp, k }
  let capH = 86;
  let cy = BASE_Y - 43; // the letters' centre line
  function measure() {
    const c = document.createElement('canvas').getContext('2d');
    c.font = FONT;
    capH = c.measureText('L').actualBoundingBoxAscent;
    cy = BASE_Y - capH / 2;
    const chars = [...WORD];
    const adv = chars.map((ch) => c.measureText(ch).width);
    const full = adv.reduce((a, b) => a + b, 0) + TRACK * (chars.length - 1);
    const alone = adv.slice(0, 5).reduce((a, b) => a + b, 0) + TRACK * 4;
    let xf = 480 - full / 2;
    let xa = 480 - alone / 2;
    letters = [];
    chars.forEach((ch, i) => {
      const l = { ch, adv: adv[i], cxF: xf + adv[i] / 2, mcp: i > 5, k: letters.length };
      xf += adv[i] + TRACK;
      if (ch === ' ') return;
      if (i < 5) { l.cxA = xa + adv[i] / 2; xa += adv[i] + TRACK; } else l.cxA = l.cxF;
      letters.push(l);
    });
  }
  const impact = () => { const o = letters[4]; return [o.cxA + o.adv / 2 + S * 0.27, BASE_Y - 44]; };
  const seatM = () => [letters[5].cxF, BASE_Y - capH - S * K.SIT - 3];
  const reflow = (u) => spring(u - 1.0, { k: 130, c: 17 });
  const shift = (u) => (letters[0].cxA - letters[0].cxF) * reflow(u);
  const waveA = (u) => impact()[0] - WAVE.speed * (u - WAVE.t); // the word's scan, in "Lasso" alone

  // Each letter of "Lasso" comes from its own side, turning, then is knocked by the crash (the o
  // first) and slides over to make room. MCP's letters stand still; the landing dips the M.
  const FROM = [[-560, -260, -150], [-90, 430, 170], [110, -440, -160], [600, 180, 140], [260, -420, 130]];
  function letterAt(l, u) {
    const i = l.k;
    if (l.mcp) {
      const st = { x: l.cxF, y: cy, r: 0, s: 1, sx: 1, sy: 1 };
      const q = kick(u, T_LAND + 0.04 * (i - 5), 2.4, 7) * (i === 5 ? 1 : 0.4);
      st.y += 8 * q; st.sy *= 1 - 0.05 * q;
      return st;
    }
    const q = u - (0.02 + i * 0.07);
    if (q < 0) return null;
    const p = spring(q, { k: 190, c: 14 });
    const pr = spring(q, { k: 160, c: 12 });
    const ps = spring(q, { k: 260, c: 16 });
    const st = {
      x: lerp(l.cxA, l.cxF, reflow(u)) + FROM[i][0] * (1 - p),
      y: cy + FROM[i][1] * (1 - p),
      r: FROM[i][2] * (1 - pr),
      s: 0.5 + 0.5 * ps,
      sx: 1,
      sy: 1,
    };
    const kq = kick(u, T_HIT + (4 - i) * 0.04, 2.6, 6.5) * (1 - 0.12 * (4 - i));
    st.x -= 20 * kq; st.r -= 8 * kq;
    if (i === 4) { const sq = thud(u, T_HIT, 3, 8) * 0.2; st.sx *= 1 - sq; st.sy *= 1 + 0.6 * sq; }
    return st;
  }

  // ------------------------------------------------------------------ the mascot
  const S = 150;
  const LIFE = { hop: 5.2, every: 8, blink: [3.8, 0.6], look: [3.2, 0.3], last: [0, 0], range: [3.2, 1.3] };
  function heroIn(u) {
    const st = M({ s: S });
    st.blink = blink(u, [2.2, 3.3]);
    if (u < 0.5) { st.o = 0; return st; }
    st.look = look2(u, [[0.55, [-3.2, 1.6]], [1.0, [-2, -1.4]], [1.38, [-1, 1.6]], [1.76, [0, 0]]]);
    if (u < T_HIT) return leap(st, u, 0.5, T_HIT, [980, -170], impact(), 50, S, S, -360);
    if (u < T_LAND) {
      // Flattened against the letter, then a bounce up and over onto the M.
      const p = prog(u, T_HIT, T_LAND);
      [st.x, st.y] = hop(p, impact(), seatM(), 175);
      st.rot = -14 * Math.sin(Math.PI * p);
      const q = thud(u, T_HIT, 3.2, 9) * 0.3;
      st.sx *= 1 - q; st.sy *= 1 + 0.7 * q;
      return st;
    }
    [st.x, st.y] = seatM();
    land(st, u, T_LAND, 0.22);
    st.happy = u > 1.74 && u < 2.5 ? 1 : 0;
    return idle(st, u - IDLE, 7, LIFE);
  }
  // On a replay it stays where it was while its characters scatter.
  const mascotIn = (u, out) => (out != null && u >= out ? { ...heroIn(out), happy: 1 } : heroIn(u));

  // ------------------------------------------------------------------ characters from outlines
  const RAMP = ['+', '*', '=', '#', '%', '@'];
  const NOISE = '01<>/\\|[]{}#%*+=-:;$&@'.split('');
  // Which glyph a cell gets: an edge is a bar along its direction, an inside a denser glyph the
  // more shaded it is.
  function glyphFor(cov, r, c, shade) {
    const at = (rr, cc) => (rr < 0 || cc < 0 || rr >= cov.length || cc >= cov[0].length ? 0 : cov[rr][cc]);
    const a = cov[r][c];
    if (a < 0.72) {
      const gx = at(r, c + 1) - at(r, c - 1);
      const gy = at(r + 1, c) - at(r - 1, c);
      if (Math.hypot(gx, gy) < 0.15) return { ch: '.', edge: true };
      let d = (Math.atan2(gx, -gy) * 180) / Math.PI; // the edge's own direction, on screen
      d = ((d % 180) + 180) % 180;
      return { ch: d < 22.5 || d >= 157.5 ? '-' : d < 67.5 ? '\\' : d < 112.5 ? '|' : '/', edge: true };
    }
    return { ch: RAMP[Math.floor(clamp(shade, 0, 0.999) * RAMP.length)], edge: false };
  }
  // Coverage of cells laid over a drawing: draw(g) paints it in the units the cells use.
  function coverage(x0, y0, cols, rows, cw, ch, R, w, h, draw) {
    const cv = document.createElement('canvas');
    cv.width = Math.ceil(w * R); cv.height = Math.ceil(h * R);
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.scale(R, R);
    g.translate(-x0, -y0);
    g.fillStyle = '#000';
    draw(g);
    const px = g.getImageData(0, 0, cv.width, cv.height).data;
    const cov = [];
    for (let r = 0; r < rows; r++) {
      cov.push([]);
      for (let c = 0; c < cols; c++) {
        let a = 0;
        for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
          const x = Math.min(cv.width - 1, Math.max(0, Math.floor((c * cw + ((sx + 0.5) * cw) / 4) * R)));
          const y = Math.min(cv.height - 1, Math.max(0, Math.floor((r * ch + ((sy + 0.5) * ch) / 4) * R)));
          a += px[(y * cv.width + x) * 4 + 3] / 255;
        }
        cov[r].push(a / 16);
      }
    }
    return cov;
  }

  // The mascot's cells, in its own 100 by 100 box: 30 across, so a cell matches the word's.
  const MCOLS = 30;
  const MCW = 100 / MCOLS;
  const MCH = MCW / 0.58;
  const MROWS = Math.ceil(100 / MCH);
  let mcells = [];
  function sampleMascot() {
    const cov = coverage(0, 0, MCOLS, MROWS, MCW, MCH, 6, 100, 100, (g) => { g.fill(K.BODY); g.fill(K.HAT); });
    mcells = [];
    for (let r = 0; r < MROWS; r++) {
      for (let c = 0; c < MCOLS; c++) {
        if (cov[r][c] < 0.1) continue;
        const x = (c + 0.5) * MCW;
        const y = (r + 0.5) * MCH;
        const n = r * MCOLS + c;
        const shade = 0.18 + 0.36 * ((x - 8) / 84) + 0.42 * ((y - 15) / 71) + 0.22 * (hash(n * 1.7) - 0.5);
        const { ch, edge } = glyphFor(cov, r, c, shade);
        const dx = x - 50;
        const dy = y - 52;
        const len = Math.hypot(dx, dy) || 1;
        mcells.push({
          x, y, ch, edge, n,
          ts: SCAN[0] + ((y - 10) / 80) * (SCAN[1] - SCAN[0]) + 0.03 * hash(n * 2.3),
          settle: 0.2 + 0.45 * hash(n * 3.1),
          dir: [dx / len + 0.4 * (hash(n * 4.3) - 0.5), dy / len + 0.4 * (hash(n * 5.9) - 0.5)],
          amp: 4 + 8 * hash(n * 6.1),
          fly: 40 + 80 * hash(n * 7.7),
        });
      }
    }
  }

  // The word's cells, on one grid over "Lasso MCP" as it ends up: rows sit on the baseline and
  // columns are centred on the stage, so at rest every letter's characters line up. Each cell
  // belongs to the nearest letter and moves with it.
  let wcells = [];
  function sampleWord() {
    const pad = 16;
    const left = Math.min(...letters.map((l) => l.cxF - l.adv / 2)) - pad;
    const right = Math.max(...letters.map((l) => l.cxF + l.adv / 2)) + pad;
    const c0 = Math.floor((left - 480) / CW);
    const cols = Math.ceil((right - 480) / CW) - c0;
    const rows = Math.ceil((capH + pad + 10) / CH);
    const x0 = 480 + c0 * CW;
    const y0 = BASE_Y + CH * 1 - rows * CH; // one row below the baseline, for the round letters
    const cov = coverage(x0, y0, cols, rows, CW, CH, 3, cols * CW, rows * CH, (g) => {
      g.font = FONT;
      g.textBaseline = 'alphabetic';
      for (const l of letters) g.fillText(l.ch, l.cxF - l.adv / 2, BASE_Y);
    });
    const P = impact();
    wcells = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (cov[r][c] < 0.1) continue;
        const gx = x0 + (c + 0.5) * CW;
        const gy = y0 + (r + 0.5) * CH;
        const n = 5000 + r * cols + c;
        let li = 0;
        for (let k = 1; k < letters.length; k++) if (Math.abs(gx - letters[k].cxF) < Math.abs(gx - letters[li].cxF)) li = k;
        const l = letters[li];
        const shade = 0.25 + 0.5 * ((gy - (BASE_Y - capH)) / capH) + 0.25 * (hash(n * 1.7) - 0.5);
        const { ch, edge } = glyphFor(cov, r, c, shade);
        const cell = { l: li, ox: gx - l.cxF, oy: gy - cy, gx, gy, ch, edge, n };
        if (!l.mcp) {
          // Lasso's cells turn as the scan sweeps back past them.
          cell.ts = WAVE.t + (P[0] - (l.cxA + cell.ox)) / WAVE.speed + 0.02 * hash(n * 2.3);
          cell.settle = 0.18 + 0.4 * hash(n * 3.1);
          cell.amp = 3 + 6 * hash(n * 6.1);
          const d = Math.hypot(cell.ox, cell.oy) || 1;
          cell.dir = [cell.ox / d, cell.oy / d];
        } else {
          // MCP's cells spill out of the crash and stream into place, M first.
          cell.t0 = 0.98 + 0.07 * (li - 5) + 0.22 * hash(n * 2.9);
          cell.dur = 0.44 + 0.12 * hash(n * 3.7);
          cell.from = [P[0] + (hash(n * 4.1) - 0.5) * 30, P[1] + (hash(n * 4.7) - 0.5) * 30];
          cell.bend = [(hash(n * 5.3) - 0.5) * 80, -70 - 90 * hash(n * 5.9)];
          cell.settle = cell.t0 + cell.dur + 0.08 + 0.25 * hash(n * 6.7);
        }
        const dx = gx - 480;
        const dy = gy - cy;
        const len = Math.hypot(dx, dy) || 1;
        cell.out = [dx / len + 0.5 * (hash(n * 7.3) - 0.5), dy / len + 0.5 * (hash(n * 8.9) - 0.5)];
        cell.fly = 60 + 120 * hash(n * 9.7);
        wcells.push(cell);
      }
    }
  }

  // ------------------------------------------------------------------ glyphs
  // Drawn once into a strip, each with a soft glow of its own colour baked round it: the
  // mascot's settled colour, a hotter one for scrambling, and the word's. A glyph sits in a 36 by
  // 60 core; the rest of its 52 by 80 slot is room for the glow.
  const GW = 52;
  const GH = 80;
  const CORE = [36, 60];
  const ROW = { sky: 0, hot: 1, ink: 2 };
  const CHARS = [...new Set([...RAMP, ...NOISE, '-', '\\', '|', '/', '.'])];
  const AT = new Map(CHARS.map((ch, i) => [ch, i]));
  let atlas = null;
  let dark = true;
  let ink = '#f6f4ec';
  function buildAtlas() {
    atlas = document.createElement('canvas');
    atlas.width = GW * CHARS.length;
    atlas.height = GH * 3;
    const g = atlas.getContext('2d');
    g.font = '800 50px Figtree, system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const rows = [
      [ROW.sky, dark ? '#8ec5f4' : '#5aa5e8', dark ? 0.75 : 0.35],
      [ROW.hot, dark ? '#eaf5ff' : '#1d5f9f', dark ? 0.9 : 0.4],
      [ROW.ink, ink, dark ? 0.5 : 0.16],
    ];
    CHARS.forEach((ch, i) => {
      for (const [row, col, glow] of rows) {
        const x = i * GW + GW / 2;
        const y = row * GH + GH / 2 + 2;
        g.fillStyle = col;
        g.shadowColor = col;
        g.globalAlpha = glow;
        g.shadowBlur = 12;
        g.fillText(ch, x, y);
        g.globalAlpha = 1;
        g.shadowBlur = 0;
        g.fillText(ch, x, y);
      }
    });
  }
  function glyph(ctx, ch, x, y, w, h, row) {
    const i = AT.get(ch) ?? 0;
    const sw = (w * GW) / CORE[0];
    const sh = (h * GH) / CORE[1];
    ctx.drawImage(atlas, i * GW, row * GH, GW, GH, x - sw / 2, y - sh / 2, sw, sh);
  }
  const noiseAt = (T, n) => NOISE[Math.floor(T * 24 + hash(n * 9.3) * 97) % NOISE.length];
  // A glyph settling: scrambling in the hot colour, then its own coming up over it.
  function decode(ctx, cell, x, y, w, h, settled, scrambled, row, T, alpha) {
    ctx.globalAlpha = alpha * (cell.edge ? 0.9 : 1);
    if (scrambled) { glyph(ctx, noiseAt(T, cell.n), x, y, w, h, ROW.hot); return; }
    if (settled >= 1) { glyph(ctx, cell.ch, x, y, w, h, row); return; }
    glyph(ctx, noiseAt(T, cell.n), x, y, w, h, ROW.hot);
    if (settled > 0) { ctx.globalAlpha = alpha * settled; glyph(ctx, cell.ch, x, y, w, h, row); }
  }

  // The mascot's eyes are gaps in its grid: open, narrowed by a turn of the head, shut in a
  // blink, or the happy arcs.
  function eyeGap(m, x, y) {
    const turn = Math.max(-1.3, Math.min(1.3, m.look[0] / 4));
    const ly = m.look[1] * 1.5;
    const half = 8.5 * (1 - 0.16 * Math.abs(turn));
    for (const side of [-1, 1]) {
      const ex = 50 + side * half + turn * 8.5;
      const near = side * turn > 0 ? 1 - 0.3 * Math.abs(turn) : 1 - 0.06 * Math.abs(turn);
      if (m.happy > 0.5) {
        const aw = 4.59 * near;
        for (let k = 0; k <= 8; k++) {
          const t = k / 8;
          const ax = lerp(lerp(ex - aw, ex, t), lerp(ex, ex + aw, t), t);
          const ay = lerp(lerp(61.75 + ly, 52.63 + ly, t), lerp(52.63 + ly, 61.75 + ly, t), t);
          if (Math.hypot((x - ax) / 1.2, y - ay) < 2.4) return true;
        }
      } else {
        const w = 6.38 * near;
        const h = Math.max(1.8, 17.54 * m.blink);
        if (Math.abs(x - ex) < w / 2 + 0.9 && Math.abs(y - (60 + ly)) < h / 2 - 0.4) return true;
      }
    }
    return false;
  }

  // Sparks the mascot's scan throws off as it passes: a few glyphs flicked up and away.
  const mscan = (u) => 10 + 80 * prog(u, SCAN[0], SCAN[1]);
  const SPARKS = Array.from({ length: 22 }, (_, i) => ({
    n: i * 13,
    t0: SCAN[0] + 0.03 + (SCAN[1] - SCAN[0] - 0.06) * hash(i + 0.3),
    x: 18 + 64 * hash(i + 0.6),
    vx: (hash(i + 0.9) - 0.5) * 120,
    vy: -(60 + 120 * hash(i + 1.2)),
    life: 0.35 + 0.3 * hash(i + 1.5),
  }));

  // A scan line: bright in the middle, fading at its ends, with a short glow trailing it.
  function beam(ctx, x0, y0, x1, y1, trail, o) {
    if (o <= 0) return;
    const lit = dark ? '234 245 255' : '42 109 176';
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, `rgb(${lit} / 0)`);
    g.addColorStop(0.2, `rgb(${lit} / ${o})`);
    g.addColorStop(0.8, `rgb(${lit} / ${o})`);
    g.addColorStop(1, `rgb(${lit} / 0)`);
    const vertical = Math.abs(x1 - x0) < Math.abs(y1 - y0);
    const glow = vertical ? ctx.createLinearGradient(x0, 0, x0 + trail, 0) : ctx.createLinearGradient(0, y0, 0, y0 + trail);
    glow.addColorStop(0, `rgb(142 197 244 / ${0.18 * o})`);
    glow.addColorStop(1, 'rgb(142 197 244 / 0)');
    ctx.globalAlpha = 1;
    ctx.fillStyle = glow;
    if (vertical) ctx.fillRect(Math.min(x0, x0 + trail), y0 + (y1 - y0) * 0.1, Math.abs(trail), (y1 - y0) * 0.8);
    else ctx.fillRect(x0 + (x1 - x0) * 0.1, Math.min(y0, y0 + trail), (x1 - x0) * 0.8, Math.abs(trail));
    ctx.fillStyle = g;
    if (vertical) ctx.fillRect(x0 - 0.6, y0, 1.2, y1 - y0);
    else ctx.fillRect(x0, y0 - 0.45, x1 - x0, 0.9);
  }

  // ------------------------------------------------------------------ colours
  function theme(css) {
    dark = document.documentElement.dataset.theme !== 'light';
    ink = (css && css.getPropertyValue('--ink').trim()) || (dark ? '#f6f4ec' : '#1b1f17');
    if (atlas) buildAtlas();
  }

  // ------------------------------------------------------------------ the scene
  function scene(T, at) {
    const b = at(T);
    const u = b ? b.u : -1;
    const out = b ? b.out : null;
    const raw = (t) => { const bb = at(t); return bb ? mascotIn(bb.u, bb.out) : M({ o: 0 }); };
    const m = live(raw, T, 0.4);
    const leaving = out != null && u >= out;
    const scatter = leaving ? ease.outCubic(prog(u, out, out + 0.42)) : 0;
    const fade = leaving ? 1 - prog(u, out + 0.08, out + 0.42) : 1;
    const ls = letters.map((l) => letterAt(l, leaving ? Math.max(u, IDLE) : u));
    const P = impact();
    // After each idle hop lands, a ripple of scrambling runs out from the mascot's feet.
    const v = u - IDLE;
    const c = wrap(v - LIFE.hop, LIFE.every);
    const ripple = v > LIFE.hop && c > 0.38 && c < 1.5 ? (c - 0.38) * 320 : -1;
    const feet = [m.x, m.y + S * K.SIT];
    const rippled = (x, y) => ripple > 0 && Math.abs(Math.hypot(x - feet[0], y - feet[1]) - ripple) < 9;
    const flicker = (n) => u > IDLE && (T * 0.31 + hash(n * 11.1)) % 1 < 0.008;
    return {
      bounds(add) {
        ls.forEach((st) => st && add(st.x, st.y, 0.8 * FS * st.s));
        mascotBounds(m, add);
        if (u > T_HIT - 0.05 && u < 1.9) add(P[0], P[1] - 60, 200);
        if (leaving) add(480, cy, 520);
      },
      draw(ctx) {
        if (!atlas || fade <= 0) return;
        const base = ctx.getTransform();
        const wave = waveA(u);

        // "Lasso", solid until the scan has passed over it.
        ctx.font = FONT;
        ctx.textBaseline = 'alphabetic';
        letters.forEach((l, i) => {
          const st = ls[i];
          if (!st || l.mcp || leaving) return;
          const local = wave - l.cxA; // the scan, in the letter's own place
          if (u >= WAVE.t && local < -l.adv) return;
          ctx.save();
          ctx.translate(st.x, st.y);
          ctx.rotate((st.r * Math.PI) / 180);
          ctx.scale(st.s * st.sx, st.s * st.sy);
          if (u >= WAVE.t) { ctx.beginPath(); ctx.rect(-l.adv, -FS, local + l.adv, 2 * FS); ctx.clip(); }
          ctx.globalAlpha = 1;
          ctx.fillStyle = ink;
          ctx.fillText(l.ch, -l.adv / 2, BASE_Y - cy);
          ctx.restore();
        });

        // The word's characters.
        for (const cell of wcells) {
          const l = letters[cell.l];
          const st = ls[cell.l];
          if (!st) continue;
          let x;
          let y;
          let size = 1;
          let settled;
          if (leaving) {
            x = st.x + cell.ox + cell.out[0] * cell.fly * scatter;
            y = st.y + cell.oy + cell.out[1] * cell.fly * scatter - 30 * scatter * scatter;
            settled = 0;
          } else if (!l.mcp) {
            if (u < cell.ts) continue;
            const q = u - cell.ts;
            size = Math.max(0, spring(q, { k: 380, c: 17 }));
            const push = cell.amp * kick(u, cell.ts, 2.2, 6.5);
            // In the letter's own frame, so the knock and the slide carry it.
            const cr = Math.cos((st.r * Math.PI) / 180);
            const sr = Math.sin((st.r * Math.PI) / 180);
            const lx = (cell.ox + cell.dir[0] * push) * st.s * st.sx;
            const ly = (cell.oy + cell.dir[1] * push) * st.s * st.sy;
            x = st.x + lx * cr - ly * sr;
            y = st.y + lx * sr + ly * cr;
            settled = clamp((q - cell.settle) / 0.12);
          } else {
            if (u < cell.t0) continue;
            const p = prog(u, cell.t0, cell.t0 + cell.dur);
            const e = ease.outCubic(p);
            const tx = st.x + cell.ox;
            const ty = st.y + cell.oy;
            const mx = (cell.from[0] + tx) / 2 + cell.bend[0];
            const my = (cell.from[1] + ty) / 2 + cell.bend[1];
            x = lerp(lerp(cell.from[0], mx, e), lerp(mx, tx, e), e);
            y = lerp(lerp(cell.from[1], my, e), lerp(my, ty, e), e);
            size = lerp(0.35, 1, e) * (1 + 0.3 * kick(u, cell.t0 + cell.dur, 3, 8));
            settled = clamp((u - cell.settle) / 0.12);
          }
          if (size <= 0.02) continue;
          const scrambled = !leaving && settled >= 1 && (rippled(cell.gx, cell.gy) || flicker(cell.n));
          decode(ctx, cell, x, y, CW * size * 1.22, CH * size * 1.22, settled, scrambled, ROW.ink, T, fade);
        }

        // The word's scan, sweeping back from the crash, trailing its glow behind it.
        const left = letters[0].cxA - letters[0].adv / 2;
        if (!leaving && u >= WAVE.t && wave > left - 20) {
          const o = prog(u, WAVE.t, WAVE.t + 0.04) * clamp((wave - left + 20) / 40);
          const x = wave - shift(u);
          beam(ctx, x, BASE_Y - capH - 16, x, BASE_Y + 10, 26, o);
        }

        // A ring where the mascot hits.
        const hit = prog(u, T_HIT, T_HIT + 0.45);
        if (!leaving && hit > 0 && hit < 1) {
          ctx.save();
          ctx.globalAlpha = 0.3 * (1 - hit) * (1 - hit);
          ctx.strokeStyle = '#8ec5f4';
          ctx.lineWidth = 1.8 * (1 - hit) + 0.4;
          ctx.beginPath();
          ctx.arc(P[0] - S * 0.22, P[1], 10 + 90 * ease.outCubic(hit), 0, 2 * Math.PI);
          ctx.stroke();
          ctx.restore();
        }

        // The mascot: drawn below its scan line, characters above it.
        if (m.o < 0.5) return;
        if (!leaving && u < SCAN[1]) {
          ctx.save();
          placeMascot(ctx, m);
          ctx.beginPath();
          ctx.rect(-60, u < SCAN[0] ? -60 : mscan(u), 220, 220);
          ctx.clip();
          ctx.setTransform(base);
          drawMascot(ctx, m);
          ctx.restore();
        }
        if (u < SCAN[0] && !leaving) return;
        ctx.save();
        placeMascot(ctx, m);
        const toStage = (x, y) => [m.x + ((x - 50) * S) / 100, m.y + ((y - 50) * S) / 100];
        for (const cell of mcells) {
          if (!leaving && u < cell.ts) continue;
          if (!leaving && eyeGap(m, cell.x, cell.y)) continue;
          const q = u - cell.ts;
          const pop = leaving ? 1 : Math.max(0, spring(q, { k: 380, c: 17 }));
          if (pop <= 0.02) continue;
          const push = (leaving ? 0 : cell.amp * kick(u, cell.ts, 2.2, 6.5)) + cell.fly * scatter;
          const x = cell.x + cell.dir[0] * push;
          const y = cell.y + cell.dir[1] * push - 30 * scatter * scatter;
          const settled = leaving ? 0 : clamp((q - cell.settle) / 0.12);
          const [sx, sy] = toStage(cell.x, cell.y);
          const scrambled = !leaving && settled >= 1 && (rippled(sx, sy) || flicker(cell.n));
          decode(ctx, cell, x, y, MCW * pop * 1.22, MCH * pop * 1.22, settled, scrambled, ROW.sky, T, fade);
        }
        if (!leaving && u >= SCAN[0] && u < SCAN[1] + 0.12) {
          const o = (1 - prog(u, SCAN[1], SCAN[1] + 0.12)) * prog(u, SCAN[0], SCAN[0] + 0.04);
          const line = mscan(u);
          beam(ctx, -6, line, 106, line, -5, o);
        }
        if (!leaving) {
          for (const sp of SPARKS) {
            const q = u - sp.t0;
            if (q < 0 || q > sp.life) continue;
            const go = (1 - Math.exp(-4 * q)) / 4;
            const life = q / sp.life;
            ctx.globalAlpha = 1 - life * life;
            const sz = 0.8 * (1 - life * 0.5);
            glyph(ctx, NOISE[Math.floor(T * 30 + sp.n) % NOISE.length], sp.x + sp.vx * go, mscan(sp.t0) + sp.vy * go + 40 * q * q, MCW * sz, MCH * sz, ROW.hot);
          }
        }
        ctx.restore();
      },
    };
  }

  K.stage({
    mark,
    box: { x: 130, y: 168, w: 700, h: 228 },
    fonts: [`800 ${FS}px Figtree`],
    fast: (u) => u < 2.05,
    rest: 2.8,
    out: 0.44,
    prepare: () => { measure(); sampleMascot(); sampleWord(); buildAtlas(); },
    theme,
    scene,
  });
})();
