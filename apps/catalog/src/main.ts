// The catalog service's entry point (apps/catalog/README.md):
//
//   node apps/catalog/src/main.ts serve                       the web service + nightly export/backup
//   node apps/catalog/src/main.ts upload <file> --maker <key> --licence CC-BY-4.0 [--source community] --permission "<who, when, how>" [--apply]
//   node apps/catalog/src/main.ts export | backup | template
//   node apps/catalog/src/main.ts create-admin <username> [--name "<display name>"]
//   node apps/catalog/src/main.ts reset-admin-password <username>
//
// Staff use the admin web interface at /admin (phase 1.5); the first account is made here.

import { mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { serve } from '@hono/node-server';
import { createCatalogApp } from './app.ts';
import { createStaff, resetStaffPassword } from './auth.ts';
import { backupCatalog } from './backup.ts';
import { type CatalogConfig, loadCatalogConfig } from './config.ts';
import { type CatalogDb, LICENCES, type Licence, openCatalog } from './db.ts';
import { EXPORT_VERSION, exportIsCurrent, withdrawnCount, writeExport } from './export.ts';
import { proxyMatcher, visitorAddress } from './proxies.ts';
import { loadReferences } from './references.ts';
import { applyUpload, planUpload, templateCsv, UPLOAD_SOURCES, type UploadSource } from './upload.ts';

function args(argv: string[]) {
  const flags: Record<string, string | true> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[a.slice(2)] = next;
        i++;
      } else flags[a.slice(2)] = true;
    } else rest.push(a);
  }
  return { flags, rest };
}

function open(config: CatalogConfig): CatalogDb {
  mkdirSync(config.dataDir, { recursive: true });
  return openCatalog(config.dbPath, { backupDir: config.backupsDir });
}

async function runServe(config: CatalogConfig) {
  const db = open(config);
  const refs = loadReferences(config.seedDir);
  const trusts = proxyMatcher(config.trustedProxies);
  const app = createCatalogApp({
    db: () => db,
    refs,
    admin: { refs, dataDir: config.dataDir, backupsDir: config.backupsDir },
    exportsDir: config.exportsDir,
    photosDir: config.photosDir,
    maxPhotoStoreBytes: config.maxPhotoStoreBytes,
    publicUrl: config.publicUrl,
    ratePerMinute: config.ratePerMinute,
    clientAddress: (req, socket) => visitorAddress(socket, req.headers.get('x-forwarded-for'), trusts),
  });
  // Also when the served export predates a withdrawal (or an older version wrote it without the
  // withdrawal count): downloads refuse it until a current one exists.
  if (!exportIsCurrent(db, join(config.exportsDir, EXPORT_VERSION))) writeExport(db, config.exportsDir);

  // Nightly export and backup, once a day after the configured hour (UTC).
  let lastRun = '';
  const nightly = async () => {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    if (now.getUTCHours() < config.nightlyHourUtc || lastRun === day) return;
    lastRun = day;
    try {
      const manifest = writeExport(db, config.exportsDir, now);
      const backup = await backupCatalog(db, config.backupsDir, now);
      console.log(`Nightly: exported ${manifest.products} products, backed up to ${basename(backup)}`);
    } catch (err) {
      console.error('Nightly export/backup failed', err);
    }
  };
  setInterval(() => void nightly(), 10 * 60 * 1000).unref();

  serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
    console.log(`RailTally catalog listening on http://${config.host}:${info.port} (data: ${config.dataDir})`);
  });
}

