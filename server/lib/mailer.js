// Outgoing mail. KILN_MAIL_TRANSPORT picks the transport: console (dev and tests) or resend (production).
// Callers fire and forget send() from request handlers and log its failure, so response time never shows whether an account exists.
const RESEND_URL = 'https://api.resend.com/emails';
const TIMEOUT_MS = 10e3;
const OUTBOX_MAX = 50;
const QUEUE_MAX = 10_000; // mails waiting for their turn; past this a send fails (and is logged) instead of piling up
const TRIES = 3; // a 429 from the provider is tried again, after its Retry-After or 1 s then 2 s
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createMailer(config, log) {
  const { transport, from, resendApiKey, perSec = 2 } = config.mail;

  if (transport === 'console') {
    if (process.env.NODE_ENV === 'production') log('warn', 'KILN_MAIL_TRANSPORT=console in production: verification and reset links go to the log, not to anyone\'s inbox');
    const outbox = []; // tests read the most recent mail here
    return {
      outbox,
      async send({ to, subject, text }) {
        outbox.push({ to, subject, text });
        if (outbox.length > OUTBOX_MAX) outbox.shift();
        log('info', `mail (console transport, not sent) to ${to}: ${subject}\n${text}`);
      },
    };
  }

  if (transport === 'resend') {
    if (!resendApiKey) throw new Error('KILN_RESEND_API_KEY is required when KILN_MAIL_TRANSPORT=resend');
    if (/@localhost>?$/.test(from)) throw new Error('KILN_MAIL_FROM is required when KILN_MAIL_TRANSPORT=resend: a sender on a domain verified in Resend');
    // Resend refuses more than a few requests a second per account (2 by default), so a burst of sign-ups would lose
    // verification mails. Mails leave one at a time, at most perSec a second, and a 429 is tried again.
    const gapMs = 1000 / perSec;
    let nextAt = 0; let turns = Promise.resolve(); let queued = 0;
    const post = async (mail) => {
      for (let attempt = 1; ; attempt++) {
        // Global fetch is looked up on each call so a test can stub it. The error never includes the mail or the key.
        const r = await fetch(RESEND_URL, {
          method: 'POST',
          headers: { authorization: `Bearer ${resendApiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({ from, ...mail }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (r.status === 429 && attempt < TRIES) { await sleep((Number(r.headers.get('retry-after')) || 2 ** (attempt - 1)) * 1000); continue; }
        if (!r.ok) throw new Error(`mail provider answered ${r.status}`);
        return;
      }
    };
    return {
      async send({ to, subject, text, html }) {
        if (queued >= QUEUE_MAX) throw new Error('mail queue is full');
        queued++;
        const turn = turns.then(async () => { const wait = nextAt - Date.now(); nextAt = Math.max(nextAt, Date.now()) + gapMs; if (wait > 0) await sleep(wait); });
        turns = turn;
        try { await turn; await post({ to, subject, text, html }); } finally { queued--; }
      },
    };
  }

  throw new Error(`KILN_MAIL_TRANSPORT must be console or resend, got "${transport}"`);
}
