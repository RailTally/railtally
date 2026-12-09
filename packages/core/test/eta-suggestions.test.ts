import { afterEach, describe, expect, it } from 'vitest';
import {
  acceptEtaSuggestion,
  createItem,
  dismissEtaSuggestion,
  getItem,
  itemHistory,
  listItemSummaries,
  slipCounts,
  suggestEta,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const preorder = (t: ReturnType<typeof setup>) =>
  createItem(t.db, t.ctx, {
    category: 'locomotive',
    name: 'SD70ACe',
    status: 'preordered',
    eta: { on: '2027-04-01', precision: 'quarter' },
  });

describe('suggested preorder dates', () => {
  it('shows a suggestion on the item until it is accepted, which records a push-back', () => {
    const t = setup();
    const item = preorder(t);
    const { suggestion } = suggestEta(t.db, t.ctx, item.id, {
      expected: 'Q3 2027',
      sourceUrl: 'https://example.com/schedule',
      note: 'Maker says delayed',
    });
    expect(suggestion).toMatchObject({ etaOn: '2027-07-01', etaPrecision: 'quarter', label: 'Q3 2027' });
    const row = listItemSummaries(t.db, t.collectionId, { status: ['preordered'] })[0];
    expect(row?.etaSuggestion).toMatchObject({ label: 'Q3 2027', sourceUrl: 'https://example.com/schedule' });

    acceptEtaSuggestion(t.db, t.ctx, suggestion?.id as string);
    expect(getItem(t.db, t.collectionId, item.id)).toMatchObject({ etaOn: '2027-07-01', etaPrecision: 'quarter' });
    expect(slipCounts(t.db, t.collectionId, [item.id]).get(item.id)).toBe(1);
    expect(listItemSummaries(t.db, t.collectionId, { status: ['preordered'] })[0]?.etaSuggestion).toBeNull();
    expect(() => acceptEtaSuggestion(t.db, t.ctx, suggestion?.id as string)).toThrow(/already handled/);
  });

  it('keeps one open suggestion per item, ignores the same date, and can be dismissed', () => {
    const t = setup();
    const item = preorder(t);
    expect(suggestEta(t.db, t.ctx, item.id, { expected: '2027-Q2' }).unchanged).toBe(true);
    suggestEta(t.db, t.ctx, item.id, { expected: 'September 2027' });
    const second = suggestEta(t.db, t.ctx, item.id, { expected: 'December 2027' }).suggestion;
    expect(listItemSummaries(t.db, t.collectionId, {})[0]?.etaSuggestion?.label).toBe('December 2027');
    dismissEtaSuggestion(t.db, t.ctx, second?.id as string);
    expect(listItemSummaries(t.db, t.collectionId, {})[0]?.etaSuggestion).toBeNull();
    expect(getItem(t.db, t.collectionId, item.id).etaOn).toBe('2027-04-01');
  });

  it('a newer suggestion replaces a waiting one, which stays in the history marked replaced (Codex adversarial review 2026-12-09, batch 7)', () => {
    const t = setup();
    const item = preorder(t);
    const first = suggestEta(t.db, t.ctx, item.id, { expected: 'September 2027' });
    expect(first.replaced).toBe(0);
    const second = suggestEta(t.db, t.ctx, item.id, { expected: 'December 2027' });
    expect(second.replaced).toBe(1);
    expect(() => dismissEtaSuggestion(t.db, t.ctx, first.suggestion?.id as string)).toThrow(/already handled/);
    const titles = itemHistory(t.db, t.collectionId, item.id)
      .filter((h) => h.kind === 'suggestion')
      .map((h) => h.title);
    expect(titles).toContain('Suggested date replaced by a newer suggestion');
    expect(titles).not.toContain('Suggested date dismissed');
  });

  it('only takes readable dates for preordered items', () => {
    const t = setup();
    const item = preorder(t);
    expect(() => suggestEta(t.db, t.ctx, item.id, { expected: 'soon-ish' })).toThrow(/can read/);
    const owned = createItem(t.db, t.ctx, { category: 'locomotive', name: 'GP9', status: 'owned' });
    expect(() => suggestEta(t.db, t.ctx, owned.id, { expected: 'Q3 2027' })).toThrow(/preordered/);
  });
});
