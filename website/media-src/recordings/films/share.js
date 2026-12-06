// Sharing: in a reply, "six months" brings up the lease's renewal clause. ⇧⌘↵ grows the card into the share
// composer (ShareComposerView: the file's name, the ways to share it, the recipient's view, the footer). Select &
// redact shows the whole page; drags black out the landlord, the tenant and the deposit, and Return inserts the
// clause's words as a link to the redacted copy on mylasso.ca.
import { $, esc, clamp, seg, mix, spring, script, measurer, pointerAt, placePointer, caretOn, outlook, cardHTML, ghost,
  quoted, stage, ready } from '../kit.js';

const BODY_X = 41.5, LINE_TOP = 313, LINE_H = 20;
const width = measurer('16px Aptos');
const BEFORE = 'Clause 12.3 needs ', TYPED = 'six months', LINK = 'six months’ written notice', AFTER = ' before expiry.';

// The lease's page as the card and the composer show it, with the names and the sum it holds.
const PAGE = [
  ['h', 'Lease Agreement · Unit 4'],
  ['p', '11.4 Repairs. The Landlord, <span data-m="0">Halden Holdings Ltd</span>, keeps the roof, structure and common parts in repair.'],
  ['h2', '12. Renewal'],
  ['p', '12.1 The Tenant may renew this lease once, for a further term of five years.'],
  ['p', '12.3 Notice to renew. <mark>The Tenant, <span data-m="1">Martin Okafor</span>, shall give the Landlord not less than six (6) months’ written notice of its intention to renew prior to expiry</mark>, with a deposit of <span data-m="2">€25,000</span>.'],
  ['p', '12.4 Rent on renewal is reviewed to the open market rent at the date of renewal.'],
];
const pageHTML = (scale = 1) => `<div class="leaf" style="font-size:${(12.5 * scale).toFixed(2)}px">${PAGE.map(([k, v]) => `<div class="${k}">${v}</div>`).join('')}</div>`;

// ---------- the script ----------
const sc = script(13), ev = sc.ev;
sc.wait(500);
sc.type(TYPED);
sc.press('card', 200);
const carded = sc.T;
sc.press('share', 1300);
const composed = sc.T;
sc.wait(1300);
sc.press('pointer', 0, { to: 'redact', dur: 700, from0: { x: 520, y: 760 } });
sc.wait(700 + 300);
sc.press('click', 0);
const redacting = sc.T;
const drags = [];
for (let i = 0; i < 3; i++) {
  sc.wait(i ? 380 : 650);
  sc.press('pointer', 0, { to: `m${i}a`, dur: 560 });
  sc.wait(560 + 140);
  const at = sc.T;
  sc.press('pointer', 0, { to: `m${i}b`, dur: 480 });
  sc.wait(480 + 80);
  drags.push({ at, end: sc.T });
}
sc.wait(700);
sc.press('return', 0);
const sent = sc.T;
sc.wait(650);
const linked = sc.T;
sc.wait(500);
sc.type(AFTER);
sc.wait(1700);
const FPS = 60, LEN = Math.round(sc.T / (1000 / FPS)) * (1000 / FPS);

// ---------- the scene ----------
const clause = {
  sheet: { file: 'lease_unit4_signed.pdf', icon: 'pdf', tab: 'page 3' }, label: 'Notice to renew · 12.3', value: '', col: '', cell: '',
  preview: `<div class="abs" style="left:384px;top:83.5px;width:358px;height:250px;border-radius:10px;overflow:hidden;background:#fff;box-shadow:inset 0 0 0 .75px var(--table-edge)"><div style="padding:14px 16px;transform-origin:0 0">${pageHTML(0.82)}</div></div>`,
};
const others = [
  { sheet: { file: 'lease_unit4_signed.pdf', icon: 'pdf', tab: 'page 7' }, label: 'Break notice · 19.2', value: '' },
  { sheet: { file: 'heads_of_terms.docx', icon: 'docx', tab: 'Renewal' }, label: 'Renewal notice period', value: '' },
];
$('scene').innerHTML = outlook({ w: 760, h: 900, subject: 'Re: Unit 4 renewal', to: ['Dana Whitfield'],
  body: `<div class="ln">Hi Dana,</div><div class="ln"></div><div class="ln" id="line"></div><div class="ln"></div><div class="ln">Best,</div><div class="ln">Alex</div>`
    + quoted({ from: 'Dana Whitfield', email: 'dana@whitfieldlets.co', sent: 'Thursday, 4 December 2026 at 11:40', to: 'Alex Rivera', subject: 'Unit 4 renewal',
      lines: ['Hi Alex,', '', 'How much notice does the tenant need to give to renew?', '', 'Thanks,', 'Dana'] }) })
  + '<div class="card" id="card"></div><div class="lg" id="composer" style="opacity:0;border-radius:14px;overflow:hidden"><div id="cin"></div></div>'
  + '<img class="pointer" id="pointer" alt="">';
