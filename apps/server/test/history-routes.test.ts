import { afterEach, describe, expect, it } from 'vitest';
import { body, ownerApp, runCleanups } from './helpers.ts';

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
});
