// Tailscale for phones on the tailnet (tailscale.ts, data-model §13 2026-12-10): what its tool
// says, and getting its certificate.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type RunTailscale, tailscaleCertificate, tailscaleError, tailscaleInfo } from '../src/tailscale.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const status = (extra: object) => async () => JSON.stringify(extra);

describe('tailscaleInfo', () => {
  it('reads the name, and whether HTTPS certificates are on for it', async () => {
    const on = await tailscaleInfo(
      status({ BackendState: 'Running', Self: { DNSName: 'PC.tail1.ts.net.' }, CertDomains: ['pc.tail1.ts.net'] }),
    );
    expect(on).toEqual({ running: true, name: 'pc.tail1.ts.net', httpsEnabled: true });
    const off = await tailscaleInfo(
      status({ BackendState: 'Running', Self: { DNSName: 'pc.tail1.ts.net.' }, CertDomains: null }),
    );
    expect(off.httpsEnabled).toBe(false);
    const stopped = await tailscaleInfo(status({ BackendState: 'Stopped', Self: { DNSName: '' } }));
    expect(stopped).toEqual({ running: false, name: null, httpsEnabled: false });
  });
});

describe('tailscaleCertificate', () => {
  it('asks the tool for the certificate files and reads them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-ts-'));
    dirs.push(dir);
    const calls: string[][] = [];
    const run: RunTailscale = async (args) => {
      calls.push(args);
      writeFileSync(args[2] ?? '', 'CERT');
      writeFileSync(args[4] ?? '', 'KEY');
      return '';
    };
    const got = await tailscaleCertificate(run, 'pc.tail1.ts.net', join(dir, 'certs'));
    expect(got).toEqual({ cert: 'CERT', key: 'KEY' });
    expect(calls[0]?.[0]).toBe('cert');
    expect(calls[0]?.at(-1)).toBe('pc.tail1.ts.net');
  });
});

describe('tailscaleError', () => {
  it("keeps the tool's own first line", () => {
    expect(tailscaleError(Object.assign(new Error('x'), { stderr: 'Access denied: cert access denied\nmore' }))).toBe(
      'Access denied: cert access denied',
    );
    expect(tailscaleError(new Error('timed out'))).toBe('timed out');
  });
});