const line = $('line'), card = $('card'), composer = $('composer'), cin = $('cin'), pointer = $('pointer');
const style = document.createElement('style');
style.textContent = `
.leaf { font-family: "Times New Roman", Times, serif; line-height: 1.42; color: #1b1b1b; }
.leaf .h { font: 600 1.12em/1.3 -apple-system, system-ui; margin-bottom: .7em; }
.leaf .h2 { font-weight: 700; margin: .6em 0 .3em; }
.leaf .p { margin-bottom: .55em; }
.leaf mark { background: rgba(255, 214, 10, .45); color: inherit; }
.seg { position: absolute; top: 50px; height: 28px; border-radius: 8px; background: rgba(0, 0, 0, .055); }
:root[data-theme="dark"] .seg { background: rgba(255, 255, 255, .08); }
.seg .on { position: absolute; top: 2px; bottom: 2px; border-radius: 6px; background: #fff; box-shadow: 0 1px 3px rgba(0, 0, 0, .16), 0 0 0 .5px rgba(0, 0, 0, .06); }
:root[data-theme="dark"] .seg .on { background: rgba(255, 255, 255, .2); box-shadow: 0 1px 3px rgba(0, 0, 0, .4); }
.seg span { position: absolute; top: 0; height: 28px; font: 500 12.5px/28px -apple-system, system-ui; text-align: center; color: var(--label); }
.mask { position: absolute; background: #111; border-radius: 2px; }
#composer { background: rgba(236, 236, 236, .94); --prev-bg: rgba(255, 255, 255, .65); }
:root[data-theme="dark"] #composer { background: rgba(44, 44, 46, .95); --prev-bg: rgba(30, 30, 30, .65); }
`;
document.head.append(style);
stage({ size: [600, 600], frame: { x: -26, y: 150, w: 640, h: 640 }, focus: { x: 280, y: 520, rx: 380, ry: 330 } });

const caretX = BODY_X + width(BEFORE + TYPED);
const lineBottom = LINE_TOP + 3 * LINE_H;
const CARD = { x: caretX - 171, y: lineBottom + 1.5 };
const COMP = { x: CARD.x, y: CARD.y + 12, w: 760, h: 540 };
const SEG_W = (760 - 32) / 4, SCOPES = ['Entire document', 'Cited part only', 'Select & redact', 'Mark up'];
const PREVIEW = { x: 16, y: 120, w: 728, h: COMP.h - 120 - 64 - 12 };

