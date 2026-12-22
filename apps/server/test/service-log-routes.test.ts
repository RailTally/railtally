import { afterEach, describe, expect, it } from 'vitest';
import { body, json, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

describe('service log routes', () => {
  it('makes a job, records a service, and shows what is due', async () => {
    const { send } = await ownerApp();
    const loco = await body(send('POST', '/items', { category: 'locomotive', status: 'owned' }));
    const car = await body(send('POST', '/items', { category: 'rolling_stock', status: 'owned' }));

    const made = await send('POST', '/service/jobs', {
      name: 'Clean wheels',
      intervalMonths: 6,
      category: 'locomotive',
      startsOn: '2020-01-01',
    });
    expect(made.status).toBe(201);
    const job = await body(made);
    expect(
      (await send('POST', '/service/jobs', { name: 'clean wheels', intervalMonths: 1, category: 'locomotive' })).status,
    ).toBe(409);

    let overview = await body(send('GET', '/service'));
    expect(overview.jobs[0]).toMatchObject({ name: 'Clean wheels', itemCount: 1, overdue: 1 });
    expect(overview.due).toMatchObject([{ itemId: loco.id, jobName: 'Clean wheels', timing: 'overdue' }]);

    const rec = await send('POST', '/service/records', {
      itemIds: [loco.id, car.id],
      jobId: job.id,
      doneOn: '2026-12-01',
    });
    expect(rec.status).toBe(201);
    // A list with something other than ids is refused, not trimmed.
    expect((await send('POST', '/service/records', { itemIds: [loco.id, 123], jobId: job.id })).status).toBe(400);
    const { records } = await body(rec);
    expect(records).toHaveLength(2);

    overview = await body(send('GET', '/service'));
    expect(overview.due).toEqual([]);
    const all = await body(send('GET', `/service/due?all=1&jobId=${job.id}`));
    expect(all.due).toMatchObject([{ itemId: loco.id, lastDoneOn: '2026-12-01', dueOn: '2027-06-01' }]);

    const card = await body(send('GET', `/items/${loco.id}/service`));
    expect(card.jobs[0]).toMatchObject({ jobName: 'Clean wheels', lastDoneOn: '2026-12-01' });
    expect(card.records).toHaveLength(1);

    // A cleared label is refused on a record that has its own words, and changes nothing.
    const own = await body(
      send('POST', '/service/records', { itemIds: [loco.id], label: 'Oil axles', doneOn: '2026-12-02' }),
    );
    expect((await send('PATCH', `/service/records/${own.records[0].id}`, { version: 1, label: '  ' })).status).toBe(
      400,
    );
    const edited = await send('PATCH', `/service/records/${records[0].id}`, { version: 1, note: 'Brush' });
    expect(edited.status).toBe(200);
    expect((await send('PATCH', `/service/records/${records[0].id}`, { version: 1, note: 'x' })).status).toBe(409);
    expect((await send('DELETE', `/service/records/${records[0].id}`)).status).toBe(204);
    expect((await send('POST', '/service/records', { itemIds: [loco.id] })).status).toBe(400);
  });

  it('switches an item off for a job, adds the starter set and removes a job', async () => {
    const { send } = await ownerApp();
    const loco = await body(send('POST', '/items', { category: 'locomotive', status: 'owned' }));
    const { jobs } = await body(send('POST', '/service/jobs/starter'));
    expect(jobs).toHaveLength(3);
    expect((await body(send('POST', '/service/jobs/starter'))).jobs).toHaveLength(0);
    const job = jobs[0];
    expect((await send('PUT', `/service/jobs/${job.id}/skips/${loco.id}`, { skipped: true })).status).toBe(204);
    expect(
      (await body(send('GET', `/items/${loco.id}/service`))).jobs.find((j: { jobId: string }) => j.jobId === job.id)
        .skipped,
    ).toBe(true);
    // Anything but a real true or false is refused and changes nothing.
    expect((await send('PUT', `/service/jobs/${job.id}/skips/${loco.id}`, { skipped: 'false' })).status).toBe(400);
    expect((await send('PUT', `/service/jobs/${job.id}/skips/${loco.id}`, {})).status).toBe(400);
    expect(
      (await body(send('GET', `/items/${loco.id}/service`))).jobs.find((j: { jobId: string }) => j.jobId === job.id)
        .skipped,
    ).toBe(true);
    expect((await send('PATCH', `/service/jobs/${job.id}`, { version: job.version, intervalMonths: 3 })).status).toBe(
      200,
    );
    expect((await send('DELETE', `/service/jobs/${job.id}`)).status).toBe(204);
    expect((await body(send('GET', '/service'))).jobs).toHaveLength(2);
  });

  it('lets a read token look but keeps a draft token from recording', async () => {
    const { app, cookie, send } = await ownerApp();
    const token = async (scope: string) =>
      (await body(app.request('/api/tokens', json({ name: scope, scope }, { cookie })))).token as string;
    const readToken = { authorization: `Bearer ${await token('read')}` };
    const draftToken = { authorization: `Bearer ${await token('write:draft')}` };
    const loco = await body(send('POST', '/items', { category: 'locomotive', status: 'owned' }));
    expect((await send('GET', '/service', undefined, readToken)).status).toBe(200);
    expect((await send('POST', '/service/records', { itemIds: [loco.id], label: 'Oil' }, draftToken)).status).toBe(403);
    expect(
      (await send('POST', '/service/jobs', { name: 'X', intervalMonths: 1, category: 'locomotive' }, draftToken))
        .status,
    ).toBe(403);
  });
});
