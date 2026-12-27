// Service log (decided 2026-12-21, docs/data-model.md §5): routine upkeep with due dates.
//
//  - A JOB is the person's own named task ("Clean wheels and pickups", every 6 months) that
//    covers the owned items of one category, optionally only those with one tag and without
//    another (leaving out wins). An item can be
//    switched off for a job.
//  - A RECORD says an item was serviced on a day. Records of a job set when it is next due.
//  - Nothing here touches the item's cost, value or road fields (that's `modifications`); no CVs,
//    no JMRI. What someone else charged for a service counts in Spending only (spending.ts).
//  - "Next due" is worked out from the records (due.ts), never stored.

import type { Db } from '@railtally/db';
import {
  collections,
  items,
  itemTags,
  members,
  newId,
  serviceJobSkips,
  serviceJobs,
  serviceRecords,
} from '@railtally/db/schema';
import { CATEGORIES, PERFORMERS } from '@railtally/shared';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import { type Context, checkReferenceLinks, checkVersion, id, type Money, money, splitByWeights } from '../common.ts';
import { CoreError } from '../errors.ts';
import { summarizeItems } from '../items/summaries.ts';
import { messageText, msg } from '../messages.ts';
import { normalizeName } from '../normalize.ts';
import { isoDate, parseInput, requiredText, text } from '../validation.ts';
import { daysBetween, type ServiceTiming, serviceDueOn, serviceTiming, todayInZone } from './due.ts';

export type ServiceJobRow = typeof serviceJobs.$inferSelect;
export type ServiceRecordRow = typeof serviceRecords.$inferSelect;

const MAX_ITEMS = 1000;
/** Rows in one "Mark N done" over several jobs; each job keeps the limit above. */
const MAX_BATCH_ROWS = 10_000;

const JobFields = {
  name: requiredText(120),
  intervalMonths: z.number().int().min(1).max(240),
  category: z.enum(CATEGORIES),
  tagId: id.nullable(),
  /** Leave out models with this tag, whatever else they have. */
  excludeTagId: id.nullable(),
  /** Counting starts here for items with no record yet. Default: today. */
  startsOn: isoDate,
  notes: text(2000).nullable(),
};
const CreateJob = z.strictObject(JobFields).partial().required({ name: true, intervalMonths: true, category: true });
const UpdateJob = z
  .strictObject({ version: z.number().int().positive(), ...JobFields })
  .partial()
  .required({ version: true });

const RecordFields = {
  doneOn: isoDate,
  performedBy: z.enum(PERFORMERS),
  performedByMemberId: id.nullable(),
  performedByName: text(200).nullable(),
  note: text(2000).nullable(),
  /** What someone else charged. On more than one item it is the whole bill, split evenly. */
  cost: money.nullable(),
};
const CreateRecord = z
  .strictObject({ jobId: id.nullable(), label: text(120), ...RecordFields })
  .partial()
  .refine((v) => v.jobId || v.label, { message: 'job or label' });
const SharedRecord = z.strictObject(RecordFields).partial();
const JobPicks = z.array(z.strictObject({ jobId: id, itemIds: z.array(z.string()) }));
const UpdateRecord = z
  .strictObject({ version: z.number().int().positive(), label: text(120), ...RecordFields })
  .partial()
  .required({ version: true });

// --- Helpers ------------------------------------------------------------------------

/** Today in the collection's own time zone. */
export function serviceToday(db: Db, collectionId: string, nowMs: number = Date.now()): string {
  const row = db.select({ tz: collections.timezone }).from(collections).where(eq(collections.id, collectionId)).get();
  return todayInZone(row?.tz ?? 'UTC', nowMs);
}

function checkPerformer(db: Db, ctx: Context, memberId: string | null | undefined) {
  if (!memberId) return;
  const m = db
    .select({ id: members.id })
    .from(members)
    .where(and(eq(members.id, memberId), eq(members.collectionId, ctx.collectionId)))
    .get();
  if (!m) {
    throw new CoreError('validation_failed', msg('items.performedbymemberidMemberCollection'), {
      fields: { performedByMemberId: [messageText('serviceLog.unknownMember')] },
    });
  }
}

