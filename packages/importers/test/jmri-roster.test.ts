import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { JmriFileError, readJmriRoster } from '../src/jmri-roster.ts';
import { parseXml, XmlError } from '../src/xml.ts';

const FIXTURE = join(import.meta.dirname, '..', '..', '..', 'test-fixtures', 'jmri', 'roster');
const read = (name: string) => readFileSync(join(FIXTURE, name), 'utf8');

describe('XML reader', () => {
  it('reads elements, attributes, text and entities, and skips comments and a DOCTYPE', () => {
    const el = parseXml(
      '<?xml version="1.0"?>\n<!DOCTYPE a SYSTEM "/x.dtd" [<!ENTITY e "boom">]>\n<!-- hi --><a x="1 &amp; 2" y=\'q\'><b>Tom &lt;3 &#65;&#x42;</b><c/><![CDATA[<raw>]]></a>',
    );
    expect(el.name).toBe('a');
    expect(el.attrs).toEqual({ x: '1 & 2', y: 'q' });
    expect(el.children.map((c) => c.name)).toEqual(['b', 'c']);
    expect(el.children[0]?.text).toBe('Tom <3 AB');
    expect(el.text).toBe('<raw>');
  });

  it('refuses broken XML and never expands custom entities', () => {
    expect(() => parseXml('<a><b></a>')).toThrow(XmlError);
    expect(() => parseXml('<a>')).toThrow(XmlError);
    expect(parseXml('<a>&e;</a>').text).toBe('&e;');
  });
});

describe('JMRI roster reader', () => {
  it('reads the roster index (real JMRI 5.16 file, sanitized)', () => {
    const roster = readJmriRoster(read('roster.xml'));
    expect(roster.kind).toBe('index');
    expect(roster.jmriVersion).toMatch(/^5\.16/);
    expect(roster.entries).toHaveLength(9);
    const gp40 = roster.entries.find((e) => e.id === 'NS-3052');
    expect(gp40).toMatchObject({
      fileName: 'NS_3052.xml',
      roadName: 'Norfolk Southern',
      roadNumber: '3052',
      mfg: 'Atlas',
      model: 'EMD GP40-2',
      owner: 'Sample Owner',
      comment: null,
      dccAddress: 3052,
      longAddress: true,
      decoderModel: 'LokSound 5 nano DCC',
      decoderFamily: 'ESU LokSound 5',
    });
    expect(gp40?.functionLabels.F0).toBe('Lights');
    expect(gp40?.functionLabels.F2).toBe('Horn');
    expect(gp40?.dateUpdated).toBe('2025-11-26T20:54:52.651+00:00');
    // Kept for the round trip: the lockable flag on F2, the decoder's maxFnNum, the protocol.
    expect(gp40?.extra.functionlabels).toContainEqual(expect.objectContaining({ num: '2', lockable: 'false' }));
    expect(gp40?.extra.decoder).toMatchObject({ maxFnNum: '31' });
    expect(gp40?.extra.protocol).toBe('dcc_long');
    const usmc = roster.entries.find((e) => e.id === 'USMC-701');
    expect(usmc).toMatchObject({ decoderFamily: 'Paragon 4', decoderManufacturerId: 38, functionLabels: {} });
  });

  it('reads a single locomotive file and never keeps its CVs', () => {
    const roster = readJmriRoster(read('NS_911.xml'));
    expect(roster.kind).toBe('locomotive');
    const [e] = roster.entries;
    expect(e).toMatchObject({
      id: 'NS-911',
      roadNumber: '911',
      decoderManufacturerId: 151,
      decoderProductId: '16777370',
    });
    const json = JSON.stringify(e);
    expect(json).not.toMatch(/CVvalue|varValue|decoderDef/);
    expect(read('NS_911.xml')).toMatch(/CVvalue/); // the file does have some
  });

  it('keeps attribute pairs and roster groups apart', () => {
    const xml = `<locomotive-config><locomotive id="A-1" roadName="X" roadNumber="0042">
      <attributepairs>
        <keyvaluepair><key>RosterGroup:Yard</key><value>yes</value></keyvaluepair>
        <keyvaluepair><key>RailTally</key><value>0192abcd</value></keyvaluepair>
      </attributepairs></locomotive></locomotive-config>`;
    const [e] = readJmriRoster(xml).entries;
    expect(e).toMatchObject({ roadNumber: '0042', rosterGroups: ['Yard'], attributes: { RailTally: '0192abcd' } });
    expect(e?.dccAddress).toBeNull();
    expect(e?.longAddress).toBeNull();
  });

  it('says plainly when a file is not a roster', () => {
    expect(() => readJmriRoster('<operations-config/>')).toThrow(/doesn't look like a JMRI roster/);
    expect(() => readJmriRoster('not xml <')).toThrow(JmriFileError);
  });
});
