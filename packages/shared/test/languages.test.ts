import { describe, expect, it } from 'vitest';
import { LANGUAGES, pickLanguage } from '../src/index.ts';

describe('pickLanguage', () => {
  it('matches exactly, then by base language, in the browser order', () => {
    expect(pickLanguage(['en-US', 'de'])).toBe('en');
    expect(pickLanguage(['EN'])).toBe('en');
  });

  it('falls back to English', () => {
    expect(pickLanguage([])).toBe('en');
    expect(pickLanguage(['xx-YY'])).toBe('en');
  });

  it('lists English first, each name in its own language', () => {
    expect(LANGUAGES[0]).toEqual({ code: 'en', name: 'English' });
    expect(new Set(LANGUAGES.map((l) => l.code)).size).toBe(LANGUAGES.length);
  });
});