/** A cost is only for work someone else did, and never below zero. */
function checkCost(performedBy: string, cost: Money | null | undefined) {
  if (!cost) return;
  const problem =
    cost.amountMinor < 0
      ? 'serviceLog.costNegative'
      : performedBy !== 'third_party'
        ? 'serviceLog.costNeedsOther'
        : null;
  if (problem) {
    throw new CoreError('validation_failed', msg(problem), { fields: { cost: [messageText(problem)] } });
  }
}

function checkTag(db: Db, ctx: Context, field: 'tagId' | 'excludeTagId', tagId: string | null | undefined) {
  if (!tagId) return;
  checkReferenceLinks(db, ctx.collectionId, { [field]: 'tag' }, { [field]: tagId });
}

/** A job that wants and leaves out the same tag would cover nothing. */
function checkTagsDiffer(tagId: string | null | undefined, excludeTagId: string | null | undefined) {
  if (!tagId || tagId !== excludeTagId) return;
  throw new CoreError('validation_failed', msg('serviceLog.sameTag'), {
    fields: { excludeTagId: [messageText('serviceLog.sameTag')] },
  });
}

function liveJobs(db: Db, collectionId: string): ServiceJobRow[] {
  return db
    .select()
    .from(serviceJobs)
    .where(and(eq(serviceJobs.collectionId, collectionId), isNull(serviceJobs.deletedAt)))
    .orderBy(asc(serviceJobs.nameNorm), asc(serviceJobs.id))
    .all();
}

function checkJobName(db: Db, collectionId: string, name: string, exceptId?: string) {
  const norm = normalizeName(name) ?? name;
  const clash = liveJobs(db, collectionId).find((j) => j.nameNorm === norm && j.id !== exceptId);
  if (clash) throw new CoreError('name_taken', msg('serviceLog.nameTaken', { name: clash.name }), { jobId: clash.id });
  return norm;
}

export function getServiceJob(db: Db, collectionId: string, jobId: string): ServiceJobRow {
  const row = db
    .select()
    .from(serviceJobs)
    .where(and(eq(serviceJobs.id, jobId), eq(serviceJobs.collectionId, collectionId)))
    .get();
  if (!row) throw new CoreError('not_found', msg('serviceLog.jobNotFound'), { jobId });
  return row;
}

export function getServiceRecord(db: Db, collectionId: string, recordId: string): ServiceRecordRow {
  const row = db
    .select()
    .from(serviceRecords)
    .where(and(eq(serviceRecords.id, recordId), eq(serviceRecords.collectionId, collectionId)))
    .get();
  if (!row) throw new CoreError('not_found', msg('serviceLog.recordNotFound'), { recordId });
  return row;
}

// --- Jobs ---------------------------------------------------------------------------

/** The items a job covers: owned, in the trash never, packs never, the job's category and tag. */
function coveredItemIds(db: Db, job: ServiceJobRow): string[] {
  const rows = db
    .select({ id: items.id })
    .from(items)
    .where(
      and(
        eq(items.collectionId, job.collectionId),
        eq(items.category, job.category),
        eq(items.status, 'owned'),
        eq(items.role, 'normal'),
        isNull(items.deletedAt),
      ),
    )
    .all();
  const tagged = (tagId: string) =>
    new Set(
      db
        .select({ itemId: itemTags.itemId })
        .from(itemTags)
        .where(eq(itemTags.tagId, tagId))
        .all()
        .map((r) => r.itemId),
    );
  const only = job.tagId ? tagged(job.tagId) : null;
  const without = job.excludeTagId ? tagged(job.excludeTagId) : null;
  return rows.filter((r) => (!only || only.has(r.id)) && !without?.has(r.id)).map((r) => r.id);
}

export interface ServiceJobView extends ServiceJobRow {
  /** Items it covers and doesn't skip. */
  itemCount: number;
  overdue: number;
  soon: number;
}

export function listServiceJobs(
  db: Db,
  collectionId: string,
  today = serviceToday(db, collectionId),
): ServiceJobView[] {
  const due = serviceDue(db, collectionId, { today });
  return liveJobs(db, collectionId).map((job) => {
    const mine = due.filter((d) => d.jobId === job.id);
    return {
      ...job,
      itemCount: mine.length,
      overdue: mine.filter((d) => d.timing === 'overdue').length,
      soon: mine.filter((d) => d.timing === 'soon').length,
    };
  });
}

