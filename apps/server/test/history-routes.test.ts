import * as schema from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { body, json, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

describe('trash and audit routes', () => {
  it('lists the trash, restores from it, and shows history', async () => {
    const { send } = await ownerApp();
    const item = await body(send('POST', '/items', { category: 'accessory', name: 'Figures' }));
    expect((await send('DELETE', `/items/${item.id}`)).status).toBe(204);

    const trash = await body(send('GET', '/trash'));
    expect(trash.items).toEqual([expect.objectContaining({ type: 'item', id: item.id, name: 'Figures' })]);
    expect((await send('POST', '/trash/restore', { type: 'item', id: item.id })).status).toBe(200);
    expect((await body(send('GET', '/trash'))).items).toEqual([]);
    expect((await send('POST', '/trash/restore', { type: 'nope', id: 'x' })).status).toBe(400);

    const audit = await body(send('GET', `/audit?targetType=items&targetId=${item.id}`));
    expect(audit.entries.map((e: { action: string }) => e.action)).toEqual(['restore', 'delete', 'create']);
  });

  it('deletes forever only for the owner in a browser, never with a token', async () => {
    const { app, cookie, db, send } = await ownerApp();
    const keep = await body(send('POST', '/items', { category: 'accessory', name: 'Keep' }));
    const gone = await body(send('POST', '/items', { category: 'accessory', name: 'Gone' }));
    await send('DELETE', `/items/${keep.id}`);
    await send('DELETE', `/items/${gone.id}`);

    const token = (await body(app.request('/api/tokens', json({ name: 'full', scope: 'write' }, { cookie })))).token;
    const auth = { authorization: `Bearer ${token}` };
    expect((await send('POST', '/trash/purge', { type: 'item', id: gone.id }, auth)).status).toBe(403);
    expect((await send('POST', '/trash/empty', undefined, auth)).status).toBe(403);

    // An editor of the same collection can't either.
    const collectionId = db.select().from(schema.memberships).get()?.collectionId as string;
    db.update(schema.memberships)
      .set({ role: 'editor' })
      .where(eq(schema.memberships.collectionId, collectionId))
      .run();
    expect((await send('POST', '/trash/empty')).status).toBe(403);
    db.update(schema.memberships).set({ role: 'owner' }).where(eq(schema.memberships.collectionId, collectionId)).run();

    expect(await body(send('POST', '/trash/purge', { type: 'item', id: gone.id }))).toMatchObject({ deleted: 1 });
    expect((await body(send('GET', '/trash'))).items.map((e: { id: string }) => e.id)).toEqual([keep.id]);
    expect(await body(send('POST', '/trash/empty'))).toMatchObject({ deleted: 1, kept: [] });
    expect((await body(send('GET', '/trash'))).items).toEqual([]);
    expect((await send('POST', '/trash/purge', { type: 'item', id: gone.id })).status).toBe(404);
  });
});
