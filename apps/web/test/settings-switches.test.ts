// Settings → Admin sends only the install-wide switches changed in the form.

import { describe, expect, it } from 'vitest';
import { changedSwitches, sendingTurnedOff } from '../src/pages/SettingsPage.tsx';

describe('changedSwitches', () => {
  it('leaves out switches the form did not change, so a stale form cannot turn them back', () => {
    // Loaded with update checks on; someone else has turned them off since. Saving a catalog
    // change from this form must not send updateCheck at all.
    const loaded = { onlineLookup: false, catalogLookup: false, catalogSubmit: false, updateCheck: true };
    expect(changedSwitches(loaded, { ...loaded, catalogLookup: true })).toEqual({ catalogLookup: true });
    expect(changedSwitches(loaded, loaded)).toEqual({});
  });
});

describe('sendingTurnedOff', () => {
  const sent = { catalogLookup: true, catalogSubmit: true, catalogSent: true };
  it('is true when either switch turns sending off on an install that has sent before', () => {
    expect(sendingTurnedOff(sent, true, false)).toBe(true);
    expect(sendingTurnedOff(sent, false, true)).toBe(true);
    expect(sendingTurnedOff(sent, true, true)).toBe(false);
  });
  it('is false when nothing was ever sent, or sending was already off', () => {
    expect(sendingTurnedOff({ ...sent, catalogSent: false }, true, false)).toBe(false);
    expect(sendingTurnedOff({ ...sent, catalogSubmit: false }, true, false)).toBe(false);
  });
});
