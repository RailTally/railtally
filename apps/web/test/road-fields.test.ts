// Road fields on the item form (Codex adversarial review 2026-12-09, batch 7): offered for a new
// item and for drafts, wishlist and preorders, but not once a modification has changed them,
// even when Undo has put the item back to preordered.

import { describe, expect, it } from 'vitest';
import { roadFieldsEditable } from '../src/lib/items.ts';

describe('road fields on the item form', () => {
  it('follows the status, and the server when a modification has taken over', () => {
    expect(roadFieldsEditable(null)).toBe(true);
    expect(roadFieldsEditable({ status: 'preordered', roadLocked: false })).toBe(true);
    expect(roadFieldsEditable({ status: 'owned', roadLocked: true })).toBe(false);
    expect(roadFieldsEditable({ status: 'preordered', roadLocked: true })).toBe(false);
  });
});
