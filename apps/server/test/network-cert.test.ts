// The desktop app's own certificate authority for phones (network-cert.ts, data-model §13
// 2026-12-10): it may only vouch for home addresses.

import { generateKeyPairSync, randomBytes, X509Certificate } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkServerIdentity, connect } from 'node:tls';
import forge from 'node-forge';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createAuthority,
  issueServerCertificate,
  loadOrCreateAuthority,
  permittedAddress,
  stillGood,
} from '../src/network-cert.ts';

const AUTHORITY = createAuthority();
const DAY = 24 * 60 * 60 * 1000;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

/** Serves `cert` and connects to it as `host`, trusting only the authority, like a phone would. */
async function verify(cert: { cert: string; key: string }, host: string): Promise<string> {
  const server = createServer(cert, (_req, res) => res.end('ok'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => server.close());
  const { port } = server.address() as AddressInfo;
  return new Promise((resolve) => {
    const socket = connect(
      { port, host: '127.0.0.1', ca: AUTHORITY.certPem, checkServerIdentity: (_h, c) => checkServerIdentity(host, c) },
      () => {
        socket.end();
        resolve('trusted');
      },
    );
    socket.on('error', (err) => resolve(err.message));
  });
}

/** A certificate for any address, signed by the authority, skipping the address filter. */
function forged(ip: string) {
  const { pki } = forge;
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  const key = pki.privateKeyFromPem(privateKey) as forge.pki.rsa.PrivateKey;
  const keys = { privateKey: key, publicKey: pki.setRsaPublicKey(key.n, key.e) };
  const cert = pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = `01${randomBytes(8).toString('hex')}`;
  cert.validity.notBefore = new Date(Date.now() - DAY);
  cert.validity.notAfter = new Date(Date.now() + 30 * DAY);
  cert.setSubject([{ name: 'commonName', value: 'RailTally' }]);
  cert.setIssuer(pki.certificateFromPem(AUTHORITY.certPem).subject.attributes);
  cert.setExtensions([
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames: [{ type: 7, ip }] },
  ]);
  cert.sign(pki.privateKeyFromPem(AUTHORITY.keyPem), forge.md.sha256.create());
  return { cert: pki.certificateToPem(cert), key: pki.privateKeyToPem(keys.privateKey) };
}

describe('permittedAddress', () => {
  it('allows private and Tailscale-style addresses, nothing else', () => {
    for (const ip of ['192.168.0.1', '10.255.1.2', '172.16.0.1', '172.31.255.255', '100.64.0.1', '100.127.1.1']) {
      expect(permittedAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '127.0.0.1', '172.32.0.1', '100.128.0.1', '169.254.1.1', '192.169.0.1', 'x']) {
      expect(permittedAddress(ip), ip).toBe(false);
    }
  });
});

describe('the certificate authority', () => {
  it('is a certificate authority with a name to recognise it by', () => {
    const x = new X509Certificate(AUTHORITY.certPem);
    expect(x.ca).toBe(true);
    expect(AUTHORITY.name).toMatch(/^RailTally home network [0-9A-F]{6}$/);
    expect(AUTHORITY.fingerprint).toBe(x.fingerprint256);
  });

  it('issues this computer a certificate phones accept for its home addresses', async () => {
    const issued = issueServerCertificate(AUTHORITY, ['192.168.1.50', '127.0.0.1', '203.0.113.9', '100.70.1.2']);
    // Loopback and internet addresses are left out.
    expect(issued.addresses).toEqual(['192.168.1.50', '100.70.1.2']);
    const x = new X509Certificate(issued.cert);
    expect(x.keyUsage).toContain('1.3.6.1.5.5.7.3.1');
    // Phones refuse server certificates valid for more than 398 days.
    expect(Date.parse(x.validTo) - Date.parse(x.validFrom)).toBeLessThanOrEqual(398 * DAY);
    expect(await verify(issued, '192.168.1.50')).toBe('trusted');
    expect(await verify(issued, '192.168.1.51')).toMatch(/not in the cert's list/);
  });

  it('cannot vouch for an address outside home networks, even if its key leaked', async () => {
    expect(await verify(forged('192.168.1.50'), '192.168.1.50')).toBe('trusted');
    expect(await verify(forged('8.8.8.8'), '8.8.8.8')).toMatch(/subtree violation/);
  });

  it('with no network address yet, issues a valid certificate that names nothing', () => {
    const issued = issueServerCertificate(AUTHORITY, []);
    expect(issued.addresses).toEqual([]);
    expect(new X509Certificate(issued.cert).subjectAltName).toBeUndefined();
    expect(stillGood(issued, ['192.168.1.50'])).toBe(false);
  });
});

describe('stillGood', () => {
  it('asks for a new certificate for a new address, or a month before it runs out', () => {
    const now = Date.now();
    const issued = issueServerCertificate(AUTHORITY, ['192.168.1.50'], now);
    expect(stillGood(issued, ['192.168.1.50'], now)).toBe(true);
    // An address the authority can't vouch for changes nothing.
    expect(stillGood(issued, ['192.168.1.50', '8.8.8.8'], now)).toBe(true);
    expect(stillGood(issued, ['192.168.1.50', '10.0.0.8'], now)).toBe(false);
    expect(stillGood(issued, ['192.168.1.50'], now + 370 * DAY)).toBe(false);
    expect(stillGood(null, [], now)).toBe(false);
  });
});

describe('loadOrCreateAuthority', () => {
  it('makes it once and keeps it, so phones that trust it keep working', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'railtally-cert-')), 'network-certificate');
    cleanups.push(() => rmSync(join(dir, '..'), { recursive: true, force: true }));
    const first = await loadOrCreateAuthority(dir);
    expect(existsSync(join(dir, 'authority.key'))).toBe(true);
    const again = await loadOrCreateAuthority(dir);
    expect(again.fingerprint).toBe(first.fingerprint);
  });
});
