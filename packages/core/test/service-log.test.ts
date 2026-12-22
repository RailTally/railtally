import { existsSync, readFileSync } from 'node:fs';
import { items, itemTags, members, serviceJobs } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addMonths,
  addServiceRecords,
  addStarterServiceJobs,
  CoreError,
  createReference,
  createServiceJob,
  daysBetween,
  deleteServiceJob,
  itemService,
  listServiceJobs,
  listServiceRecords,
  removeServiceRecord,
  serviceDue,
  serviceDueOn,
  serviceTiming,
  setServiceJobSkip,
  todayInZone,
  updateServiceJob,
  updateServiceRecord,
} from '../src/index.ts';
import { addItem, closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function errorCode(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof CoreError ? e.code : `not a CoreError: ${String(e)}`;
  }
}

describe('service dates', () => {
  it('adds months and cuts the day back to the end of a short month', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-11-15', 3)).toBe('2027-02-15');
    expect(addMonths('2026-12-31', 12)).toBe('2027-12-31');
    expect(addMonths('2026-03-31', 240)).toBe('2046-03-31');
  });

  it('counts whole days both ways', () => {
    expect(daysBetween('2026-12-21', '2026-12-31')).toBe(10);
    expect(daysBetween('2026-12-31', '2026-12-21')).toBe(-10);
  });

  it('is due one interval after the last service, else after the starting date', () => {
    const job = { intervalMonths: 6, startsOn: '2026-12-21' };
    expect(serviceDueOn(job, null)).toBe('2027-06-21');
    expect(serviceDueOn(job, '2027-01-10')).toBe('2027-07-10');
  });

  it('is overdue the day after the due date, soon within 30 days, later after that', () => {
    expect(serviceTiming('2026-12-20', '2026-12-21')).toBe('overdue');
    expect(serviceTiming('2026-12-21', '2026-12-21')).toBe('soon');
    expect(serviceTiming('2027-01-20', '2026-12-21')).toBe('soon');
    expect(serviceTiming('2027-01-21', '2026-12-21')).toBe('later');
  });

  it("reads today in the collection's time zone", () => {
    const at = Date.UTC(2026, 11, 22, 2, 30); // 02:30 UTC on the 22nd
    expect(todayInZone('UTC', at)).toBe('2026-12-22');
    expect(todayInZone('America/New_York', at)).toBe('2026-12-21');
    expect(todayInZone('Not/AZone', at)).toBe('2026-12-22');
  });
});

function world() {
  const s = setup();
  const loco = addItem(s.db, s.collectionId, { category: 'locomotive' });
  const loco2 = addItem(s.db, s.collectionId, { category: 'locomotive' });
  const car = addItem(s.db, s.collectionId, { category: 'rolling_stock' });
  const job = createServiceJob(s.db, s.ctx, {
    name: 'Clean wheels',
    intervalMonths: 6,
    category: 'locomotive',
    startsOn: '2026-06-01',
  });
  return { ...s, loco, loco2, car, job };
}

