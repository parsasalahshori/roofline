import type { ProposalStatus } from '@roofline/shared';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient, Providers } from '../src/app/providers.tsx';
import { measure } from '../src/copy/measure.ts';
import { RequestsList } from '../src/features/measure/lift/RequestsList.tsx';
import { requestStatus } from '../src/features/measure/lift/requests.ts';

function proposal(id: string, status: ProposalStatus, name: string, address: string, measurementId: string, squares?: number) {
  return {
    id,
    number: `P-${id}`,
    status,
    jobId: 'j1',
    customer: { id: 'c1', name, phone: null },
    address,
    measurementId,
    basis: 'estimate',
    options:
      squares === undefined
        ? []
        : [{ id: `o-${id}`, tier: 'good', name: 'Good', scope: { material: 'architectural' }, calculation: { roofSquares: squares } }],
    messageBody: '',
    validUntil: '2026-11-12',
    sentAt: null,
    views: { count: 0, first: null, last: null },
    signed: null,
    declined: null,
    taskId: null,
    replacedById: null,
    canEdit: true,
  };
}

const ROWS = {
  draft: [proposal('1', 'draft', 'Mei Abernathy', '605 Catalpa St', 'm1', 28.25)],
  sent: [proposal('2', 'sent', 'Carmen Castellano', '410 Trails Ave', 'm2', 32.3)],
  signed: [proposal('3', 'signed', 'Graham Mendel', '416 Transom Ct', 'm3')],
};

let urls: string[];
let posts: { address?: string }[];
let prefetches: { address?: string }[];
let suggestionsByQuery: Record<string, { address: string; primary: string; secondary: string }[]>;
/** When set, POST /api/measurements answers only once this resolves (a first measurement in a new area). */
let measureGate: Promise<void> | null;

function Where() {
  const location = useLocation();
  return (
    <>
      <p data-testid="where">{location.pathname + location.search}</p>
      <p data-testid="state">{JSON.stringify(location.state ?? null)}</p>
    </>
  );
}

function renderList(selectedId = 'm1', at = '/estimator/measure/m1') {
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <>
            <RequestsList selectedId={selectedId} />
            <Where />
          </>
        ),
      },
    ],
    { initialEntries: [at] },
  );
  render(
    <Providers client={queryClient}>
      <RouterProvider router={router} />
    </Providers>,
  );
}

