# Lasso accounts

People make a Lasso account on mylasso.ca and sign Lasso in on each of their computers with it. Accounts live in Postgres behind the site's Vercel functions; nothing in a person's library goes there.

## Pieces

| Where | What |
| --- | --- |
| `website/db/migrations/001_accounts.sql` | The schema: `users`, `sessions`, `email_codes`, `app_grants`, `rate_limits`, `account_events` |
| `website/db/migrate.mjs` | Applies migrations not yet in `schema_migrations`, each in one transaction. Run by hand, never on deploy |
| `website/api/_lib/accounts/service.mjs` | Everything an account can do, on plain values: sign up, confirm, sign in, sessions, password change and reset, deletion, desktop sign-in |
| `website/api/_lib/accounts/handlers.mjs` | The service over HTTP at `/api/account/<route>` (the route list is at the top of the file) |
| `website/api/_lib/accounts/secrets.mjs` | scrypt passwords, tokens, six-digit codes, PKCE |
| `website/api/_lib/accounts/mail.mjs` | The three emails (code to confirm, code to reset, "you already have an account"), sent with Resend |
| `website/api/_lib/accounts/mail-design.mjs` | How they look: black, white and greys only. The mascot in black (`website/assets/img/email/lasso-mascot.png`, a PNG since Gmail shows no SVG, with a hairline white edge for mail apps that darken the page themselves) and Lasso's name over a white card, the code large in a grey box, and the reverse in dark mode with the white mascot (`lasso-mascot-dark.png`); each email also goes as plain text with the same words |
| `website/api/_lib/accounts/db.mjs` | `pg` in production (loaded only when `DATABASE_URL` is set), PGlite in tests |
| `website/api/account.mjs` | The one Vercel function; `website/vercel.json` rewrites `/api/account/*` to it |
| `website/account/index.html`, `website/assets/js/account.js`, `website/assets/css/account.css` | The page: sign in, make an account, confirm, forgot password, the account itself, and approving a desktop app |
| `src/account/account-link.js` | The desktop half: starts a sign-in, takes the code back on the loopback address, keeps the token sealed in `<library>/account/session.json` |
| `src/http/account-routes.js` | `GET /api/account`, `POST /api/account/sign-in`, `POST /api/account/sign-out`, `GET /account/callback` |
| `desktop/LoopAccountRow.swift`, `desktop/LoopAccount.swift` | The Loop's account row at the foot of its sidebar: Sign in to Lasso, then the person's tag, name and address, with Manage Account and Sign Out |
| `desktop/windows/Ui/LoopSidebar.cs` | The same row in The Loop on Windows |
| `public/account.js` | The account row at the foot of the browser workspace's sidebar, with the same words and choices. The share dialog (`public/source-dialog.js`) uses it to offer Sign in when a hosted link needs an account |
| `test/account-row.test.js` | The browser workspace row's waiting, cancelling and words, on a made-up server |
| `test/accounts.test.js`, `test/account-link.test.js` | Run on a real Postgres (PGlite), the second one end to end from a local Lasso through the site and back |

## Signing in

**In a browser.** Sign-up stores the account unconfirmed and emails a six-digit code (10 minutes, 5 tries). The code confirms the address and signs the browser in with an `HttpOnly; Secure; SameSite=Lax` cookie, `__Host-lasso_account`, good for 30 days.

**In Lasso on a computer** (RFC 8252, the same pattern as connected apps in `src/connections/oauth.js`):

1. The person clicks Sign in to Lasso at the foot of The Loop's sidebar. The app calls `POST /api/account/sign-in` on its own server, which makes a PKCE pair and a state and answers with `https://www.mylasso.ca/account/?client_id=lasso-mac&redirect_uri=http://127.0.0.1:<port>/account/callback&code_challenge=…&state=…`. The app opens that in the person's browser.
2. The person signs in there (or already is) and presses Continue. The page calls `POST /api/account/authorize`, which only a signed-in browser may call, and the browser goes to the loopback address with a one-time code (5 minutes).
3. The local server checks the state, sends the code and the PKCE verifier to `POST /api/account/token`, and gets a token of its own (365 days), which it seals with `src/secrets.js` beside the library. The Mac app never sees it: `GET /api/account` answers with the name and email only.

