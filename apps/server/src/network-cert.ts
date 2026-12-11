// Desktop app, "Serve to my network" step 2 (roadmap 5.2, data-model §13 2026-12-10): HTTPS for
// phones. Phones need a secure address for the camera, installing RailTally on the home screen
// and its offline copy for shows. There's no public name to get a certificate for, so RailTally
// makes its own small certificate authority, once per install; the phone trusts it once (the
// phone setup page walks through that), and RailTally issues this computer a certificate for its
// current network addresses from it, again whenever they change.
//
// The authority can only vouch for home addresses: its name constraints permit private IPv4
// addresses (10/8, 172.16/12, 192.168/16, 100.64/10) and `.local` names, and nothing else. Even
// if its key leaked, it couldn't be used to fake a real website to a phone that trusts it.
//
// Its key lives beside the database in `network-certificate/`, which backups leave out (they
// hold the database and the attachments only), and a reset keeps it, so phones that trust it
// keep working.

import { generateKeyPairSync, randomBytes, X509Certificate } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import forge from 'node-forge';

const { asn1, pki } = forge;

/** What a phone trusts once. */
export interface CertificateAuthority {
  certPem: string;
  keyPem: string;
  /** The name a phone shows in its certificate settings. */
  name: string;
  /** SHA-256 fingerprint, as phones show it (AA:BB:...): checked before trusting it. */
  fingerprint: string;
  /** SHA-1 fingerprint: what Windows shows as the certificate's thumbprint. */
  fingerprintSha1: string;
  /** The certificate in DER, the form phones download most easily. */
  der: Buffer;
}

/** This computer's certificate for its network addresses, issued by the authority. */
export interface ServerCertificate {
  cert: string;
  key: string;
  /** The addresses it is good for. */
  addresses: string[];
  /** Epoch ms: renewed well before this. */
  notAfter: number;
}

/** Private ranges the authority may vouch for: [network, mask]. */
const PERMITTED_RANGES: [string, string][] = [
  ['10.0.0.0', '255.0.0.0'],
  ['172.16.0.0', '255.240.0.0'],
  ['192.168.0.0', '255.255.0.0'],
  ['100.64.0.0', '255.192.0.0'],
];

const DAY = 24 * 60 * 60 * 1000;
/** Phones refuse server certificates valid for longer than about 13 months (Apple: 398 days). */
const SERVER_DAYS = 397;
/** Renewed when less than this is left. */
const RENEW_DAYS = 30;
const AUTHORITY_YEARS = 10;

const ipBytes = (ip: string) => String.fromCharCode(...ip.split('.').map(Number));

/** Whether an IPv4 address is one the authority may vouch for. */
export function permittedAddress(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return false;
  const n = toNumber(ip);
  return PERMITTED_RANGES.some(([net, mask]) => (n & toNumber(mask)) >>> 0 === toNumber(net));
}

const toNumber = (ip: string) => ip.split('.').reduce((acc, p) => acc * 256 + Number(p), 0);

/** NameConstraints (RFC 5280 4.2.1.10): private IPv4 and `.local` names only, no IPv6. */
function nameConstraints() {
  const subtree = (tag: number, value: string) =>
    asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [
      asn1.create(asn1.Class.CONTEXT_SPECIFIC, tag, false, value),
    ]);
  const permitted = [
    ...PERMITTED_RANGES.map(([net, mask]) => subtree(7, ipBytes(net) + ipBytes(mask))),
    subtree(2, 'local'),
  ];
  // Every IPv6 address: excluded outright, whatever a phone makes of an IPv4-only permitted list.
  const excluded = [subtree(7, '\0'.repeat(32))];
  return asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [
    asn1.create(asn1.Class.CONTEXT_SPECIFIC, 0, true, permitted),
    asn1.create(asn1.Class.CONTEXT_SPECIFIC, 1, true, excluded),
  ]);
}

/** A random positive serial number, as hex. */
const serial = () => {
  const bytes = randomBytes(16);
  bytes[0] = (bytes[0] ?? 0) & 0x7f;
  return bytes.toString('hex');
};

const newKeys = () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  const key = pki.privateKeyFromPem(privateKey) as forge.pki.rsa.PrivateKey;
  return { key, publicKey: pki.setRsaPublicKey(key.n, key.e), pem: privateKey };
};