// The composer's inside for a scope: 1 is the cited part, 2 the whole page to redact.
function composerHTML(scope, masks) {
  let h = `<div class="abs" style="left:18px;top:13px;font:600 13px/19px -apple-system,system-ui;color:var(--label)">lease_unit4_signed.pdf</div>`;
  h += `<div class="seg" style="left:16px;width:${760 - 32}px"><i class="on" style="left:${(2 + SEG_W * scope).toFixed(1)}px;width:${(SEG_W - 4).toFixed(1)}px"></i>`
    + SCOPES.map((s, i) => `<span style="left:${(SEG_W * i).toFixed(1)}px;width:${SEG_W.toFixed(1)}px">${esc(s)}</span>`).join('') + '</div>';
  h += `<div class="abs" style="left:18px;top:97px;font:600 11px/16px -apple-system,system-ui;color:var(--second)">${scope === 1 ? 'Recipient preview' : 'Complete document'}</div>`;
  h += `<div class="abs" style="left:${PREVIEW.x}px;top:${PREVIEW.y}px;width:${PREVIEW.w}px;height:${PREVIEW.h}px;border-radius:10px;background:var(--prev-bg);box-shadow:inset 0 0 0 .75px var(--sep)">`;
  h += `<div class="abs" style="left:13px;top:12px;font:600 12.5px/17px -apple-system,system-ui;color:var(--label)">Notice to renew</div>`;
  h += `<div class="abs" style="left:13px;top:31px;font:10.5px/15px -apple-system,system-ui;color:var(--second)">${scope === 1 ? 'Page 3 · clause 12.3' : 'Drag over text or mark an area. Click a mask to remove it.'}</div>`;
  if (scope === 1) {
    h += `<div class="abs" style="left:13px;top:55px;width:${PREVIEW.w - 26}px;white-space:normal;padding:14px 18px;box-sizing:border-box;border-radius:6px;background:#fff">`
      + `<div class="leaf" style="font-size:14px"><div class="p"><mark>The Tenant shall give the Landlord not less than six (6) months’ written notice of its intention to renew prior to expiry</mark>.</div></div></div>`;
  } else {
    h += `<div class="abs" id="page" style="left:13px;top:55px;width:${PREVIEW.w - 26}px;height:${PREVIEW.h - 68}px;white-space:normal;padding:22px 30px;box-sizing:border-box;border-radius:4px;background:#fff;overflow:hidden">${pageHTML(1.12)}${masks}</div>`;
  }
  h += `<div class="abs" style="left:18px;top:${COMP.h - 40}px;width:16px;height:16px;opacity:.8;color:var(--second)"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M8 1.6 2.8 3.5v4c0 3.2 2.2 5.6 5.2 6.9 3-1.3 5.2-3.7 5.2-6.9v-4Z"/><rect x="5.6" y="7" width="4.8" height="3.6" rx=".8"/><path d="M6.6 7V5.9a1.4 1.4 0 0 1 2.8 0V7"/></svg></div>`;
  const removed = (masks.match(/class="mask"/g) || []).length;
  const detail = scope === 1 ? 'Only indexed context is published.' : removed ? `${removed} area${removed === 1 ? '' : 's'} removed from the shared view.` : 'Select at least one area to redact.';
  h += `<div class="abs" style="left:42px;top:${COMP.h - 46}px;font:11px/15px -apple-system,system-ui;color:var(--second)">Uploads to mylasso.ca. ${detail}</div>`;
  h += `<div class="abs" style="left:42px;top:${COMP.h - 30}px;font:10.5px/14px -apple-system,system-ui;color:var(--second)">Anyone with the link can view it. Expires in 48 hours.</div>`;
  h += `<i class="abs" style="left:0;right:0;top:${COMP.h - 64}px;height:.5px;background:var(--sep)"></i>`;
  h += `<div class="abs" style="left:${760 - 16 - 104}px;top:${COMP.h - 48}px;width:104px;height:32px;border-radius:16px;background:#0a84ff;color:#fff;font:600 13px/32px -apple-system;text-align:center">Insert link ↩</div>`;
  return h;
}

// Where the words to black out sit on the page, measured once the page is drawn.
const spots = [];
function measureSpots() {
  cin.innerHTML = composerHTML(2, '');
  composer.style.width = `${COMP.w}px`; composer.style.height = `${COMP.h}px`;
  const page = $('page');
  page.querySelectorAll('[data-m]').forEach((el) => {
    const r = { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight };
    // offsets are inside the page; the composer's own origin adds the page's place.
    spots[Number(el.dataset.m)] = { x: r.x, y: r.y, w: r.w, h: r.h, abs: { x: COMP.x + PREVIEW.x + 13 + r.x, y: COMP.y + PREVIEW.y + 55 + r.y } };
  });
}
measureSpots();
function maskHTML(t) {
  return drags.map((d, i) => {
    if (t < d.at) return '';
    const s = spots[i], u = seg(t, d.at, d.end - 80);
    return `<i class="mask" style="left:${s.x - 1}px;top:${s.y + 1}px;width:${((s.w + 2) * u).toFixed(1)}px;height:${s.h - 1}px"></i>`;
  }).join('');
}
const targets = {
  redact: () => ({ x: COMP.x + 16 + SEG_W * 2.5, y: COMP.y + 64 }),
  ...Object.fromEntries([0, 1, 2].flatMap((i) => [[`m${i}a`, () => ({ x: spots[i].abs.x + 1, y: spots[i].abs.y + spots[i].h / 2 })],
    [`m${i}b`, () => ({ x: spots[i].abs.x + spots[i].w + 1, y: spots[i].abs.y + spots[i].h / 2 })]])),
};
const target = (p) => (p.to ? targets[p.to]() : { x: p.x, y: p.y });

