import { roadNameSuccessions } from '@railtally/db/schema';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyRoadLookup,
  createReference,
  findRoadInList,
  getReference,
  parseRoadCandidates,
  resolveReference,
  successorIds,
  type WdEntity,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const item = (id: string) => ({ mainsnak: { datavalue: { value: { id } } } });
const time = (t: string) => ({ mainsnak: { datavalue: { value: { time: t } } } });

// The shape of Wikidata's wbgetentities answer, cut down to what the lookup reads.
const PBR: WdEntity = {
  id: 'Q23134064',
  labels: { en: { value: 'Patapsco and Back Rivers Railroad' } },
  descriptions: { en: { value: 'class III switching and terminal railroad' } },
  claims: { P1471: [{ mainsnak: { datavalue: { value: 'PBR' } } }], P17: [item('Q30')] },
};
const WM: WdEntity = {
  id: 'Q1426035',
  labels: { en: { value: 'Western Maryland Railway' } },
  claims: {
    P1471: [
      { mainsnak: { datavalue: { value: 'wm' } } },
      { mainsnak: { datavalue: { value: 'not a mark!' } } },
      { rank: 'deprecated', mainsnak: { datavalue: { value: 'XX' } } },
    ],
    P17: [item('Q30')],
    P571: [time('+1852-01-01T00:00:00Z')],
    P576: [time('+1983-05-01T00:00:00Z')],
    P1366: [item('Q1068478')],
  },
};

describe('road name lookup', () => {
  it('reads marks, country, years and successors from Wikidata', () => {
    expect(successorIds([PBR, WM])).toEqual(['Q1068478']);
    const [pbr, wm] = parseRoadCandidates([PBR, WM, { id: 'Q1' }], { Q1068478: 'Chessie System' });
    expect(pbr).toEqual({
      qid: 'Q23134064',
      name: 'Patapsco and Back Rivers Railroad',
      description: 'class III switching and terminal railroad',
      marks: ['PBR'],
      country: 'US',
      fromYear: null,
      toYear: null,
      successors: [],
    });
    expect(wm).toMatchObject({
      marks: ['WM'],
      fromYear: 1852,
      toYear: 1983,
      successors: [{ qid: 'Q1068478', name: 'Chessie System' }],
    });
  });

  it('renames to the official name, keeps your spelling, fills details and links the seed', () => {
    const { db, ctx, collectionId } = setup();
    const mine = createReference(db, ctx, 'road_name', { name: 'Patapsco and Back Rivers', kind: 'regional' });
    const [pbr] = parseRoadCandidates([PBR]);
    if (!pbr) throw new Error('no candidate');
    const { road } = applyRoadLookup(db, ctx, mine.id, mine.version, pbr);
    expect(road).toMatchObject({
      name: 'Patapsco and Back Rivers Railroad',
      aliases: ['Patapsco and Back Rivers'],
      reportingMark: 'PBR',
      country: 'US',
      kind: 'regional', // your choice, untouched
      globalKey: 'road:wd-q23134064',
    });
    // Your old spelling still finds it (a re-import of the same sheet matches).
    expect(resolveReference(db, collectionId, 'road_name', 'Patapsco and Back Rivers')?.id).toBe(mine.id);
  });

  it('links the merger when the successor is in your list, and reports it when not', () => {
    const { db, ctx, collectionId } = setup();
    const wm = createReference(db, ctx, 'road_name', { name: 'Western Maryland', kind: 'class1' });
    const [cand] = parseRoadCandidates([WM], { Q1068478: 'Chessie System' });
    if (!cand) throw new Error('no candidate');
    expect(applyRoadLookup(db, ctx, wm.id, wm.version, cand)).toMatchObject({
      linked: [],
      notInList: ['Chessie System'],
    });

    const chessie = createReference(db, ctx, 'road_name', { name: 'Chessie System', kind: 'class1' });
    const again = getReference(db, collectionId, 'road_name', wm.id);
    expect(applyRoadLookup(db, ctx, wm.id, again.version, cand)).toMatchObject({ linked: ['Chessie System'] });
    expect(db.select().from(roadNameSuccessions).all()).toMatchObject([
      { predecessorId: wm.id, successorId: chessie.id, year: 1983, kind: 'merger' },
    ]);
  });

  it('refuses to make a duplicate: the railroad already in your list is named instead', () => {
    const { db, ctx, collectionId } = setup();
    const seeded = createReference(db, ctx, 'road_name', {
      name: 'Patapsco and Back Rivers Railroad',
      kind: 'shortline',
    });
    const mine = createReference(db, ctx, 'road_name', { name: 'P&BR', kind: 'regional' });
    const [pbr] = parseRoadCandidates([PBR]);
    if (!pbr) throw new Error('no candidate');
    expect(findRoadInList(db, collectionId, pbr)?.id).toBe(seeded.id);
    expect(() => applyRoadLookup(db, ctx, mine.id, mine.version, pbr)).toThrow(/already in your list/);
  });

  it('does not look up made-up or fantasy roads', () => {
    const { db, ctx } = setup();
    const usmc = createReference(db, ctx, 'road_name', { name: 'USMC', kind: 'fantasy' });
    const [pbr] = parseRoadCandidates([PBR]);
    if (!pbr) throw new Error('no candidate');
    expect(() => applyRoadLookup(db, ctx, usmc.id, usmc.version, pbr)).toThrow(/not looked up/);
  });
});

describe('reading an odd Wikidata answer (TS-7)', () => {
  it('skips what is not the expected type instead of failing', () => {
    const odd = {
      id: 'Q1',
      labels: { en: { value: 'Odd Railroad' } },
      descriptions: { en: { value: 12 } },
      claims: { P1471: 'WM', P17: [{ mainsnak: { datavalue: { value: null } } }], P571: [null] },
    } as unknown as WdEntity;
    expect(parseRoadCandidates([odd, { id: 'Q2', labels: { en: { value: 5 } } } as unknown as WdEntity])).toEqual([
      {
        qid: 'Q1',
        name: 'Odd Railroad',
        description: null,
        marks: [],
        country: null,
        fromYear: null,
        toYear: null,
        successors: [],
      },
    ]);
    expect(successorIds([{ id: 'Q3', claims: { P1366: [{ mainsnak: { datavalue: { value: null } } }] } }])).toEqual([]);
  });
});
