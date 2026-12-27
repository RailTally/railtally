// @vitest-environment jsdom
// The service log screens (SV2/SV3): the Service page's Due and Jobs tabs, the item page's
// Service card, and the Home card. The server works out what is due; these only show it.

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ServiceCard } from '../src/components/ServiceCard.tsx';
import { ServiceDueCard } from '../src/components/ServiceDueCard.tsx';
import { ServicePage } from '../src/pages/ServicePage.tsx';
import { renderApp } from './render.tsx';

const reply = (data: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

const JOB = {
  id: 'j1',
  version: 1,
  name: 'Clean wheels',
  intervalMonths: 6,
  category: 'locomotive',
  tagId: null,
  excludeTagId: null,
  startsOn: '2026-06-01',
  notes: null,
  itemCount: 2,
  overdue: 1,
  soon: 1,
};
const ROW = (itemId: string, name: string, timing: string, daysUntil: number, dueOn: string) => ({
  itemId,
  jobId: 'j1',
  jobName: 'Clean wheels',
  intervalMonths: 6,
  lastDoneOn: null,
  dueOn,
  timing,
  daysUntil,
  displayName: name,
  roadName: null,
  roadNumber: null,
});
const OVERVIEW = {
  today: '2026-12-21',
  jobs: [JOB],
  due: [ROW('i1', 'GP38-2 2301', 'overdue', -20, '2026-12-01'), ROW('i2', 'SD40-2 6900', 'soon', 10, '2027-01-01')],
};

function serve(extra: (url: string, init?: RequestInit) => Promise<Response> | null = () => null) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method !== 'GET') calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
      const mine = extra(url, init);
      if (mine) return mine;
      if (url === '/api/collections') return reply({ collections: [{ id: 'c1', name: 'Trains', role: 'owner' }] });
      if (url.endsWith('/service')) return reply(OVERVIEW);
      if (url.endsWith('/settings')) return reply({ collection: { baseCurrency: 'USD' }, settings: {} });
      if (url.includes('/reference/tag')) return reply({ items: [] });
      if (method === 'POST' && url.endsWith('/service/records')) return reply({ records: [{}] }, 201);
      return new Promise(() => undefined);
    }),
  );
  return calls;
}

// jsdom has no scrollIntoView, which an opened dropdown calls.
Element.prototype.scrollIntoView = () => {};

