// What Lasso's emails say, and sending the account ones through Resend (RESEND_API_KEY). The waitlist sends its own
// (api/_waitlist-store.mjs), worded and laid out here.
// A mailer is `async ({ to, kind, name, code }) => void`; tests pass their own.

import { emailHtml } from './mail-design.mjs';

const SUPPORT = 'support@mylasso.ca';
const ACCOUNT_PAGE = 'https://www.mylasso.ca/account/';

/** What each kind of email says: its text version, and the parts its HTML version is laid out from. */
function parts({ kind, code, platform }) {
  switch (kind) {
    case 'verify':
      return {
        subject: `${code} is your Lasso code`,
        preheader: `Enter ${code} to confirm your email. It works for 10 minutes.`,
        heading: 'Confirm your email',
        lead: 'Enter this code to confirm this address for your Lasso account.',
        textLead: `Enter ${code} to confirm this address for your Lasso account. It works for 10 minutes.`,
        code,
        after: 'It works for 10 minutes.',
        note: 'If you did not make a Lasso account, ignore this email: without the code, no account is made with your address.',
      };
    case 'reset':
      return {
        subject: `${code} resets your Lasso password`,
        preheader: `Enter ${code} to choose a new password. It works for 10 minutes.`,
        heading: 'Reset your password',
        lead: 'Enter this code to choose a new password for your Lasso account.',
        textLead: `Enter ${code} to choose a new password for your Lasso account. It works for 10 minutes. Choosing one signs you out everywhere else.`,
        code,
        after: 'It works for 10 minutes. Choosing one signs you out everywhere else.',
        note: 'If you did not ask, ignore this email: your password stays as it is.',
      };
    case 'exists':
      return {
        subject: 'You already have a Lasso account',
        preheader: 'Sign in instead, or choose a new password there.',
        heading: 'You already have an account',
        lead: 'Someone, probably you, tried to make a Lasso account with this address, which already has one.',
        textLead: `Someone, probably you, tried to make a Lasso account with this address, which already has one. Sign in at ${ACCOUNT_PAGE} instead, or choose "Forgot password" there if you need a new one.`,
        button: { label: 'Sign in', href: ACCOUNT_PAGE },
        after: 'If you need a new password, choose "Forgot password" there.',
        note: 'If it was not you, nothing has changed and you can ignore this email.',
      };
    case 'waitlist': {
      const thanks = `Thanks for joining the Lasso waitlist. We let people in a few at a time, and will email you a download link for ${platform} when your spot opens.`;
      return {
        subject: 'You are on the Lasso waitlist',
        preheader: 'We will email you a download link when your spot opens.',
        heading: 'You are on the list',
        lead: thanks,
        textLead: thanks,
        letters: true,
        note: `If you did not ask to join, write to ${SUPPORT} and we will take you off.`,
      };
    }
    default:
      throw new Error(`No email for ${kind}.`);
  }
}

/** Subject, text and HTML for each kind of email. */
export function letter({ kind, name, code, platform }) {
  const said = parts({ kind, code, platform });
  const text = `Hi ${name || 'there'},\n\n${said.textLead}\n\n${said.note}\n\nLasso\n${SUPPORT}`;
  return { subject: said.subject, text, html: emailHtml({ ...said, name }) };
}

/** Sends with Resend, or null when no key is set (then nothing that needs an email can be done). */
export function resendMailer(env = process.env, fetchImpl = fetch) {
  if (!env.RESEND_API_KEY) return null;
  return async ({ to, kind, name, code }) => {
    const { subject, text, html } = letter({ kind, name, code });
    const response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.ACCOUNT_FROM || env.WAITLIST_FROM || `Lasso <${SUPPORT}>`, to: [to], subject, text, html }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`resend ${response.status}`);
  };
}
