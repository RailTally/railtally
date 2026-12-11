// Desktop app, "Serve to my network" step 3 (roadmap 5.2, data-model §13 2026-12-10): when this
// computer is on a Tailscale network (tailnet) with HTTPS certificates turned on there, RailTally
// can serve phones on the tailnet at its Tailscale name (pc.tailnet.ts.net) with a real
// certificate from Tailscale (Let's Encrypt), so those phones need no certificate setup at all.
//
// Only through the `tailscale` command-line tool, never its local API directly, and only when the
// administrator turns it on: getting a certificate records the computer's tailnet name in public
// certificate logs (Tailscale says so where HTTPS is turned on).

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Runs the tailscale tool with these arguments; resolves with what it printed. */
export type RunTailscale = (args: string[], timeoutMs: number) => Promise<string>;

export interface TailscaleInfo {
  /** Connected to its tailnet right now. */
  running: boolean;
  /** This computer's name on the tailnet, without the trailing dot ("pc.tail1234.ts.net"). */
  name: string | null;
  /** HTTPS certificates are turned on for the tailnet (Tailscale admin console → DNS). */
  httpsEnabled: boolean;
}

/** Where the tool usually is: on the PATH, or where the Windows and Mac apps put it. */
const CANDIDATES = [
  'tailscale',
  'C:\\Program Files\\Tailscale\\tailscale.exe',
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
];

/** Thrown when the tool isn't installed. */
export class TailscaleMissing extends Error {}

/** The real tool: the first place it runs from (PATH, then where the apps put it). */
export function systemTailscale(): RunTailscale {
  let tool: string | null = null;
  const tryRun = (file: string, args: string[], timeoutMs: number) =>
    new Promise<string>((resolve, reject) => {
      execFile(
        file,
        args,
        { timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) reject(Object.assign(err, { stderr: String(stderr).trim() }));
          else resolve(String(stdout));
        },
      );
    });
  return async (args, timeoutMs) => {
    if (tool) {
      try {
        return await tryRun(tool, args, timeoutMs);
      } catch (err) {
        // Uninstalled or moved since: look again next time.
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        tool = null;
        throw new TailscaleMissing('Tailscale is not installed');
      }
    }
    for (const c of CANDIDATES) {
      if (c !== 'tailscale' && !existsSync(c)) continue;
      try {
        const out = await tryRun(c, args, timeoutMs);
        tool = c;
        return out;
      } catch (err) {
        // Not here: try the next place. Any other failure is the answer.
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
    throw new TailscaleMissing('Tailscale is not installed');
  };
}

/** What `tailscale status --json` says about this computer. */
export async function tailscaleInfo(run: RunTailscale): Promise<TailscaleInfo> {
  // Without the other devices: only this one matters, and a big tailnet's list is long.
  const parsed = JSON.parse(await run(['status', '--json', '--peers=false'], 10_000)) as {
    BackendState?: string;
    Self?: { DNSName?: string };
    CertDomains?: string[] | null;
  };
  const name = parsed.Self?.DNSName?.replace(/\.$/, '').toLowerCase() || null;
  return {
    running: parsed.BackendState === 'Running',
    name,
    httpsEnabled: Boolean(name && parsed.CertDomains?.map((d) => d.replace(/\.$/, '').toLowerCase()).includes(name)),
  };
}

/**
 * Asks Tailscale for this computer's certificate (it renews it when needed; asking again is
 * cheap) and reads it. The files stay in `dir`, beside the database and out of backups.
 */
export async function tailscaleCertificate(
  run: RunTailscale,
  name: string,
  dir: string,
): Promise<{ cert: string; key: string }> {
  await mkdir(dir, { recursive: true });
  const certFile = join(dir, 'tailscale.crt');
  const keyFile = join(dir, 'tailscale.key');
  // The first one can take a while (Let's Encrypt).
  await run(['cert', '--cert-file', certFile, '--key-file', keyFile, name], 120_000);
  return { cert: await readFile(certFile, 'utf8'), key: await readFile(keyFile, 'utf8') };
}

/** A short reason from a failed run, for Settings. */
export function tailscaleError(err: unknown): string {
  const stderr = (err as { stderr?: string }).stderr;
  if (stderr) return stderr.split('\n')[0] ?? stderr;
  return err instanceof Error ? err.message : String(err);
}