On Windows the same steps start from The Loop's sidebar with `client_id=lasso-windows`, and the sign-in page opens in the person's own browser.

While the browser is open on that page, The Loop asks its own server every second and a half whether the sign-in has come back (never the site), and comes forward when it has. The person sees each signed-in computer on the account page and can sign any of them out there; the app forgets a token the site no longer knows at its next `GET /api/account?check=1`, which The Loop asks once a launch, and only when signed in, so installed copies never keep the database awake.

## Choices worth knowing

- **Nothing secret is stored as given.** Passwords are scrypt (N = 2^17, r = 8, p = 1, OWASP's setting; a hash records its own cost and is redone at sign-in when the cost goes up). Session tokens, desktop codes and emailed codes are stored as SHA-256 hex.
- **Answers do not say whether an address has an account.** Sign-up, resend and forgot-password answer the same either way; the owner of an address that already has an account gets an email saying so instead of a code. A wrong address and a wrong password are one error. An unknown address still runs scrypt so the two take the same time.
- **An unconfirmed account belongs to no one.** A second sign-up for the same unconfirmed address replaces the first; whoever enters the code owns it.
- **Other sites cannot act for a signed-in person.** Every write is JSON (a cross-site page would need a CORS preflight, which is never granted), and a browser's write must carry this site's own Origin. `token` refuses any request with an Origin at all, as the share upload route does.
- **Limits** (fixed windows in `rate_limits`): 10 sign-ups an hour per network, 60 sign-ins an hour per network, 10 wrong passwords per address and network, and 50 per address, per 15 minutes, 5 emails an hour per address and per network, 30 code checks and 30 token exchanges an hour per network.
- **A new or reset password signs the account out everywhere else.**
- **Clean-up needs no schedule:** about one request in fifty sweeps expired sessions, codes, grants and old rate windows.
- `account_events` keeps a short trail (sign-in, failed sign-in, confirmation, password changes, desktop sign-ins, sign-outs) without passwords, codes or tokens. Deleting an account deletes it all.

## Setting it up

1. **A Postgres database.** The simplest is Neon through the Vercel Marketplace (Storage, then Neon, on the lasso-website project), which sets `DATABASE_URL` for every environment. Any Postgres 13 or later works; use a pooled connection string if the provider offers one.
2. **Email.** Make a key in Resend (Sending access, for the domain mylasso.ca, whose records Resend gives are in Namecheap's DNS) and set it as `RESEND_API_KEY`, a secret, for Production and Preview, then redeploy; the waitlist sends its welcome email with the same key. `ACCOUNT_FROM` overrides the sender (`Lasso <support@mylasso.ca>` by default).
3. **The schema.** From a checkout: `cd website && npm install && DATABASE_URL=<the database> npm run migrate`. Run it again whenever a new file lands in `website/db/migrations`, before that code deploys.
4. **Deploy.** `website/package.json` now lists `pg`, so Vercel installs it; there is still no build step.

Until `DATABASE_URL` is set the routes answer 503 `not_configured` and the page says accounts are not open yet. Without `RESEND_API_KEY`, sign-up and password resets answer 503 `email_not_configured`.

Locally, Lasso signs in to `ACCOUNT_BASE_URL`, or to `SHARE_BASE_URL` when that is unset (`https://www.mylasso.ca` by default).

## Not built yet

- A Settings row and a menu bar entry on the Mac (The Loop's sidebar is the one place to sign in there so far).
- Changing an account's email (it needs a code sent to the new address).
- Sign in with Apple or Google: `users.password_hash` may be null for such accounts, and a table of linked identities would sit beside `users`.
- More that uses the account. Publishing a hosted share link already needs one (`website/api/shares.mjs`), but the link does not record whose it is. Still to come: share links listed and revoked by account, reviewers who are real people, an AI record signed by a confirmed address.
