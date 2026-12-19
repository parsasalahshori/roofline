import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
// RouterProvider from 'react-router', not 'react-router/dom': under Vitest the two load as separate copies of the router
import { RouterProvider } from 'react-router';
import type { AgentCard, AgentsOverview, BillingView, PlanSummary } from '@roofline/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient, Providers } from '../src/app/providers.tsx';
import { createAppRouter } from '../src/app/router.tsx';
import { billing } from '../src/copy/billing.ts';
import { connections } from '../src/copy/connections.ts';
import { forwarding } from '../src/copy/forwarding.ts';
import { measure } from '../src/copy/measure.ts';
import { paidReports } from '../src/copy/billing.ts';
import { ServiceBanner } from '../src/features/connections/ServiceBanner.tsx';
import { ForwardingTest } from '../src/features/front-desk/settings/ForwardingTest.tsx';
import { EstimateChoice } from '../src/features/measure/EstimateChoice.tsx';
import { ConnectionsTab } from '../src/features/settings/ConnectionsTab.tsx';
import { ACCOUNT, AGENTS_DASH_ROUTES, renderAt, type Routes, SHELL_ROUTES, stubApi } from './helpers.tsx';
import { connectionsRoute, service } from './connections-fixtures.ts';
import { noMaptilerKey, noRoofPhotoKey } from '../src/features/connections/mapKey.ts';

vi.mock('../src/shell/map/MapView.tsx', async () => {
  const { createElement } = await import('react');
  return { MapView: () => createElement('div', { 'data-map-mock': true }) };
});

/*
 * The banners that say a missing outside service is why a feature is off, in the places where it broke before: the
 * Agents page, Front Desk settings, plans, the ad accounts, the exact report choice and the forwarding test.
 */

let api: ReturnType<typeof stubApi>;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(api?.unexpected ?? []).toEqual([]);
});

const ME = (role: 'owner' | 'office' | 'rep' = 'owner') => ({ 'GET /api/auth/me': () => ({ body: { ...ACCOUNT, role } }) });

const NOT_SET_MODEL = service('anthropic', { label: 'Anthropic', state: 'not_set', mode: 'off' });
const NOT_SET_TEXT = service('twilio', { label: 'Twilio', state: 'not_set', mode: 'off' });
const CONNECTED_MODEL = service('anthropic', { label: 'Anthropic', state: 'connected', mode: 'real' });
const CONNECTED_TEXT = service('twilio', { label: 'Twilio', state: 'connected', mode: 'real' });

function renderApp(path: string, routes: Routes) {
  api = stubApi({ ...SHELL_ROUTES, ...ME(), ...routes });
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  const router = createAppRouter({ initialEntries: [path] });
  render(
    <Providers client={queryClient}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return { router, user: userEvent.setup() };
}

describe('ServiceBanner', () => {
  const text = 'Something is off.';

  function renderBanner(services: ReturnType<typeof service>[], role: 'owner' | 'office' | 'rep' = 'owner') {
    api = stubApi({ ...ME(role), ...connectionsRoute(services) });
    return renderAt(<ServiceBanner service="anthropic" text={text} />);
  }

  it('says what is off, and links to Connections, while the service is not set up', async () => {
    renderBanner([NOT_SET_MODEL]);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: connections.bannerLink })).toHaveAttribute('href', '/settings/connections');
  });

  it('says nothing while the service is connected', async () => {
    renderBanner([CONNECTED_MODEL]);
    await waitFor(() => expect(api.count('GET /api/connections')).toBe(1));
    expect(screen.queryByText(text)).not.toBeInTheDocument();
  });

  it('gives the service the reason when its key was refused', async () => {
    renderBanner([service('anthropic', { label: 'Anthropic', state: 'refused', mode: 'real', lastError: { at: '2026-11-28T10:00:00.000Z', message: 'Invalid key.' } })]);
    expect(await screen.findByText(connections.bannerRefused('Anthropic', 'Invalid key.'))).toBeInTheDocument();
  });

  it('is silent for anyone but the owner, and asks the server nothing', async () => {
    renderBanner([NOT_SET_MODEL], 'rep');
    await waitFor(() => expect(api.count('GET /api/auth/me')).toBeGreaterThan(0));
    expect(screen.queryByText(text)).not.toBeInTheDocument();
    expect(api.count('GET /api/connections')).toBe(0);
  });
});

