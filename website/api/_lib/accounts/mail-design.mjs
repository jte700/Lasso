// How Lasso's emails look: black, white and greys only. The mascot in black and Lasso's name above a
// white card, the code large in a grey box, and the same in reverse where the mail app reads in dark
// mode, the mascot then white. Laid out in tables with the styles on each element, since that is what
// mail apps keep. The waitlist's welcome opens instead with "Lasso" built out of tumbling letters and the three
// mascots in their colours, as The Loop's logo is on its page (media-src/recordings/films/lasso-letters.js).

const SITE = 'https://www.mylasso.ca';
// The black mascot has a hairline white edge: unseen on white, it keeps the shape where a mail app darkens
// the page on its own (Gmail). Apps that follow the dark styles below show the white one instead.
const MASCOT = `${SITE}/assets/img/email/lasso-mascot.png`;
const MASCOT_DARK = `${SITE}/assets/img/email/lasso-mascot-dark.png`;
const LETTERS = `${SITE}/assets/img/email/lasso-letters`;
const SANS = "'Figtree', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** Text made safe to place in HTML, quotes included. */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const DARK = `
  @media (prefers-color-scheme: dark) {
    .page { background: #000000 !important; }
    .card { background: #111111 !important; border-color: #262626 !important; }
    .ink { color: #ffffff !important; }
    .ink2 { color: #b3b3b3 !important; }
    .ink3 { color: #7a7a7a !important; }
    .codebox { background: #1c1c1c !important; border-color: #2e2e2e !important; }
    .code { color: #ffffff !important; }
    .button { background: #ffffff !important; color: #000000 !important; }
    .rule { border-color: #262626 !important; }
    .link { color: #b3b3b3 !important; }
    .light-only { display: none !important; }
    .dark-only { display: block !important; max-height: none !important; overflow: visible !important; }
  }
  @media (max-width: 520px) {
    .pad { padding: 30px 24px 28px !important; }
    .under { padding-top: 10px !important; }
    .code { font-size: 32px !important; letter-spacing: 7px !important; }
  }`;

const text = (size, color, extra = '') => `margin:0;font-family:${SANS};font-size:${size}px;line-height:1.55;color:${color};${extra}`;

/**
 * The HTML version of an email.
 * @param {{ subject: string, preheader: string, heading: string, name?: string, lead: string,
 *   letters?: boolean, code?: string, button?: { label: string, href: string }, after?: string, note: string }} parts
 */
export function emailHtml({ subject, preheader, heading, name, lead, letters, code, button, after, note }) {
  const hello = `Hi ${escapeHtml(name || 'there')},`;
  const logo = letters ? '' : `
      <tr><td style="padding:0 6px 20px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
          <td style="vertical-align:middle;">
            <img class="light-only" src="${MASCOT}" width="40" height="35" alt="" style="display:block;border:0;">
            <div class="dark-only" style="display:none;max-height:0;overflow:hidden;mso-hide:all;"><img src="${MASCOT_DARK}" width="40" height="35" alt="" style="display:block;border:0;"></div>
          </td>
          <td class="ink" style="vertical-align:middle;padding-left:10px;font-family:${SANS};font-size:21px;line-height:1;font-weight:700;letter-spacing:-0.2px;color:#000000;">Lasso</td>
        </tr></table>
      </td></tr>`;
  // The moving letters stand on the card's own colour, so the picture has no edge. A mail app that reads the sources
  // gets the one for its mode, or the finished logo alone when less motion is asked for; the rest play the light one.
  const lettersRow = letters ? `
        <picture>
          <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="${LETTERS}-dark.png">
          <source media="(prefers-reduced-motion: reduce)" srcset="${LETTERS}.png">
          <source media="(prefers-color-scheme: dark)" srcset="${LETTERS}-dark.gif">
          <img class="ink" src="${LETTERS}.gif" width="478" alt="Lasso" style="display:block;border:0;width:100%;max-width:478px;height:auto;border-radius:19px 19px 0 0;font-family:${SANS};font-size:32px;font-weight:800;line-height:2.4;text-align:center;color:#000000;">
        </picture>` : '';
  const codeBox = code ? `
          <tr><td style="padding:24px 0 0;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
              <td class="codebox" align="center" style="background:#f4f4f4;border:1px solid #e6e6e6;border-radius:14px;padding:20px 12px;">
                <span class="code" style="font-family:${SANS};font-size:38px;line-height:1;font-weight:700;letter-spacing:10px;color:#000000;">${escapeHtml(code)}</span>
              </td>
            </tr></table>
          </td></tr>` : '';
  const buttonRow = button ? `
          <tr><td style="padding:24px 0 0;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
              <td class="button" style="background:#000000;border-radius:999px;">
                <a class="button" href="${escapeHtml(button.href)}" style="display:inline-block;padding:13px 26px;font-family:${SANS};font-size:15px;font-weight:600;line-height:1;color:#ffffff;text-decoration:none;border-radius:999px;">${escapeHtml(button.label)}</a>
              </td>
            </tr></table>
          </td></tr>` : '';
  const afterRow = after ? `
          <tr><td style="padding:16px 0 0;"><p class="ink2" style="${text(14, '#5c5c5c')}">${escapeHtml(after)}</p></td></tr>` : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(subject)}</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=Figtree:wght@400;600;700&display=swap');
  body { margin: 0; padding: 0; -webkit-text-size-adjust: 100%; }
  a { text-decoration: none; }${DARK}
</style>
</head>
<body class="page" style="margin:0;padding:0;background:#f4f4f4;">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(preheader)}${'&#8203;&nbsp;'.repeat(40)}</div>
<table role="presentation" class="page" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f4f4;">
  <tr><td align="center" style="padding:40px 16px 48px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;">${logo}
      <tr><td class="card" style="background:#ffffff;border:1px solid #e6e6e6;border-radius:20px;">${lettersRow}
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="pad${letters ? ' under' : ''}" style="padding:${letters ? 14 : 36}px 36px 32px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr><td><h1 class="ink" style="${text(23, '#000000', 'font-weight:600;line-height:1.3;letter-spacing:-0.2px;')}">${escapeHtml(heading)}</h1></td></tr>
          <tr><td style="padding:14px 0 0;"><p class="ink2" style="${text(15, '#333333')}">${hello}<br>${escapeHtml(lead)}</p></td></tr>${codeBox}${buttonRow}${afterRow}
          <tr><td style="padding:28px 0 0;"><div class="rule" style="border-top:1px solid #ebebeb;font-size:0;line-height:0;">&nbsp;</div></td></tr>
          <tr><td style="padding:20px 0 0;"><p class="ink3" style="${text(13, '#808080')}">${escapeHtml(note)}</p></td></tr>
          </table>
        </td></tr></table>
      </td></tr>
      <tr><td align="center" style="padding:22px 6px 0;">
        <p class="ink3" style="${text(12.5, '#808080')}">Lasso &middot; <a class="link" href="${SITE}" style="color:#5c5c5c;text-decoration:none;">mylasso.ca</a> &middot; <a class="link" href="mailto:support@mylasso.ca" style="color:#5c5c5c;text-decoration:none;">support@mylasso.ca</a></p>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}
