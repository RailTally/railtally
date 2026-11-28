import { afterEach, describe, expect, it } from 'vitest';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

describe('track routes', () => {
  it('buys, opens and installs track, and refuses going negative', async () => {
    const { send } = await ownerApp();
    const { product } = await body(
      send('POST', '/products', { category: 'track', name: 'Straight', piecesPerPack: 4 }),
    );
    const lot = await body(send('POST', '/items', { productId: product.id, trackingMode: 'lot' }));
    const bought = await send('POST', `/items/${lot.id}/track/movements`, {
      occurredOn: '2026-11-24',
      to: { bucket: 'sealed' },
      packs: 2,
      reason: 'purchase',
    });
    expect(bought.status).toBe(201);
    const opened = await body(send('POST', `/items/${lot.id}/track/open`, { occurredOn: '2026-11-24' }));
    expect(opened.lots[0].balance.map((b: { bucket: string }) => b.bucket)).toEqual(['sealed', 'loose']);
    const tooMany = await send('POST', `/items/${lot.id}/track/movements`, {
      occurredOn: '2026-11-24',
      from: { bucket: 'loose' },
      to: { bucket: 'on_layout' },
      pieces: 5,
      reason: 'install',
    });
    expect(tooMany.status).toBe(400);
    expect((await body(send('GET', `/items/${lot.id}/track`))).totalPieces).toBe(8);
    const overview = await body(send('GET', '/track'));
    expect(overview.lots[0]).toMatchObject({ name: 'Straight', totalPieces: 8, buckets: { sealed: 4, loose: 4 } });

    // Undo removes the last recorded entry (the opened pack).
    const undone = await body(send('POST', `/items/${lot.id}/track/undo`));
    expect(undone.balance.map((b: { bucket: string }) => b.bucket)).toEqual(['sealed']);
    await send('POST', `/items/${lot.id}/track/undo`);
    expect((await send('POST', `/items/${lot.id}/track/undo`)).status).toBe(400);
  });
});
