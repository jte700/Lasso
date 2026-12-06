/* The moving parts of the mascot heroes on Security and Benchmarks (styles in
   hero-quirks.css). Each page has at most one of them. The Loop's logo is loop-mark.js. */
(() => {
  'use strict';

  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  // Pressing the mascot does what a click does, from the keyboard too.
  const pressable = (el, act) => {
    el.addEventListener('click', act);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } });
  };
  // Security: pressing the mascot makes it shake its head while the ring lights up, the shield
  // bumps and shines, and "Stays on your computer" shows. These play over the hero's own looping
  // animations rather than replacing them, so nothing they interrupt restarts or jumps afterwards;
  // each starts and ends on whatever the loop is showing at that moment.
  const SKY = (a) => `rgb(142 197 244 / ${a})`;
  function vault(pet) {
    const $ = (s) => pet.querySelector(s);
    const face = $('.pet-face');
    const ring = $('.vault-ring');
    const shield = $('.vault-shield svg');
    const glint = $('.shield-glint');
    const lock = $('.vault-lock');
    const ease = 'cubic-bezier(.22, 1, .36, 1)';
    pressable(pet, () => {
      if (still) return;
      face?.animate([{ rotate: '0deg' }, { rotate: '-9deg', offset: .2 }, { rotate: '8deg', offset: .45 }, { rotate: '-4deg', offset: .7 }, { rotate: '0deg' }], { duration: 600, easing: 'ease-in-out' });
      ring?.animate([{ offset: .2, borderColor: SKY(1), boxShadow: `0 0 0 5px ${SKY(.2)}, 0 0 36px ${SKY(.4)}` }], { duration: 900, easing: 'ease-out' });
      shield?.animate([{ scale: 1, rotate: '0deg' }, { scale: 1.14, rotate: '-7deg', offset: .25 }, { scale: .97, rotate: '2deg', offset: .6 }, { scale: 1, rotate: '0deg' }], { duration: 600, easing: ease });
      glint?.animate([{ transform: 'translateX(-60px)' }, { transform: 'translateX(70px)' }], { duration: 700, easing: 'ease-out' });
      lock?.animate([{ offset: .1, opacity: 1, scale: 1 }, { offset: .8, opacity: 1, scale: 1 }], { duration: 1600, easing: ease });
    });
  }

  // Benchmarks: real prompts from the typing test, typed a key at a time.
  const TYPE_MS = 62, OFFER_MS = 260, HOLD_MS = 2000, CLEAR_MS = 420;
  const OFFER_MAX = 22;

  function prompts(data) {
    const cases = data?.typing?.cases ?? [];
    const shown = cases
      .map((c, i) => ({ ...c, n: i + 1 }))
      .filter((c) => c.r === 1 && c.o?.[0] && c.o[0].length <= OFFER_MAX && (c.k !== 'name' || c.o[0] === c.e));
    return { shown, total: cases.length, median: data?.typing?.library?.score?.latency?.p50 };
  }

  async function clock(pet) {
    const line = document.querySelector('.clock-line');
    const typed = line?.querySelector('.clock-typed');
    const offer = line?.querySelector('.clock-offer span');
    const meta = document.querySelector('.clock-meta');
    if (!line || !typed || !offer) return;
    for (let tries = 0; !window.LASSO_DATA && tries < 40; tries++) await sleep(50);
    const { shown, total, median } = prompts(window.LASSO_DATA);
    if (!shown.length) return;

    let index = 0, skip = false, visible = true;
    pressable(pet, () => { skip = true; });
    new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; }).observe(pet);
    const ms = median ? `${Math.round(median)} ms median a key` : '';
    const wait = async (time) => {
      const end = performance.now() + time;
      while (performance.now() < end || !visible) {
        if (skip) return;
        await sleep(40);
      }
    };
    const show = (c, chars) => {
      typed.textContent = c.t.slice(0, chars);
      pet.style.setProperty('--p', String(chars / c.t.length));
    };

    for (;;) {
      const c = shown[index % shown.length];
      index += 1;
      skip = false;
      offer.textContent = c.o[0];
      if (meta) meta.textContent = [`Prompt ${c.n} of ${total}`, 'first suggestion right', ms].filter(Boolean).join(' · ');
      line.classList.remove('has-offer');
      pet.classList.remove('is-happy');
      if (still) {
        show(c, c.t.length);
      } else {
        for (let i = 1; i <= c.t.length && !skip; i++) { show(c, i); await wait(TYPE_MS); }
        show(c, c.t.length);
        await wait(OFFER_MS);
      }
      line.classList.add('has-offer');
      pet.classList.add('is-happy');
      if (still) return;
      await wait(HOLD_MS);
      skip = false;
      line.classList.remove('has-offer');
      pet.classList.remove('is-happy');
      show(c, 0);
      await wait(CLEAR_MS);
    }
  }

  const start = () => {
    document.querySelectorAll('.pet--vault').forEach(vault);
    document.querySelectorAll('.pet--clock').forEach((pet) => { clock(pet); });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
