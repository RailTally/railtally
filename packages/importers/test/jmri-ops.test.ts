import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  editJmriOpsXml,
  emptyJmriOpsFile,
  JmriFileError,
  type JmriOpsEdit,
  type NewJmriOpsCar,
  readJmriOps,
  readJmriOpsSettings,
  readJmriOpsZip,
} from '../src/index.ts';

const dir = new URL('../../../test-fixtures/jmri/operations/', import.meta.url);
const cars = readFileSync(new URL('OperationsCarRoster.xml', dir), 'utf8');
const engines = readFileSync(new URL('OperationsEngineRoster.xml', dir), 'utf8');
const settings = readFileSync(new URL('Operations.xml', dir), 'utf8');

describe('reading Operations files', () => {
  it('reads cars with their fields, keeping the rest for the round trip', () => {
    const f = readJmriOps(cars);
    expect(f.kind).toBe('car');
    expect(f.jmriVersion).toBe('5.16+R909e15189e');
    expect(f.entries).toHaveLength(7);
    const aesx = f.entries.find((e) => e.id === 'AESX04533');
    expect(aesx?.roadNumber).toBe('04533'); // leading zero kept
    expect(aesx?.length).toBe(50);
    expect(aesx?.weightOz).toBe(1.4);
    const ns = f.entries.find((e) => e.id === 'NS76430');
    expect(ns).toMatchObject({ built: '6-77', owner: 'Club', comment: 'Brake wheel loose', type: 'HopCoal' });
    expect(ns?.extra).toMatchObject({ locationId: '12', secLocationId: '12s3', load: 'L', moves: '17' });
    const ic = f.entries.find((e) => e.id === 'IC910300');
    expect(ic?.group).toBe('Grain Block');
    // The ID isn't always road + number (older JMRI); the road and number fields are what count.
    const bo = f.entries.find((e) => e.roadNumber === '281234');
    expect(bo).toMatchObject({ id: 'Baltimore & Ohio 281234', roadName: 'B&O' });
  });

  it('reads engines (model, consist; no model weight)', () => {
    const f = readJmriOps(engines);
    expect(f.kind).toBe('engine');
    expect(f.entries.map((e) => e.id)).toEqual(['NS3052', 'OTTX5072']);
    expect(f.entries[0]).toMatchObject({
      model: 'GP40',
      type: 'Diesel',
      length: 59,
      weightOz: null,
      group: 'Road Pair',
    });
    expect(f.entries[0]?.extra.hp).toBe('3000');
  });

  it('reads the scale and length unit from Operations.xml', () => {
    expect(readJmriOpsSettings(settings)).toEqual({ scale: 2, lengthUnit: 'feet' });
    expect(readJmriOpsSettings(settings.replace('Feet', 'Meter'))).toEqual({ scale: 2, lengthUnit: 'meters' });
    expect(readJmriOpsSettings('<nope/>')).toEqual({ scale: null, lengthUnit: null });
  });

  it('refuses other files', () => {
    expect(() => readJmriOps('<roster-config><roster/></roster-config>')).toThrow(JmriFileError);
    expect(() => readJmriOps('not xml <')).toThrow(JmriFileError);
  });

  it('reads a zip of the operations folder, ignoring JMRI backups', () => {
    const zip = zipSync({
      'operations/OperationsCarRoster.xml': strToU8(cars),
      'operations/OperationsEngineRoster.xml': strToU8(engines),
      'operations/Operations.xml': strToU8(settings),
      'operations/backups/2026_11_29/OperationsCarRoster.xml': strToU8('<old/>'),
      'operations/OperationsTrainRoster.xml': strToU8('<trains/>'),
    });
    const folder = readJmriOpsZip(zip);
    expect(folder.cars?.path).toBe('operations/OperationsCarRoster.xml');
    expect(folder.cars?.text).toBe(cars);
    expect(folder.engines?.path).toBe('operations/OperationsEngineRoster.xml');
    expect(folder.settings?.path).toBe('operations/Operations.xml');
    expect(() => readJmriOpsZip(zipSync({ 'a.txt': strToU8('x') }))).toThrow(/No Operations files/);
    expect(() => readJmriOpsZip(strToU8('not a zip'))).toThrow(JmriFileError);
  });
});