describe('Service page', () => {
  const open = () =>
    renderApp(
      <Routes>
        <Route path="/c/:collectionId/service" element={<ServicePage />} />
      </Routes>,
      '/c/c1/service',
    );

  it('lists what is overdue and due soon, and marks one done today', async () => {
    const calls = serve();
    open();
    expect(await screen.findByText('GP38-2 2301')).toBeTruthy();
    expect(screen.getByText('SD40-2 6900')).toBeTruthy();
    expect(screen.getByText('20 days overdue')).toBeTruthy();
    expect(screen.getByText('In 10 days')).toBeTruthy();
    await screen.findAllByRole('button', { name: 'Done today' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Done today' })[0] as HTMLElement);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'POST', body: { itemIds: ['i1'], jobId: 'j1' } });
  });

  it('marks the picked ones done on one day, one call', async () => {
    const calls = serve();
    open();
    fireEvent.click(await screen.findByLabelText('Select GP38-2 2301'));
    fireEvent.click(screen.getByLabelText('Select SD40-2 6900'));
    fireEvent.click(screen.getByRole('button', { name: 'Mark 2 done…' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark 2 done…' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toMatchObject({ jobs: [{ jobId: 'j1', itemIds: ['i1', 'i2'] }], doneOn: '2026-12-21' });
  });

  it('sends what a shop charged once for all the picked rows', async () => {
    const calls = serve();
    open();
    fireEvent.click(await screen.findByLabelText('Select GP38-2 2301'));
    fireEvent.click(screen.getByLabelText('Select SD40-2 6900'));
    fireEvent.click(screen.getByRole('button', { name: 'Mark 2 done…' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByLabelText('Done by', { selector: 'input' }));
    fireEvent.click(await screen.findByText('Someone else'));
    fireEvent.change(within(dialog).getByLabelText('Their name or shop'), { target: { value: 'Depot Hobbies' } });
    fireEvent.change(within(dialog).getByLabelText(/What they charged/), { target: { value: '35.01' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark 2 done…' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toMatchObject({
      performedBy: 'third_party',
      performedByName: 'Depot Hobbies',
      cost: { amountMinor: 3501, currency: 'USD' },
    });
  });

  it('shows the jobs and adds the starter set', async () => {
    const calls = serve((url, init) =>
      init?.method === 'POST' && url.endsWith('/service/jobs/starter') ? reply({ jobs: [JOB] }, 201) : null,
    );
    open();
    fireEvent.click(await screen.findByText('Jobs'));
    expect(await screen.findByText('Clean wheels')).toBeTruthy();
    expect(screen.getByText(/Every 6 months/)).toBeTruthy();
    expect(screen.getByText('2 models')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add the starter set' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.url).toContain('/service/jobs/starter');
  });

  it('adds a job that leaves out a tag', async () => {
    const calls = serve((url, init) => {
      if (url.includes('/reference/tag')) return reply({ items: [{ id: 't1', name: 'Display only' }] });
      if (init?.method === 'POST' && url.endsWith('/service/jobs')) return reply(JOB, 201);
      return null;
    });
    open();
    fireEvent.click(await screen.findByText('Jobs'));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a job' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Oil' } });
    fireEvent.click(within(dialog).getByLabelText(/Leave out models with this tag/, { selector: 'input' }));
    // Both tag boxes list the tag; the second box is the one that leaves out.
    const choices = await screen.findAllByText('Display only');
    fireEvent.click(choices.at(-1) as HTMLElement);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toMatchObject({ name: 'Oil', tagId: null, excludeTagId: 't1' });
  });

  it('says so when there are no jobs', async () => {
    serve((url) => (url.endsWith('/service') ? reply({ today: '2026-12-21', jobs: [], due: [] }) : null));
    open();
    expect(await screen.findByText(/You have no jobs yet/)).toBeTruthy();
  });
});

describe('Service card on an item page', () => {
  const CARD = {
    today: '2026-12-21',
    jobs: [
      {
        jobId: 'j1',
        jobName: 'Clean wheels',
        intervalMonths: 6,
        skipped: false,
        lastDoneOn: '2026-06-01',
        dueOn: '2026-12-01',
        timing: 'overdue',
        daysUntil: -20,
      },
    ],
    records: [
      {
        id: 'r1',
        version: 1,
        itemId: 'i1',
        jobId: 'j1',
        label: 'Clean wheels',
        doneOn: '2026-06-01',
        performedBy: 'self',
        performedByName: null,
        note: 'Brush clean',
      },
    ],
  };
  const open = (owned = true) =>
    renderApp(<ServiceCard collectionId="c1" itemId="i1" canEdit serviceable owned={owned} currency="USD" />);

  it('shows when the job is due and records it done today', async () => {
    const calls = serve((url) => (url.endsWith('/items/i1/service') ? reply(CARD) : null));
    open();
    expect(await screen.findByText('Due Dec 1, 2026')).toBeTruthy();
    expect(screen.getByText('20 days overdue')).toBeTruthy();
    expect(screen.getByText(/Brush clean/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Done today' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'POST', body: { itemIds: ['i1'], jobId: 'j1' } });
  });

  it('keeps who did it when a record done by a member is edited', async () => {
    const card = { ...CARD, records: [{ ...CARD.records[0], performedBy: 'member' }] };
    const calls = serve((url) => (url.endsWith('/items/i1/service') ? reply(card) : null));
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    const patch = calls.find((c) => c.method === 'PATCH');
    expect(patch?.body).not.toHaveProperty('performedBy');
    expect(patch?.body).not.toHaveProperty('performedByName');
  });

  it('offers a cost only for work someone else did, and sends it', async () => {
    const calls = serve((url) =>
      url.endsWith('/items/i1/service') ? reply({ today: '2026-12-21', jobs: [], records: [] }) : null,
    );
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Record a service' }));
    fireEvent.change(await screen.findByLabelText('What was done'), { target: { value: 'New motor' } });
    expect(screen.queryByLabelText(/What they charged/)).toBeNull();
    fireEvent.click(screen.getByLabelText('Done by', { selector: 'input' }));
    fireEvent.click(await screen.findByText('Someone else'));
    fireEvent.change(screen.getByLabelText('Their name or shop'), { target: { value: 'Depot Hobbies' } });
    fireEvent.change(screen.getByLabelText(/What they charged/), { target: { value: '24.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toMatchObject({ performedBy: 'third_party', cost: { amountMinor: 2450, currency: 'USD' } });
  });

  it('records something else with its own words', async () => {
    const calls = serve((url) =>
      url.endsWith('/items/i1/service') ? reply({ today: '2026-12-21', jobs: [], records: [] }) : null,
    );
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Record a service' }));
    fireEvent.change(await screen.findByLabelText('What was done'), { target: { value: 'Replaced a pickup' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toMatchObject({ itemIds: ['i1'], label: 'Replaced a pickup', doneOn: '2026-12-21' });
  });

  it('stays out of the way on a model nothing covers', async () => {
    serve((url) => (url.endsWith('/items/i1/service') ? reply({ today: '2026-12-21', jobs: [], records: [] }) : null));
    open(false);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('Service')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Record a service' })).toBeNull();
  });
});

describe('Home card', () => {
  it('lists what needs service and says nothing when nothing does', async () => {
    serve();
    const view = renderApp(<ServiceDueCard collectionId="c1" />);
    expect(await screen.findByText('Service due')).toBeTruthy();
    expect(screen.getByText('1 overdue')).toBeTruthy();
    expect(screen.getByText('1 due soon')).toBeTruthy();
    view.unmount();
    serve((url) => (url.endsWith('/service') ? reply({ today: '2026-12-21', jobs: [], due: [] }) : null));
    renderApp(<ServiceDueCard collectionId="c1" />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('Service due')).toBeNull();
  });
});