let cardKey = '', compKey = '';
function render(t) {
  t = ((t % LEN) + LEN) % LEN;
  const typedChars = ev.filter((e) => e.k === 'ch' && e.t <= t);
  const lastKey = typedChars[typedChars.length - 1];
  const n = typedChars.length;
  const head = TYPED.slice(0, Math.min(n, TYPED.length)), tail = n > TYPED.length ? AFTER.slice(0, n - TYPED.length) : '';

  // The line: the typed words and their ghost, then the clause as a link Outlook underlines, and what follows.
  let h = esc(BEFORE);
  if (t < linked) {
    h += esc(head);
    h += `<span class="caret" style="opacity:${t < composed && caretOn(t, lastKey ? lastKey.t : -1e9) ? 1 : 0}"></span>`;
    if (t >= carded && t < composed + 150) h += ghost('’ written notice', carded, t);
  } else {
    h += `<span class="mlink" style="opacity:${seg(t, linked, linked + 120).toFixed(3)}">${esc(LINK)}</span>${esc(tail)}`;
    h += `<span class="caret" style="opacity:${caretOn(t, lastKey && lastKey.t > linked ? lastKey.t : linked) ? 1 : 0}"></span>`;
  }
  line.innerHTML = h;

  // The card, while it waits for the choice and while the link is made.
  const cardOn = t >= carded && t < linked + 120;
  if (cardOn) {
    const making = t >= sent;
    const key = making ? 'm' : 'c';
    if (key !== cardKey) {
      card.innerHTML = making
        ? '<div class="shadow" style="height:60px"></div><div class="glass" style="clip-path:none;top:12px;height:60px;border-radius:18px"></div><div class="abs" style="left:22px;top:32px;font:500 13px/18px -apple-system;color:var(--second)">Creating share link…</div>'
        : cardHTML({ rows: [clause, ...others.map((o) => ({ ...o, col: '', cell: '' }))], sel: 0 });
      cardKey = key;
    }
    card.style.left = `${CARD.x}px`; card.style.top = `${CARD.y}px`;
    const o = making ? seg(t, sent + 80, sent + 200) * (1 - seg(t, linked, linked + 120)) : seg(t, carded, carded + 90) * (1 - seg(t, composed, composed + 140));
    card.style.opacity = o.toFixed(3);
  } else card.style.opacity = 0;

  // The composer grows down from the card's top edge, and folds away on Return.
  if (t >= composed && t < sent + 220) {
    const g = spring((t - composed) / 1000, 420, 34);
    const scope = t >= redacting ? 2 : 1;
    const masks = scope === 2 ? maskHTML(t) : '';
    const key = scope + masks;
    if (key !== compKey) { cin.innerHTML = composerHTML(scope, masks); compKey = key; }
    const out = seg(t, sent, sent + 200);
    Object.assign(composer.style, { left: `${COMP.x}px`, top: `${COMP.y}px`, width: `${COMP.w}px`, height: `${mix(384, COMP.h, g).toFixed(2)}px`,
      opacity: (clamp(seg(t, composed, composed + 140)) * (1 - out)).toFixed(3) });
  } else composer.style.opacity = 0;

  // The pointer, for the scope and the three drags.
  const moves = ev.filter((e) => e.k === 'pointer' && e.t <= t);
  if (moves.length && t < sent) {
    let pt = { k: 'pointer', t: 0, ...moves[0].from0, dur: 0 };
    for (const e of moves) pt = { ...e, from: pointerAt(pt, e.t, target) };
    const p = pointerAt(pt, t, target);
    const overPage = t >= redacting && p.y > COMP.y + PREVIEW.y + 55;
    placePointer(pointer, p, overPage ? 'ibeam' : 'arrow');
    pointer.style.opacity = seg(t, moves[0].t, moves[0].t + 200).toFixed(3);
  } else placePointer(pointer, null);
}

ready(render, { len: LEN, fps: FPS, frames: Math.round(LEN / (1000 / FPS)), size: [600, 600], poster: drags[2].end + 300,
  moments: { carded, composed, redacting, sent, linked } });
