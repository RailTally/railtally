import { Hono } from 'hono';

export type Health =
  | { status: 'starting' }
  | { status: 'ready'; migrationsApplied: number }
  | { status: 'failed'; reason: string };

export interface AppDeps {
  version: string;
  health: () => Health;
}

/**
 * The HTTP app. Routes stay thin: validate, call core, return JSON.
 * `/healthz` is the container health check: 200 only once migrations have finished.
 */
export function createApp({ version, health }: AppDeps) {
  const app = new Hono();

  app.get('/healthz', (c) => {
    const h = health();
    return c.json({ ...h, version }, h.status === 'ready' ? 200 : 503);
  });

  app.get('/api/version', (c) => c.json({ name: 'RailTally', version }));

  app.notFound((c) => c.json({ error: 'not_found' }, 404));
  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: 'internal_error' }, 500);
  });

  return app;
}

export type App = ReturnType<typeof createApp>;