beforeEach(() => {
  urls = [];
  posts = [];
  prefetches = [];
  measureGate = null;
  suggestionsByQuery = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/measurements/suggest?')) {
        const q = new URL(url, 'http://x').searchParams.get('q') ?? '';
        const suggestions = suggestionsByQuery[q] ?? [];
        return new Response(JSON.stringify({ suggestions }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (init?.method === 'POST' && url === '/api/measurements/prefetch') {
        prefetches.push(JSON.parse(String(init.body)) as { address?: string });
        return new Response(JSON.stringify({ found: true }), { status: 202, headers: { 'content-type': 'application/json' } });
      }
      if (init?.method === 'POST' && url === '/api/measurements') {
        posts.push(JSON.parse(String(init.body)) as { address?: string });
        if (measureGate !== null) await measureGate;
        const address = posts[posts.length - 1]?.address ?? '';
        if (address.includes('nowhere')) return new Response(JSON.stringify({ error: 'We could not find that address.' }), { status: 400, headers: { 'content-type': 'application/json' } });
        if (address.includes('nocustomer')) return new Response(JSON.stringify({ error: 'Pick the customer for this address first.', field: 'address' }), { status: 400, headers: { 'content-type': 'application/json' } });
        return new Response(JSON.stringify({ id: 'mnew' }), { status: 201, headers: { 'content-type': 'application/json' } });
      }
      urls.push(url);
      const params = new URL(url, 'http://x').searchParams;
      const status = params.get('status') as keyof typeof ROWS;
      const q = (params.get('q') ?? '').toLowerCase();
      const all = ROWS[status] ?? [];
      const proposals = all.filter((p) => q === '' || p.customer.name.toLowerCase().includes(q) || p.address.toLowerCase().includes(q));
      return new Response(JSON.stringify({ proposals, total: proposals.length }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RequestsList', () => {
  it('shows each request with its address, material, status chip and squares, and the count', async () => {
    renderList();
    const mei = (await screen.findByText('Mei Abernathy')).closest('a') as HTMLElement;
    expect(within(mei).getByText('605 Catalpa St')).toBeInTheDocument();
    expect(within(mei).getByText(measure.materials.architectural)).toBeInTheDocument();
    expect(within(mei).getByText(measure.status.new_lead)).toBeInTheDocument();
    expect(within(mei).getByText('28.3 sq')).toBeInTheDocument();
    const carmen = screen.getByText('Carmen Castellano').closest('a') as HTMLElement;
    expect(within(carmen).getByText(measure.status.estimate_sent)).toBeInTheDocument();
    // No material or squares known: neither is drawn
    const graham = screen.getByText('Graham Mendel').closest('a') as HTMLElement;
    expect(within(graham).getByText(measure.status.signed)).toBeInTheDocument();
    expect(within(graham).queryByText(/ sq$/)).toBeNull();
    expect(screen.getByLabelText(measure.requestsCount(3))).toHaveTextContent('3');
  });

  it('links a sent or signed request to its proposal page, and a draft to none', async () => {
    renderList();
    await screen.findByText('Mei Abernathy');
    expect(screen.getByRole('link', { name: measure.proposalLinkLabel('Carmen Castellano') })).toHaveAttribute('href', '/estimator/proposals/2');
    expect(screen.getByRole('link', { name: measure.proposalLinkLabel('Graham Mendel') })).toHaveAttribute('href', '/estimator/proposals/3');
    expect(screen.queryByRole('link', { name: measure.proposalLinkLabel('Mei Abernathy') })).toBeNull();
  });

  it('highlights the open request', async () => {
    renderList('m2');
    await screen.findByText('Mei Abernathy');
    expect(screen.getByText('Carmen Castellano').closest('a')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByText('Mei Abernathy').closest('a')).not.toHaveAttribute('aria-current');
  });

  it('opens a request in the measure window when clicked', async () => {
    renderList();
    fireEvent.click(await screen.findByText('Graham Mendel'));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/estimator/measure/m3'));
  });

  it('searches by name or address on the server, and says when nothing matches', async () => {
    renderList();
    await screen.findByText('Mei Abernathy');
    const box = screen.getByRole('combobox', { name: measure.requestsSearch });
    fireEvent.change(box, { target: { value: 'Catalpa' } });
    await waitFor(() => expect(urls.some((u) => u.includes('q=Catalpa'))).toBe(true));
    await waitFor(() => expect(screen.queryByText('Carmen Castellano')).toBeNull());
    expect(screen.getByText('Mei Abernathy')).toBeInTheDocument();
    fireEvent.change(box, { target: { value: 'zzzz' } });
    expect(await screen.findByText(measure.measureNewHint)).toBeInTheDocument();
    expect(screen.queryByText(measure.requestsNoMatches)).toBeNull();
  });

  it('offers to measure a typed address that matches no request, and opens the new measurement', async () => {
    renderList();
    await screen.findByText('Mei Abernathy');
    expect(screen.queryByRole('button', { name: /Measure a new roof/ })).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: measure.requestsSearch }), { target: { value: '12 Elm St' } });
    const offer = await screen.findByRole('button', { name: measure.measureNew('12 Elm St') });
    fireEvent.click(offer);
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/estimator/measure/mnew'));
    expect(posts).toEqual([{ address: '12 Elm St' }]);
  });

  it('an address that needs its customer first says so and links to adding one', async () => {
    renderList();
    await screen.findByText('Mei Abernathy');
    fireEvent.change(screen.getByRole('combobox', { name: measure.requestsSearch }), { target: { value: '5 nocustomer Rd' } });
    fireEvent.click(await screen.findByRole('button', { name: measure.measureNew('5 nocustomer Rd') }));
    expect(await screen.findByText('Pick the customer for this address first.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: measure.measureNewAddCustomer })).toHaveAttribute('href', '/customers/new');
  });

  it('opens the new measurement with the scan asked for, so it plays without a second press', async () => {
    renderList();
    await screen.findByText('Mei Abernathy');
    fireEvent.change(screen.getByRole('combobox', { name: measure.requestsSearch }), { target: { value: '12 Elm St' } });
    fireEvent.click(await screen.findByRole('button', { name: measure.measureNew('12 Elm St') }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/estimator/measure/mnew'));
    expect(JSON.parse(screen.getByTestId('state').textContent ?? 'null')).toEqual({ autoScan: true });
  });

  it('starts loading a typed address before Measure is pressed, once per address, and not for a name', async () => {
    renderList();
    await screen.findByText('Mei Abernathy');
    const box = screen.getByRole('combobox', { name: measure.requestsSearch });
    fireEvent.change(box, { target: { value: 'zzzz' } });
    await screen.findByText(measure.measureNewHint);
    expect(screen.queryByText(measure.requestsNoMatches)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(prefetches).toEqual([]);
    // A street without its town could be anywhere: not yet
    fireEvent.change(box, { target: { value: '3518 Lowell St' } });
    await screen.findByRole('button', { name: measure.measureNew('3518 Lowell St') });
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(prefetches).toEqual([]);

    fireEvent.change(box, { target: { value: '3518 Lowell St NW, Washington, DC' } });
    await screen.findByRole('button', { name: measure.measureNew('3518 Lowell St NW, Washington, DC') });
    await waitFor(() => expect(prefetches).toEqual([{ address: '3518 Lowell St NW, Washington, DC' }]));
    fireEvent.change(box, { target: { value: '3518 Lowell St NW, Washington, DC ' } });
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(prefetches).toHaveLength(1);
  });

  it('says it is finding the outline for a new area when Measure takes a while', { timeout: 15_000 }, async () => {
    let open: () => void = () => undefined;
    measureGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    renderList();
    await screen.findByText('Mei Abernathy');
    fireEvent.change(screen.getByRole('combobox', { name: measure.requestsSearch }), { target: { value: '12 Elm St' } });
    fireEvent.click(await screen.findByRole('button', { name: measure.measureNew('12 Elm St') }));
    expect(await screen.findByRole('button', { name: measure.measureNewBusy })).toBeInTheDocument();
    expect(screen.queryByText(measure.measureNewSlow)).toBeNull();
    expect(await screen.findByText(measure.measureNewSlow, {}, { timeout: 5000 })).toHaveAttribute('role', 'status');
    open();
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/estimator/measure/mnew'));
    expect(screen.queryByText(measure.measureNewSlow)).toBeNull();
  });

  it('measures the address in ?measure= straight away (the shell search\'s Measure roof)', async () => {
    renderList('', '/estimator?measure=12%20Elm%20St');
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/estimator/measure/mnew'));
    expect(posts).toEqual([{ address: '12 Elm St' }]);
    expect(JSON.parse(screen.getByTestId('state').textContent ?? 'null')).toEqual({ autoScan: true });
  });

  it('a ?measure= address that cannot be found says so and leaves the URL', async () => {
    renderList('', '/estimator?measure=1%20nowhere%20rd');
    expect(await screen.findByText('We could not find that address.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/estimator$/));
    expect(posts).toEqual([{ address: '1 nowhere rd' }]);
  });

  it('does not offer a new measurement when a request matches', async () => {
    renderList();
    await screen.findByText('Mei Abernathy');
    fireEvent.change(screen.getByRole('combobox', { name: measure.requestsSearch }), { target: { value: 'Catalpa' } });
    await waitFor(() => expect(screen.queryByText('Carmen Castellano')).toBeNull());
    expect(screen.queryByRole('button', { name: /Measure a new roof/ })).toBeNull();
  });

  it('says plainly when the address cannot be found', async () => {
    renderList();
    await screen.findByText('Mei Abernathy');
    fireEvent.change(screen.getByRole('combobox', { name: measure.requestsSearch }), { target: { value: '1 nowhere rd' } });
    fireEvent.click(await screen.findByRole('button', { name: measure.measureNew('1 nowhere rd') }));
    expect(await screen.findByText('We could not find that address.')).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent('/estimator/measure/m1');
  });

  it('says so when the list cannot load', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'boom' }), { status: 500, headers: { 'content-type': 'application/json' } })));
    renderList();
    expect(await screen.findByText(measure.requestsFailed)).toHaveAttribute('role', 'alert');
  });

  it('shows Google-Maps-style address suggestions and measures immediately when clicked', async () => {
    suggestionsByQuery = {
      '148 lov': [
        { address: '148 Lovelace, Irvine, CA', primary: '148 Lovelace', secondary: 'Irvine, CA' },
        { address: '148 Lovers Ln, Smithville, GA', primary: '148 Lovers Ln', secondary: 'Smithville, GA' },
      ],
    };
    renderList();
    await screen.findByText('Mei Abernathy');
    const box = screen.getByRole('combobox', { name: measure.requestsSearch });
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '148 lov' } });
    const listbox = await screen.findByRole('listbox', { name: measure.addressSuggestionsLabel });
    const option = within(listbox).getByRole('option', { name: /148 Lovelace/ });
    expect(option).toHaveTextContent('Irvine, CA');
    fireEvent.mouseDown(option);
    fireEvent.click(option);
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/estimator/measure/mnew'));
    expect(posts).toEqual([{ address: '148 Lovelace, Irvine, CA' }]);
    expect(JSON.parse(screen.getByTestId('state').textContent ?? 'null')).toEqual({ autoScan: true });
  });

  it('selects an address suggestion with ArrowDown and Enter and starts measuring immediately', async () => {
    suggestionsByQuery = {
      '148 lov': [
        { address: '148 Lovelace, Irvine, CA', primary: '148 Lovelace', secondary: 'Irvine, CA' },
      ],
    };
    renderList();
    await screen.findByText('Mei Abernathy');
    const box = screen.getByRole('combobox', { name: measure.requestsSearch });
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '148 lov' } });
    await screen.findByRole('listbox', { name: measure.addressSuggestionsLabel });
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/estimator/measure/mnew'));
    expect(posts).toEqual([{ address: '148 Lovelace, Irvine, CA' }]);
  });
});

describe('requestStatus', () => {
  it('maps proposal states to the four chips', () => {
    expect(requestStatus('draft', 'estimate')).toBe('new_lead');
    expect(requestStatus('ready', 'estimate')).toBe('new_lead');
    expect(requestStatus('sent', 'estimate')).toBe('estimate_sent');
    expect(requestStatus('viewed', 'exact')).toBe('estimate_sent');
    expect(requestStatus('draft', 'exact')).toBe('inspection');
    expect(requestStatus('signed', 'exact')).toBe('signed');
  });
});
