// The person's Lasso account in the Windows workspace: what the local server
// says about it (src/http/account-routes.js), and the row at the foot of the
// sidebar. The Mac app's row is desktop/LoopAccountRow.swift.
//
// Signing in happens on mylasso.ca in the person's own browser. While that page
// is open, this asks Lasso's own server every second and a half whether it has
// finished; the token stays with the server and never reaches this page.

const POLL_MS = 1500;
// The server's own limit on a sign-in left open in the browser.
const LONGEST_WAIT_MS = 15 * 60_000;

const webAddress = value => {
  try { return ['https:', 'http:'].includes(new URL(value).protocol) ? value : null; } catch { return null; }
};

export function createAccount({ api, openPage, onSignedIn = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const listeners = new Set();
  let status = { signedIn: false }, waiting = false, problem = '', timer = null, since = 0;
  // Counts sign-ins started or cancelled, so an answer to an earlier one is ignored.
  let attempt = 0;

  const view = () => ({ status, waiting, problem });
  const tell = () => { for (const listener of listeners) listener(view()); };

  function stopWaiting() {
    attempt++;
    clearTimer(timer);
    timer = null;
    waiting = false;
  }

  /** What the server knows. With `check`, it first asks the site whether the sign-in still stands. */
  async function refresh({ check = false } = {}) {
    status = await api(`/api/account${check ? '?check=1' : ''}`);
    if (status.signedIn) problem = '';
    tell();
    return status;
  }

  function poll(current) {
    timer = setTimer(async () => {
      if (now() - since > LONGEST_WAIT_MS) { stopWaiting(); tell(); return; }
      // One missed answer does not end the wait.
      const latest = await api('/api/account').catch(() => null);
      if (current !== attempt) return;
      if (!latest || (!latest.signedIn && latest.signingIn)) { poll(current); return; }
      status = latest;
      stopWaiting();
      tell();
      if (latest.signedIn) onSignedIn();
    }, POLL_MS);
  }

  /** Opens the site's sign-in page in the browser and waits for it to come back. */
  async function signIn() {
    if (waiting) return;
    problem = ''; waiting = true; since = now();
    const current = ++attempt;
    tell();
    try {
      const { url } = await api('/api/account/sign-in', { method: 'POST', body: '{}' });
      if (current !== attempt) return;
      if (!webAddress(url)) throw new Error('Lasso couldn’t start signing in.');
      openPage(url);
      poll(current);
    } catch (error) {
      if (current !== attempt) return;
      stopWaiting();
      problem = error.message;
      tell();
    }
  }

  return {
    view,
    refresh,
    signIn,
    /** Stops waiting on the browser. A sign-in finished there later still counts. */
    cancel() { stopWaiting(); tell(); },
    async signOut() {
      try { status = await api('/api/account/sign-out', { method: 'POST', body: '{}' }); problem = ''; }
      catch (error) { problem = error.message; }
      tell();
    },
    manage() {
      const site = webAddress(status.site);
      if (site) openPage(new URL('/account/', site).href);
    },
    /** Calls `listener` now and on every change; returns what stops it. */
    watch(listener) {
      listeners.add(listener);
      listener(view());
      return () => listeners.delete(listener);
    },
  };
}

/** The row's two lines and its round tag: a name's first and last initials, or an address's first letter. */
export function accountWords({ status, waiting, problem }) {
  if (status.signedIn && status.user) {
    const name = (status.user.name ?? '').trim();
    const words = name.split(/\s+/).filter(word => /^\p{L}/u.test(word));
    const letters = words.length ? [words[0], ...(words.length > 1 ? [words.at(-1)] : [])] : [status.user.email];
    return {
      title: name || status.user.email,
      detail: problem || (name ? status.user.email : ''),
      initials: letters.map(word => [...word][0]).join('').toUpperCase(),
    };
  }
  if (waiting) return { title: 'Signing in…', detail: 'Finish in your browser', initials: '' };
  return { title: 'Sign in to Lasso', detail: problem, initials: '' };
}

/** Wires the sidebar's account row to `account`. */
export function bindAccountRow(row, account) {
  const main = row.querySelector('[data-account-main]');
  const menu = row.querySelector('[data-account-menu]');
  const cancel = row.querySelector('[data-account-cancel]');
  const setMenu = open => {
    menu.hidden = !open;
    if (account.view().status.signedIn) main.setAttribute('aria-expanded', String(open));
    else main.removeAttribute('aria-expanded');
  };
  main.addEventListener('click', () => {
    if (account.view().status.signedIn) setMenu(menu.hidden);
    else void account.signIn();
  });
  cancel.addEventListener('click', () => { account.cancel(); main.focus(); });
  row.querySelector('[data-account-manage]').addEventListener('click', () => { setMenu(false); account.manage(); });
  row.querySelector('[data-account-sign-out]').addEventListener('click', () => { setMenu(false); main.focus(); void account.signOut(); });
  row.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || menu.hidden) return;
    event.stopPropagation(); setMenu(false); main.focus();
  });
  document.addEventListener('click', event => { if (!menu.hidden && !row.contains(event.target)) setMenu(false); });
  account.watch(view => {
    const words = accountWords(view);
    row.querySelector('[data-account-title]').textContent = words.title;
    const detail = row.querySelector('[data-account-detail]');
    detail.textContent = words.detail;
    detail.hidden = !words.detail;
    detail.classList.toggle('account-problem', Boolean(view.problem));
    row.querySelector('[data-account-initials]').textContent = words.initials;
    row.dataset.signedIn = String(Boolean(view.status.signedIn));
    main.title = view.status.signedIn ? view.status.user?.email ?? '' : 'Sign in to your Lasso account in your browser';
    const busy = view.waiting && !view.status.signedIn;
    const focused = document.activeElement;
    cancel.hidden = !busy;
    // Keyboard focus moves with the button that is left to press.
    if (busy && focused === main) cancel.focus();
    main.disabled = busy;
    if (!busy && focused === cancel) main.focus();
    if (!view.status.signedIn) setMenu(false);
    else main.setAttribute('aria-expanded', String(!menu.hidden));
  });
}
