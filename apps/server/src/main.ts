// Entry point: `node apps/server/src/main.ts` (or `npm start -w @railtally/server`).
// With `--stdio` it runs the read-only MCP server on stdin/stdout instead (mcp/stdio.ts).
// `reset-password [username]` gives a password account a temporary password (reset-password.ts).
// `load-demo "<collection>"` fills a new collection with the demo data (demo.ts).
// `demo-stats [days]` prints the demo's visit counts by day and place (demo-visits.ts).
import { ConfigError, loadConfig } from './config.ts';
import { runLoadDemo } from './demo.ts';
import { runDemoStats } from './demo-visits.ts';
import { runStdio } from './mcp/stdio.ts';
import { runResetPassword } from './reset-password.ts';
import { startServer, VERSION } from './server.ts';

if (process.argv[2] === 'reset-password') {
  await runResetPassword(process.argv.slice(3));
} else if (process.argv[2] === 'load-demo') {
  await runLoadDemo(process.argv.slice(3));
} else if (process.argv[2] === 'demo-stats') {
  await runDemoStats(process.argv.slice(3));
} else if (process.argv.includes('--stdio')) {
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