function describe(certPem: string, keyPem: string): CertificateAuthority {
  const x = new X509Certificate(certPem);
  const name = /CN=([^\n]+)/.exec(x.subject)?.[1] ?? 'RailTally';
  return { certPem, keyPem, name, fingerprint: x.fingerprint256, fingerprintSha1: x.fingerprint, der: x.raw };
}

/** Makes a new authority. `now` for tests. */
export function createAuthority(now = Date.now()): CertificateAuthority {
  const { key, publicKey, pem } = newKeys();
  const cert = pki.createCertificate();
  cert.publicKey = publicKey;
  cert.serialNumber = serial();
  cert.validity.notBefore = new Date(now - DAY);
  cert.validity.notAfter = new Date(now + AUTHORITY_YEARS * 365 * DAY);
  // A short random tag tells two RailTally installs apart in the phone's list.
  const attrs = [
    { name: 'commonName', value: `RailTally home network ${randomBytes(3).toString('hex').toUpperCase()}` },
    { name: 'organizationName', value: 'RailTally' },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: true, pathLenConstraint: 0, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    { name: 'subjectKeyIdentifier' },
    { id: '2.5.29.30', critical: true, value: nameConstraints() },
  ]);
  cert.sign(key, forge.md.sha256.create());
  return describe(pki.certificateToPem(cert), pem);
}

/** The install's authority: loaded from `dir`, made there the first time. */
export async function loadOrCreateAuthority(dir: string): Promise<CertificateAuthority> {
  const certPath = join(dir, 'authority.crt');
  const keyPath = join(dir, 'authority.key');
  if (existsSync(certPath) && existsSync(keyPath)) {
    return describe(await readFile(certPath, 'utf8'), await readFile(keyPath, 'utf8'));
  }
  const made = createAuthority();
  await mkdir(dir, { recursive: true });
  await writeFile(keyPath, made.keyPem, { mode: 0o600 });
  await writeFile(certPath, made.certPem);
  return made;
}

/** A certificate for this computer's addresses (the ones the authority may vouch for). */
export function issueServerCertificate(
  authority: CertificateAuthority,
  addresses: string[],
  now = Date.now(),
): ServerCertificate {
  const ips = [...new Set(addresses.filter(permittedAddress))];
  const caCert = pki.certificateFromPem(authority.certPem);
  const caKey = pki.privateKeyFromPem(authority.keyPem);
  const { key, publicKey, pem } = newKeys();
  const cert = pki.createCertificate();
  cert.publicKey = publicKey;
  cert.serialNumber = serial();
  cert.validity.notBefore = new Date(now - DAY);
  // 397 days in all, counting the day before (Apple's limit is 398).
  const notAfter = now - DAY + SERVER_DAYS * DAY;
  cert.validity.notAfter = new Date(notAfter);
  // Not an address: a common name that looks like a host name is checked against the name
  // constraints as one (OpenSSL), and an IP address there fails the `.local` rule.
  cert.setSubject([{ name: 'commonName', value: 'RailTally' }]);
  cert.setIssuer(caCert.subject.attributes);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false, critical: true },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true },
    // With no address (no network yet) none at all: an empty list is invalid (RFC 5280). The
    // certificate then names nothing, and a new one follows when an address appears.
    ...(ips.length > 0 ? [{ name: 'subjectAltName', altNames: ips.map((ip) => ({ type: 7, ip })) }] : []),
    { name: 'subjectKeyIdentifier' },
    { name: 'authorityKeyIdentifier', keyIdentifier: caCert.generateSubjectKeyIdentifier().getBytes() },
  ]);
  cert.sign(caKey, forge.md.sha256.create());
  return { cert: pki.certificateToPem(cert) + authority.certPem, key: pem, addresses: ips, notAfter };
}

/** Whether `current` still covers these addresses and has enough time left. */
export function stillGood(current: ServerCertificate | null, addresses: string[], now = Date.now()): boolean {
  if (!current || current.notAfter - now < RENEW_DAYS * DAY) return false;
  return addresses.filter(permittedAddress).every((a) => current.addresses.includes(a));
}