describe('The Agents page', () => {
  const live = (agent: AgentCard['agent']): AgentCard => ({ agent, status: 'on', finishedToday: 2, successRate: 0.9, notApproved30d: 1, minutesThisMonth: 600, last14Days: [], waitingCount: 0 });
  const OVERVIEW: AgentsOverview = {
    cards: (['storm_scout', 'estimator', 'front_desk', 'claims', 'scheduler', 'follow_up'] as const).map(live),
    minutesThisMonth: 1860,
    hourlyRateCents: 2800,
  };
  const routes = (services: ReturnType<typeof service>[]): Routes => ({ ...AGENTS_DASH_ROUTES, 'GET /api/agents': () => ({ body: OVERVIEW }), ...connectionsRoute(services) });

  it('says agents write from templates, and that texts cannot send, while those services are not set up', async () => {
    renderApp('/agents', routes([NOT_SET_MODEL, NOT_SET_TEXT]));
    expect(await screen.findByText(connections.agentsModel)).toBeInTheDocument();
    expect(screen.getByText(connections.agentsTexting)).toBeInTheDocument();
  });

  it('shows neither line once both are connected', async () => {
    renderApp('/agents', routes([CONNECTED_MODEL, CONNECTED_TEXT]));
    await screen.findByRole('heading', { level: 3, name: 'Follow-up' });
    await waitFor(() => expect(api.count('GET /api/connections')).toBe(1));
    expect(screen.queryByText(connections.agentsModel)).not.toBeInTheDocument();
    expect(screen.queryByText(connections.agentsTexting)).not.toBeInTheDocument();
  });

  it('shows only the line of the service that is missing', async () => {
    renderApp('/agents', routes([CONNECTED_MODEL, NOT_SET_TEXT]));
    expect(await screen.findByText(connections.agentsTexting)).toBeInTheDocument();
    expect(screen.queryByText(connections.agentsModel)).not.toBeInTheDocument();
  });
});

describe('Plans', () => {
  const STARTER: PlanSummary = {
    key: 'starter',
    name: 'Starter',
    monthlyPriceCents: 19900,
    included: { aiCallMinutes: 300, smsSegments: 1000 },
    overageCents: { aiCallMinute: 20, smsSegment: 2 },
  };
  const VIEW: BillingView = {
    status: 'active',
    planKey: null,
    planName: null,
    trialEndsAt: null,
    configured: true,
    hasPaymentMethod: false,
    canOpenPortal: false,
    periodStart: '2026-11-01T00:00:00.000Z',
    usage: [],
    plans: [STARTER],
  };
  const billingRoutes = (stripe: ReturnType<typeof service>): Routes => ({ 'GET /api/billing': () => ({ body: VIEW }), ...connectionsRoute([stripe]) });

  it('turns the plan buttons off, with the reason, when Stripe is not set up', async () => {
    renderApp('/settings/billing', billingRoutes(service('stripe', { label: 'Stripe', state: 'not_set', mode: 'off' })));
    const pick = await screen.findByRole('button', { name: billing.pickPlan });
    await waitFor(() => expect(pick).toBeDisabled());
    expect(screen.getByText(connections.billingStripe)).toBeInTheDocument();
    expect(pick).toHaveAccessibleDescription(connections.planDisabledWhy);
  });

  it('leaves the plan buttons on while Stripe runs on demo data', async () => {
    renderApp('/settings/billing', billingRoutes(service('stripe', { label: 'Stripe', state: 'not_set', mode: 'demo' })));
    const pick = await screen.findByRole('button', { name: billing.pickPlan });
    await waitFor(() => expect(api.count('GET /api/connections')).toBe(1));
    expect(pick).toBeEnabled();
  });

  it('shows no line and an enabled button when Stripe is connected', async () => {
    renderApp('/settings/billing', billingRoutes(service('stripe', { label: 'Stripe', state: 'connected', mode: 'real' })));
    const pick = await screen.findByRole('button', { name: billing.pickPlan });
    await waitFor(() => expect(api.count('GET /api/connections')).toBe(1));
    expect(pick).toBeEnabled();
    expect(screen.queryByText(connections.billingStripe)).not.toBeInTheDocument();
  });
});

