import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { readJmriRoster } from '../src/jmri-roster.ts';
import {
  addToJmriRosterIndex,
  editJmriRosterXml,
  jmriLocomotiveFile,
  type NewJmriLoco,
  readJmriRosterZip,
} from '../src/jmri-roster-write.ts';

const FIXTURE = join(import.meta.dirname, '..', '..', '..', 'test-fixtures', 'jmri', 'roster');
const read = (name: string) => readFileSync(join(FIXTURE, name), 'utf8');

/** Lines in b that aren't in a (order kept), to show exactly what an edit touched. */
const added = (a: string, b: string) => {
  const before = new Set(a.split('\n'));
  return b.split('\n').filter((l) => !before.has(l));
};

const newLoco: NewJmriLoco = {
  id: 'NS-1234',
  fileName: 'NS_1234.xml',
  roadName: 'Norfolk Southern',
  roadNumber: '01234',
  mfg: 'Kato',
  model: 'EMD SD70ACe',
  owner: null,
  dccAddress: 1234,
  longAddress: true,
  decoderFamily: 'ESU LokSound 5',
  functionLabels: { F2: 'Horn', F0: 'Headlight' },
  railtallyId: '0192f000-0000-7000-8000-000000000001',
};

describe('editing JMRI roster files', () => {
  it('changes only the lettering and the RailTally pair, keeping CVs and everything else', () => {
    const before = read('NS_911.xml');
    const { xml, changed } = editJmriRosterXml(
      before,
      new Map([['NS-911', { attrs: { roadNumber: '0911', model: 'EMD SD60E' }, railtallyId: 'item-1' }]]),
    );
    expect(changed).toEqual(['NS-911']);
    // Every CV line survives byte for byte.
    for (const line of before.split('\n').filter((l) => /CVvalue|varValue/.test(l))) expect(xml).toContain(line);
    const newLines = added(before, xml);
    expect(newLines.some((l) => l.includes('roadNumber="0911"') && l.includes('model="EMD SD60E"'))).toBe(true);
    expect(newLines.filter((l) => !l.includes('<locomotive ')).map((l) => l.trim())).toEqual([
      '<attributepairs>',
      '<keyvaluepair>',
      '<key>RailTally</key>',
      '<value>item-1</value>',
      '</keyvaluepair>',
      '</attributepairs>',
    ]);
    // The pair goes after the labels and before the CVs, where JMRI writes it.
    expect(xml.indexOf('<attributepairs>')).toBeLessThan(xml.indexOf('<values>'));
    const [e] = readJmriRoster(xml).entries;
    expect(e).toMatchObject({ roadNumber: '0911', model: 'EMD SD60E', attributes: { RailTally: 'item-1' } });
    expect(e?.functionLabels).toEqual(readJmriRoster(before).entries[0]?.functionLabels);
  });

  it('adds to existing attribute pairs, replaces its own pair, and leaves other locos alone', () => {
    const before = read('roster.xml');
    const once = editJmriRosterXml(before, new Map([['NS-6327', { railtallyId: 'a' }]])).xml;
    const twice = editJmriRosterXml(once, new Map([['NS-6327', { railtallyId: 'b' }]]));
    const roster = readJmriRoster(twice.xml).entries;
    const loco = roster.find((r) => r.id === 'NS-6327');
    expect(loco?.attributes).toMatchObject({ RailTally: 'b', LastOperated: expect.any(String) });
    expect(twice.xml.match(/<key>RailTally<\/key>/g)).toHaveLength(1);
    // Other entries are byte-identical.
    const other = (x: string) =>
      x.slice(x.indexOf('id="USN-100"'), x.indexOf('</locomotive>', x.indexOf('id="USN-100"')));
    expect(other(twice.xml)).toBe(other(before));
    // An edit that changes nothing reports nothing.
    expect(editJmriRosterXml(twice.xml, new Map([['NS-6327', { railtallyId: 'b' }]])).changed).toEqual([]);
  });

  it('escapes values and ignores IDs that are not in the file', () => {
    const { xml, changed } = editJmriRosterXml(
      read('roster.xml'),
      new Map([
        ['NS-3052', { attrs: { roadName: 'Norfolk & "Southern"' } }],
        ['NOPE', { railtallyId: 'x' }],
      ]),
    );
    expect(changed).toEqual(['NS-3052']);
    expect(readJmriRoster(xml).entries.find((e) => e.id === 'NS-3052')?.roadName).toBe('Norfolk & "Southern"');
  });
});

