// Entry point: `node apps/server/src/main.ts` (or `npm start -w @railtally/server`).
// With `--stdio` it runs the read-only MCP server on stdin/stdout instead (mcp/stdio.ts).
import { ConfigError, loadConfig } from './config.ts';
import { runStdio } from './mcp/stdio.ts';
import { startServer, VERSION } from './server.ts';

if (process.argv.includes('--stdio')) {
  await runStdio(process.argv.slice(2), VERSION);
} else {
  await startHttp();
}

async function startHttp() {
  try {
    const config = loadConfig();
    const server = await startServer(config);
    console.log(`RailTally ${VERSION} listening on ${server.url} (data: ${config.dataDir})`);

    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => {
        console.log(`${signal} received, shutting down`);
        server.close().then(() => process.exit(0));
      });
    }
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
    } else {
      console.error('RailTally failed to start:', err);
    }
    process.exit(1);
  }
}