describe('Ad accounts', () => {
  const adRoutes = (services: ReturnType<typeof service>[]): Routes => ({
    ...connectionsRoute(services),
    'GET /api/ads/accounts': () => ({ body: { accounts: [], managerId: '123-456-7890', businessId: '984512300012345' } }),
    'GET /api/calendar/connection': () => ({ body: { provider: null, status: null, accountEmail: null, calendarId: null, calendarName: null, lastSyncedAt: null, configured: { google: false, microsoft: false } } }),
    'GET /api/company': () => ({ body: { id: 'c1', name: 'Summit Roofing', timezone: 'America/Chicago' } }),
  });

  it('says Google Ads and Meta are not connected on our side while they are not', async () => {
    api = stubApi({ ...ME(), ...adRoutes([service('google_ads', { label: 'Google Ads' }), service('meta_ads', { label: 'Meta' })]) });
    renderAt(<ConnectionsTab />, '/settings/connections');
    expect(await screen.findByText(connections.adsGoogle)).toBeInTheDocument();
    expect(screen.getByText(connections.adsMeta)).toBeInTheDocument();
  });

  it('says nothing about the one that is connected', async () => {
    api = stubApi({ ...ME(), ...adRoutes([service('google_ads', { label: 'Google Ads', state: 'connected', mode: 'real' }), service('meta_ads', { label: 'Meta' })]) });
    renderAt(<ConnectionsTab />, '/settings/connections');
    expect(await screen.findByText(connections.adsMeta)).toBeInTheDocument();
    expect(screen.queryByText(connections.adsGoogle)).not.toBeInTheDocument();
  });
});

describe('The exact report choice', () => {
  function renderChoice(eagleview: ReturnType<typeof service>) {
    api = stubApi({ ...ME(), ...connectionsRoute([eagleview]) });
    return renderAt(<EstimateChoice choice="free" onChoose={() => {}} />);
  }

  it('says on the option, before the click, that EagleView is not connected', async () => {
    renderChoice(service('eagleview', { label: 'EagleView', state: 'not_set', mode: 'off' }));
    expect(await screen.findByText(connections.exactNotSet)).toBeInTheDocument();
    expect(screen.queryByText(measure.choiceExactNote)).not.toBeInTheDocument();
    expect(screen.getByText(measure.choiceFreeNote)).toBeInTheDocument();
  });

  it('keeps its own note when EagleView is connected', async () => {
    renderChoice(service('eagleview', { label: 'EagleView', state: 'connected', mode: 'real' }));
    expect(await screen.findByRole('button', { name: new RegExp(paidReports.exactChoice) })).toBeInTheDocument();
    await waitFor(() => expect(api.count('GET /api/connections')).toBe(1));
    expect(screen.getByText(measure.choiceExactNote)).toBeInTheDocument();
    expect(screen.queryByText(connections.exactNotSet)).not.toBeInTheDocument();
  });

  it('keeps its own note when EagleView is running in fake or demo mode', async () => {
    renderChoice(service('eagleview', { label: 'EagleView', state: 'not_set', mode: 'fake' }));
    expect(await screen.findByRole('button', { name: new RegExp(paidReports.exactChoice) })).toBeInTheDocument();
    await waitFor(() => expect(api.count('GET /api/connections')).toBe(1));
    expect(screen.getByText(measure.choiceExactNote)).toBeInTheDocument();
    expect(screen.queryByText(connections.exactNotSet)).not.toBeInTheDocument();
  });
});

describe('The forwarding test', () => {
  const START = 'POST /api/front-desk/forwarding-test';

  async function pressStart(reply: { status: number; body: unknown }) {
    api = stubApi({ [START]: () => reply });
    const queryClient = createQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });
    render(
      <Providers client={queryClient}>
        <ForwardingTest />
      </Providers>,
    );
    await userEvent.setup().click(await screen.findByRole('button', { name: forwarding.test.start }));
  }

  it('shows the server sentence when calling is not set up (503)', async () => {
    await pressStart({ status: 503, body: { error: 'Calling is not set up yet. Add the Twilio settings first.' } });
    expect(await screen.findByText('Calling is not set up yet. Add the Twilio settings first.')).toBeInTheDocument();
    expect(screen.queryByText(forwarding.test.failed)).not.toBeInTheDocument();
  });

  it('still says the plain line for any other server failure', async () => {
    await pressStart({ status: 500, body: { error: 'select * from nowhere' } });
    expect(await screen.findByText(forwarding.test.failed)).toBeInTheDocument();
  });
});

describe('The map key note', () => {
  it('knows when the build has no map key, and when it has one', () => {
    vi.stubEnv('VITE_MAPTILER_KEY', '');
    vi.stubEnv('VITE_GOOGLE_MAPS_KEY', '');
    expect(noMaptilerKey()).toBe(true);
    expect(noRoofPhotoKey()).toBe(true);
    vi.stubEnv('VITE_GOOGLE_MAPS_KEY', 'test-google-key');
    expect(noRoofPhotoKey()).toBe(false);
    vi.stubEnv('VITE_GOOGLE_MAPS_KEY', '');
    vi.stubEnv('VITE_MAPTILER_KEY', 'test-map-key');
    expect(noMaptilerKey()).toBe(false);
    expect(noRoofPhotoKey()).toBe(false);
  });
});
