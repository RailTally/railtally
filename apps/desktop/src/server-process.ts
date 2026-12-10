// Runs the RailTally server for the desktop app, in its own process started with a real Node.js
// (not Electron's built-in one, whose crypto library has no argon2 for passwords). It is the
// same server Docker runs: the desktop app only sets its environment (see main.ts). Talks to the
// app over Node's IPC channel: says when it's listening or failed, and shuts down cleanly when asked.

import { ConfigError, loadConfig, type RunningServer, startServer, VERSION } from '@railtally/server';

const send = process.send?.bind(process);
if (!send) throw new Error('server-process.ts runs only when started by the desktop app');

// Listen for "stop" from the very start: a stop asked for while the database is still being
// opened or migrated waits for that to finish, then closes cleanly (Antigravity review 2026-12-10).
let server: RunningServer | null = null;
let stopRequested = false;
let stopping = false;
const stop = () => {
  stopRequested = true;
  if (!server || stopping) return;
  stopping = true;
  server
    .close()
    .catch((err: unknown) => console.error('Closing the server failed', err))
    .finally(() => process.exit(0));
};
process.on('message', (m: { type?: string } | null) => {
  if (m?.type === 'stop') stop();
});
// The app went away without saying stop (it crashed or was ended): close up, don't run on alone.
process.on('disconnect', stop);

try {
  const config = loadConfig();
  server = await startServer(config);
  console.log(`RailTally ${VERSION} listening on ${server.url} (data: ${config.dataDir})`);
  if (stopRequested) stop();
  else if (process.connected) send({ type: 'listening', url: server.url });
} catch (err) {
  const message = err instanceof ConfigError ? err.message : String(err instanceof Error ? err.stack : err);
  console.error('RailTally failed to start:', message);
  if (process.connected) send({ type: 'failed', message: err instanceof Error ? err.message : String(err) });
  process.exit(1);
}
