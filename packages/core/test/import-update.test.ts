import { afterEach, describe, expect, it } from 'vitest';
import {
  applyUpdate,
  createItem,
  createPack,
  createReference,
  getItem,
  listImportBatches,
  planUpdate,
  previewUndoImport,
  undoImport,
  updateItem,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function world() {
  const t = setup();
  const ns = createReference(t.db, t.ctx, 'road_name', {
    name: 'Norfolk Southern',
    reportingMark: 'NS',
    kind: 'class1',
  });
  const kadee = createReference(t.db, t.ctx, 'coupler_type', { name: 'Kadee #5' });
  // Two identical cars: same name, road and number.
  const twin = () =>
    createItem(t.db, t.ctx, {
      category: 'rolling_stock',
      name: '50ft boxcar',
      status: 'owned',
      deliveredRoadNameId: ns.id,
      deliveredRoadNumber: '3200',
      equipment: { weightG: 100 },
    });
  const a = twin();
  const b = twin();
  const loco = createItem(t.db, t.ctx, { category: 'locomotive', name: 'GP38-2', status: 'owned' });
  const track = createItem(t.db, t.ctx, { category: 'track', name: 'Straight', status: 'owned' });
  return { ...t, ns, kadee, a, b, loco, track };
}

const mapping = {
  mode: 'update',
  headerRow: 1,
  firstColumn: 'A',
  lastColumn: 'F',
  defaults: { category: 'rolling_stock', status: 'owned' },
  columns: {
    A: { field: 'productName' },
    B: { field: 'roadNumber' },
    C: { field: 'weightOz' },
    D: { field: 'couplerType' },
    E: { field: 'notes' },
    F: { field: 'railtallyId' },
  },
};

describe('update existing items from a spreadsheet', () => {
  it('takes a length in scale metres and stores scale feet', () => {
    const w = world();
    const sheet = {
      name: 'Items',
      rows: [
        ['Length (scale m)', 'RailTally ID'],
        [15.24, w.a.id],
      ],
    };
    const metres = { ...mapping, columns: { A: { field: 'lengthScaleM' }, B: { field: 'railtallyId' } } };
    const plan = planUpdate(w.db, w.collectionId, sheet, metres);
    expect(plan.rows[0]?.changes.map((c) => [c.field, c.after])).toEqual([['lengthScaleM', '50 ft']]);
    applyUpdate(w.db, w.ctx, { sheet, mapping: metres, sourceKind: 'csv' });
    expect(getItem(w.db, w.collectionId, w.a.id).equipment).toMatchObject({ lengthScaleFt: 50 });
  });

  it('leaves DCC alone for a text chosen as "Leave empty", and reads it otherwise', () => {
    const w = world();
    const sheet = {
      name: 'Items',
      rows: [
        ['DCC', 'RailTally ID'],
        ['Sound', w.loco.id],
      ],
    };
    const columns = { A: { field: 'dccStatus' }, B: { field: 'railtallyId' } };
    const read = planUpdate(w.db, w.collectionId, sheet, { ...mapping, columns });
    expect(read.rows[0]?.changes.map((c) => c.field)).toEqual(['dccStatus']);
    const empty = { ...mapping, columns: { ...columns, A: { field: 'dccStatus', values: { Sound: null } } } };
    const left = planUpdate(w.db, w.collectionId, sheet, empty);
    expect(left.rows[0]?.changes).toEqual([]);
    expect(left.rows[0]?.warnings).toEqual([]);
  });

  it('matches by RailTally ID, so identical cars each get their own values', () => {
    const w = world();
    const sheet = {
      name: 'Items',
      rows: [
        ['Name', 'Road number', 'Weight (oz)', 'Couplers', 'Notes', 'RailTally ID'],
        ['50ft boxcar', '3200', 4.5, 'Kadee #5', null, w.a.id],
        ['50ft boxcar', '3200', 3.9, null, 'Reweighed', w.b.id],
      ],
    };
    const plan = planUpdate(w.db, w.collectionId, sheet, mapping);
    expect(plan.counts).toMatchObject({ rows: 2, matched: 2, changed: 2, problems: 0 });
    expect(plan.readOnlyColumns.map((c) => c.field)).toEqual(['productName', 'roadNumber']);
    expect(plan.rows[0]?.changes.map((c) => [c.field, c.before, c.after])).toEqual([
      ['weightOz', '100 g', '127.6 g'],
      ['couplerType', null, 'Kadee #5'],
    ]);

    applyUpdate(w.db, w.ctx, { sheet, mapping, sourceKind: 'csv' });
    const a = getItem(w.db, w.collectionId, w.a.id);
    const b = getItem(w.db, w.collectionId, w.b.id);
    expect(a.equipment).toMatchObject({ weightG: 127.6, couplerTypeId: w.kadee.id });
    expect(b.equipment).toMatchObject({ weightG: 110.6 });
    expect(b.notes).toBe('Reweighed');
    expect(a.notes).toBeNull(); // blank cell: left alone
  });

  it('reports rows it cannot match instead of guessing, and skips details an item does not have', () => {
    const w = world();
    const sheet = {
      name: 'Items',
      rows: [
        ['Name', 'Road number', 'Weight (oz)', 'Couplers', 'Notes', 'RailTally ID'],
        ['?', null, 4, null, null, null],
        ['?', null, 4, null, null, '01a21d38-215d-788d-9b7c-e1977498c6d2'],
        ['Boxcar', null, 4, null, null, w.a.id],
        ['Boxcar again', null, 5, null, null, w.a.id],
        ['Track', null, 4, 'Kadee #5', null, w.track.id],
        ['GP38', null, null, 'Unknown coupler', null, w.loco.id],
      ],
    };
    const plan = planUpdate(w.db, w.collectionId, sheet, mapping);
    expect(plan.rows.map((r) => r.problem)).toEqual([
      'No RailTally ID in this row.',
      'No item in this collection has that RailTally ID.',
      null,
      expect.stringContaining('also on row 4'),
      null,
      null,
    ]);
    expect(plan.rows[4]?.changes).toEqual([]);
    expect(plan.rows[4]?.warnings[0]).toMatch(/not used for a track/);
    expect(plan.rows[5]?.warnings[0]).toMatch(/isn't in your lists/);
  });

  it('leaves details on a set or pack alone in the preview, so apply never fails on them (L2 review C6)', () => {
    const w = world();
    const { pack } = createPack(w.db, w.ctx, {
      category: 'rolling_stock',
      name: '3-pack',
      status: 'owned',
      children: [{ category: 'rolling_stock', name: 'A' }],
    });
    const sheet = {
      name: 'Items',
      rows: [
        ['Name', 'Road number', 'Weight (oz)', 'Couplers', 'Notes', 'RailTally ID'],
        ['3-pack', null, 4, 'Kadee #5', 'Kept in the blue box', pack.id],
      ],
    };
    const plan = planUpdate(w.db, w.collectionId, sheet, mapping);
    expect(plan.rows[0]?.warnings.join(' ')).toMatch(/set or pack has no details/);
    expect(plan.rows[0]?.changes.map((c) => c.field)).toEqual(['notes']);
    applyUpdate(w.db, w.ctx, { sheet, mapping, sourceKind: 'csv' });
    expect(getItem(w.db, w.collectionId, pack.id).notes).toBe('Kept in the blue box');
  });

  it('can be undone: the old values come back', () => {
    const w = world();
    const sheet = {
      name: 'Items',
      rows: [
        ['Name', 'Road number', 'Weight (oz)', 'Couplers', 'Notes', 'RailTally ID'],
        ['50ft boxcar', '3200', 5, 'Kadee #5', 'Weighed', w.a.id],
      ],
    };
    applyUpdate(w.db, w.ctx, { sheet, mapping, sourceKind: 'csv' });
    const batch = listImportBatches(w.db, w.collectionId)[0];
    undoImport(w.db, w.ctx, batch?.id as string);
    const a = getItem(w.db, w.collectionId, w.a.id);
    expect(a.equipment).toMatchObject({ weightG: 100, couplerTypeId: null });
    expect(a.notes).toBeNull();
    expect(listImportBatches(w.db, w.collectionId)[0]?.status).toBe('undone');
  });

  it('undo leaves alone what was changed since, and the preview says so (L2 review C4)', () => {
    const w = world();
    const sheet = {
      name: 'Items',
      rows: [
        ['Name', 'Road number', 'Weight (oz)', 'Couplers', 'Notes', 'RailTally ID'],
        ['50ft boxcar', '3200', 5, 'Kadee #5', 'Weighed', w.a.id],
      ],
    };
    applyUpdate(w.db, w.ctx, { sheet, mapping, sourceKind: 'csv' });
    // Edited by hand afterwards.
    const now = getItem(w.db, w.collectionId, w.a.id);
    updateItem(w.db, w.ctx, w.a.id, { version: now.version, notes: 'Reweighed with trucks' });
    const batch = listImportBatches(w.db, w.collectionId)[0];
    const preview = previewUndoImport(w.db, w.collectionId, batch?.id as string);
    expect(preview.kept).toEqual([expect.objectContaining({ type: 'item', id: w.a.id })]);
    expect(preview.kept[0]?.reason).toMatch(/1 of the fields/);
    const result = undoImport(w.db, w.ctx, batch?.id as string);
    expect(result.kept).toHaveLength(1);
    const a = getItem(w.db, w.collectionId, w.a.id);
    expect(a.notes).toBe('Reweighed with trucks');
    expect(a.equipment).toMatchObject({ weightG: 100, couplerTypeId: null });
  });

  it('needs a RailTally ID column', () => {
    const w = world();
    expect(() =>
      planUpdate(
        w.db,
        w.collectionId,
        { name: 'x', rows: [['Name'], ['a']] },
        { ...mapping, lastColumn: 'A', columns: { A: { field: 'productName' } } },
      ),
    ).toThrow(/RailTally ID/);
  });
});
