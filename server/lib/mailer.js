// Outgoing mail. KILN_MAIL_TRANSPORT picks the transport: console (dev and tests) or resend (production).
// Callers fire and forget send() from request handlers and log its failure, so response time never shows whether an account exists.
const RESEND_URL = 'https://api.resend.com/emails';
const TIMEOUT_MS = 10e3;
const OUTBOX_MAX = 50;

export function createMailer(config, log) {
  const { transport, from, resendApiKey } = config.mail;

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
    return {
      // Global fetch is looked up on each call so a test can stub it. The error never includes the mail or the key.
      async send({ to, subject, text, html }) {
        const r = await fetch(RESEND_URL, {
          method: 'POST',
          headers: { authorization: `Bearer ${resendApiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({ from, to, subject, text, html }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!r.ok) throw new Error(`mail provider answered ${r.status}`);
      },
    };
  }

  throw new Error(`KILN_MAIL_TRANSPORT must be console or resend, got "${transport}"`);
}
