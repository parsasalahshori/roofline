import pg from 'pg';
import { afterEach, beforeEach, describe, expect, inject, test } from 'vitest';
import { seedRealCompany } from '../src/scripts/seed-company.ts';
import { makeTestApp, type TestApp } from './helpers.ts';

let t: TestApp;
let owner: pg.Client;
const base = { slug: 'real-co', name: 'Real Co', ownerEmail: 'Boss@Example.test', appOrigin: 'https://app.example.test/' };

beforeEach(async () => {
  t = await makeTestApp();
  owner = new pg.Client({ connectionString: inject('dbUrls').owner });
  await owner.connect();
});
afterEach(async () => {
  await owner.end();
});

describe('seedRealCompany', () => {
  test('makes a trial company with an owner invite and no users, texting registration or demo data; a second run changes nothing', async () => {
    const url = inject('dbUrls').owner;
    const first = await seedRealCompany(t.deps.pools, url, { ...base, now: t.clock.now() });
    expect(first.created).toBe(true);
    expect(first.inviteLink).toMatch(/^https:\/\/app\.example\.test\/invite\?token=[\w-]+$/);
    const c = (await owner.query(`select id, status from companies where slug = 'real-co'`)).rows[0];
    expect(c.status).toBe('trial');
    expect((await owner.query(`select count(*)::int n from memberships where company_id = $1`, [c.id])).rows[0].n).toBe(0);
    expect((await owner.query(`select count(*)::int n from texting_registrations where company_id = $1`, [c.id])).rows[0].n).toBe(0);
    expect((await owner.query(`select count(*)::int n from jobs where company_id = $1`, [c.id])).rows[0].n).toBe(0);
    const invites = (await owner.query(`select email, role from invites where company_id = $1`, [c.id])).rows;
    expect(invites).toEqual([{ email: 'boss@example.test', role: 'owner' }]);

    const second = await seedRealCompany(t.deps.pools, url, { ...base, now: t.clock.now() });
    expect(second.created).toBe(false);
    expect(second.inviteLink).toBeNull();
    expect((await owner.query(`select count(*)::int n from companies where slug = 'real-co'`)).rows[0].n).toBe(1);
    expect((await owner.query(`select count(*)::int n from invites where company_id = $1`, [c.id])).rows[0].n).toBe(1);

    const third = await seedRealCompany(t.deps.pools, url, { ...base, reissueInvite: true, now: t.clock.now() });
    expect(third.inviteLink).not.toBeNull();
    expect((await owner.query(`select count(*)::int n from invites where company_id = $1`, [c.id])).rows[0].n).toBe(1);
  });

  test('--winchoice stores the catalog and turns the back office on, still with no jobs', async () => {
    const url = inject('dbUrls').owner;
    await seedRealCompany(t.deps.pools, url, { ...base, winchoice: true, now: t.clock.now() });
    await seedRealCompany(t.deps.pools, url, { ...base, winchoice: true, now: t.clock.now() });
    const s = (
      await owner.query(
        `select s.window_catalog is not null has_catalog, s.backoffice_enabled from company_settings s join companies c on c.id = s.company_id where c.slug = 'real-co'`,
      )
    ).rows;
    expect(s).toEqual([{ has_catalog: true, backoffice_enabled: true }]);
    expect((await owner.query(`select count(*)::int n from backoffice_orders`)).rows[0].n).toBe(0);
  });

  test('rejects a bad slug or email', async () => {
    const url = inject('dbUrls').owner;
    await expect(seedRealCompany(t.deps.pools, url, { ...base, slug: 'Bad Slug' })).rejects.toThrow('--slug');
    await expect(seedRealCompany(t.deps.pools, url, { ...base, ownerEmail: 'nope' })).rejects.toThrow('--owner-email');
  });
});
