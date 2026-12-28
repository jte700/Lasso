import test from 'node:test';
import assert from 'node:assert/strict';
import { accountWords, createAccount } from '../public/account.js';

const SAM = { signedIn: true, signingIn: false, site: 'https://www.mylasso.ca', user: { id: '1', email: 'sam@example.com', name: 'Sam Rivera' } };
const WAITING = { signedIn: false, signingIn: true, site: 'https://www.mylasso.ca' };

/** An account on a made-up server and clock; `tick` runs the next poll. */
function setup(answers) {
  const opened = [], calls = [], timers = [];
  let time = 0, signedIn = 0;
  const account = createAccount({
    api: async (url, options) => {
      calls.push(`${options?.method ?? 'GET'} ${url}`);
      const answer = answers[url.split('?')[0]];
      const value = typeof answer === 'function' ? answer() : answer;
      if (value instanceof Error) throw value;
      return value;
    },
    openPage: url => opened.push(url), onSignedIn: () => { signedIn++; },
    now: () => time, setTimer: callback => { timers.push(callback); return callback; },
    clearTimer: callback => { const at = timers.indexOf(callback); if (at >= 0) timers.splice(at, 1); },
  });
  return { account, opened, calls, timers, tick: async (ms = 1500) => { time += ms; await timers.shift()?.(); }, signedIn: () => signedIn };
}
const START = { '/api/account/sign-in': { url: 'https://www.mylasso.ca/account/?client_id=lasso-windows' } };

test('Signing in opens the site in the browser and waits for it, through a missed answer', async () => {
  let now = WAITING;
  const run = setup({ ...START, '/api/account': () => now });
  await run.account.signIn();
  assert.deepEqual(run.opened, ['https://www.mylasso.ca/account/?client_id=lasso-windows']);
  assert.equal(run.account.view().waiting, true);
  await run.account.signIn();
  assert.equal(run.opened.length, 1, 'a second press does not open a second page');
  now = new Error('Failed to fetch');
  await run.tick();
  assert.equal(run.account.view().waiting, true);
  now = SAM;
  await run.tick();
  assert.equal(run.account.view().status.user.email, 'sam@example.com');
  assert.equal(run.account.view().waiting, false);
  assert.equal(run.signedIn(), 1);
  assert.equal(run.timers.length, 0, 'nothing is asked once signed in');
});

test('A sign-in refused in the browser, cancelled here or left too long stops the wait', async () => {
  const refused = setup({ ...START, '/api/account': { signedIn: false, signingIn: false } });
  await refused.account.signIn(); await refused.tick();
  assert.equal(refused.account.view().waiting, false);
  assert.equal(refused.signedIn(), 0);

  const cancelled = setup({ ...START, '/api/account': WAITING });
  await cancelled.account.signIn(); cancelled.account.cancel();
  assert.equal(cancelled.account.view().waiting, false);
  assert.equal(cancelled.timers.length, 0);

  const left = setup({ ...START, '/api/account': WAITING });
  await left.account.signIn(); await left.tick(16 * 60_000);
  assert.equal(left.account.view().waiting, false);
  assert.equal(left.timers.length, 0);
});

test('A sign-in that cannot start says why, and only web addresses are opened', async () => {
  const down = setup({ '/api/account/sign-in': new Error('Server unavailable.') });
  await down.account.signIn();
  assert.deepEqual([down.account.view().waiting, down.account.view().problem], [false, 'Server unavailable.']);
  const odd = setup({ '/api/account/sign-in': { url: 'file:///C:/Windows' }, '/api/account': { ...SAM, site: 'file:///C:/' } });
  await odd.account.signIn(); await odd.account.refresh(); odd.account.manage();
  assert.deepEqual(odd.opened, []);
});

test('Signing out and Manage account go through the server and the site it names', async () => {
  const run = setup({ '/api/account': SAM, '/api/account/sign-out': { signedIn: false, signingIn: false } });
  await run.account.refresh({ check: true });
  run.account.manage();
  assert.deepEqual(run.opened, ['https://www.mylasso.ca/account/']);
  await run.account.signOut();
  assert.equal(run.account.view().status.signedIn, false);
  assert.deepEqual(run.calls, ['GET /api/account?check=1', 'POST /api/account/sign-out']);
});

test('The row names the person, or their address when they gave no name', () => {
  const words = (user, more = {}) => accountWords({ status: { signedIn: true, user }, waiting: false, problem: '', ...more });
  assert.deepEqual(words(SAM.user), { title: 'Sam Rivera', detail: 'sam@example.com', initials: 'SR' });
  assert.deepEqual(words({ email: 'kim@example.com', name: ' ' }), { title: 'kim@example.com', detail: '', initials: 'K' });
  assert.equal(accountWords({ status: { signedIn: false }, waiting: false, problem: '' }).title, 'Sign in to Lasso');
  assert.equal(accountWords({ status: { signedIn: false }, waiting: true, problem: '' }).detail, 'Finish in your browser');
});