describe('new JMRI locos', () => {
  it('edits the real attribute, never text inside another quoted value (Codex adversarial review 2026-12-09, batch 5)', () => {
    const xml = `<roster><locomotive id="A1" comment='was roadNumber="001" id="B2"' roadNumber="001" /></roster>`;
    const r = editJmriRosterXml(
      xml,
      new Map([
        ['A1', { attrs: { roadNumber: '002' } }],
        ['B2', { attrs: { roadNumber: '003' } }],
      ]),
    );
    expect(r.changed).toEqual(['A1']);
    expect(r.xml).toBe(
      `<roster><locomotive id="A1" comment='was roadNumber="001" id="B2"' roadNumber="002" /></roster>`,
    );
  });

  it('writes a loco file JMRI can read back, with no CVs', () => {
    const file = jmriLocomotiveFile(newLoco);
    expect(file).not.toMatch(/CVvalue/);
    const [e] = readJmriRoster(file).entries;
    expect(e).toMatchObject({
      id: 'NS-1234',
      roadNumber: '01234',
      dccAddress: 1234,
      longAddress: true,
      decoderFamily: 'ESU LokSound 5',
      functionLabels: { F0: 'Headlight', F2: 'Horn' },
      attributes: { RailTally: newLoco.railtallyId },
    });
  });

  it('adds new locos to roster.xml', () => {
    const xml = addToJmriRosterIndex(read('roster.xml'), [newLoco]);
    const ids = readJmriRoster(xml).entries.map((e) => e.id);
    expect(ids).toHaveLength(10);
    expect(ids.at(-1)).toBe('NS-1234');
  });
  it('adds to an empty roster written as <roster/> or <roster></roster> (L2 review D3)', () => {
    const base = read('roster.xml');
    for (const empty of ['<roster/>', '<roster></roster>']) {
      const xml = addToJmriRosterIndex(base.replace(/<roster>[\s\S]*<\/roster>/, empty), [newLoco]);
      expect([empty, readJmriRoster(xml).entries.map((e) => e.id)]).toEqual([empty, ['NS-1234']]);
    }
  });

  it('puts the RailTally pair inside the locomotive on a one-line file, never in a comment (Codex review #29)', () => {
    const oneLine =
      '<?xml version="1.0"?><roster-config><roster><locomotive id="NS-1234" fileName="NS_1234.xml"><values><CVvalue name="1" value="3"/></values></locomotive></roster></roster-config>';
    const { xml } = editJmriRosterXml(oneLine, new Map([['NS-1234', { railtallyId: 'item-9' }]]));
    expect(xml.indexOf('<locomotive')).toBeLessThan(xml.indexOf('<key>RailTally</key>'));
    expect(xml.indexOf('<key>RailTally</key>')).toBeLessThan(xml.indexOf('<values>'));
    expect(xml).toContain('<CVvalue name="1" value="3"/>');
    // A commented-out attribute block doesn't take the pair.
    const commented = oneLine.replace('<values>', '<!-- <attributepairs></attributepairs> --><values>');
    const after = editJmriRosterXml(commented, new Map([['NS-1234', { railtallyId: 'item-9' }]])).xml;
    expect(after).toContain('<!-- <attributepairs></attributepairs> -->');
    expect(readJmriRoster(after).entries[0]?.attributes).toMatchObject({ RailTally: 'item-9' });
  });

  it('changes the live RailTally value, not one in a comment between key and value (Codex review of bef390f)', () => {
    const file = jmriLocomotiveFile({ ...newLoco, railtallyId: 'old' }).replace(
      /(<key>RailTally<\/key>)(\s*)(<value>)/,
      '$1$2<!-- <value>stale</value> -->$2$3',
    );
    const { xml } = editJmriRosterXml(file, new Map([['NS-1234', { railtallyId: 'new' }]]));
    expect(xml).toContain('<!-- <value>stale</value> -->');
    expect(readJmriRoster(xml).entries[0]?.attributes).toMatchObject({ RailTally: 'new' });
    // A comment inside the value itself stays too.
    const inside = jmriLocomotiveFile({ ...newLoco, railtallyId: 'old' }).replace(
      '<value>old</value>',
      '<value>old<!-- note --></value>',
    );
    const out = editJmriRosterXml(inside, new Map([['NS-1234', { railtallyId: 'new' }]])).xml;
    expect(out).toContain('<value>new<!-- note --></value>');
    // Comment-like text inside CDATA is not a comment (Codex review of 9dc0fd8).
    const cdata = jmriLocomotiveFile({ ...newLoco, railtallyId: 'old' }).replace(
      '<value>old</value>',
      '<value><![CDATA[a <!-- b]]><!-- real --></value>',
    );
    const out2 = editJmriRosterXml(cdata, new Map([['NS-1234', { railtallyId: 'new' }]])).xml;
    expect(out2).toContain('<value>new<!-- real --></value>');
  });

  it('keeps a comment beside an empty <attributepairs />, and adds new locos outside comments (Antigravity review of bef390f)', () => {
    const file =
      '<roster-config><roster><locomotive id="NS-1234" fileName="NS_1234.xml">\n  <!-- keep --><attributepairs />\n</locomotive></roster></roster-config>';
    const { xml } = editJmriRosterXml(file, new Map([['NS-1234', { railtallyId: 'item-1' }]]));
    expect(xml).toContain('<!-- keep --><attributepairs>');
    expect(readJmriRoster(xml).entries[0]?.attributes).toMatchObject({ RailTally: 'item-1' });
    const index = '<roster-config>\n  <roster>\n  </roster>\n  <!-- </roster> -->\n</roster-config>';
    const added = addToJmriRosterIndex(index, [newLoco]);
    expect(added).toContain('<!-- </roster> -->');
    expect(readJmriRoster(added).entries.map((e) => e.id)).toEqual(['NS-1234']);
  });

  it('adds the RailTally pair inside one-line attribute pairs, not before them (L2 review D3)', () => {
    const one = jmriLocomotiveFile({ ...newLoco, railtallyId: '' }).replace(
      /<attributepairs>[\s\S]*?<\/attributepairs>/,
      '<attributepairs></attributepairs>',
    );
    const { xml } = editJmriRosterXml(one, new Map([['NS-1234', { railtallyId: 'item-9' }]]));
    expect(xml.indexOf('<attributepairs>')).toBeLessThan(xml.indexOf('<key>RailTally</key>'));
    expect(readJmriRoster(xml).entries[0]?.attributes).toMatchObject({ RailTally: 'item-9' });
  });
});

