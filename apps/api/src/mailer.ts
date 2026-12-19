import type { DemoEmailRail } from '@roofline/send-gate';
import { reportServiceError, reportServiceOk } from './connections/registry.ts';
import { currentDemoRail, emailAllowed } from './messaging/demo-rail.ts';

export type MailMessage = { to: string; subject: string; text: string };

/**
 * What a send did. `sent: false` means the email did NOT go out and says why in a plain sentence; `held` is true
 * when the demo safety rail kept it back (a made-up customer). `messageId` is Postmark's id for a real send.
 */
export type MailOutcome = { sent: true; messageId: string | null } | { sent: false; held: boolean; reason: string };

/**
 * Sends plain-text email. `send` resolves once the email is handed over; a refusal throws. Its answer says whether
 * it really went out: only the real mailer sends, so a caller that must not claim a send checks `mailWasSent`.
 * A mailer that answers nothing (a test stand-in) counts as sent. `configured` is true only for the real mailer.
 */
export type Mailer = { readonly configured?: boolean; send(msg: MailMessage): Promise<MailOutcome | void> };

/** False when the answer says the email did not go out (logged only, or held by the demo rail). */
export function mailWasSent(outcome: MailOutcome | void): boolean {
  return outcome === undefined || outcome.sent;
}

const NOT_CONNECTED = 'Email is not connected, so nothing was sent. Add POSTMARK_TOKEN and MAIL_FROM.';
const DEMO_HELD = 'Held, not sent: this is a demo contact. Only your own test addresses get real email.';

const POSTMARK_URL = 'https://api.postmarkapp.com/email';
const POSTMARK_TIMEOUT_MS = 10_000;

/** The numeric `ErrorCode` of a Postmark error body, or null when the body has none. Nothing else is read. */
async function postmarkErrorCode(res: Response): Promise<number | null> {
  try {
    const body: unknown = JSON.parse(await res.text());
    const code = typeof body === 'object' && body !== null ? (body as { ErrorCode?: unknown }).ErrorCode : undefined;
    return typeof code === 'number' && Number.isInteger(code) ? code : null;
  } catch {
    return null;
  }
}

/** The real mailer: Postmark's single-message API. */
export class PostmarkMailer implements Mailer {
  readonly configured = true;
  private readonly rail: DemoEmailRail | null | undefined;
  private readonly token: string;
  private readonly from: string;
  private readonly fetchImpl: typeof fetch;

  /** `rail` is for tests: undefined follows the process's demo rail (messaging/demo-rail.ts), null switches it off. */
  constructor(opts: { token: string; from: string; fetch?: typeof fetch; rail?: DemoEmailRail | null }) {
    this.rail = opts.rail;
    this.token = opts.token;
    this.from = opts.from;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  async send(msg: MailMessage): Promise<MailOutcome> {
    // The demo safety rail, at the lowest layer an email passes: a made-up customer's address never gets one.
    const rail = this.rail === undefined ? currentDemoRail().emails : this.rail;
    if (!emailAllowed(rail, msg.to)) {
      console.warn('[mail held: demo contact] an email to an address that is not on LIVE_TEST_EMAILS was not sent.');
      return { sent: false, held: true, reason: DEMO_HELD };
    }
    const res = await this.fetchImpl(POSTMARK_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Postmark-Server-Token': this.token,
      },
      body: JSON.stringify({
        From: this.from,
        To: msg.to,
        Subject: msg.subject,
        TextBody: msg.text,
        MessageStream: 'outbound',
      }),
      signal: AbortSignal.timeout(POSTMARK_TIMEOUT_MS),
    });
    if (!res.ok) {
      // Only Postmark's numeric ErrorCode is kept: its Message echoes recipient addresses (406
      // inactive recipients, 300 invalid email), and this error is logged.
      const code = await postmarkErrorCode(res);
      const refusal = postmarkRefusalReason(res.status, code);
      if (refusal !== null) reportServiceError('postmark', refusal);
      throw new Error(`Postmark rejected the email (HTTP ${res.status}${code === null ? '' : `, ErrorCode ${code}`}).`);
    }
    reportServiceOk('postmark');
    return { sent: true, messageId: await postmarkMessageId(res) };
  }
}

/** The sentence for a refusal that is about the account, not the message (bad token, unverified sender); null for any other. */
function postmarkRefusalReason(status: number, code: number | null): string | null {
  if (status === 401 || code === 10) return 'Postmark refused the server token. Check POSTMARK_TOKEN.';
  // 400: no such sender signature. 401: the signature is not confirmed. 405: not allowed to send yet.
  if (code === 400 || code === 401) return "Postmark says the sender address isn't verified. Verify MAIL_FROM's address or domain in Postmark.";
  if (code === 405) return 'Postmark has not approved this account to send yet.';
  return null;
}

/** Postmark's MessageID from a good answer, or null when the body has none. Nothing else is read. */
async function postmarkMessageId(res: Response): Promise<string | null> {
  try {
    const body: unknown = JSON.parse(await res.text());
    const id = typeof body === 'object' && body !== null ? (body as { MessageID?: unknown }).MessageID : undefined;
    return typeof id === 'string' ? id : null;
  } catch {
    return null;
  }
}

/**
 * Stand-in when no POSTMARK_TOKEN is set (local development). It prints the message instead of
 * sending it. The body is left out in production, because it can carry sign-in and reset links.
 */
export class ConsoleMailer implements Mailer {
  readonly configured: boolean;
  private readonly includeBody: boolean;
  private readonly fakeSent: boolean;

  /** Warns at every start (not only in production): email is only being logged. */
  constructor(includeBody: boolean, fakeSent = false) {
    this.includeBody = includeBody;
    this.fakeSent = fakeSent;
    this.configured = fakeSent;
    console.warn('[mail] Email is not connected: messages are logged, not sent. Add POSTMARK_TOKEN and MAIL_FROM to send them.');
  }

  async send(msg: MailMessage): Promise<MailOutcome> {
    if (this.fakeSent) {
      return { sent: true, messageId: 'fake' };
    }
    const body = this.includeBody ? `\n${msg.text}` : '';
    console.log(`[mail not sent: no POSTMARK_TOKEN] to=${msg.to} subject=${JSON.stringify(msg.subject)}${body}`);
    return { sent: false, held: false, reason: NOT_CONNECTED };
  }
}