export function createServiceJob(db: Db, ctx: Context, input: unknown): ServiceJobRow {
  const data = parseInput(CreateJob, input);
  checkTag(db, ctx, 'tagId', data.tagId);
  checkTag(db, ctx, 'excludeTagId', data.excludeTagId);
  checkTagsDiffer(data.tagId, data.excludeTagId);
  const nameNorm = checkJobName(db, ctx.collectionId, data.name);
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const row = t
      .insert(serviceJobs)
      .values({
        collectionId: ctx.collectionId,
        name: data.name,
        nameNorm,
        intervalMonths: data.intervalMonths,
        category: data.category,
        tagId: data.tagId ?? null,
        excludeTagId: data.excludeTagId ?? null,
        startsOn: data.startsOn ?? serviceToday(t, ctx.collectionId),
        notes: data.notes ?? null,
        createdBy: ctx.actor.userId ?? null,
      })
      .returning()
      .get();
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'create',
      targetType: 'service_jobs',
      targetId: row.id,
      changes: { name: [null, row.name], intervalMonths: [null, row.intervalMonths], category: [null, row.category] },
    });
    return row;
  });
}

export function updateServiceJob(db: Db, ctx: Context, jobId: string, input: unknown): ServiceJobRow {
  const { version, ...patch } = parseInput(UpdateJob, input);
  const before = getServiceJob(db, ctx.collectionId, jobId);
  if (before.deletedAt !== null) throw new CoreError('not_found', msg('serviceLog.jobRemoved'));
  checkVersion(before.version, version);
  checkTag(db, ctx, 'tagId', patch.tagId);
  checkTag(db, ctx, 'excludeTagId', patch.excludeTagId);
  checkTagsDiffer(
    patch.tagId === undefined ? before.tagId : patch.tagId,
    patch.excludeTagId === undefined ? before.excludeTagId : patch.excludeTagId,
  );
  const columns: Partial<typeof serviceJobs.$inferInsert> = {};
  if (patch.name !== undefined) {
    columns.name = patch.name;
    columns.nameNorm = checkJobName(db, ctx.collectionId, patch.name, jobId);
  }
  for (const key of ['intervalMonths', 'category', 'tagId', 'excludeTagId', 'startsOn', 'notes'] as const) {
    if (patch[key] !== undefined) Object.assign(columns, { [key]: patch[key] });
  }
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const updated = t
      .update(serviceJobs)
      .set({ ...columns, version: before.version + 1 })
      .where(eq(serviceJobs.id, jobId))
      .returning()
      .get();
    const changes: Record<string, [unknown, unknown]> = {};
    for (const key of Object.keys(columns) as (keyof ServiceJobRow)[]) {
      if (key === 'nameNorm') continue;
      if (JSON.stringify(before[key]) !== JSON.stringify(updated[key])) changes[key] = [before[key], updated[key]];
    }
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'service_jobs',
      targetId: jobId,
      changes,
    });
    return updated;
  });
}

/** Removes a job. Its records stay, with the name they were recorded under. */
export function deleteServiceJob(db: Db, ctx: Context, jobId: string): void {
  const job = getServiceJob(db, ctx.collectionId, jobId);
  if (job.deletedAt !== null) return;
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    t.update(serviceJobs)
      // The tags are let go too, so a removed job never stops a tag from being deleted for good.
      .set({ deletedAt: Date.now(), version: job.version + 1, tagId: null, excludeTagId: null })
      .where(eq(serviceJobs.id, jobId))
      .run();
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'delete',
      targetType: 'service_jobs',
      targetId: jobId,
    });
  });
}

/** The starter set (cleaning and oiling). Adds only the ones not there yet, by name. */
export function addStarterServiceJobs(db: Db, ctx: Context): ServiceJobRow[] {
  const starters = [
    { name: messageText('serviceLog.starter.wheels'), intervalMonths: 6, category: 'locomotive' },
    { name: messageText('serviceLog.starter.gears'), intervalMonths: 12, category: 'locomotive' },
    { name: messageText('serviceLog.starter.cars'), intervalMonths: 12, category: 'rolling_stock' },
  ] as const;
  const have = new Set(liveJobs(db, ctx.collectionId).map((j) => j.nameNorm));
  const created: ServiceJobRow[] = [];
  for (const s of starters) {
    if (have.has(normalizeName(s.name) ?? s.name)) continue;
    created.push(createServiceJob(db, ctx, s));
  }
  return created;
}

