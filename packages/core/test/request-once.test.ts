// W12 (Codex review of ac40968): a write sent again after its reply was lost is answered with the
// first result instead of recording it twice; the same id with other details is refused.

import { afterEach, describe, expect, it } from 'vitest';
import { CoreError, createOrder, importTransferFileOnce, listOrderSummaries, onceByRequest } from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const ID = '01900000-0000-7000-8000-0000000000a1';
const order = {
  orderedOn: '2026-12-01',
  currency: 'USD',
  lines: [{ kind: 'parts', description: 'Trucks', quantity: 2, unitPriceMinor: 900 }],
};

describe('onceByRequest', () => {
  it('runs a request once and answers a repeat with the first result', () => {
    const { db, ctx, collectionId } = setup();
    const req = { id: ID, fingerprint: 'abc' };
    const first = onceByRequest(db, ctx, req, 'order', (d) => createOrder(d, ctx, order));
    const again = onceByRequest(db, ctx, req, 'order', (d) => createOrder(d, ctx, order));
    expect(again.id).toBe(first.id);
    expect(listOrderSummaries(db, collectionId, {})).toHaveLength(1);
  });

  it('refuses the same id with other details or for another kind, and a malformed id', () => {
    const { db, ctx, collectionId } = setup();
    onceByRequest(db, ctx, { id: ID, fingerprint: 'abc' }, 'order', (d) => createOrder(d, ctx, order));
    expect(() =>
      onceByRequest(db, ctx, { id: ID, fingerprint: 'other' }, 'order', (d) => createOrder(d, ctx, order)),
    ).toThrow(CoreError);
    expect(() =>
      onceByRequest(db, ctx, { id: ID, fingerprint: 'abc' }, 'sale', (d) => createOrder(d, ctx, order)),
    ).toThrow(CoreError);
    expect(() => onceByRequest(db, ctx, { id: 'nope', fingerprint: 'abc' }, 'order', () => 1)).toThrow(CoreError);
    expect(listOrderSummaries(db, collectionId, {})).toHaveLength(1);
  });

  it('names the first order when a changed retry is refused, so the page can open it', () => {
    const { db, ctx } = setup();
    const first = onceByRequest(db, ctx, { id: ID, fingerprint: 'abc' }, 'order', (d) => createOrder(d, ctx, order));
    try {
      onceByRequest(db, ctx, { id: ID, fingerprint: 'changed' }, 'order', (d) => createOrder(d, ctx, order));
      expect.unreachable();
    } catch (err) {
      expect((err as CoreError).details).toMatchObject({ alreadySaved: true, firstId: first.id });
    }
  });

  it('checks an items file inside the import, so two uploads at once add it only once', () => {
    const { db, ctx } = setup();
    let runs = 0;
    const run = () => ++runs;
    // Both uploads passed the early check while their photos were processed; the second to
    // reach the database finds the first one's note.
    expect(importTransferFileOnce(db, ctx, 'hash', false, run)).toEqual({ result: 1 });
    expect(importTransferFileOnce(db, ctx, 'hash', false, run)).toEqual({ importedAt: expect.any(Number) });
    expect(runs).toBe(1);
    expect(importTransferFileOnce(db, ctx, 'hash', true, run)).toEqual({ result: 2 });
  });

  it('keeps nothing when the write fails, so a corrected retry goes through', () => {
    const { db, ctx, collectionId } = setup();
    const req = { id: ID, fingerprint: 'abc' };
    expect(() => onceByRequest(db, ctx, req, 'order', (d) => createOrder(d, ctx, { lines: 'bad' }))).toThrow();
    onceByRequest(db, ctx, { id: ID, fingerprint: 'fixed' }, 'order', (d) => createOrder(d, ctx, order));
    expect(listOrderSummaries(db, collectionId, {})).toHaveLength(1);
  });

  it('just runs without an id', () => {
    const { db, ctx, collectionId } = setup();
    onceByRequest(db, ctx, undefined, 'order', (d) => createOrder(d, ctx, order));
    onceByRequest(db, ctx, undefined, 'order', (d) => createOrder(d, ctx, order));
    expect(listOrderSummaries(db, collectionId, {})).toHaveLength(2);
  });
});
