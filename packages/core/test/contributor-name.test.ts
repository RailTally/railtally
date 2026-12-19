import { describe, expect, it } from 'vitest';
import { checkContributorName } from '../src/contributor-name.ts';

describe('checkContributorName', () => {
  it('tidies a name and gives one comparison key for look-alikes', () => {
    const a = checkContributorName('  Ben   R. ');
    const b = checkContributorName('bén-r');
    expect(a).toMatchObject({ ok: true, name: 'Ben R.' });
    expect(b.ok && a.ok && a.norm === b.norm).toBe(true);
  });
  it('refuses empty, short and long names', () => {
    expect(checkContributorName('   ')).toEqual({ ok: false, problem: 'empty' });
    expect(checkContributorName('B')).toEqual({ ok: false, problem: 'short' });
    expect(checkContributorName('!!!')).toEqual({ ok: false, problem: 'short' });
    expect(checkContributorName('x'.repeat(41))).toEqual({ ok: false, problem: 'long' });
  });
  it('refuses other writing systems with their own reason, not as too short', () => {
    for (const bad of ['鉄道太郎', 'Алексей', 'Sam 鉄道', 'José Ñandú ok'].slice(0, 3))
      expect(checkContributorName(bad)).toEqual({ ok: false, problem: 'script' });
    expect(checkContributorName('José Ñandú')).toMatchObject({ ok: true });
  });
  it('refuses web and email addresses', () => {
    for (const bad of ['me@example.com', 'https://x.test', 'www.sam', 'sam.com'])
      expect(checkContributorName(bad)).toEqual({ ok: false, problem: 'link' });
  });
  it('keeps staff-looking names for the staff', () => {
    for (const bad of ['Admin', 'The RailTally catalog team', 'RailTally Sam', 'ANONYMOUS', 'Catalog  Team'])
      expect(checkContributorName(bad)).toEqual({ ok: false, problem: 'reserved' });
  });
  it('removes control characters', () => {
    expect(checkContributorName('Sam\u0000\u0007 Lee')).toMatchObject({ ok: true, name: 'Sam Lee' });
  });
});
