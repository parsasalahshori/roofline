import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { textingCompanyFacts, withTenant, createPools, type TenantContext } from '@roofline/db';
import { isSmsRefusedError } from '@roofline/send-gate';
import type { Config } from '../../config.ts';
import { serviceMode } from '../../connections/mode.ts';
import { loadConfigOrExit } from '../../deps.ts';
import { mailWasSent, PostmarkMailer } from '../../mailer.ts';
import { configureDemoRail } from '../../messaging/demo-rail.ts';
import { createSmsAdapter } from '../../providers/sms.ts';
import { SmokeRefused } from './guards.ts';
import { assertConfirmedSend, maskAddress, maskNumber, parseSendArgs, SEND_USAGE, type SendArgs } from './send-guards.ts';

/*
 * Manual smoke test for texting and email, by hand only. It sends ONE real text and ONE real email through
 * the real providers, so it must never run in automation, in CI or by an agent. The owner runs it with their
 * own number and address:
 *
 *   npm run smoke:send -w @roofline/api -- --confirm-real-providers --text +14025550123 --email me@example.com
 *
 * - --text: the real SMS adapter path (createSmsAdapter). Under DEMO_MODE with real Twilio that is the demo
 *   test sender (DEMO_TWILIO_NUMBER on the main account) and the number must be on LIVE_TEST_PHONES. Outside
 *   DEMO_MODE the text goes from the company SMOKE_COMPANY_ID's own texting account, so it needs an approved
 *   registration.
 * - --email: the real mailer (Postmark's outbound stream, MAIL_FROM). Under DEMO_MODE the address must be on
 *   LIVE_TEST_EMAILS, or the demo rail holds it and the check fails saying so.
 *
 * It prints one PASS or FAIL line per check, with the provider's message id on a PASS. Nothing secret is
 * printed: numbers and addresses are masked, and a provider's own text is never shown.
 */

export type SendIo = { log(line: string): void; error(line: string): void };
const consoleIo: SendIo = { log: (l) => console.log(l), error: (l) => console.error(l) };

const TEXT_BODY = 'Roofline test text. Nothing to do. Reply STOP to opt out.';
const MAIL_SUBJECT = 'Roofline test email';
const MAIL_BODY = 'This is a test email from the Roofline smoke check. Nothing to do.';

/** Runs the chosen checks, one PASS or FAIL line each, and returns whether all passed. `sender` is the company's texting account (outside DEMO_MODE). */
export async function runSend(
  config: Config,
  args: SendArgs,
  io: SendIo,
  o: { fetch?: typeof fetch; sender?: { accountSid: string; messagingServiceSid: string } | null; companyId?: string } = {},
): Promise<boolean[]> {
  // The demo rail applies to this script too: under DEMO_MODE only the listed number and address get a real message.
  configureDemoRail(config);
  const results: boolean[] = [];

  if (args.text !== null) {
    const label = `text through the real SMS adapter (to ${maskNumber(args.text)})`;
    if (serviceMode(config, 'twilio') !== 'real') {
      io.log(`FAIL ${label}: Twilio is not connected. Add TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN.`);
      results.push(false);
    } else if (!config.DEMO_MODE && !o.sender) {
      io.log(`FAIL ${label}: this company has no approved texting registration to send from.`);
      results.push(false);
    } else {
      try {
        const sms = createSmsAdapter(config, o.fetch !== undefined ? { fetch: o.fetch } : {});
        const sent = await sms.send({ companyId: o.companyId ?? 'smoke', to: args.text, body: TEXT_BODY, sender: o.sender ?? null });
        io.log(`PASS ${label}: Twilio message id ${sent.providerSid}`);
        results.push(true);
      } catch (err) {
        const why = isSmsRefusedError(err) && err.reasonPlain !== null ? err.reasonPlain : 'The text was not taken.';
        io.log(`FAIL ${label}: ${why}`);
        results.push(false);
      }
    }
  }

  if (args.email !== null) {
    const label = `email through the real mailer (to ${maskAddress(args.email)})`;
    if (serviceMode(config, 'postmark') !== 'real' || !config.POSTMARK_TOKEN || !config.MAIL_FROM) {
      io.log(`FAIL ${label}: Email is not connected. Add POSTMARK_TOKEN and MAIL_FROM.`);
      results.push(false);
    } else {
      try {
        const mailer = new PostmarkMailer({ token: config.POSTMARK_TOKEN, from: config.MAIL_FROM, ...(o.fetch !== undefined && { fetch: o.fetch }) });
        const answer = await mailer.send({ to: args.email, subject: MAIL_SUBJECT, text: MAIL_BODY });
        if (answer !== undefined && answer.sent) {
          io.log(`PASS ${label}: Postmark message id ${answer.messageId ?? 'not given'}`);
          results.push(true);
        } else {
          io.log(`FAIL ${label}: ${answer !== undefined && !answer.sent ? answer.reason : 'The email was not sent.'}`);
          results.push(mailWasSent(answer));
        }
      } catch (err) {
        // Only our own sentence: Postmark's message can echo the address.
        io.log(`FAIL ${label}: ${err instanceof Error && err.message.startsWith('Postmark rejected') ? err.message : 'The email was not sent.'}`);
        results.push(false);
      }
    }
  }
  return results;
}

/** Runs the script and returns the exit code. Nothing is called before every guard has passed. */
export async function main(argv: readonly string[], env: NodeJS.ProcessEnv, io: SendIo = consoleIo): Promise<number> {
  let args: SendArgs;
  try {
    args = parseSendArgs(argv);
    assertConfirmedSend(argv);
  } catch (err) {
    io.error(err instanceof SmokeRefused ? err.message : SEND_USAGE);
    io.error(SEND_USAGE);
    return 1;
  }
  const config = loadConfigOrExit(env);

  let sender: { accountSid: string; messagingServiceSid: string } | null = null;
  const companyId = (env.SMOKE_COMPANY_ID ?? '').trim();
  if (args.text !== null && !config.DEMO_MODE) {
    if (!/^[0-9a-f-]{36}$/i.test(companyId)) {
      io.error('Set SMOKE_COMPANY_ID to the staging company whose texting account sends the text.');
      return 1;
    }
    const pools = createPools({ tenant: config.DATABASE_URL_TENANT, system: config.DATABASE_URL_SYSTEM });
    try {
      const ctx: TenantContext = { companyId, userId: null, role: 'system', canApproveSpend: false };
      sender = (await withTenant(pools, ctx, (tx) => textingCompanyFacts(tx, ctx)))?.sender ?? null;
    } finally {
      await pools.end();
    }
  }
  const results = await runSend(config, args, io, { sender, companyId });
  const passed = results.filter(Boolean).length;
  io.log(`${passed} of ${results.length} checks passed.`);
  return passed === results.length ? 0 : 1;
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
