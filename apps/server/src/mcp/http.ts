// MCP over Streamable HTTP at /mcp (roadmap 2.13).
//
//  - API tokens ONLY (`Authorization: Bearer rt_...`). A browser cookie session or a trusted
//    proxy header is never enough: /mcp may sit behind a proxy without forward auth, and a
//    cross-site page must not be able to drive it with someone's cookie.
//  - The token needs the `read` scope; everything is limited to the token's collection.
//  - Stateless: each POST gets a fresh server + transport and a plain JSON answer, so there are
//    no sessions to keep or clean up (fine for read-only tools).

import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { Db } from '@railtally/db';
import { Hono } from 'hono';
import { membershipsFor } from '../auth/api-tokens.ts';
import type { AuthEnv } from '../auth/routes.ts';
import { createMcpServer } from './tools.ts';

export function mcpRoutes(getDb: () => Db | null, version: string) {
  const routes = new Hono<AuthEnv>();
  routes.all('/mcp', async (c) => {
    const db = getDb();
    if (!db) return c.json({ error: 'starting' }, 503);
    const token = c.get('apiToken');
    const user = c.get('user');
    if (!token || !user) {
      c.header('WWW-Authenticate', 'Bearer realm="RailTally"');
      return c.json(
        { error: 'token_required', message: 'Use a RailTally API token: Authorization: Bearer rt_...' },
        401,
      );
    }
    if (!token.scopes.includes('read')) {
      return c.json({ error: 'insufficient_scope', required: 'read' }, 403);
    }
    // authenticateApiToken already requires membership; checked again so /mcp never relies on it alone.
    if (!membershipsFor(db, user.id).some((m) => m.collectionId === token.collectionId)) {
      return c.json({ error: 'not_found' }, 404);
    }

    const server = createMcpServer({ db, collectionId: token.collectionId, version });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw);
    } finally {
      await server.close();
    }
  });
  return routes;
}