/** Switches reminders for one item on or off for one job. */
export function setServiceJobSkip(db: Db, ctx: Context, jobId: string, itemId: string, skipped: boolean): void {
  const job = getServiceJob(db, ctx.collectionId, jobId);
  if (job.deletedAt !== null) throw new CoreError('not_found', msg('serviceLog.jobRemoved'));
  checkServiceItem(db, ctx, itemId, false);
  const has = db
    .select()
    .from(serviceJobSkips)
    .where(and(eq(serviceJobSkips.jobId, jobId), eq(serviceJobSkips.itemId, itemId)))
    .get();
  if (skipped === Boolean(has)) return;
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    if (skipped) t.insert(serviceJobSkips).values({ jobId, itemId, collectionId: ctx.collectionId }).run();
    else
      t.delete(serviceJobSkips)
        .where(and(eq(serviceJobSkips.jobId, jobId), eq(serviceJobSkips.itemId, itemId)))
        .run();
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'service_jobs',
      targetId: jobId,
      changes: { skippedItem: skipped ? [null, itemId] : [itemId, null] },
    });
  });
}

// --- Records ------------------------------------------------------------------------

function checkServiceItem(db: Db, ctx: Context, itemId: string, mustBeServiceable: boolean) {
  const item = db
    .select({ id: items.id, role: items.role, deletedAt: items.deletedAt })
    .from(items)
    .where(and(eq(items.id, itemId), eq(items.collectionId, ctx.collectionId)))
    .get();
  if (!item) throw new CoreError('not_found', msg('serviceLog.itemNotFound'), { itemId });
  if (!mustBeServiceable) return;
  if (item.deletedAt !== null) throw new CoreError('not_found', msg('serviceLog.itemInTrash'), { itemId });
  if (item.role === 'pack') throw new CoreError('validation_failed', msg('serviceLog.packNotServiced'), { itemId });
}

export function listServiceRecords(db: Db, collectionId: string, itemId: string): ServiceRecordRow[] {
  checkServiceItem(db, { collectionId, actor: { kind: 'system' } }, itemId, false);
  return db
    .select()
    .from(serviceRecords)
    .where(and(eq(serviceRecords.itemId, itemId), isNull(serviceRecords.deletedAt)))
    .orderBy(desc(serviceRecords.doneOn), desc(serviceRecords.createdAt), desc(serviceRecords.id))
    .all();
}

/**
 * Records one service on one or more items (one evening cleaning the fleet = one call; more than
 * one item shares a group id). `doneOn` defaults to today in the collection's time zone.
 */
export function addServiceRecords(db: Db, ctx: Context, itemIds: string[], input: unknown): ServiceRecordRow[] {
  const { jobId, label, ...shared } = parseInput(CreateRecord, input);
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) throw new CoreError('validation_failed', msg('serviceLog.pickItem'));
  if (ids.length > MAX_ITEMS) throw new CoreError('validation_failed', msg('serviceLog.tooManyItems'));
  let name = label ?? '';
  if (jobId) {
    const job = liveJob(db, ctx.collectionId, jobId);
    if (label && label !== job.name) {
      throw new CoreError('validation_failed', msg('serviceLog.labelWithJob'), {
        fields: { label: [messageText('serviceLog.labelWithJob')] },
      });
    }
    name = job.name;
  }
  if (!name) throw new CoreError('validation_failed', msg('serviceLog.needJobOrLabel'));
  const targets = ids.map((itemId) => ({ itemId, jobId: jobId ?? null, label: name }));
  return insertRecords(db, ctx, targets, shared);
}

/**
 * Records several jobs done in one go (the Service page's "Mark N done"). All are saved or none,
 * they share one group id, and a cost is the whole bill, split evenly over every (job, item).
 */
