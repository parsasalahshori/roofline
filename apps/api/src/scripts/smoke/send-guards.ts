import { SmokeRefused } from './guards.ts';

/** Pure guards for the send smoke run. No network, no database; the script imports them. */

export const CONFIRM_REAL_FLAG = '--confirm-real-providers';

export const SEND_USAGE = 'Usage: smoke:send --confirm-real-providers [--text <E.164>] [--email <address>]';

const E164 = /^\+[1-9]\d{7,14}$/;
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

export type SendArgs = { text: string | null; email: string | null };

/** The guard: nothing real is touched unless the confirm flag is there. */
export function assertConfirmedSend(argv: readonly string[]): void {
  if (!argv.includes(CONFIRM_REAL_FLAG)) {
    throw new SmokeRefused(
      'This sends one real text and one real email through the real providers and can cost money. Pass --confirm-real-providers if you mean it.',
    );
  }
}

/** `--text <E.164>` and `--email <address>`, each at most once, at least one of them. Anything else is refused. */
export function parseSendArgs(argv: readonly string[]): SendArgs {
  const args: SendArgs = { text: null, email: null };
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] as string;
    if (token === CONFIRM_REAL_FLAG) {
      if (seen.has(token)) throw new SmokeRefused(SEND_USAGE);
      seen.add(token);
      continue;
    }
    if (token === '--text' || token === '--email') {
      if (seen.has(token)) throw new SmokeRefused(SEND_USAGE);
      seen.add(token);
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new SmokeRefused(SEND_USAGE);
      if (token === '--text') {
        if (!E164.test(value)) throw new SmokeRefused('The --text number must be in E.164 form, like +14025550123.');
        args.text = value;
      } else {
        if (!EMAIL.test(value)) throw new SmokeRefused('The --email value must be one email address.');
        args.email = value.toLowerCase();
      }
      i++;
      continue;
    }
    throw new SmokeRefused(SEND_USAGE);
  }
  if (args.text === null && args.email === null) {
    throw new SmokeRefused('Pick at least one check: --text <E.164> or --email <address>.');
  }
  return args;
}

/** A phone as the output shows it: only the last four digits. */
export function maskNumber(e164: string): string {
  return `${e164.slice(0, 2)}${'*'.repeat(Math.max(0, e164.length - 6))}${e164.slice(-4)}`;
}

/** An address as the output shows it: the first letter and the domain. */
export function maskAddress(address: string): string {
  const at = address.lastIndexOf('@');
  return at <= 0 ? '***' : `${address[0]}***${address.slice(at)}`;
}
