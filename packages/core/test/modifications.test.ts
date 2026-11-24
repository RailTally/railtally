import { afterEach, describe, expect, it } from 'vitest';
import {
  addModification,
  CoreError,
  createItem,
  createPack,
  createReference,
  getItem,
  listModifications,
  removeModification,
  updateItem,
  updateModification,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function errorCode(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof CoreError ? e.code : `not a CoreError: ${String(e)}`;
  }
}

function world() {
  const s = setup();
  const bn = createReference(s.db, s.ctx, 'road_name', { name: 'Burlington Northern', kind: 'class1' });
  const bnsf = createReference(s.db, s.ctx, 'road_name', { name: 'BNSF Railway', kind: 'class1' });
  const kadee = createReference(s.db, s.ctx, 'coupler_type', { name: 'Kadee #5' });
  const loco = createItem(s.db, s.ctx, {
    category: 'locomotive',
    currentRoadNameId: bn.id,
    currentRoadNumber: '2301',
    deliveredRoadNameId: bn.id,
    deliveredRoadNumber: '2301',
  });
  return { ...s, bn, bnsf, kadee, loco };
}

describe('modifications', () => {
  it('renumbers an owned item, records before/after, and leaves the delivered number alone', () => {
    const { db, ctx, loco, bn, bnsf } = world();
    const [mod] = addModification(db, ctx, [loco.id], {
      kind: 'renumber',
      performed: { on: '2026-11-20', precision: 'day' },
      description: 'Patched for BNSF',
      changes: { currentRoadNameId: bnsf.id, currentRoadNumber: '02301', equipment: { builtLabel: 'BLT 1-79' } },
      cost: { amountMinor: 1200, currency: 'USD' },
    });
    expect(mod?.changes).toEqual([
      { field: 'current_road_name_id', before: bn.id, after: bnsf.id },
      { field: 'current_road_number', before: '2301', after: '02301' },
      { field: 'equipment.built_label', before: null, after: 'BLT 1-79' },
    ]);
    expect(mod).toMatchObject({ costMinor: 1200, costCurrency: 'USD', groupId: null, performedOn: '2026-11-20' });
    const after = getItem(db, ctx.collectionId, loco.id);
    expect(after).toMatchObject({
      currentRoadNameId: bnsf.id,
      currentRoadNumber: '02301',
      currentRoadNumberNorm: '02301',
      deliveredRoadNumber: '2301',
      version: 2,
    });
    expect(after.equipment?.builtLabel).toBe('BLT 1-79');
    expect(listModifications(db, ctx.collectionId, loco.id)).toHaveLength(1);
  });

  it('applies one job to many items with a shared group and a split or per-item cost', () => {
    const { db, ctx, kadee } = world();
    const cars = [1, 2, 3].map(() => createItem(db, ctx, { category: 'rolling_stock' }));
    const ids = cars.map((c) => c.id);
    const total = addModification(db, ctx, ids, {
      kind: 'coupler_swap',
      changes: { equipment: { couplerTypeId: kadee.id, couplersConverted: true } },
      cost: { amountMinor: 1000, currency: 'USD' },
      costSplit: 'total',
    });
    expect(new Set(total.map((m) => m.groupId)).size).toBe(1);
    expect(total[0]?.groupId).not.toBeNull();
    expect(total.map((m) => m.costMinor)).toEqual([334, 333, 333]);
    for (const id of ids) expect(getItem(db, ctx.collectionId, id).equipment?.couplersConverted).toBe(true);

    const each = addModification(db, ctx, ids, {
      kind: 'weathering',
      changes: { isWeathered: true },
      cost: { amountMinor: 500, currency: 'USD' },
    });
    expect(each.map((m) => m.costMinor)).toEqual([500, 500, 500]);
  });

  it('refuses details that do not fit, unknown links, and packs', () => {
    const { db, ctx, loco } = world();
    const station = createItem(db, ctx, { category: 'structure' });
    expect(
      errorCode(() =>
        addModification(db, ctx, [station.id], { kind: 'other', changes: { equipment: { weightG: 1 } } }),
      ),
    ).toBe('validation_failed');
    expect(
      errorCode(() =>
        addModification(db, ctx, [loco.id], { kind: 'renumber', changes: { currentRoadNameId: 'nope' } }),
      ),
    ).toBe('validation_failed');
    const car = createItem(db, ctx, { category: 'rolling_stock' });
    const { pack } = createPack(db, ctx, { name: 'Lot', children: [{ category: 'rolling_stock' }] });
    expect(errorCode(() => addModification(db, ctx, [car.id, pack.id], { kind: 'repair' }))).toBe('validation_failed');
    expect(errorCode(() => addModification(db, ctx, [], { kind: 'repair' }))).toBe('validation_failed');
  });

  it('edits the record but not its changes, and removing undoes changes only if nothing moved since', () => {
    const { db, ctx, loco } = world();
    const [first] = addModification(db, ctx, [loco.id], { kind: 'renumber', changes: { currentRoadNumber: '2302' } });
    const id = first?.id ?? '';
    expect(updateModification(db, ctx, id, { version: 1, description: 'Typo fix' }).description).toBe('Typo fix');
    expect(errorCode(() => updateModification(db, ctx, id, { version: 2, changes: {} }))).toBe('validation_failed');

    const [second] = addModification(db, ctx, [loco.id], { kind: 'renumber', changes: { currentRoadNumber: '2303' } });
    expect(errorCode(() => removeModification(db, ctx, id))).toBe('validation_failed');
    removeModification(db, ctx, second?.id ?? '');
    expect(getItem(db, ctx.collectionId, loco.id).currentRoadNumber).toBe('2302');
    removeModification(db, ctx, id);
    expect(getItem(db, ctx.collectionId, loco.id).currentRoadNumber).toBe('2301');
    expect(listModifications(db, ctx.collectionId, loco.id)).toEqual([]);
  });

  it('is the way to change road identity once owned (a plain edit is refused)', () => {
    const { db, ctx, loco } = world();
    expect(errorCode(() => updateItem(db, ctx, loco.id, { version: 1, currentRoadNumber: '9' }))).toBe(
      'validation_failed',
    );
    addModification(db, ctx, [loco.id], { kind: 'renumber', changes: { currentRoadNumber: '9' } });
    expect(getItem(db, ctx.collectionId, loco.id).currentRoadNumber).toBe('9');
  });
});