export function addServiceRecordsForJobs(db: Db, ctx: Context, picks: unknown, input: unknown): ServiceRecordRow[] {
  const shared = parseInput(SharedRecord, input);
  // A job named twice is one job: an item never gets two records, or two shares of the bill.
  const byJob = new Map<string, Set<string>>();
  for (const pick of parseInput(JobPicks, picks)) {
    const ids = byJob.get(pick.jobId) ?? new Set<string>();
    byJob.set(pick.jobId, ids);
    for (const itemId of pick.itemIds) ids.add(itemId);
  }
  const targets = [...byJob].flatMap(([jobId, ids]) => {
    if (ids.size > MAX_ITEMS) throw new CoreError('validation_failed', msg('serviceLog.tooManyItems'));
    const job = liveJob(db, ctx.collectionId, jobId);
    return [...ids].map((itemId) => ({ itemId, jobId, label: job.name }));
  });
  if (targets.length > MAX_BATCH_ROWS) throw new CoreError('validation_failed', msg('serviceLog.tooManyRows'));
  if (targets.length === 0) throw new CoreError('validation_failed', msg('serviceLog.pickItem'));
  return insertRecords(db, ctx, targets, shared);
}

function liveJob(db: Db, collectionId: string, jobId: string): ServiceJobRow {
  const job = getServiceJob(db, collectionId, jobId);
  if (job.deletedAt !== null) throw new CoreError('not_found', msg('serviceLog.jobRemoved'));
  return job;
}

function insertRecords(
  db: Db,
  ctx: Context,
  targets: { itemId: string; jobId: string | null; label: string }[],
  data: z.infer<typeof SharedRecord>,
): ServiceRecordRow[] {
  checkPerformer(db, ctx, data.performedByMemberId);
  checkCost(data.performedBy ?? 'self', data.cost);
  for (const { itemId } of targets) checkServiceItem(db, ctx, itemId, true);
  const doneOn = data.doneOn ?? serviceToday(db, ctx.collectionId);
  const groupId = targets.length > 1 ? newId() : null;
  const costs = data.cost
    ? splitByWeights(
        data.cost.amountMinor,
        targets.map(() => 1),
      )
    : [];
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    return targets.map(({ itemId, jobId, label }, i) => {
      const row = t
        .insert(serviceRecords)
        .values({
          collectionId: ctx.collectionId,
          itemId,
          jobId,
          label,
          doneOn,
          performedBy: data.performedBy ?? 'self',
          performedByMemberId: data.performedByMemberId ?? null,
          performedByName: data.performedByName ?? null,
          note: data.note ?? null,
          costMinor: costs[i] ?? null,
          costCurrency: data.cost?.currency ?? null,
          groupId,
          createdBy: ctx.actor.userId ?? null,
        })
        .returning()
        .get();
      writeAudit(t, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'create',
        targetType: 'service_records',
        targetId: row.id,
        changes: {
          label: [null, label],
          doneOn: [null, doneOn],
          itemId: [null, itemId],
          ...(row.costMinor === null
            ? {}
            : { costMinor: [null, row.costMinor], costCurrency: [null, row.costCurrency] }),
        },
      });
      return row;
    });
  });
}