describe('Operations files: Codex review 2026-12-08', () => {
  it('never edits a commented-out car (#29)', () => {
    const line = /<car id="NS76430"[^>]*\/>/.exec(cars)?.[0] as string;
    // The same car commented out above the real one.
    const withComment = cars.replace(line, `<!-- ${line} -->\n    ${line}`);
    const { xml, changed } = editJmriOpsXml(
      withComment,
      'car',
      new Map<string, JmriOpsEdit>([['NS76430', { attrs: { roadNumber: '76431' } }]]),
    );
    expect(changed).toEqual(['NS76430']);
    // The comment is untouched; the real car changed.
    expect(xml).toContain(`<!-- ${line} -->`);
    expect(xml).toContain('<car id="NS76430" roadName="NS" roadNumber="76431"');
    // A car only in a comment isn't there at all.
    const onlyComment = cars.replace(line, `<!-- ${line} -->`);
    expect(editJmriOpsXml(onlyComment, 'car', new Map([['NS76430', { attrs: { roadNumber: '1' } }]])).changed).toEqual(
      [],
    );
  });

  it('edits the roster entry the reader reads, never a nested look-alike or text inside a value (Codex adversarial review 2026-12-09, batch 5)', () => {
    const xml = [
      '<?xml version="1.0"?>',
      '<operations-config>',
      '  <extension><cars><car id="X1" roadNumber="9" /></cars></extension>',
      '  <cars>',
      `    <car id="X1" comment='old roadNumber="1" id="X2"' roadName="NS" roadNumber="1" />`,
      '  </cars>',
      '</operations-config>',
    ].join('\n');
    expect(readJmriOps(xml).entries.map((e) => [e.id, e.roadNumber])).toEqual([['X1', '1']]);
    const { xml: out, changed } = editJmriOpsXml(
      xml,
      'car',
      new Map<string, JmriOpsEdit>([
        ['X1', { attrs: { roadNumber: '2' } }],
        ['X2', { attrs: { roadNumber: '3' } }],
      ]),
    );
    expect(changed).toEqual(['X1']);
    expect(out).toContain('<extension><cars><car id="X1" roadNumber="9" /></cars></extension>');
    expect(out).toContain(`comment='old roadNumber="1" id="X2"' roadName="NS" roadNumber="2" />`);
    expect(readJmriOps(out).entries[0]?.roadNumber).toBe('2');

    // Adding goes into the same list (and the roads list beside it), never into a nested
    // look-alike <cars /> or <roads /> (Codex adversarial review of 3d6ade1).
    const nested = [
      '<operations-config>',
      '  <extension><roads /><cars /></extension>',
      '  <roads>',
      '    <road name="NS" />',
      '  </roads>',
      '  <cars>',
      '    <car id="X1" roadName="NS" roadNumber="1" />',
      '  </cars>',
      '</operations-config>',
    ].join('\n');
    const added: NewJmriOpsCar = {
      id: 'BN1',
      roadName: 'BN',
      roadNumber: '1',
      type: 'Boxcar',
      length: '40',
      color: null,
      weightOz: null,
      built: null,
    };
    const both = editJmriOpsXml(nested, 'car', new Map([['X1', { attrs: { roadNumber: '2' } }]]), [added]);
    expect(both.changed).toEqual(['X1', 'BN1']);
    expect(both.xml).toContain('<extension><roads /><cars /></extension>');
    expect(readJmriOps(both.xml).entries.map((e) => [e.id, e.roadNumber])).toEqual([
      ['X1', '2'],
      ['BN1', '1'],
    ]);
    expect(both.xml).toMatch(/<road name="NS" \/>\s*<road name="BN" \/>\s*<\/roads>/);

    // Nor inside a processing instruction (Codex review of ab81aa1).
    const withPi = nested.replace('<operations-config>', '<operations-config>\n  <?note <cars></cars>?>');
    const pi = editJmriOpsXml(withPi, 'car', new Map(), [added]);
    expect(pi.xml).toContain('<?note <cars></cars>?>');
    expect(readJmriOps(pi.xml).entries.map((e) => e.id)).toEqual(['X1', 'BN1']);
    // A comment opener inside an instruction, a real comment after it (Codex review of 8d11f63).
    const tricky = nested.replace('<operations-config>', '<operations-config>\n  <?note <!-- ?>\n  <!-- real -->');
    expect(readJmriOps(editJmriOpsXml(tricky, 'car', new Map(), [added]).xml).entries.map((e) => e.id)).toEqual([
      'X1',
      'BN1',
    ]);
  });

  it('takes all files from one operations folder, and refuses a zip with two (#30)', () => {
    const two = zipSync({
      'layoutA/operations/OperationsCarRoster.xml': strToU8(cars),
      'layoutB/operations/Operations.xml': strToU8(settings),
    });
    expect(() => readJmriOpsZip(two)).toThrow(/more than one JMRI operations folder/);
    // A settings file deeper down (a backup) isn't mixed in with the cars.
    const deeper = readJmriOpsZip(
      zipSync({
        'operations/OperationsCarRoster.xml': strToU8(cars),
        'operations/backups/old/Operations.xml': strToU8(settings),
      }),
    );
    expect(deeper.cars?.path).toBe('operations/OperationsCarRoster.xml');
    expect(deeper.settings).toBeNull();
  });
});

