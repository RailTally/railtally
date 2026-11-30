import { userPreferences, users } from '@railtally/db/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { getPreferences, updatePreferences } from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

describe('user preferences', () => {
  it('start at defaults, save per person, and reset with null', () => {
    const { db, userId } = setup();
    const other = db.insert(users).values({ displayName: 'Other' }).returning().get();
    expect(getPreferences(db, userId)).toEqual({ 'items.column_order': {}, 'display.language': null });

    const order = { owned: ['road', 'displayName', 'manufacturerName'] };
    expect(updatePreferences(db, userId, { 'items.column_order': order })['items.column_order']).toEqual(order);
    // Saving again replaces the value.
    updatePreferences(db, userId, { 'items.column_order': { ...order, wishlist: ['priority'] } });
    expect(Object.keys(getPreferences(db, userId)['items.column_order'])).toEqual(['owned', 'wishlist']);
    // Someone else's are their own.
    expect(getPreferences(db, other.id)['items.column_order']).toEqual({});

    updatePreferences(db, userId, { 'items.column_order': null });
    expect(getPreferences(db, userId)['items.column_order']).toEqual({});
  });

  it('refuses unknown keys and bad shapes', () => {
    const { db, userId } = setup();
    expect(() => updatePreferences(db, userId, { 'theme.colour': 'red' })).toThrow();
    expect(() => updatePreferences(db, userId, { 'items.column_order': { owned: 'road' } })).toThrow();
  });

  it('keep a language RailTally has, and read a removed one as automatic', () => {
    const { db, userId } = setup();
    expect(updatePreferences(db, userId, { 'display.language': 'en' })['display.language']).toBe('en');
    expect(() => updatePreferences(db, userId, { 'display.language': 'xx' })).toThrow();
    expect(updatePreferences(db, userId, { 'display.language': null })['display.language']).toBeNull();
    // A language that was stored and later dropped from RailTally falls back to automatic.
    db.insert(userPreferences).values({ userId, key: 'display.language', value: 'tlh' }).run();
    expect(getPreferences(db, userId)['display.language']).toBeNull();
  });
});
