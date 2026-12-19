import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connections } from '../src/copy/connections.ts';
import { ServicesSection } from '../src/features/settings/ServicesSection.tsx';
import { ACCOUNT, renderAt, type Routes, stubApi } from './helpers.tsx';
import { connectionsRoute, service } from './connections-fixtures.ts';

/*
 * Settings, Connections, Services: one card per outside service, from GET /api/connections. The server is answered here
 * by a small stub; the shapes are the ones Wave 0 sends (packages/shared/src/connections.ts).
 */

let api: ReturnType<typeof stubApi>;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  expect(api?.unexpected ?? []).toEqual([]);
});

function renderServices(routes: Routes, role: 'owner' | 'office' | 'rep' = 'owner') {
  api = stubApi({ 'GET /api/auth/me': () => ({ body: { ...ACCOUNT, role } }), ...routes });
  return renderAt(<ServicesSection />, '/settings/connections');
}

const card = (name: string) => screen.findByRole('region', { name });

describe('Connections: the service cards', () => {
  it('a connected service starts collapsed with a compact summary and expands on click', async () => {
    const { user } = renderServices(
      connectionsRoute([service('anthropic', { label: 'Anthropic', state: 'connected', mode: 'real', powers: ['Agents write real messages'], settings: [{ name: 'ANTHROPIC_API_KEY', present: true, required: true }] })]),
    );
    const anthropic = within(await card('Anthropic'));
    expect(anthropic.getByText(connections.serviceStates.connected)).toBeInTheDocument();
    expect(anthropic.getByText('Agents write real messages')).toBeInTheDocument();
    expect(anthropic.queryByText(connections.poweredLabel)).not.toBeInTheDocument();
    const toggle = anthropic.getByRole('button', { name: connections.showDetails });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    await user.click(toggle);
    expect(anthropic.getByRole('button', { name: connections.hideDetails })).toHaveAttribute('aria-expanded', 'true');
    expect(anthropic.getByText(connections.poweredLabel)).toBeInTheDocument();
    expect(anthropic.queryByText(connections.pasteLabel)).not.toBeInTheDocument();
    expect(anthropic.queryByText(connections.demoNote)).not.toBeInTheDocument();
  });

  it('a service that is not set up names every setting to paste and both places to paste it', async () => {
    renderServices(
      connectionsRoute([
        service('twilio', {
          label: 'Twilio',
          state: 'not_set',
          mode: 'off',
          missing: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN'],
        }),
      ]),
    );
    const twilio = within(await card('Twilio'));
    expect(twilio.getByText(connections.serviceStates.not_set)).toBeInTheDocument();
    expect(twilio.getByText('TWILIO_ACCOUNT_SID')).toBeInTheDocument();
    expect(twilio.getByText('TWILIO_AUTH_TOKEN')).toBeInTheDocument();
    expect(twilio.getByText(connections.pasteHere('.env.keys'))).toBeInTheDocument();
    expect(twilio.getByText(connections.pasteWebsite)).toBeInTheDocument();
    // A key is never typed on this screen
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('a half-filled service lists only what is missing', async () => {
    renderServices(
      connectionsRoute([
        service('postmark', {
          label: 'Postmark',
          state: 'incomplete',
          settings: [
            { name: 'POSTMARK_TOKEN', present: true, required: true },
            { name: 'MAIL_FROM', present: false, required: true },
          ],
          missing: ['MAIL_FROM'],
        }),
      ]),
    );
    const postmark = within(await card('Postmark'));
    expect(postmark.getByText(connections.serviceStates.incomplete)).toBeInTheDocument();
    expect(postmark.getByText('MAIL_FROM')).toBeInTheDocument();
    expect(postmark.queryByText('POSTMARK_TOKEN')).not.toBeInTheDocument();
  });

  it('a refused key shows the reason and the time of the last problem', async () => {
    renderServices(
      connectionsRoute([
        service('stripe', { label: 'Stripe', state: 'refused', mode: 'real', lastError: { at: '2026-11-28T15:15:00.000Z', message: 'Invalid API key provided' } }),
      ]),
    );
    const stripe = within(await card('Stripe'));
    expect(stripe.getByText(connections.serviceStates.refused)).toBeInTheDocument();
    expect(stripe.getByText(connections.lastErrorLabel)).toBeInTheDocument();
    expect(stripe.getByText(/Invalid API key provided/)).toBeInTheDocument();
  });

  it('in demo mode a service without a key carries a Demo note', async () => {
    renderServices(connectionsRoute([service('eagleview', { label: 'EagleView', state: 'not_set', mode: 'demo' })], { demoMode: true }));
    const eagleview = within(await card('EagleView'));
    expect(eagleview.getByText(connections.demoNote)).toBeInTheDocument();
    expect(eagleview.getByText(connections.demoNoteLong)).toBeInTheDocument();
  });

  it('owner steps show done, not done, and check yourself', async () => {
    const { user } = renderServices(
      connectionsRoute([
        service('stripe', {
          label: 'Stripe',
          state: 'connected',
          mode: 'real',
          ownerSteps: [
            { id: 'a', text: 'Run the plan sync once', done: true },
            { id: 'b', text: 'Register the webhook', done: false },
            { id: 'c', text: 'Save a customer portal', done: null },
          ],
        }),
      ]),
    );
    const stripe = within(await card('Stripe'));
    await user.click(stripe.getByRole('button', { name: connections.showDetails }));
    const item = (text: string) => stripe.getByText(text).closest('li') as HTMLElement;
    expect(within(item('Run the plan sync once')).getByText(connections.stepDone)).toBeInTheDocument();
    expect(within(item('Register the webhook')).getByText(connections.stepNotDone)).toBeInTheDocument();
    expect(within(item('Save a customer portal')).getByText(connections.stepCheck)).toBeInTheDocument();
  });

  it('puts the ones that need the owner first and counts the connected ones', async () => {
    renderServices(
      connectionsRoute([
        service('r2', { label: 'Files', state: 'connected', mode: 'real' }),
        service('twilio', { label: 'Texts', state: 'not_set' }),
        service('stripe', { label: 'Billing', state: 'refused', mode: 'real' }),
        service('postmark', { label: 'Email', state: 'incomplete' }),
      ]),
    );
    expect(await screen.findByText(connections.servicesSummary(1, 4))).toBeInTheDocument();
    const titles = screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);
    expect(titles).toEqual(['Billing', 'Email', 'Texts', 'Files']);
  });
});

describe('Connections: the Test button', () => {
  const testable = service('anthropic', { label: 'Anthropic', state: 'connected', mode: 'real', testable: true });

  it('is only on a service that can be tested', async () => {
    const { user } = renderServices(connectionsRoute([testable, service('turnstile', { label: 'Bot check', testable: false })]));
    const withTest = within(await card('Anthropic'));
    await user.click(withTest.getByRole('button', { name: connections.showDetails }));
    expect(withTest.getByRole('button', { name: connections.test })).toBeInTheDocument();
    expect(within(await card('Bot check')).queryByRole('button', { name: connections.test })).not.toBeInTheDocument();
  });

  it('disables Test when required credentials are missing instead of firing a 409', async () => {
    const missing = service('twilio', { label: 'Twilio', state: 'not_set', mode: 'off', missing: ['TWILIO_ACCOUNT_SID'], testable: true });
    const incomplete = service('postmark', { label: 'Postmark', state: 'incomplete', mode: 'off', missing: ['POSTMARK_TOKEN'], testable: true });
    const refused = service('stripe', { label: 'Stripe', state: 'refused', mode: 'real', missing: [], testable: true });
    renderServices(connectionsRoute([missing, incomplete, refused]));

    const twilio = within(await card('Twilio'));
    expect(twilio.getByRole('button', { name: connections.test })).toBeDisabled();
    expect(twilio.getByText(connections.testDisabledMissing)).toBeInTheDocument();

    const postmark = within(await card('Postmark'));
    expect(postmark.getByRole('button', { name: connections.test })).toBeDisabled();

    const stripe = within(await card('Stripe'));
    expect(stripe.getByRole('button', { name: connections.test })).toBeEnabled();
    expect(api.count('POST /api/connections/twilio/test')).toBe(0);
  });

  it('shows what the test found when it worked', async () => {
    const { user } = renderServices({
      ...connectionsRoute([testable]),
      'POST /api/connections/anthropic/test': () => ({
        body: { ...testable, lastTest: { at: '2026-11-28T15:15:00.000Z', ok: true, message: 'All four models answered' } },
      }),
    });
    const anthropic = within(await card('Anthropic'));
    await user.click(anthropic.getByRole('button', { name: connections.showDetails }));
    await user.click(anthropic.getByRole('button', { name: connections.test }));
    expect(await screen.findByText(/All four models answered/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`${connections.testOk}\\.`))).toBeInTheDocument();
    expect(api.count('POST /api/connections/anthropic/test')).toBe(1);
  });

  it('shows the reason when the test failed', async () => {
    const { user } = renderServices({
      ...connectionsRoute([testable]),
      'POST /api/connections/anthropic/test': () => ({
        body: { ...testable, state: 'refused', lastTest: { at: '2026-11-28T15:15:00.000Z', ok: false, message: 'The key was refused' } },
      }),
    });
    const anthropic = within(await card('Anthropic'));
    await user.click(anthropic.getByRole('button', { name: connections.showDetails }));
    await user.click(anthropic.getByRole('button', { name: connections.test }));
    expect(await screen.findByText(/The key was refused/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`${connections.testFailed}\\.`))).toBeInTheDocument();
    expect(screen.getByText(connections.serviceStates.refused)).toBeInTheDocument();
  });

  it('a second test too soon (429) is a calm sentence, not an error', async () => {
    const { user } = renderServices({
      ...connectionsRoute([testable]),
      'POST /api/connections/anthropic/test': () => ({ status: 429, body: { error: 'Too many tests.' } }),
    });
    const anthropic = within(await card('Anthropic'));
    await user.click(anthropic.getByRole('button', { name: connections.showDetails }));
    await user.click(anthropic.getByRole('button', { name: connections.test }));
    expect(await screen.findByText(connections.testBusy)).toBeInTheDocument();
    expect(screen.queryByText(connections.testError)).not.toBeInTheDocument();
  });
});

describe('Connections: who sees the services', () => {
  it('a crew member sees no Services section and the server is never asked', async () => {
    renderServices(connectionsRoute([service('anthropic', { label: 'Anthropic' })]), 'rep');
    await waitFor(() => expect(api.count('GET /api/auth/me')).toBeGreaterThan(0));
    expect(screen.queryByText(connections.servicesTitle)).not.toBeInTheDocument();
    expect(api.count('GET /api/connections')).toBe(0);
  });

  it('an answer of 403 shows nothing extra', async () => {
    renderServices({ 'GET /api/connections': () => ({ status: 403, body: { error: 'Not allowed.' } }) });
    await waitFor(() => expect(api.count('GET /api/connections')).toBe(1));
    expect(screen.queryByText(connections.servicesTitle)).not.toBeInTheDocument();
    expect(screen.queryByText(connections.servicesLoadFailed)).not.toBeInTheDocument();
  });
});
