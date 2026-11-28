import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPools } from '@roofline/db';
import { seedRealCompany } from '@roofline/api';

/*
 * Make a real company (not the demo's invented one) with an owner invite:
 *
 *   DATABASE_URL_OWNER=... DATABASE_URL_TENANT=... DATABASE_URL_SYSTEM=... APP_ORIGIN=https://app.example.com \
 *     npx tsx scripts/seed-company.ts --slug winchoice --name "WinChoice" --owner-email owner@example.com [--winchoice]
 *
 * The three database URLs are the same ones docs/deploy.md lists (the owner URL is used only here, to insert the
 * company row). The script prints the owner's invite link ONCE: send it to the owner, who chooses their own password.
 * `--winchoice` also stores the WinChoice window catalog and roof tiers and turns the back office on (no invented jobs).
 * Running it again changes nothing; `--reissue-invite` replaces a pending invite with a new link.
 * Refuses to run with DEMO_MODE set: the demo has its own seed.
 */

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

export async function main(): Promise<number> {
  if (process.env.DEMO_MODE?.trim()) {
    console.error('Refusing to run with DEMO_MODE set: this makes a real company. The demo seeds its own.');
    return 1;
  }
  const slug = arg('slug');
  const name = arg('name');
  const ownerEmail = arg('owner-email');
  if (!slug || !name || !ownerEmail) {
    console.error('Usage: seed-company.ts --slug <slug> --name <name> --owner-email <email> [--winchoice] [--reissue-invite]');
    return 1;
  }
  const owner = process.env.DATABASE_URL_OWNER?.trim();
  const tenant = process.env.DATABASE_URL_TENANT?.trim();
  const system = process.env.DATABASE_URL_SYSTEM?.trim();
  const appOrigin = process.env.APP_ORIGIN?.trim();
  if (!owner || !tenant || !system || !appOrigin) {
    console.error('Set DATABASE_URL_OWNER, DATABASE_URL_TENANT, DATABASE_URL_SYSTEM and APP_ORIGIN.');
    return 1;
  }
  const pools = createPools({ tenant, system });
  try {
    const result = await seedRealCompany(pools, owner, {
      slug,
      name,
      ownerEmail,
      winchoice: process.argv.includes('--winchoice'),
      reissueInvite: process.argv.includes('--reissue-invite'),
      appOrigin,
    });
    for (const line of result.notes) console.log(line);
    if (result.inviteLink !== null) console.log(`Owner invite link (shown once): ${result.inviteLink}`);
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  } finally {
    await pools.end();
  }
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = await main();
}