function runUpload(config: CatalogConfig, argv: string[]) {
  const { flags, rest } = args(argv);
  const file = rest[0];
  const usage =
    'Usage: upload <file.xlsx|file.csv> --maker <key or name> --licence CC-BY-4.0|CC0-1.0 [--source manufacturer|community [--relabel]] --permission "<who agreed, when, how>" [--credit "<credit line>"] [--currency USD] [--by <your name>] [--apply]';
  if (!file || typeof flags.maker !== 'string' || typeof flags.permission !== 'string') throw new Error(usage);
  const licence = (typeof flags.licence === 'string' ? flags.licence : 'CC-BY-4.0') as Licence;
  if (!(LICENCES as readonly string[]).includes(licence))
    throw new Error(`Licence must be one of ${LICENCES.join(', ')}.`);
  const source = (typeof flags.source === 'string' ? flags.source : 'manufacturer') as UploadSource;
  if (!(UPLOAD_SOURCES as readonly string[]).includes(source))
    throw new Error(`Source must be one of ${UPLOAD_SOURCES.join(', ')}.`);
  const refs = loadReferences(config.seedDir);
  const maker = refs.resolve('manufacturer', flags.maker);
  if (!maker) throw new Error(`No manufacturer "${flags.maker}" in seed-data/manufacturers.csv.`);
  const db = open(config);
  try {
    const plan = planUpload(db, refs, new Uint8Array(readFileSync(file)), {
      manufacturerKey: maker.key,
      source,
      relabel: source === 'community' && flags.relabel === true,
      licence,
      credit: typeof flags.credit === 'string' ? flags.credit : null,
      permission: flags.permission,
      uploadedBy: typeof flags.by === 'string' ? flags.by : 'maintainer',
      fileName: basename(file),
      currency: typeof flags.currency === 'string' ? flags.currency : undefined,
    });
    console.log(
      `${maker.name} (${maker.key}), ${source} list, ${plan.options.licence}: ${plan.new.length} new, ${plan.changed.length} changed, ${plan.unchanged.length} unchanged, ${plan.problems.length} problem(s).`,
    );
    for (const p of plan.problems.slice(0, 30)) console.log(`  line ${p.line}: ${p.message}`);
    if (plan.problems.length > 30) console.log(`  … and ${plan.problems.length - 30} more`);
    for (const c of plan.changed.slice(0, 10)) {
      console.log(
        `  changed, line ${c.line} (${c.catalogNumber}${c.roadNumber ? ` ${c.roadNumber}` : ''}): ${Object.keys(c.changes ?? {}).join(', ')}`,
      );
    }
    if (!flags.apply) {
      console.log('Dry run: nothing written. Add --apply to publish the rows without problems.');
      return;
    }
    const result = applyUpload(db, refs, plan);
    console.log(
      `Applied: ${result.created} added, ${result.updated} updated, ${result.unchanged} unchanged, ${result.skipped} skipped (upload ${result.uploadId}).`,
    );
  } finally {
    db.close();
  }
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const config = loadCatalogConfig();
  switch (command) {
    case 'serve':
      return runServe(config);
    case 'upload':
      return runUpload(config, rest);
    case 'export': {
      const db = open(config);
      const m = writeExport(db, config.exportsDir);
      db.close();
      return console.log(`Exported ${m.products} products to ${join(config.exportsDir, EXPORT_VERSION)}`);
    }
    case 'withdrawn-count': {
      // For deploy/catalog-nightly.sh: an export to publish must carry this number.
      const db = open(config);
      const n = withdrawnCount(db);
      db.close();
      return console.log(String(n));
    }
    case 'backup': {
      const db = open(config);
      const path = await backupCatalog(db, config.backupsDir);
      db.close();
      return console.log(`Backed up to ${path}`);
    }
    case 'template':
      return process.stdout.write(templateCsv());
    case 'create-admin': {
      const { flags, rest: names } = args(rest);
      if (!names[0]) throw new Error('Usage: create-admin <username> [--name "<display name>"]');
      const db = open(config);
      try {
        const password = await createStaff(db, {
          username: names[0],
          displayName: typeof flags.name === 'string' ? flags.name : undefined,
        });
        console.log(`Created maintainer "${names[0].toLowerCase()}". Password: ${password}`);
        console.log('Sign in at /admin and change it under Account.');
      } finally {
        db.close();
      }
      return;
    }
    case 'reset-admin-password': {
      if (!rest[0]) throw new Error('Usage: reset-admin-password <username>');
      const db = open(config);
      try {
        console.log(`New password for "${rest[0].toLowerCase()}": ${await resetStaffPassword(db, rest[0])}`);
        console.log('Their other sign-ins were signed out. Change it under Account after signing in.');
      } finally {
        db.close();
      }
      return;
    }
    default:
      console.log(
        'Commands: serve | upload <file> --maker … --licence … --permission … [--apply] | export | withdrawn-count | backup | template | create-admin <username> | reset-admin-password <username>',
      );
      process.exitCode = command ? 1 : 0;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
