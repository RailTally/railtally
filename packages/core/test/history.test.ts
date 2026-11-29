import { collections } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addValuation,
  changeItemStatus,
  createItem,
  createReference,
  deleteItem,
  getItem,
  itemHistory,
  restoreItem,
  suggestEta,
  updateItem,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

describe('item history', () => {
  it('reads as a timeline with names instead of ids, newest first', () => {
    const t = setup();
    const shelfA = createReference(t.db, t.ctx, 'location', { name: 'Shelf A', kind: 'storage' });
    const shelfB = createReference(t.db, t.ctx, 'location', { name: 'Shelf B', kind: 'storage' });
    const item = createItem(t.db, t.ctx, {
      category: 'rolling_stock',
      name: '50ft boxcar',
      status: 'owned',
      locationId: shelfA.id,
    });
    updateItem(t.db, t.ctx, item.id, {
      version: item.version,
      locationId: shelfB.id,
      conditionNote: 'Small scratch on roof',
      equipment: { weightG: 142, resistorWheels: true },
    });
    addValuation(t.db, t.ctx, item.id, {
      kind: 'replacement',
      amountMinor: 4500,
      asOfOn: '2026-11-01',
      source: 'msrp',
    });
    changeItemStatus(t.db, t.ctx, item.id, {
      to: 'sold',
      version: getItem(t.db, t.collectionId, item.id).version,
      reason: 'Sold at the show',
    });
    deleteItem(t.db, t.ctx, item.id);
    restoreItem(t.db, t.ctx, item.id);

    const history = itemHistory(t.db, t.collectionId, item.id);
    expect(history.map((h) => h.title)).toEqual([
      'Restored from the trash',
      'Moved to the trash',
      'Owned → Sold',
      'Replacement value added',
      'Edited',
      'Added as owned',
    ]);
    const edit = history.find((h) => h.kind === 'edited');
    expect(edit?.who).toBe('Test User');
    expect(edit?.lines).toEqual(
      expect.arrayContaining([
        'Location: Shelf A → Shelf B',
        'Condition note: "Small scratch on roof"',
        'Weight: 5.01 oz',
        'Resistor wheels: no → yes',
      ]),
    );
    // Weights read in the collection's units.
    t.db.update(collections).set({ units: 'metric' }).where(eq(collections.id, t.collectionId)).run();
    const metric = itemHistory(t.db, t.collectionId, item.id).find((h) => h.kind === 'edited');
    expect(metric?.lines).toContain('Weight: 142 g');
    expect(history.find((h) => h.kind === 'value')?.lines).toEqual(['$45.00']);
    expect(history.find((h) => h.kind === 'status')?.lines).toContain('Sold at the show');
    // The status change is not repeated as an edit.
    expect(history.filter((h) => h.kind === 'edited')).toHaveLength(1);
  });

  it('shows expected-date changes once, and names the token that suggested a date', () => {
    const t = setup();
    const item = createItem(t.db, t.ctx, {
      category: 'locomotive',
      name: 'SD70ACe',
      status: 'preordered',
      eta: { on: '2027-01-01', precision: 'quarter' },
    });
    updateItem(t.db, t.ctx, item.id, { version: item.version, eta: { on: '2027-04-01', precision: 'quarter' } });
    suggestEta(t.db, { ...t.ctx, actor: { kind: 'token', userId: t.userId, tokenId: null } }, item.id, {
      expected: 'Q3 2027',
    });

    const history = itemHistory(t.db, t.collectionId, item.id);
    expect(history.filter((h) => h.kind === 'eta' || h.kind === 'edited')).toEqual([
      expect.objectContaining({ kind: 'eta', title: 'Pushed back', lines: ['Q1 2027 → Q2 2027'] }),
    ]);
    expect(history[0]).toMatchObject({
      kind: 'suggestion',
      title: 'New expected date suggested',
      who: 'Test User (an API token)',
      lines: ['Q3 2027'],
    });
  });
});