export function updateServiceRecord(db: Db, ctx: Context, recordId: string, input: unknown): ServiceRecordRow {
  // A label cleared to nothing is a mistake, not "leave it" (the parser reads blank text as missing).
  const rawLabel = (input as { label?: unknown } | null)?.label;
  if (typeof rawLabel === 'string' && rawLabel.trim() === '')
    throw new CoreError('validation_failed', msg('serviceLog.needJobOrLabel'));
  const { version, ...patch } = parseInput(UpdateRecord, input);
  const before = getServiceRecord(db, ctx.collectionId, recordId);
  if (before.deletedAt !== null) throw new CoreError('not_found', msg('serviceLog.recordRemoved'));
  checkVersion(before.version, version);
  checkPerformer(db, ctx, patch.performedByMemberId);
  if (patch.label !== undefined && before.jobId) {
    throw new CoreError('validation_failed', msg('serviceLog.labelWithJob'), {
      fields: { label: [messageText('serviceLog.labelWithJob')] },
    });
  }
  const columns: Partial<typeof serviceRecords.$inferInsert> = {};
  for (const key of ['label', 'doneOn', 'performedBy', 'performedByMemberId', 'performedByName', 'note'] as const) {
    if (patch[key] !== undefined) Object.assign(columns, { [key]: patch[key] });
  }
  // Moving a record away from a member lets go of that member.
  if (patch.performedBy !== undefined && patch.performedBy !== 'member' && patch.performedByMemberId === undefined)
    columns.performedByMemberId = null;
  const performedBy = patch.performedBy ?? before.performedBy;
  checkCost(performedBy, patch.cost);
  // A record that is no longer someone else's work has nothing they charged.
  if (patch.cost !== undefined || performedBy !== 'third_party') {
    columns.costMinor = patch.cost?.amountMinor ?? null;
    columns.costCurrency = patch.cost?.currency ?? null;
  }
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const updated = t
      .update(serviceRecords)
      .set({ ...columns, version: before.version + 1 })
      .where(eq(serviceRecords.id, recordId))
      .returning()
      .get();
    const changes: Record<string, [unknown, unknown]> = {};
    for (const key of Object.keys(columns) as (keyof ServiceRecordRow)[]) {
      if (JSON.stringify(before[key]) !== JSON.stringify(updated[key])) changes[key] = [before[key], updated[key]];
    }
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'service_records',
      targetId: recordId,
      changes,
    });
    return updated;
  });
}

export function removeServiceRecord(db: Db, ctx: Context, recordId: string): void {
  const rec = getServiceRecord(db, ctx.collectionId, recordId);
  if (rec.deletedAt !== null) return;
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    t.update(serviceRecords)
      .set({ deletedAt: Date.now(), version: rec.version + 1 })
      .where(eq(serviceRecords.id, recordId))
      .run();
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'delete',
      targetType: 'service_records',
      targetId: recordId,
      changes: { label: [rec.label, null], doneOn: [rec.doneOn, null] },
    });
  });
}

// --- What is due --------------------------------------------------------------------

export interface ServiceDueRow {
  itemId: string;
  jobId: string;
  jobName: string;
  intervalMonths: number;
  lastDoneOn: string | null;
  dueOn: string;
  timing: ServiceTiming;
  /** Negative when overdue. */
  daysUntil: number;
}

export interface ServiceDueOptions {
  /** Default: today in the collection's time zone. */
  today?: string;
  /** Only rows that are overdue or due soon. */
  attentionOnly?: boolean;
  jobId?: string;
  itemId?: string;
}

/** Last service day per item for one job. */
function lastDoneByItem(db: Db, jobId: string): Map<string, string> {
  const out = new Map<string, string>();
  const rows = db
    .select({ itemId: serviceRecords.itemId, doneOn: serviceRecords.doneOn })
    .from(serviceRecords)
    .where(and(eq(serviceRecords.jobId, jobId), isNull(serviceRecords.deletedAt)))
    .all();
  for (const r of rows) if (r.doneOn > (out.get(r.itemId) ?? '')) out.set(r.itemId, r.doneOn);
  return out;
}

/** Every (item, job) pair that is covered, not switched off, with when it is next due. Soonest first. */
export function serviceDue(db: Db, collectionId: string, opts: ServiceDueOptions = {}): ServiceDueRow[] {
  const today = opts.today ?? serviceToday(db, collectionId);
  const out: ServiceDueRow[] = [];
  for (const job of liveJobs(db, collectionId)) {
    if (opts.jobId && job.id !== opts.jobId) continue;
    const skipped = new Set(
      db
        .select({ itemId: serviceJobSkips.itemId })
        .from(serviceJobSkips)
        .where(eq(serviceJobSkips.jobId, job.id))
        .all()
        .map((r) => r.itemId),
    );
    const last = lastDoneByItem(db, job.id);
    for (const itemId of coveredItemIds(db, job)) {
      if (skipped.has(itemId) || (opts.itemId && itemId !== opts.itemId)) continue;
      const lastDoneOn = last.get(itemId) ?? null;
      const dueOn = serviceDueOn(job, lastDoneOn);
      const timing = serviceTiming(dueOn, today);
      if (opts.attentionOnly && timing === 'later') continue;
      out.push({
        itemId,
        jobId: job.id,
        jobName: job.name,
        intervalMonths: job.intervalMonths,
        lastDoneOn,
        dueOn,
        timing,
        daysUntil: daysBetween(today, dueOn),
      });
    }
  }
  return out.sort(
    (a, b) => a.dueOn.localeCompare(b.dueOn) || a.jobName.localeCompare(b.jobName) || a.itemId.localeCompare(b.itemId),
  );
}

