// The emails accounts send, through Resend (RESEND_API_KEY, as the waitlist uses).
// A mailer is `async ({ to, kind, name, code }) => void`; tests pass their own.

const SUPPORT = 'support@mylasso.ca';

/** Subject and text for each kind of email. */
export function letter({ kind, name, code }) {
  const hello = `Hi ${name || 'there'},`;
  const sign = `\n\nLasso\n${SUPPORT}`;
  switch (kind) {
    case 'verify':
      return {
        subject: `${code} is your Lasso code`,
        text: `${hello}\n\nEnter ${code} to confirm this address for your Lasso account. It works for 10 minutes.\n\nIf you did not make a Lasso account, ignore this email: without the code, no account is made with your address.${sign}`,
      };
    case 'reset':
      return {
        subject: `${code} resets your Lasso password`,
        text: `${hello}\n\nEnter ${code} to choose a new password for your Lasso account. It works for 10 minutes. Choosing one signs you out everywhere else.\n\nIf you did not ask, ignore this email: your password stays as it is.${sign}`,
      };
    case 'exists':
      return {
        subject: 'You already have a Lasso account',
        text: `${hello}\n\nSomeone, probably you, tried to make a Lasso account with this address, which already has one. Sign in at https://www.mylasso.ca/account/ instead, or choose "Forgot password" there if you need a new one.\n\nIf it was not you, nothing has changed and you can ignore this email.${sign}`,
      };
    default:
      throw new Error(`No email for ${kind}.`);
  }
}

/** Sends with Resend, or null when no key is set (then nothing that needs an email can be done). */
export function resendMailer(env = process.env, fetchImpl = fetch) {
  if (!env.RESEND_API_KEY) return null;
  return async ({ to, kind, name, code }) => {
    const { subject, text } = letter({ kind, name, code });
    const response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.ACCOUNT_FROM || env.WAITLIST_FROM || `Lasso <${SUPPORT}>`, to: [to], subject, text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`resend ${response.status}`);
  };
}