describe('service jobs', () => {
  it('covers owned items of the job category only', () => {
    const { db, collectionId, loco, loco2, car } = world();
    addItem(db, collectionId, { category: 'locomotive', status: 'wishlist' });
    addItem(db, collectionId, { category: 'locomotive', role: 'pack' });
    const trashed = addItem(db, collectionId, { category: 'locomotive' });
    db.update(items).set({ deletedAt: Date.now() }).where(eq(items.id, trashed.id)).run();
    const rows = serviceDue(db, collectionId, { today: '2026-12-21' });
    expect(rows.map((r) => r.itemId).sort()).toEqual([loco.id, loco2.id].sort());
    expect(rows.some((r) => r.itemId === car.id)).toBe(false);
  });

  it('narrows to a tag when the job has one', () => {
    const { db, ctx, loco, loco2 } = world();
    const tag = createReference(db, ctx, 'tag', { name: 'Show layout' });
    db.insert(itemTags).values({ itemId: loco.id, tagId: tag.id }).run();
    createServiceJob(db, ctx, { name: 'Show prep', intervalMonths: 3, category: 'locomotive', tagId: tag.id });
    const rows = serviceDue(db, ctx.collectionId, { today: '2026-12-21' }).filter((r) => r.jobName === 'Show prep');
    expect(rows.map((r) => r.itemId)).toEqual([loco.id]);
    expect(rows.map((r) => r.itemId)).not.toContain(loco2.id);
  });

  it('lets go of the tag when a job is removed, so the tag can still be deleted for good', () => {
    const { db, ctx } = world();
    const tag = createReference(db, ctx, 'tag', { name: 'Show layout' });
    const job = createServiceJob(db, ctx, {
      name: 'Show prep',
      intervalMonths: 3,
      category: 'locomotive',
      tagId: tag.id,
    });
    deleteServiceJob(db, ctx, job.id);
    expect(db.select().from(serviceJobs).where(eq(serviceJobs.id, job.id)).get()?.tagId).toBeNull();
  });

  it('refuses a tag that is not in this collection', () => {
    const { db, ctx } = world();
    expect(
      errorCode(() =>
        createServiceJob(db, ctx, { name: 'X', intervalMonths: 1, category: 'locomotive', tagId: 'nope' }),
      ),
    ).toBe('validation_failed');
  });

  it("doesn't flag anything on the day a job is created", () => {
    const { db, ctx } = world();
    const fresh = createServiceJob(db, ctx, { name: 'Oil gears', intervalMonths: 12, category: 'locomotive' });
    const rows = serviceDue(db, ctx.collectionId, { jobId: fresh.id });
    expect(rows.length).toBe(2);
    expect(rows.every((r) => r.timing === 'later')).toBe(true);
  });

  it('counts from the date given as last done', () => {
    const { db, ctx, job } = world();
    const rows = serviceDue(db, ctx.collectionId, { jobId: job.id, today: '2026-12-21' });
    expect(rows.map((r) => r.dueOn)).toEqual(['2026-12-01', '2026-12-01']);
    expect(rows.every((r) => r.timing === 'overdue')).toBe(true);
  });

  it('refuses a second job with the same name, ignoring case', () => {
    const { db, ctx } = world();
    expect(
      errorCode(() => createServiceJob(db, ctx, { name: 'clean WHEELS', intervalMonths: 1, category: 'locomotive' })),
    ).toBe('name_taken');
  });

  it('edits with a version check and audits the change', () => {
    const { db, ctx, job } = world();
    const updated = updateServiceJob(db, ctx, job.id, { version: job.version, intervalMonths: 3 });
    expect(updated.intervalMonths).toBe(3);
    expect(updated.version).toBe(job.version + 1);
    expect(errorCode(() => updateServiceJob(db, ctx, job.id, { version: job.version, intervalMonths: 4 }))).toBe(
      'version_conflict',
    );
    expect(errorCode(() => updateServiceJob(db, ctx, job.id, { version: updated.version, intervalMonths: 0 }))).toBe(
      'validation_failed',
    );
  });

  it('adds the starter set once', () => {
    const { db, ctx } = setup();
    expect(addStarterServiceJobs(db, ctx).length).toBe(3);
    expect(addStarterServiceJobs(db, ctx).length).toBe(0);
    expect(listServiceJobs(db, ctx.collectionId).length).toBe(3);
  });

  it('switches an item off for a job and back on', () => {
    const { db, ctx, job, loco, loco2 } = world();
    setServiceJobSkip(db, ctx, job.id, loco.id, true);
    expect(serviceDue(db, ctx.collectionId, { jobId: job.id }).map((r) => r.itemId)).toEqual([loco2.id]);
    expect(itemService(db, ctx.collectionId, loco.id).jobs[0]?.skipped).toBe(true);
    setServiceJobSkip(db, ctx, job.id, loco.id, false);
    expect(serviceDue(db, ctx.collectionId, { jobId: job.id }).length).toBe(2);
  });

  it('counts overdue and soon items per job', () => {
    const { db, ctx, job } = world();
    const [view] = listServiceJobs(db, ctx.collectionId, '2026-12-21');
    expect(view).toMatchObject({ id: job.id, itemCount: 2, overdue: 2, soon: 0 });
  });

  it('keeps its records, under the old name, when a job is removed', () => {
    const { db, ctx, job, loco } = world();
    addServiceRecords(db, ctx, [loco.id], { jobId: job.id, doneOn: '2026-12-01' });
    deleteServiceJob(db, ctx, job.id);
    expect(serviceDue(db, ctx.collectionId).length).toBe(0);
    expect(listServiceRecords(db, ctx.collectionId, loco.id).map((r) => r.label)).toEqual(['Clean wheels']);
    expect(errorCode(() => addServiceRecords(db, ctx, [loco.id], { jobId: job.id }))).toBe('not_found');
  });

  it("can't see another collection's job or item", () => {
    const a = world();
    const b = setup();
    const foreign = addItem(b.db, b.collectionId, { category: 'locomotive' });
    expect(errorCode(() => addServiceRecords(a.db, a.ctx, [foreign.id], { label: 'Oil' }))).toBe('not_found');
    expect(errorCode(() => updateServiceJob(a.db, { ...a.ctx, collectionId: 'other' }, a.job.id, { version: 1 }))).toBe(
      'not_found',
    );
  });
});