export interface ServiceDueItemRow extends ServiceDueRow {
  displayName: string | null;
  roadName: string | null;
  roadNumber: string | null;
}

/** serviceDue with each item's name and road, for lists. */
export function serviceDueWithItems(db: Db, collectionId: string, opts: ServiceDueOptions = {}): ServiceDueItemRow[] {
  const rows = serviceDue(db, collectionId, opts);
  const ids = [...new Set(rows.map((r) => r.itemId))];
  const summaries = new Map<
    string,
    { displayName: string | null; roadName: string | null; roadNumber: string | null }
  >();
  for (let i = 0; i < ids.length; i += 500) {
    const itemRows = db
      .select()
      .from(items)
      .where(and(eq(items.collectionId, collectionId), inArray(items.id, ids.slice(i, i + 500))))
      .all();
    for (const s of summarizeItems(db, collectionId, itemRows)) {
      summaries.set(s.id, { displayName: s.displayName, roadName: s.roadName, roadNumber: s.roadNumber });
    }
  }
  return rows.map((r) => ({
    ...r,
    displayName: summaries.get(r.itemId)?.displayName ?? null,
    roadName: summaries.get(r.itemId)?.roadName ?? null,
    roadNumber: summaries.get(r.itemId)?.roadNumber ?? null,
  }));
}

export interface ItemServiceJob {
  jobId: string;
  jobName: string;
  intervalMonths: number;
  skipped: boolean;
  lastDoneOn: string | null;
  dueOn: string;
  timing: ServiceTiming;
  daysUntil: number;
}

export interface ItemService {
  today: string;
  jobs: ItemServiceJob[];
  records: ServiceRecordRow[];
}

/** One item's Service card: the jobs that cover it (also the ones switched off) and its records. */
export function itemService(db: Db, collectionId: string, itemId: string): ItemService {
  const today = serviceToday(db, collectionId);
  const item = db
    .select()
    .from(items)
    .where(and(eq(items.id, itemId), eq(items.collectionId, collectionId)))
    .get();
  if (!item) throw new CoreError('not_found', msg('serviceLog.itemNotFound'), { itemId });
  const records = listServiceRecords(db, collectionId, itemId);
  const jobs: ItemServiceJob[] = [];
  if (item.deletedAt === null && item.status === 'owned' && item.role === 'normal') {
    for (const job of liveJobs(db, collectionId)) {
      if (!coveredItemIds(db, job).includes(itemId)) continue;
      const skipped = Boolean(
        db
          .select()
          .from(serviceJobSkips)
          .where(and(eq(serviceJobSkips.jobId, job.id), eq(serviceJobSkips.itemId, itemId)))
          .get(),
      );
      const lastDoneOn =
        records
          .filter((r) => r.jobId === job.id)
          .map((r) => r.doneOn)
          .sort()
          .at(-1) ?? null;
      const dueOn = serviceDueOn(job, lastDoneOn);
      jobs.push({
        jobId: job.id,
        jobName: job.name,
        intervalMonths: job.intervalMonths,
        skipped,
        lastDoneOn,
        dueOn,
        timing: serviceTiming(dueOn, today),
        daysUntil: daysBetween(today, dueOn),
      });
    }
  }
  jobs.sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.jobName.localeCompare(b.jobName));
  return { today, jobs, records };
}

/** Every live service record of the collection, oldest first (for "Export everything"). */
export function listAllServiceRecords(db: Db, collectionId: string): ServiceRecordRow[] {
  return db
    .select()
    .from(serviceRecords)
    .where(and(eq(serviceRecords.collectionId, collectionId), isNull(serviceRecords.deletedAt)))
    .orderBy(asc(serviceRecords.doneOn), asc(serviceRecords.createdAt), asc(serviceRecords.id))
    .all();
}
