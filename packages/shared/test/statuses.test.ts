import { describe, expect, it } from 'vitest';
import { GONE_STATUSES, HELD_STATUSES, ITEM_STATUSES } from '../src/enums.ts';

// One list of "gone from the collection" statuses, used by item status changes, mounts, pack
// costs and the JMRI export (TS-8). A new status must land in exactly one group, or this fails.
const NOT_YET_HELD = ['draft', 'wishlist', 'preordered'];

describe('item status groups', () => {
  it('puts every status in exactly one of not yet held, held, gone', () => {
    for (const status of ITEM_STATUSES) {
      const groups = [NOT_YET_HELD, HELD_STATUSES, GONE_STATUSES].filter((g) =>
        (g as readonly string[]).includes(status),
      );
      expect(groups, status).toHaveLength(1);
    }
    expect(GONE_STATUSES).toEqual(['sold', 'traded', 'given_away', 'lost', 'disposed']);
  });
});
