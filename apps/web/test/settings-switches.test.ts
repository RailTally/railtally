// Settings → Admin sends only the install-wide switches changed in the form.

import { describe, expect, it } from 'vitest';
import { changedSwitches } from '../src/pages/SettingsPage.tsx';

describe('changedSwitches', () => {
  it('leaves out switches the form did not change, so a stale form cannot turn them back', () => {
    // Loaded with update checks on; someone else has turned them off since. Saving a catalog
    // change from this form must not send updateCheck at all.
    const loaded = { onlineLookup: false, catalogLookup: false, catalogSubmit: false, updateCheck: true };
    expect(changedSwitches(loaded, { ...loaded, catalogLookup: true })).toEqual({ catalogLookup: true });
    expect(changedSwitches(loaded, loaded)).toEqual({});
  });
});
