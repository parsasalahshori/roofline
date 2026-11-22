import { test, expect } from './fixtures.ts';

/*
 * Review and correct, on the e2e stack's synthetic house (fakes/review-house.ts: a hip roof with a cross wing and a flat
 * patio cover, measured in 3D from fake Solar Data Layers): measure it, open Review, change a line's type, raise the
 * main pitch, mark the patio cover not roof; the card's totals and the Better price follow each change; Undo takes the
 * last one back; a reload keeps the corrections; the proposal is priced from the corrected numbers.
 */

const REVIEW_HOUSE_ADDRESS = '7 Review Ridge Rd, Omaha, NE 68102';
const DOLLARS = /\$[\d,]+/;
type Face = { flat: boolean; planAreaSqFt: number };
type Line = { kind: string };
type View = { roof3d: { faces: Face[]; lines: Line[] } | null; roofCorrections?: { items: unknown[] } | null };

test('review and correct: line type, pitch and not roof change the totals and the price, undo, reload, proposal', async ({ page, loginAs, markTodaySeen }) => {
  test.setTimeout(150_000);
  await loginAs(page, 'owner');
  await markTodaySeen('owner@a.test');

  // 1. Measure the house: the roof comes back in 3D, with a Review button
  await page.goto('/estimator');
  await page.getByRole('searchbox', { name: 'Search name or address' }).fill(REVIEW_HOUSE_ADDRESS);
  await page.getByRole('button', { name: 'Measure a new roof at ' + REVIEW_HOUSE_ADDRESS }).click();
  await expect(page.getByRole('button', { name: 'Adjust' })).toBeVisible({ timeout: 45_000 });
  const measurementId = page.url().split('/').pop()!;
  const read = async () => (await (await page.request.get(`/api/measurements/${measurementId}`)).json()) as View;
  const measured = await read();
  expect(measured.roof3d).not.toBeNull();
  const card = page.locator('[data-measure-card]');
  const squares = async () => (await card.innerText()).match(/([\d,.]+)\s+squares/)![1]!;
  const total = page.getByText(/^Total, Better/).locator('..');
  const price = async () => (await total.innerText()).match(DOLLARS)![0];
  const squares0 = await squares();
  const price0 = await price();

  // 2. Review: pick the first line to look at, and give it another type
  await card.getByRole('button', { name: 'Review roof' }).click();
  const spots = card.getByRole('group', { name: 'Look here first' });
  await expect(spots).toBeVisible();
  const firstLine = spots.locator('[data-spot-line]').first();
  const index = Number(await firstLine.getAttribute('data-spot-line'));
  const kind = measured.roof3d!.lines[index]!.kind;
  await firstLine.click();
  const to = kind === 'valley' ? 'Hip' : 'Valley';
  await card.getByRole('group', { name: 'This line is a' }).getByRole('button', { name: to }).click();
  await expect(card).toContainText('1 correction');
  await expect.poll(async () => (await read()).roof3d!.lines[index]!.kind).toBe(to.toLowerCase());

  // 3. The main pitch one steeper: more squares, a higher price
  await card.getByRole('group', { name: 'Main pitch' }).getByRole('button', { name: 'Steeper' }).click();
  await expect(card).toContainText('2 corrections');
  await expect.poll(squares).not.toBe(squares0);
  expect(Number((await squares()).replace(/,/g, ''))).toBeGreaterThan(Number(squares0.replace(/,/g, '')));
  await expect.poll(price).not.toBe(price0);
  const squares2 = await squares();

  // 4. The patio cover is not roof: tap its section, mark it; fewer squares
  const patio = measured.roof3d!.faces.findIndex((f) => f.flat);
  expect(patio).toBeGreaterThanOrEqual(0);
  const letter = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[patio]!;
  await page.locator(`[data-facet-label="${letter}"]`).dispatchEvent("click");
  await expect(card.locator('[data-picked="face"]')).toContainText(`Section ${letter}`);
  await card.getByRole('button', { name: 'Not roof' }).click();
  await expect(card).toContainText('3 corrections');
  await expect.poll(squares).not.toBe(squares2);
  expect(Number((await squares()).replace(/,/g, ''))).toBeLessThan(Number(squares2.replace(/,/g, '')));

  // 5. Undo takes the patio back
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(card).toContainText('2 corrections');
  await expect.poll(squares).toBe(squares2);
  const corrected = await price();

  // 6. A reload keeps the corrections and the numbers
  await page.reload();
  await expect(page.getByRole('button', { name: 'Adjust' })).toBeVisible({ timeout: 45_000 });
  await expect(page.locator('[data-measure-card]')).toContainText('2 corrections');
  expect((await read()).roofCorrections!.items).toHaveLength(2);
  await expect(page.getByText(/^Total, Better/).locator('..')).toContainText(corrected);

  // 7. The proposal is priced from the corrected numbers
  await page.getByLabel('Name', { exact: true }).fill('Dana Homeowner');
  await page.getByLabel('Phone', { exact: true }).fill('4025550199');
  await page.getByLabel('They asked for this proposal by text').check();
  const sent = page.waitForResponse((r) => /\/api\/proposals\/[^/]+\/send$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST', { timeout: 45_000 });
  await page.getByRole('button', { name: 'Send proposal' }).click();
  const proposalId = /\/api\/proposals\/([^/]+)\/send$/.exec(new URL((await sent).url()).pathname)![1]!;
  await page.goto('/estimator/proposals/' + proposalId);
  await expect(page.getByRole('main')).toContainText(corrected, { timeout: 15_000 });
});