describe('reading a zipped roster folder', () => {
  it('finds roster.xml and the loco files beside it, ignoring photos and backups', () => {
    const zip = zipSync({
      'roster/roster.xml': strToU8(read('roster.xml')),
      'roster/NS_911.xml': strToU8(read('NS_911.xml')),
      'roster/NS_911.xml.bak': strToU8('old'),
      'roster/NS_3052.jpg': new Uint8Array([1, 2, 3]),
      'roster/consist/wifiConsist.xml': strToU8('<consist-roster-config/>'),
    });
    const folder = readJmriRosterZip(zip);
    expect(folder.indexPath).toBe('roster/roster.xml');
    expect([...folder.locoFiles.keys()]).toEqual(['NS_911.xml']);
    expect(() => readJmriRosterZip(zipSync({ 'a.xml': strToU8('<x/>') }))).toThrow(/No roster.xml/);
    expect(() => readJmriRosterZip(new Uint8Array([1, 2, 3]))).toThrow(/isn't a zip/);
    expect(folder.locoDir).toBe('roster/');
  });

  it('also reads a whole profile: roster.xml at the top, loco files in roster/ (L2 review D1)', () => {
    const zip = zipSync({
      'My_JMRI/roster.xml': strToU8(read('roster.xml')),
      'My_JMRI/ProfileConfig.xml': strToU8('<profile/>'),
      'My_JMRI/roster/NS_911.xml': strToU8(read('NS_911.xml')),
      'My_JMRI/roster/NS_911.xml.bak': strToU8('old'),
    });
    const folder = readJmriRosterZip(zip);
    expect(folder.indexPath).toBe('My_JMRI/roster.xml');
    expect(folder.locoDir).toBe('My_JMRI/roster/');
    expect([...folder.locoFiles.entries()].map(([name, f]) => [name, f.path])).toEqual([
      ['NS_911.xml', 'My_JMRI/roster/NS_911.xml'],
    ]);
  });
});