describe('editing Operations files', () => {
  it('changes only the attributes asked for, leaving every other byte', () => {
    const { xml, changed } = editJmriOpsXml(
      cars,
      'car',
      new Map<string, JmriOpsEdit>([
        ['NS76430', { attrs: { roadNumber: '76431', weight: '1.6' } }],
        ['missing', { attrs: { roadNumber: '1' } }],
      ]),
    );
    expect(changed).toEqual(['NS76430']);
    expect(xml).toContain(
      '<car id="NS76430" roadName="NS" roadNumber="76431" type="HopCoal" length="40" color="Black" weight="1.6" weightTons="72"',
    );
    // Same length difference as the two edited values, nothing else moved.
    expect(xml.replace('76431', '76430').replace('weight="1.6"', 'weight="0.9"')).toBe(cars);
  });

  it('adds new cars with their names added to JMRI lists', () => {
    const car: NewJmriOpsCar = {
      id: 'CSX123456',
      roadName: 'CSX',
      roadNumber: '123456',
      type: 'Gondola',
      length: '52',
      color: 'Black',
      weightOz: '1.5',
      built: null,
    };
    const { xml, changed } = editJmriOpsXml(cars, 'car', new Map(), [
      car,
      { ...car, id: 'NS76430', roadName: 'NS', roadNumber: '76430' }, // already in the file: left out
    ]);
    expect(changed).toEqual(['CSX123456']);
    expect(xml).toContain(
      '    <car id="CSX123456" roadName="CSX" roadNumber="123456" type="Gondola" length="52" color="Black" weight="1.5" moves="0" date="" selected="false" load="E" />\n  </cars>',
    );
    expect(xml).toContain('    <road name="CSX" />\n  </roads>');
    expect(xml).toContain('    <type name="Gondola" />\n  </types>');
    expect(xml).toContain('    <length value="52" />\n  </lengths>');
    expect(xml).not.toContain('<color name="Black" />\n    <color name="Black" />'); // already listed
    expect(readJmriOps(xml).entries).toHaveLength(8);
  });

  it('opens an empty <cars /> to add the first car', () => {
    const empty = cars.replace(/<cars>[\s\S]*<\/cars>/, '<cars />');
    const { xml } = editJmriOpsXml(empty, 'car', new Map(), [
      {
        id: 'X1',
        roadName: 'X',
        roadNumber: '1',
        type: 'Boxcar',
        length: '40',
        color: null,
        weightOz: null,
        built: null,
      },
    ]);
    expect(readJmriOps(xml).entries.map((e) => e.id)).toEqual(['X1']);
  });

  it('adds into one-line lists and knows single-quoted names (L2 review D3)', () => {
    const oneLine = cars
      .replace(/<cars>[\s\S]*<\/cars>/, '<cars></cars>')
      .replace(/<roads>[\s\S]*?<\/roads>/, "<roads><road name='CSX' /></roads>");
    const { xml } = editJmriOpsXml(oneLine, 'car', new Map(), [
      {
        id: 'CSX1',
        roadName: 'CSX',
        roadNumber: '1',
        type: 'Boxcar',
        length: '40',
        color: null,
        weightOz: null,
        built: null,
      },
    ]);
    // The car lands inside <cars>, not before it, and CSX isn't listed twice.
    expect(xml).toMatch(/<cars>\n\s+<car id="CSX1"[^>]*\/>\n\s*<\/cars>/);
    expect(xml.match(/<road name=/g) ?? []).toHaveLength(1);
    expect(readJmriOps(xml).entries.map((e) => e.id)).toEqual(['CSX1']);
  });

  it('edits engines and adds a new model name to the list', () => {
    const { xml, changed } = editJmriOpsXml(engines, 'engine', new Map([['NS3052', { attrs: { model: 'GP40-2' } }]]));
    expect(changed).toEqual(['NS3052']);
    expect(xml).toContain('model="GP40-2"');
    expect(xml).toContain('<model name="GP40" />\n    <model name="GP40-2" />');
  });

  it('keeps Windows line endings', () => {
    const crlf = cars.replace(/\n/g, '\r\n');
    const { xml } = editJmriOpsXml(crlf, 'car', new Map(), [
      {
        id: 'X1',
        roadName: 'X',
        roadNumber: '1',
        type: 'Boxcar',
        length: '40',
        color: null,
        weightOz: null,
        built: null,
      },
    ]);
    expect(xml.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('adds new engines with their model and type listed', () => {
    const { xml, changed } = editJmriOpsXml(engines, 'engine', new Map(), [
      { id: 'UP844', roadName: 'UP', roadNumber: '844', model: 'FEF-3', type: 'Steam', length: '115', built: null },
    ]);
    expect(changed).toEqual(['UP844']);
    const read = readJmriOps(xml);
    expect(read.entries.find((e) => e.id === 'UP844')).toMatchObject({ model: 'FEF-3', type: 'Steam', length: 115 });
    expect(xml).toContain('<model name="FEF-3" />');
    expect(xml).toContain('<type name="Steam" />');
  });

  it('starts empty car and engine files that JMRI-style readers accept', () => {
    for (const kind of ['car', 'engine'] as const) {
      const empty = emptyJmriOpsFile(kind);
      expect(readJmriOps(empty)).toMatchObject({ kind, entries: [] });
    }
    const { xml } = editJmriOpsXml(emptyJmriOpsFile('car'), 'car', new Map(), [
      {
        id: 'X1',
        roadName: 'X',
        roadNumber: '1',
        type: 'Boxcar',
        length: '40',
        color: 'Red',
        weightOz: '1.2',
        built: null,
      },
    ]);
    expect(readJmriOps(xml).entries.map((e) => e.id)).toEqual(['X1']);
    expect(xml).toContain('<roads>\n    <road name="X" />\n  </roads>');
  });
});
