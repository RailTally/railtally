// seriesWaitingCars: the cars in a series sent to the community catalog that wait for review, so
// the series check can take their answers in before the series is sent (fix 5325494).

import { afterEach, describe, expect, it } from 'vitest';
import {
  createProduct,
  createReference,
  createSeriesEntry,
  deleteSeriesEntry,
  linkSeriesProduct,
  seriesSendPreview,
  seriesWaitingCars,
  setProductContents,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

describe('seriesWaitingCars', () => {
  it("lists cars waiting for review in live places, with a pack's waiting pieces, once each", () => {
    const { db, ctx, collectionId } = setup();
    const maker = createReference(db, ctx, 'manufacturer', { name: 'Test Atlas' });
    const states = createReference(db, ctx, 'series', { name: 'State cars', manufacturerId: maker.id });
    const product = (name: string) =>
      createProduct(db, ctx, { category: 'rolling_stock', name, manufacturerId: maker.id }).product.id;
    const sent = (id: string, submissionId: string) =>
      db.$client
        .prepare("update products set catalog_send_state = 'submitted', catalog_submission_id = ? where id = ?")
        .run(submissionId, id);

    const ohio = product('Ohio car');
    const maine = product('Maine car');
    const pack = product('Two-pack');
    const piece = product('Two-pack piece');
    const trashed = product('Trashed place car');
    setProductContents(db, ctx, pack, [{ childProductId: piece, quantity: 2 }]);
    sent(ohio, 'sub-ohio');
    sent(piece, 'sub-piece');
    sent(trashed, 'sub-trashed');

    const p14 = createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' });
    const p20 = createSeriesEntry(db, ctx, states.id, { number: '20', label: 'Maine' });
    const p21 = createSeriesEntry(db, ctx, states.id, { number: '21', label: 'Pack' });
    const p22 = createSeriesEntry(db, ctx, states.id, { number: '22', label: 'Gone' });
    linkSeriesProduct(db, ctx, p14.id, ohio);
    linkSeriesProduct(db, ctx, p20.id, maine);
    linkSeriesProduct(db, ctx, p21.id, pack);
    linkSeriesProduct(db, ctx, p22.id, trashed);
    deleteSeriesEntry(db, ctx, p22.id);

    expect(
      seriesWaitingCars(db, collectionId, states.id).sort((a, b) => a.submissionId.localeCompare(b.submissionId)),
    ).toEqual([
      { productId: ohio, submissionId: 'sub-ohio' },
      { productId: piece, submissionId: 'sub-piece' },
    ]);
    // The send preview marks the waiting car apart from the collection's own.
    const unlinked = seriesSendPreview(db, collectionId, states.id).unlinked;
    expect(unlinked.find((u) => u.productId === ohio)?.waiting).toBe(true);
    expect(unlinked.find((u) => u.productId === maine)?.waiting).toBe(false);
  });

  it('is empty for a series without cars', () => {
    const { db, ctx, collectionId } = setup();
    const empty = createReference(db, ctx, 'series', { name: 'Empty' });
    expect(seriesWaitingCars(db, collectionId, empty.id)).toEqual([]);
  });
});
