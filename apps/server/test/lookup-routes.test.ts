import { type RoadCandidate, setInstallSetting } from '@railtally/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createWikidataClient, LookupError, type WikidataClient } from '../src/wikidata.ts';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

const PBR: RoadCandidate = {
  qid: 'Q23134064',
  name: 'Patapsco and Back Rivers Railroad',
  description: 'class III switching and terminal railroad',
  marks: ['PBR'],
  country: 'US',
  fromYear: null,
  toYear: null,
  successors: [],
};

/** A stand-in for Wikidata that records what it was asked. */
function fakeWikidata(fail = false) {
  const asked: string[] = [];
  const client: WikidataClient = {
    async searchRoads(text) {
      asked.push(text);
      if (fail) throw new LookupError('server.lookup.wikidataNoAnswer');
      return [PBR];
    },
    async getRoad(qid) {
      asked.push(qid);
      return qid === PBR.qid ? PBR : null;
    },
  };
  return { client, asked };
}

describe('road name lookup routes', () => {
  it('is off until the admin turns it on, and then sends only what was typed', async () => {
    const wd = fakeWikidata();
    const { send, app, cookie } = await ownerApp({ wikidata: wd.client });

    expect((await body(send('GET', '/settings'))).install).toEqual({
      onlineLookup: false,
      catalogLookup: false,
      catalogSubmit: false,
      catalogSent: false,
      updateCheck: false,
    });
    const refused = await send('GET', '/road-lookup?q=Patapsco');
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: 'lookup_off' });
    expect(wd.asked).toEqual([]); // nothing left the server

    const admin = (method: string, payload?: unknown) =>
      app.request('/api/admin/settings', {
        method,
        headers: { cookie, origin: 'http://localhost:8080', 'content-type': 'application/json' },
        body: payload === undefined ? undefined : JSON.stringify(payload),
      });
    expect(await body(admin('PUT', { onlineLookup: true }))).toEqual({
      onlineLookup: true,
      catalogLookup: false,
      catalogSubmit: false,
      updateCheck: false,
    });
    expect(await body(admin('GET'))).toEqual({
      onlineLookup: true,
      catalogLookup: false,
      catalogSubmit: false,
      updateCheck: false,
    });
    expect((await body(send('GET', '/settings'))).install).toEqual({
      onlineLookup: true,
      catalogLookup: false,
      catalogSubmit: false,
      catalogSent: false,
      updateCheck: false,
    });

    const found = await body(send('GET', '/road-lookup?q=Patapsco'));
    expect(found.items).toMatchObject([{ qid: 'Q23134064', marks: ['PBR'], inYourList: null }]);
    expect(wd.asked).toEqual(['Patapsco']);
  });

  it('applies a result: official name, your spelling kept, mark filled; flags duplicates', async () => {
    const wd = fakeWikidata();
    const { send, db } = await ownerApp({ wikidata: wd.client });
    setInstallSetting(db, 'lookup.online', true);

    const mine = await body(
      send('POST', '/reference/road_name', { name: 'Patapsco and Back Rivers', kind: 'regional' }),
    );
    const applied = await body(
      send('POST', `/reference/road_name/${mine.id}/lookup`, { qid: PBR.qid, version: mine.version }),
    );
    expect(applied.road).toMatchObject({
      name: 'Patapsco and Back Rivers Railroad',
      aliases: ['Patapsco and Back Rivers'],
      reportingMark: 'PBR',
    });

    // Now that it's in the list, another entry is told to merge instead of duplicating it.
    const other = await body(send('POST', '/reference/road_name', { name: 'P and BR', kind: 'regional' }));
    expect((await body(send('GET', '/road-lookup?q=PBR'))).items[0].inYourList).toEqual({
      id: mine.id,
      name: 'Patapsco and Back Rivers Railroad',
    });
    const dup = await send('POST', `/reference/road_name/${other.id}/lookup`, { qid: PBR.qid, version: other.version });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toMatchObject({ error: 'name_taken', existingId: mine.id });

    expect((await send('POST', `/reference/road_name/${other.id}/lookup`, { qid: 'nope', version: 1 })).status).toBe(
      400,
    );
    expect((await send('POST', `/reference/road_name/${other.id}/lookup`, { qid: 'Q1', version: 1 })).status).toBe(404);
  });

  it('says plainly when Wikidata cannot be reached', async () => {
    const { send, db } = await ownerApp({ wikidata: fakeWikidata(true).client });
    setInstallSetting(db, 'lookup.online', true);
    const res = await send('GET', '/road-lookup?q=Patapsco');
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'lookup_failed', messageKey: 'server.lookup.wikidataNoAnswer' });
  });
});

describe('Wikidata client', () => {
  it('searches by name and by mark, then reads details and successor names', async () => {
    const urls: URL[] = [];
    const reply = (data: unknown) =>
      new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      urls.push(url);
      const p = url.searchParams;
      if (p.get('list') === 'search') {
        return reply({ query: { search: [{ title: 'Q1426035' }, { title: 'Property:P1' }] } });
      }
      if (p.get('props') === 'labels')
        return reply({ entities: { Q1068478: { id: 'Q1068478', labels: { en: { value: 'Chessie System' } } } } });
      return reply({
        entities: {
          Q1426035: {
            id: 'Q1426035',
            labels: { en: { value: 'Western Maryland Railway' } },
            claims: {
              P1471: [{ mainsnak: { datavalue: { value: 'WM' } } }],
              P1366: [{ mainsnak: { datavalue: { value: { id: 'Q1068478' } } } }],
            },
          },
        },
      });
    }) as typeof fetch;

    const [wm] = await createWikidataClient('9.9.9', fakeFetch).searchRoads('WM');
    expect(wm).toMatchObject({
      name: 'Western Maryland Railway',
      marks: ['WM'],
      successors: [{ name: 'Chessie System' }],
    });
    const searches = urls
      .filter((u) => u.searchParams.get('list') === 'search')
      .map((u) => u.searchParams.get('srsearch'));
    expect(searches.sort()).toEqual(['WM haswbstatement:P1471', 'haswbstatement:P1471=WM']);
    expect(urls.every((u) => u.hostname === 'www.wikidata.org')).toBe(true);
  });

  it('reads an answer of an unexpected shape as nothing found, not a crash (TS-7)', async () => {
    const reply = (data: unknown) =>
      new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
    const odd = [
      { query: { search: { title: 'Q1' } } },
      { query: { search: [{ title: 5 }, null, 'Q2'] } },
      {
        query: { search: [{ title: 'Q1426035' }] },
        entities: { Q1426035: { id: 'Q1426035', labels: { en: { value: 7 } } } },
      },
    ];
    for (const answer of odd) {
      const fakeFetch = (async () => reply(answer)) as unknown as typeof fetch;
      await expect(createWikidataClient('9.9.9', fakeFetch).searchRoads('WM')).resolves.toEqual([]);
    }
    // A body that isn't a JSON object is a lookup error, not a crash (Codex review).
    for (const raw of ['null', 'not json', '"text"']) {
      const fakeFetch = (async () => new Response(raw)) as unknown as typeof fetch;
      await expect(createWikidataClient('9.9.9', fakeFetch).searchRoads('WM')).rejects.toBeInstanceOf(LookupError);
    }
  });
});
