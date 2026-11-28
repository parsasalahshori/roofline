import pg from 'pg';
import { setBackofficeEnabled, withTenant, type Pools } from '@roofline/db';
import { findCompanyBySlug } from '@roofline/db/system';
import { createInvite, listInvites } from '../auth/team-store.ts';
import { systemContext } from '../permissions.ts';
import { seedWinChoiceCatalog } from './demo-winchoice-catalog.ts';

/*
 * A real company outside demo mode, made from the command line (scripts/seed-company.ts): the company row with its
 * trial, its settings row, and an owner INVITE (never a password). The owner opens the invite link and chooses their own.
 * With `winchoice` it also stores the WinChoice window catalog and roof tiers (the demo's own seed function) and turns
 * the back office on. It leaves out the demo's invented customers, quotes and orders: a real company starts empty.
 * It never creates a texting registration: carrier registration is a real owner step.
 * Idempotent: a second run changes nothing and says what is already there.
 */

export interface SeedCompanyInput {
  slug: string;
  name: string;
  ownerEmail: string;
  winchoice?: boolean;
  /** Replace a pending invite with a fresh link (the old one stops working). */
  reissueInvite?: boolean;
  /** The web app's origin, for the invite link. */
  appOrigin: string;
  now?: Date;
}

export interface SeedCompanyResult {
  companyId: string;
  created: boolean;
  /** What this run did, in plain words. */
  notes: string[];
  /** The owner's invite link, only when this run made a new invite. */
  inviteLink: string | null;
}

export const SLUG_RULE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const EMAIL_RULE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TRIAL_DAYS = 14;

export async function seedRealCompany(pools: Pools, ownerUrl: string, input: SeedCompanyInput): Promise<SeedCompanyResult> {
  const slug = input.slug.trim();
  const name = input.name.trim();
  const email = input.ownerEmail.trim().toLowerCase();
  if (!SLUG_RULE.test(slug)) throw new Error('--slug must be lowercase letters, digits and dashes (for example winchoice).');
  if (name === '') throw new Error('--name is required.');
  if (!EMAIL_RULE.test(email)) throw new Error('--owner-email must be an email address.');
  const now = input.now ?? new Date();
  const notes: string[] = [];

  let company = await findCompanyBySlug(pools.system, slug);
  const created = company === null;
  if (company === null) {
    const owner = new pg.Pool({ connectionString: ownerUrl, max: 1 });
    try {
      await owner.query(
        `insert into companies (name, slug, status, trial_ends_at) values ($1, $2, 'trial', $3) on conflict (slug) do nothing`,
        [name, slug, new Date(now.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000)],
      );
      const row = (await owner.query(`select id from companies where slug = $1`, [slug])).rows[0] as { id: string };
      await owner.query(`insert into company_settings (company_id) values ($1) on conflict (company_id) do nothing`, [row.id]);
    } finally {
      await owner.end();
    }
    company = await findCompanyBySlug(pools.system, slug);
    if (company === null) throw new Error('The company was not created.');
    notes.push(`Created company ${slug}.`);
  } else {
    notes.push(`Company ${slug} already exists: left as it is.`);
  }
  const companyId = company.id;
  const ctx = systemContext(companyId);

  if (input.winchoice === true) {
    await seedWinChoiceCatalog(pools, ctx, now);
    await withTenant(pools, ctx, (tx) => setBackofficeEnabled(tx, ctx, true, now));
    notes.push('WinChoice window catalog, roof tiers and the back office are set.');
  }

  // The owner: an active owner already means nothing more to do; a pending invite stays unless reissued.
  const owner = new pg.Pool({ connectionString: ownerUrl, max: 1 });
  let hasOwner: boolean;
  try {
    hasOwner = (await owner.query(`select 1 from memberships where company_id = $1 and role = 'owner' and status = 'active' limit 1`, [companyId])).rowCount! > 0;
  } finally {
    await owner.end();
  }
  if (hasOwner) {
    notes.push('The company already has an active owner: no invite made.');
    return { companyId, created, notes, inviteLink: null };
  }
  const pending = await listInvites(pools.system, companyId, now);
  const mine = pending.find((p) => p.email === email && p.role === 'owner');
  if (mine !== undefined && input.reissueInvite !== true) {
    notes.push(`An owner invite for ${email} is already pending (valid for 7 days). Run again with --reissue-invite for a new link.`);
    return { companyId, created, notes, inviteLink: null };
  }
  const { token } = await createInvite(pools.system, { companyId, email, role: 'owner', now });
  notes.push(`Owner invite made for ${email} (valid for 7 days).`);
  return { companyId, created, notes, inviteLink: `${input.appOrigin.replace(/\/+$/, '')}/invite?token=${token}` };
}
