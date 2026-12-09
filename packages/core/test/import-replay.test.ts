import { afterEach, describe, expect, it } from 'vitest';
import { applyImport, CoreError, listImportBatches, listItems } from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const mapping = {
  headerRow: 1,
  firstColumn: 'A',
  lastColumn: 'B',
  defaults: { category: 'locomotive', status: 'owned' },
  columns: { A: { field: 'productName' }, B: { field: 'cost' } },
};
const sheet = {
  name: 'Locos',
  rows: [
    ['Model', 'Cost'],
    ['GP38-2', 120],
    ['SD40-2', 140],
  ],
};

describe('an import sent again (Codex adversarial review 2026-12-09, batch 4)', () => {
  it('returns the first import instead of importing twice', () => {
    const t = setup();
    const request = { id: '0190a0b0-0000-7000-8000-0000000000aa', fingerprint: 'same' };
    const first = applyImport(t.db, t.ctx, { sheet, mapping, sourceKind: 'csv', request });
    const again = applyImport(t.db, t.ctx, { sheet, mapping, sourceKind: 'csv', request });
    expect(again.batch.id).toBe(first.batch.id);
    expect(listItems(t.db, t.collectionId)).toHaveLength(2);
    expect(listImportBatches(t.db, t.collectionId)).toHaveLength(1);
    // The list entries it made come back too (Antigravity review of 592bffc).
    const withMaker = {
      ...mapping,
      lastColumn: 'C',
      columns: { ...mapping.columns, C: { field: 'manufacturer' } },
    };
    const makers = {
      name: 'M',
      rows: [
        ['Model', 'Cost', 'Maker'],
        ['RS-3', 90, 'Brandnew Models'],
      ],
    };
    const req2 = { id: '0190a0b0-0000-7000-8000-0000000000ab', fingerprint: 'm' };
    const madeFirst = applyImport(t.db, t.ctx, { sheet: makers, mapping: withMaker, sourceKind: 'csv', request: req2 });
    const madeAgain = applyImport(t.db, t.ctx, { sheet: makers, mapping: withMaker, sourceKind: 'csv', request: req2 });
    expect(madeFirst.createdReferences.map((r) => r.name)).toEqual(['Brandnew Models']);
    expect(madeAgain.createdReferences).toEqual(madeFirst.createdReferences);
    expect(listItems(t.db, t.collectionId)).toHaveLength(3);
    // A new preview (a new id) imports again, as asked.
    applyImport(t.db, t.ctx, { sheet, mapping, sourceKind: 'csv', request: { ...request, id: crypto.randomUUID() } });
    expect(listItems(t.db, t.collectionId)).toHaveLength(5);
  });

  it('refuses the same id for a different import, and an id that is not a UUID', () => {
    const t = setup();
    const request = { id: '0190a0b0-0000-7000-8000-0000000000bb', fingerprint: 'one' };
    applyImport(t.db, t.ctx, { sheet, mapping, sourceKind: 'csv', request });
    expect(() =>
      applyImport(t.db, t.ctx, { sheet, mapping, sourceKind: 'csv', request: { ...request, fingerprint: 'two' } }),
    ).toThrow(CoreError);
    expect(() =>
      applyImport(t.db, t.ctx, { sheet, mapping, sourceKind: 'csv', request: { id: 'x', fingerprint: 'one' } }),
    ).toThrow(/UUID/);
    expect(listItems(t.db, t.collectionId)).toHaveLength(2);
  });
});