describe('service records', () => {
  it('moves the due date when a job is done', () => {
    const { db, ctx, job, loco, loco2 } = world();
    const [rec] = addServiceRecords(db, ctx, [loco.id], { jobId: job.id, doneOn: '2026-12-10', note: 'Brush clean' });
    expect(rec).toMatchObject({ label: 'Clean wheels', groupId: null, performedBy: 'self', note: 'Brush clean' });
    const rows = serviceDue(db, ctx.collectionId, { jobId: job.id, today: '2026-12-21' });
    expect(rows.find((r) => r.itemId === loco.id)).toMatchObject({
      lastDoneOn: '2026-12-10',
      dueOn: '2027-06-10',
      timing: 'later',
    });
    expect(rows.find((r) => r.itemId === loco2.id)?.timing).toBe('overdue');
  });

  it('lets go of the member when a record done by a member is changed to someone else', () => {
    const { db, ctx, job, loco } = world();
    const member = db.insert(members).values({ collectionId: ctx.collectionId, name: 'Sam' }).returning().get();
    const [rec] = addServiceRecords(db, ctx, [loco.id], {
      jobId: job.id,
      doneOn: '2026-12-10',
      performedBy: 'member',
      performedByMemberId: member.id,
    });
    if (!rec) throw new Error('no record');
    expect(rec.performedByMemberId).toBe(member.id);
    const changed = updateServiceRecord(db, ctx, rec.id, { version: rec.version, performedBy: 'self' });
    expect(changed).toMatchObject({ performedBy: 'self', performedByMemberId: null });
  });

  it('records the same job on several items with one group id', () => {
    const { db, ctx, job, loco, loco2 } = world();
    const recs = addServiceRecords(db, ctx, [loco.id, loco2.id, loco.id], { jobId: job.id, doneOn: '2026-12-10' });
    expect(recs.length).toBe(2);
    expect(new Set(recs.map((r) => r.groupId)).size).toBe(1);
    expect(recs[0]?.groupId).not.toBeNull();
  });

  it("defaults the date to today in the collection's time zone", () => {
    const { db, ctx, loco } = world();
    const [rec] = addServiceRecords(db, ctx, [loco.id], { label: 'Replaced a pickup' });
    expect(rec?.doneOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(rec?.jobId).toBeNull();
  });

  it('needs a job or a label, and no label that disagrees with the job', () => {
    const { db, ctx, job, loco } = world();
    expect(errorCode(() => addServiceRecords(db, ctx, [loco.id], {}))).toBe('validation_failed');
    expect(errorCode(() => addServiceRecords(db, ctx, [loco.id], { jobId: job.id, label: 'Something else' }))).toBe(
      'validation_failed',
    );
    expect(errorCode(() => addServiceRecords(db, ctx, [], { label: 'Oil' }))).toBe('validation_failed');
  });

  it("refuses packs and items in the trash, but allows items that aren't owned", () => {
    const { db, ctx, collectionId } = world();
    const pack = addItem(db, collectionId, { role: 'pack' });
    expect(errorCode(() => addServiceRecords(db, ctx, [pack.id], { label: 'Oil' }))).toBe('validation_failed');
    const gone = addItem(db, collectionId, { category: 'locomotive' });
    db.update(items).set({ deletedAt: Date.now() }).where(eq(items.id, gone.id)).run();
    expect(errorCode(() => addServiceRecords(db, ctx, [gone.id], { label: 'Oil' }))).toBe('not_found');
    const sold = addItem(db, collectionId, { category: 'locomotive', status: 'sold' });
    expect(addServiceRecords(db, ctx, [sold.id], { label: 'Oil' }).length).toBe(1);
  });

  it('edits a record with a version check, and removing one puts the due date back', () => {
    const { db, ctx, job, loco } = world();
    const [rec] = addServiceRecords(db, ctx, [loco.id], { jobId: job.id, doneOn: '2026-12-10' });
    if (!rec) throw new Error('no record');
    const edited = updateServiceRecord(db, ctx, rec.id, { version: rec.version, doneOn: '2026-12-15', note: null });
    expect(edited.doneOn).toBe('2026-12-15');
    expect(errorCode(() => updateServiceRecord(db, ctx, rec.id, { version: rec.version, doneOn: '2026-12-16' }))).toBe(
      'version_conflict',
    );
    expect(errorCode(() => updateServiceRecord(db, ctx, rec.id, { version: edited.version, label: 'Renamed' }))).toBe(
      'validation_failed',
    );
    removeServiceRecord(db, ctx, rec.id);
    removeServiceRecord(db, ctx, rec.id); // again: no error
    expect(listServiceRecords(db, ctx.collectionId, loco.id)).toEqual([]);
    expect(serviceDue(db, ctx.collectionId, { itemId: loco.id })[0]?.lastDoneOn).toBeNull();
  });

  it('shows an item its jobs and its records, newest first', () => {
    const { db, ctx, job, loco } = world();
    addServiceRecords(db, ctx, [loco.id], { jobId: job.id, doneOn: '2026-10-01' });
    addServiceRecords(db, ctx, [loco.id], { label: 'Oiled the gearbox', doneOn: '2026-12-01' });
    const card = itemService(db, ctx.collectionId, loco.id);
    expect(card.jobs.map((j) => [j.jobName, j.lastDoneOn, j.dueOn])).toEqual([
      ['Clean wheels', '2026-10-01', '2027-04-01'],
    ]);
    expect(card.records.map((r) => r.doneOn)).toEqual(['2026-12-01', '2026-10-01']);
  });

  it('has no jobs for an item that is not owned', () => {
    const { db, ctx, collectionId } = world();
    const wish = addItem(db, collectionId, { category: 'locomotive', status: 'wishlist' });
    expect(itemService(db, ctx.collectionId, wish.id).jobs).toEqual([]);
  });
});

describe('service log privacy', () => {
  it('is never read by anything that builds a community send', () => {
    // Service records are private like notes (data-model §10 invariant 8): the code that builds
    // what goes to the community catalog must not touch them.
    const files = [
      '../src/products/catalog-send.ts',
      '../src/products/catalog-photos.ts',
      '../src/series/catalog.ts',
      '../../../apps/server/src/routes/catalog-send.ts',
    ];
    for (const f of files) {
      const path = new URL(f, import.meta.url);
      if (!existsSync(path)) continue;
      expect(readFileSync(path, 'utf8'), f).not.toMatch(
        /service_?records|service_?jobs|serviceRecords|serviceJobs|service-log/i,
      );
    }
  });
});
