// The admin web interface (docs/community-catalog.md §6.6, phase 1.5): server-rendered pages
// at /admin for staff. Plain HTML forms, no scripts. Every page needs a signed-in staff member;
// every form posts back the session's CSRF token, cookies are HttpOnly + SameSite=Strict (and
// Secure over HTTPS), and everything shown is escaped.

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeCode } from '@railtally/core/normalize';
import { CATEGORIES } from '@railtally/shared';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import {
  changePassword,
  checkSignIn,
  endSession,
  MIN_PASSWORD_LENGTH,
  SignInLimiter,
  type Staff,
  sessionFor,
  startSession,
} from './auth.ts';
import { backupCatalog } from './backup.ts';
import { audit, type CatalogDb, LICENCES, type Licence, newId } from './db.ts';
import { type ProductEdit, updateProduct, withdrawProduct } from './edit.ts';
import { EXPORT_VERSION, writeExport } from './export.ts';
import { decidePhoto, isSha, photoQueue, type QueuedPhoto, readPhoto, storeSize } from './photos.ts';
import { deletePrefix, getPrefix, listPrefixes, type PrefixInput, type PrefixRow, savePrefix } from './prefixes.ts';
import { getProduct, licenceOf, type Release } from './products.ts';
import type { References, RefKind } from './references.ts';
import {
  approveAsExisting,
  approveGroups,
  assignPublicName,
  type Decision,
  EDIT_FIELDS,
  label,
  listSenders,
  pendingCount,
  publishWaiting,
  type QueueBatch,
  type ReviewEdits,
  rejectGroups,
  reviewBatch,
  reviewQueue,
  type SubmissionRow,
  setKeyBlocked,
  setKeyTrusted,
  setNameHidden,
  waitingEntries,
} from './review.ts';
import {
  approveSeries,
  type CatalogSeries,
  type CreateData,
  entryName,
  getSeries,
  type PlaceFacts,
  rejectSeries,
  type SeriesReviewEdits,
  type SeriesSubmissionRow,
  seriesQueue,
  type UpdateData,
  waitingSeriesSubmission,
} from './series.ts';
import { type Facts, REF_FIELDS, type RefField, TEXT_MAX } from './submissions.ts';
import {
  applyUpload,
  planUpload,
  UPLOAD_SOURCES,
  type UploadOptions,
  type UploadPlan,
  type UploadSource,
} from './upload.ts';

export interface AdminOptions {
  db: () => CatalogDb;
  refs: References;
  dataDir: string;
  exportsDir: string;
  backupsDir: string;
  /** https:// → Secure cookies. */
  publicUrl: string;
  clientAddress: (req: Request, socketAddress: string | undefined) => string;
}

const COOKIE = 'catalog_session';
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const PENDING_MAX_AGE = 60 * 60 * 1000;

type Env = {
  Bindings: { incoming?: { socket?: { remoteAddress?: string } } };
  Variables: { staff: Staff & { csrf: string; waiting: number } };
};

// --- HTML ------------------------------------------------------------------------------

/** Escapes text for HTML (element content and quoted attributes). */
export const h = (v: unknown): string =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );

const MESSAGES: Record<string, string> = {
  published: 'Upload published.',
  exported: 'Export written.',
  backedup: 'Backup made.',
  saved: 'Product saved.',
  unchanged: 'Nothing changed.',
  withdrawn: 'Product withdrawn.',
  withdrawnNoExport:
    'Product withdrawn, but the export could not be rewritten, so export downloads are off. Use Export now on the dashboard to bring them back.',
  password: 'Password changed. Your other sign-ins were signed out.',
  decided: 'Decision saved. The installs see it the next time they ask.',
  blocked: 'Key blocked: its sends are refused from now on.',
  unblocked: 'Key unblocked.',
  tokenRevoked: 'Token revoked.',
  publishedWaiting: 'Product published.',
  prefixSaved: 'Barcode prefix saved. Installs get it the next time they refresh their copy (within a week).',
  prefixDeleted: 'Barcode prefix deleted.',
  photoApproved: 'Photo approved. It shows on the product page now.',
  photoRejected: 'Photo rejected. The sender sees your note.',
  photoRemoved: 'Photo removed from the catalog.',
};

function page(
  title: string,
  staff: (Staff & { csrf: string; waiting?: number }) | null,
  body: string,
  message?: string | null,
): string {
  const nav = staff
    ? `<nav><a href="/admin">Dashboard</a><a href="/admin/review">Review${staff.waiting ? ` (${staff.waiting})` : ''}</a><a href="/admin/photos">Photos</a>${staff.role === 'maintainer' ? '<a href="/admin/upload">Upload</a><a href="/admin/uploads">Uploads</a><a href="/admin/senders">Senders</a><a href="/admin/prefixes">Barcode prefixes</a>' : ''}<a href="/admin/products">Products</a><a href="/admin/password">Account</a>
       <form method="post" action="/admin/logout" class="inline"><input type="hidden" name="csrf" value="${h(staff.csrf)}"><button class="link">Sign out (${h(staff.username)})</button></form></nav>`
    : '';
  const note =
    message && MESSAGES[message]
      ? `<p class="${message === 'withdrawnNoExport' ? 'bad' : 'ok'}">${h(MESSAGES[message])}</p>`
      : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${h(title)} · Catalog admin</title>
<style>
  :root { color-scheme: light dark; --green: #2e5e47; --line: #8884; }
  body { font: 15px/1.5 system-ui, sans-serif; max-width: 72rem; margin: 1.5rem auto; padding: 0 1rem; }
  nav { display: flex; flex-wrap: wrap; gap: 1rem; align-items: center; padding-bottom: .75rem; border-bottom: 1px solid var(--line); margin-bottom: 1rem; }
  a { color: var(--green); } @media (prefers-color-scheme: dark) { a, button.link { color: #6fb08f; } }
  h1 { font-size: 1.4rem; } h2 { font-size: 1.1rem; margin-top: 1.5rem; }
  table { border-collapse: collapse; width: 100%; margin: .5rem 0; } th, td { text-align: left; padding: .3rem .5rem; border-bottom: 1px solid var(--line); vertical-align: top; }
  label { display: block; margin-top: .6rem; font-weight: 600; } .hint { font-weight: 400; opacity: .75; font-size: .9em; }
  input[type=text], input[type=password], input[type=number], select, textarea { width: 100%; max-width: 32rem; box-sizing: border-box; padding: .4rem; font: inherit; }
  button { margin-top: .8rem; padding: .45rem 1rem; font: inherit; background: var(--green); color: #fff; border: 0; border-radius: .3rem; cursor: pointer; }
  button.secondary { background: transparent; color: inherit; border: 1px solid var(--line); }
  button.link { background: none; border: 0; padding: 0; margin: 0; color: var(--green); text-decoration: underline; }
  form.inline { display: inline; } .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); gap: 0 1.5rem; }
  .ok { background: #2e5e4722; border: 1px solid #2e5e4766; padding: .5rem .75rem; border-radius: .3rem; }
  .bad { background: #c0392b22; border: 1px solid #c0392b66; padding: .5rem .75rem; border-radius: .3rem; }
  .muted { opacity: .7; } code { font-size: .9em; } .num { text-align: right; }
</style></head><body>${nav}${note}${body}</body></html>`;
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** The longest text RailTally accepts for a fact, as a maxlength attribute (Antigravity review K8). */
const maxLength = (field: string) => {
  const max = (TEXT_MAX as Record<string, number>)[field];
  return max ? ` maxlength="${max}"` : '';
};

const csrfField = (staff: { csrf: string }) => `<input type="hidden" name="csrf" value="${h(staff.csrf)}">`;
const date = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '—');

// --- Routes ----------------------------------------------------------------------------

export function adminRoutes(opts: AdminOptions) {
  const app = new Hono<Env>();
  const limiter = new SignInLimiter();
  const secure = opts.publicUrl.startsWith('https://');
  const db = () => opts.db();
  const pendingDir = join(opts.dataDir, 'pending');
  const ip = (c: Context<Env>) => opts.clientAddress(c.req.raw, c.env?.incoming?.socket?.remoteAddress);
  const makerName = (key: string) => opts.refs.get('manufacturer', key)?.name ?? key;

  app.use('/admin/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    c.header('X-Robots-Tag', 'noindex');
    await next();
  });

  // Bodies are read whole into memory, so cap them before anything parses one (L2 review A5).
  // Sign-in is the only form anyone can post without a session; uploads are the only big one.
  const tooLarge = (c: Context<Env>) => c.text('Request too large.', 413);
  const loginLimit = bodyLimit({ maxSize: 16 * 1024, onError: tooLarge });
  const uploadLimit = bodyLimit({ maxSize: MAX_UPLOAD_BYTES + 1024 * 1024, onError: tooLarge });
  const formLimit = bodyLimit({ maxSize: 1024 * 1024, onError: tooLarge });
  app.use('/admin/*', (c, next) => {
    if (c.req.method !== 'POST') return next();
    if (c.req.path === '/admin/login') return loginLimit(c, next);
    if (c.req.path === '/admin/upload') return uploadLimit(c, next);
    return formLimit(c, next);
  });

  // Sign-in (the only admin pages open without a session).
  app.get('/admin/login', (c) => c.html(loginPage(null)));
  app.post('/admin/login', async (c) => {
    const key = ip(c);
    if (limiter.blocked(key)) return c.html(loginPage('Too many failed sign-ins. Wait 15 minutes.'), 429);
    // The form is read before a slot is taken, so slow uploads can't hold the slots (Codex review
    // of 1690fc6); both limits are checked again just before the password check.
    const form = await c.req.parseBody();
    if (limiter.blocked(key)) return c.html(loginPage('Too many failed sign-ins. Wait 15 minutes.'), 429);
    if (limiter.busy) {
      c.header('Retry-After', '5');
      return c.html(loginPage('Sign-in is busy. Try again in a few seconds.'), 503);
    }
    // Counted with nothing awaited since the checks above, so attempts sent together see each
    // other (Codex review #21).
    limiter.start(key);
    let staff: Awaited<ReturnType<typeof checkSignIn>>;
    try {
      staff = await checkSignIn(db(), String(form.username ?? ''), String(form.password ?? ''));
    } finally {
      limiter.finish(key);
    }
    if (!staff) {
      limiter.fail(key);
      return c.html(loginPage('Wrong username or password.'), 401);
    }
    limiter.clear(key);
    setCookie(c, COOKIE, startSession(db(), staff.id), {
      httpOnly: true,
      secure,
      sameSite: 'Strict',
      path: '/admin',
      maxAge: 12 * 60 * 60,
    });
    return c.redirect('/admin', 303);
  });

  // Home Assistant's question (§6.4): how many wait, and since when. A `pending:read` token, no
  // session; nothing else is readable with it.
  app.get('/admin/api/pending', (c) => {
    const m = /^Bearer\s+(rta_[A-Za-z0-9_-]{20,})$/.exec(c.req.header('authorization') ?? '');
    const row = m
      ? (db()
          .prepare("SELECT id FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL AND scope = 'pending:read'")
          .get(hashToken(m[1] as string)) as { id: string } | undefined)
      : undefined;
    if (!row) return c.json({ error: 'A valid token is needed.' }, 401);
    db().prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(Date.now(), row.id);
    return c.json(pendingCount(db()));
  });

  // Everything else: a signed-in staff member, and the CSRF token on every form.
  app.use('/admin/*', async (c, next) => {
    const staff = sessionFor(db(), getCookie(c, COOKIE));
    if (!staff) return c.redirect('/admin/login', 303);
    if (c.req.method === 'POST') {
      const form = await c.req.parseBody();
      if (form.csrf !== staff.csrf)
        return c.html(
          page('Expired', staff, '<p class="bad">That form expired. Go back, reload and try again.</p>'),
          403,
        );
    }
    c.set('staff', { ...staff, waiting: pendingCount(db()).pending });
    await next();
  });

  // Maintainer only (docs/community-catalog.md §6, roles): uploads and their history (which holds
  // the permission records), export, backup and withdrawals. Moderators review and edit
  // (Codex review #42).
  const maintainerOnly = (path: string) =>
    path === '/admin/upload' ||
    path.startsWith('/admin/upload/') ||
    path === '/admin/uploads' ||
    path === '/admin/export' ||
    path === '/admin/backup' ||
    path.startsWith('/admin/tokens') ||
    path === '/admin/senders' ||
    path.startsWith('/admin/senders/') ||
    path === '/admin/prefixes' ||
    path.startsWith('/admin/prefixes/') ||
    // Any id, even one holding an encoded "/" (the path here is decoded).
    (path.startsWith('/admin/products/') && (path.endsWith('/withdraw') || path.endsWith('/publish')));
  app.use('/admin/*', async (c, next) => {
    const staff = c.get('staff');
    if (staff.role !== 'maintainer' && maintainerOnly(c.req.path))
      return c.html(page('Not allowed', staff, '<p class="bad">Only the maintainer can do that.</p>'), 403);
    await next();
  });

  app.post('/admin/logout', (c) => {
    endSession(db(), getCookie(c, COOKIE));
    deleteCookie(c, COOKIE, { path: '/admin', secure });
    return c.redirect('/admin/login', 303);
  });

  // --- Dashboard ---
  app.get('/admin', (c) => {
    const staff = c.get('staff');
    const n = (sql: string) => (db().prepare(sql).get() as { n: number }).n;
    const manifestPath = join(opts.exportsDir, EXPORT_VERSION, 'manifest.json');
    const lastExport = existsSync(manifestPath)
      ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as { generatedAt: string }).generatedAt
          .slice(0, 16)
          .replace('T', ' ')
      : '—';
    const backups = existsSync(opts.backupsDir)
      ? readdirSync(opts.backupsDir)
          .filter((f) => f.endsWith('.sqlite'))
          .sort()
      : [];
    const lastBackup = backups.length
      ? date(statSync(join(opts.backupsDir, backups[backups.length - 1] as string)).mtimeMs)
      : '—';
    const uploads = db().prepare('SELECT * FROM uploads ORDER BY created_at DESC LIMIT 5').all() as UploadRow[];
    return c.html(
      page(
        'Dashboard',
        staff,
        `<h1>Community catalog</h1>
        <table><tbody>
          <tr><th>Published products</th><td>${n("SELECT count(*) AS n FROM products WHERE status = 'published'")}</td></tr>
          <tr><th>Manufacturers</th><td>${n("SELECT count(DISTINCT manufacturer_key) AS n FROM products WHERE status = 'published'")}</td></tr>
          <tr><th>Waiting for review</th><td><a href="/admin/review">${staff.waiting}</a></td></tr>
          <tr><th>Withdrawn</th><td>${n("SELECT count(*) AS n FROM products WHERE status = 'withdrawn'")}</td></tr>
          <tr><th>Last export</th><td>${h(lastExport)} UTC <span class="muted">(nightly; <a href="/exports/${EXPORT_VERSION}/manifest.json">manifest</a>)</span></td></tr>
          <tr><th>Last backup</th><td>${h(lastBackup)} UTC <span class="muted">(${backups.length} kept)</span></td></tr>
        </tbody></table>
        ${
          staff.role === 'maintainer'
            ? `<form method="post" action="/admin/export" class="inline">${csrfField(staff)}<button class="secondary">Export now</button></form>
        <form method="post" action="/admin/backup" class="inline">${csrfField(staff)}<button class="secondary">Back up now</button></form>
        <h2>Latest uploads</h2>${uploadsTable(uploads, makerName)}
        <p><a href="/admin/upload">Upload a catalog</a> · <a href="/admin/uploads">All uploads</a></p>`
            : ''
        }`,
        c.req.query('msg'),
      ),
    );
  });

  app.post('/admin/export', (c) => {
    writeExport(db(), opts.exportsDir);
    return c.redirect('/admin?msg=exported', 303);
  });
  app.post('/admin/backup', async (c) => {
    await backupCatalog(db(), opts.backupsDir);
    return c.redirect('/admin?msg=backedup', 303);
  });

  // --- Upload: form → dry run → publish ---
  app.get('/admin/upload', (c) =>
    c.html(page('Upload', c.get('staff'), uploadForm(c.get('staff'), opts.refs, null, {}))),
  );

  app.post('/admin/upload', async (c) => {
    const staff = c.get('staff');
    const form = await c.req.parseBody();
    const file = form.file;
    const values = Object.fromEntries(
      ['maker', 'source', 'relabel', 'licence', 'credit', 'permission', 'currency'].map((k) => [
        k,
        String(form[k] ?? ''),
      ]),
    );
    const again = (problem: string) =>
      c.html(page('Upload', staff, uploadForm(staff, opts.refs, problem, values)), 400);
    if (!(file instanceof File) || file.size === 0) return again('Choose a spreadsheet (.xlsx or .csv).');
    if (file.size > MAX_UPLOAD_BYTES) return again('That file is larger than 20 MB. Split it into smaller files.');
    if (!opts.refs.get('manufacturer', values.maker as string)) return again('Pick the manufacturer.');
    const source = (values.source || 'manufacturer') as UploadSource;
    if (!(UPLOAD_SOURCES as readonly string[]).includes(source)) return again('Pick whose list it is.');
    // A community list is always CC0 (planUpload sets it), so its licence choice doesn't matter.
    if (
      source === 'manufacturer' &&
      (!(LICENCES as readonly string[]).includes(values.licence as string) || values.licence === 'ODbL-1.0')
    )
      return again('Pick CC0 or CC BY.');
    if (!values.permission?.trim()) return again('Note who gave permission, when and how.');
    const options: UploadOptions = {
      manufacturerKey: values.maker as string,
      source,
      relabel: source === 'community' && values.relabel === 'yes',
      licence: (source === 'community' ? 'CC0-1.0' : values.licence) as Licence,
      credit: values.credit?.trim() || null,
      permission: (values.permission as string).trim().slice(0, 1000),
      uploadedBy: staff.username,
      fileName: file.name.slice(0, 200) || 'upload',
      currency: values.currency?.trim().toUpperCase() || undefined,
    };
    const bytes = new Uint8Array(await file.arrayBuffer());
    let plan: UploadPlan;
    try {
      plan = planUpload(db(), opts.refs, bytes, options);
    } catch (err) {
      return again(`That file couldn't be read: ${err instanceof Error ? err.message : 'unknown problem'}.`);
    }
    // Keep the file until Publish (re-checked then), at most an hour.
    mkdirSync(pendingDir, { recursive: true });
    for (const f of readdirSync(pendingDir)) {
      if (Date.now() - statSync(join(pendingDir, f)).mtimeMs > PENDING_MAX_AGE)
        rmSync(join(pendingDir, f), { force: true });
    }
    const id = newId();
    writeFileSync(join(pendingDir, `${id}.bin`), bytes);
    writeFileSync(
      join(pendingDir, `${id}.json`),
      JSON.stringify({ options: plan.options, by: staff.id, at: Date.now() }),
    );
    return c.html(page('Dry run', staff, dryRunPage(staff, id, plan, makerName)));
  });

  app.post('/admin/upload/:id/publish', (c) => {
    const staff = c.get('staff');
    const id = c.req.param('id');
    if (!/^[0-9a-f-]{36}$/.test(id)) return c.notFound();
    const metaPath = join(pendingDir, `${id}.json`);
    const binPath = join(pendingDir, `${id}.bin`);
    if (!existsSync(metaPath) || !existsSync(binPath)) {
      return c.html(
        page(
          'Upload',
          staff,
          '<p class="bad">That upload expired or was already published. Upload the file again.</p>',
        ),
        410,
      );
    }
    const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { options: UploadOptions; by: string; at: number };
    if (meta.by !== staff.id || Date.now() - meta.at > PENDING_MAX_AGE) {
      rmSync(metaPath, { force: true });
      rmSync(binPath, { force: true });
      return c.html(page('Upload', staff, '<p class="bad">That upload expired. Upload the file again.</p>'), 410);
    }
    try {
      // The re-check too: a failure is shown like any other, and the pending files go (L2 review F2).
      const plan = planUpload(db(), opts.refs, new Uint8Array(readFileSync(binPath)), meta.options);
      applyUpload(db(), opts.refs, plan);
    } catch (err) {
      return c.html(
        page('Upload', staff, `<p class="bad">${h(err instanceof Error ? err.message : 'The upload failed.')}</p>`),
        400,
      );
    } finally {
      rmSync(metaPath, { force: true });
      rmSync(binPath, { force: true });
    }
    return c.redirect('/admin/uploads?msg=published', 303);
  });

  app.get('/admin/uploads', (c) => {
    const uploads = db().prepare('SELECT * FROM uploads ORDER BY created_at DESC LIMIT 500').all() as UploadRow[];
    return c.html(
      page('Uploads', c.get('staff'), `<h1>Uploads</h1>${uploadsTable(uploads, makerName, true)}`, c.req.query('msg')),
    );
  });

  // --- Products ---
  app.get('/admin/products', (c) => {
    const q = (c.req.query('q') ?? '').trim().slice(0, 200);
    const where: string[] = [];
    const params: unknown[] = [];
    for (const word of q.split(/\s+/).slice(0, 6)) {
      const norm = normalizeCode(word);
      if (!norm) continue;
      where.push("(search_norm LIKE ? ESCAPE '\\' OR catalog_number_norm LIKE ? ESCAPE '\\' OR id = ?)");
      const like = `%${norm.replace(/[\\%_]/g, (x) => `\\${x}`)}%`;
      params.push(like, like, word);
    }
    const rows = db()
      .prepare(
        `SELECT id, manufacturer_key, catalog_number, name, scale_key, road_name_key, road_number, status, revision, updated_at FROM products ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC LIMIT 100`,
      )
      .all(...params) as ProductListRow[];
    return c.html(page('Products', c.get('staff'), productsPage(q, rows, opts.refs, makerName)));
  });

  app.get('/admin/products/:id', (c) => {
    const staff = c.get('staff');
    const page_ = productPage(db(), opts.refs, staff, c.req.param('id'), null, makerName);
    return page_ ? c.html(page('Product', staff, page_, c.req.query('msg'))) : c.notFound();
  });

  app.post('/admin/products/:id', async (c) => {
    const staff = c.get('staff');
    const id = c.req.param('id');
    const f = await c.req.parseBody();
    const str = (k: string) => String(f[k] ?? '');
    const edit: ProductEdit = {
      category: str('category'),
      catalogNumber: str('catalogNumber'),
      name: str('name'),
      scale: str('scale'),
      roadName: str('roadName'),
      roadNumber: str('roadNumber'),
      reportingMark: str('reportingMark'),
      paintScheme: str('paintScheme'),
      carType: str('carType'),
      prototypeModel: str('prototypeModel'),
      productLine: str('productLine'),
      trackSystem: str('trackSystem'),
      piecesPerPack: str('piecesPerPack'),
      isKit: f.isKit === 'on',
      discontinued: f.discontinued === 'on',
    };
    const result = updateProduct(db(), opts.refs, id, edit, staff.username);
    if (!result.ok) {
      const body = productPage(db(), opts.refs, staff, id, result.problems, makerName, edit);
      return body ? c.html(page('Product', staff, body), 400) : c.notFound();
    }
    return c.redirect(
      `/admin/products/${encodeURIComponent(id)}?msg=${result.changed.length ? 'saved' : 'unchanged'}`,
      303,
    );
  });

  app.post('/admin/products/:id/withdraw', async (c) => {
    const staff = c.get('staff');
    const id = c.req.param('id');
    const f = await c.req.parseBody();
    const result = withdrawProduct(
      db(),
      id,
      String(f.replacedBy ?? '').trim() || null,
      String(f.reason ?? '').slice(0, 500),
      staff.username,
    );
    if (!result.ok) {
      const body = productPage(db(), opts.refs, staff, id, [result.problem], makerName);
      return body ? c.html(page('Product', staff, body), 400) : c.notFound();
    }
    // The served export is rewritten at once, so a product withdrawn for text that shouldn't be
    // public doesn't stay downloadable until the night (Codex review of 1690fc6). The public
    // GitHub copy changes on the next nightly push. If the rewrite fails (a full disk, say), the
    // old export is taken down instead of staying up with the product in it, until Export now
    // works (Codex review of f6b04d5).
    try {
      writeExport(db(), opts.exportsDir);
    } catch (err) {
      console.error('Export after a withdrawal failed; export downloads are off until Export now', err);
      // Downloads already refuse an export older than the withdrawal (app.ts); removing it is
      // tidying up, and may fail too (Codex review of 92ec5a0).
      try {
        rmSync(join(opts.exportsDir, EXPORT_VERSION), { recursive: true, force: true });
      } catch {}
      return c.redirect(`/admin/products/${encodeURIComponent(id)}?msg=withdrawnNoExport`, 303);
    }
    return c.redirect(`/admin/products/${encodeURIComponent(id)}?msg=withdrawn`, 303);
  });

  // --- Review (§6.4) ---
  app.get('/admin/review', (c) =>
    c.html(
      page(
        'Review',
        c.get('staff'),
        queuePage(reviewQueue(db()), makerName) + seriesQueueSection(seriesQueue(db()), makerName),
        c.req.query('msg'),
      ),
    ),
  );

  // A series is decided whole, on its own page (§6.7).
  const seriesPage_ = (c: Context<Env>, id: string, problems: string[] | null, status = 200) => {
    const row = waitingSeriesSubmission(db(), id);
    if (!row) return c.redirect('/admin/review?msg=decided', 303);
    return c.html(
      page('Review', c.get('staff'), seriesReviewPage(db(), c.get('staff'), row, problems, makerName)),
      status as 200,
    );
  };
  app.get('/admin/review/series/:id', (c) => seriesPage_(c, c.req.param('id'), null));
  app.post('/admin/review/series/:id', async (c) => {
    const id = c.req.param('id');
    const f = await c.req.parseBody();
    const note = String(f.note ?? '');
    const result =
      f.decision === 'reject'
        ? rejectSeries(db(), id, reviewer(c), note)
        : approveSeries(db(), id, reviewer(c), seriesEditsFrom(f), note);
    return result.ok ? c.redirect('/admin/review?msg=decided', 303) : seriesPage_(c, id, result.problems, 400);
  });

  const reviewer = (c: Context<Env>) => ({ id: c.get('staff').id, username: c.get('staff').username });
  const batchPage_ = (c: Context<Env>, batchId: string, problems: string[] | null, status = 200) => {
    const batch = reviewBatch(db(), batchId);
    if (!batch) return c.redirect('/admin/review?msg=decided', 303);
    return c.html(
      page('Review', c.get('staff'), batchPage(db(), opts.refs, c.get('staff'), batch, problems, makerName)),
      status as 200,
    );
  };
  const decided = (c: Context<Env>, batchId: string, result: Decision) =>
    result.ok
      ? reviewBatch(db(), batchId)
        ? c.redirect(`/admin/review/${encodeURIComponent(batchId)}?msg=decided`, 303)
        : c.redirect('/admin/review?msg=decided', 303)
      : batchPage_(c, batchId, result.problems, 400);

  app.get('/admin/review/:batch', (c) => {
    const batch = reviewBatch(db(), c.req.param('batch'));
    if (!batch) return c.redirect('/admin/review', 303);
    return c.html(
      page(
        'Review',
        c.get('staff'),
        batchPage(db(), opts.refs, c.get('staff'), batch, null, makerName),
        c.req.query('msg'),
      ),
    );
  });

  app.post('/admin/review/:batch', async (c) => {
    const batchId = c.req.param('batch');
    const f = await c.req.parseBody();
    const groups = Object.keys(f)
      .filter((k) => k.startsWith('g:') && f[k] === 'on')
      .map((k) => k.slice(2));
    const note = String(f.note ?? '');
    if (f.decision === 'reject') return decided(c, batchId, rejectGroups(db(), batchId, groups, reviewer(c), note));
    const edits: Record<string, ReviewEdits> = {};
    const of = (id: string) => {
      edits[id] ??= {};
      return edits[id];
    };
    for (const [k, v] of Object.entries(f)) {
      if (typeof v !== 'string') continue;
      const field = /^e:([^:]+):(\w+)$/.exec(k);
      if (field && (EDIT_FIELDS as readonly string[]).includes(field[2] as string)) {
        const e = of(field[1] as string);
        e.values = { ...e.values, [field[2] as string]: v };
      }
      const out = /^leave:([^:]+):(\w+)$/.exec(k);
      if (out && v === 'on' && REF_FIELDS.some(([r]) => r === out[2])) {
        const e = of(out[1] as string);
        e.leaveOut = [...(e.leaveOut ?? []), out[2] as RefField];
      }
      const rev = /^rev:([^:]+)$/.exec(k);
      if (rev && /^\d+$/.test(v)) of(rev[1] as string).revision = Number(v);
    }
    return decided(c, batchId, approveGroups(db(), opts.refs, batchId, groups, reviewer(c), edits, note));
  });

  app.post('/admin/review/:batch/same', async (c) => {
    const batchId = c.req.param('batch');
    const f = await c.req.parseBody();
    const submission = String(f.submission ?? '');
    // The product id is in the field of the submission whose button was clicked (Codex
    // adversarial review of 5814c27), and the submission must belong to this send.
    const inBatch = db().prepare('SELECT 1 FROM submissions WHERE id = ? AND batch_id = ?').get(submission, batchId);
    if (!inBatch) return batchPage_(c, batchId, ['That submission isn’t part of this send.'], 400);
    return decided(
      c,
      batchId,
      approveAsExisting(db(), submission, String(f[`same:${submission}`] ?? ''), reviewer(c), String(f.note ?? '')),
    );
  });

  // --- Photos people sent (§6.9) ---------------------------------------------------------
  const photosDir = join(opts.dataDir, 'photos');
  const photoCard = (staff: { csrf: string }, ph: QueuedPhoto) => {
    const id = encodeURIComponent(ph.id);
    const buttons =
      ph.status === 'pending'
        ? `<button name="action" value="approve">Approve</button> <button name="action" value="reject" class="secondary">Reject</button>`
        : `<button name="action" value="remove" class="secondary">Remove from the catalog</button>`;
    return `<section class="card"><div style="display:flex;gap:1rem;flex-wrap:wrap;align-items:flex-start">
      <a href="/admin/photos/file/${h(ph.sha256)}"><img src="/admin/photos/file/${h(ph.sha256)}?thumb=1" alt="Photo to review" width="${Math.min(ph.width, 400)}" style="max-width:100%;height:auto"></a>
      <div><p><b><a href="/admin/products/${encodeURIComponent(ph.productId)}">${h(makerName(ph.manufacturerKey))} ${h(ph.catalogNumber)}</a></b><br>${h(ph.productName)}</p>
      <p class="muted">Sent by ${h(ph.senderName)} · ${h(date(ph.createdAt))} UTC · ${ph.width}×${ph.height}</p>
      <p class="muted">Right product? Their own model, not a catalog or shop picture? No people, house numbers, serial numbers or paperwork? No watermark?</p>
      <form method="post" action="/admin/photos/${id}">${csrfField(staff)}
        <label>Note to the sender (optional)<input name="note" maxlength="500"></label>
        ${buttons}</form></div></div></section>`;
  };
  app.get('/admin/photos', (c) => {
    const staff = c.get('staff');
    const waiting = photoQueue(db(), 'pending');
    // Every approved photo stays reachable for a takedown: 30 a page, newest approval first.
    const perPage = 30;
    const pageNo = Math.max(1, Math.min(10_000, Number.parseInt(c.req.query('page') ?? '1', 10) || 1));
    const live = photoQueue(db(), 'approved', perPage + 1, (pageNo - 1) * perPage);
    const more = live.length > perPage;
    live.length = Math.min(live.length, perPage);
    const pager = `<p>${pageNo > 1 ? `<a href="/admin/photos?page=${pageNo - 1}">Newer</a> ` : ''}${more ? `<a href="/admin/photos?page=${pageNo + 1}">Older</a>` : ''}</p>`;
    const mb = (storeSize(db()) / (1024 * 1024)).toFixed(1);
    return c.html(
      page(
        'Photos',
        staff,
        `<h1>Photos</h1><p class="muted">${mb} MB in use. A photo is public domain (CC0) once approved; removing it takes it off the catalog, but copies already made can't be recalled.</p>
        <h2>Waiting (${waiting.length})</h2>${waiting.map((x) => photoCard(staff, x)).join('') || '<p class="muted">Nothing is waiting.</p>'}
        <h2>Approved (newest first, page ${pageNo})</h2>${live.map((x) => photoCard(staff, x)).join('') || '<p class="muted">None here.</p>'}${pager}`,
        c.req.query('msg'),
      ),
    );
  });
  app.get('/admin/photos/file/:sha', (c) => {
    const sha = c.req.param('sha');
    const bytes = isSha(sha) ? readPhoto(photosDir, sha, c.req.query('thumb') === '1') : null;
    if (!bytes) return c.notFound();
    return c.body(new Uint8Array(bytes), 200, {
      'Content-Type': 'image/webp',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
  });
  app.post('/admin/photos/:id', async (c) => {
    const f = await c.req.parseBody();
    const action = String(f.action ?? '');
    if (action !== 'approve' && action !== 'reject' && action !== 'remove') return c.redirect('/admin/photos', 303);
    const done = decidePhoto(db(), photosDir, c.req.param('id'), action, c.get('staff').username, String(f.note ?? ''));
    if (!done.ok)
      return c.html(
        page(
          'Photos',
          c.get('staff'),
          `<p class="bad">${h(done.message)}</p><p><a href="/admin/photos">Back to photos</a></p>`,
        ),
        400,
      );
    const msg = action === 'approve' ? 'photoApproved' : action === 'reject' ? 'photoRejected' : 'photoRemoved';
    return c.redirect(`/admin/photos?msg=${msg}`, 303);
  });

  // Blocking a key (maintainer only, above).
  app.post('/admin/senders/:id/block', async (c) => {
    const f = await c.req.parseBody();
    const blocked = f.blocked === 'on';
    if (!setKeyBlocked(db(), c.req.param('id'), blocked, String(f.note ?? ''), c.get('staff').username))
      return c.notFound();
    const back = String(f.back ?? '');
    // Back to the page it came from: a review page, or a Senders view (its own query only).
    const sendersView = /^\/admin\/senders\?show=(all|trusted)(&q=[^&#]{0,300})?(&after=[0-9a-f-]{1,60})?$/.test(back);
    const to = /^\/admin\/(review(\/[^?#]*)?|senders)$/.test(back) || sendersView ? back : '/admin/review';
    return c.redirect(`${to}${to.includes('?') ? '&' : '?'}msg=${blocked ? 'blocked' : 'unblocked'}`, 303);
  });

  // Hiding a contributor's name from the public pages (maintainer only, above; §6.8).
  app.post('/admin/senders/:id/hide-name', async (c) => {
    const f = await c.req.parseBody();
    const hidden = f.hidden === 'on';
    if (!setNameHidden(db(), c.req.param('id'), hidden, c.get('staff').username)) return c.notFound();
    const back = String(f.back ?? '');
    const sendersView = /^\/admin\/senders\?show=(all|trusted)(&q=[^&#]{0,300})?(&after=[0-9a-f-]{1,60})?$/.test(back);
    const to = back === '/admin/senders' || sendersView ? back : '/admin/senders?show=all';
    return c.redirect(`${to}${to.includes('?') ? '&' : '?'}msg=${hidden ? 'nameHidden' : 'nameAllowed'}`, 303);
  });

  // Giving a contributor a public name, even one kept for the catalog team (maintainer only,
  // above; the maintainer 2026-12-19): how the maintainer's own key is "RailTally".
  app.post('/admin/senders/:id/set-name', async (c) => {
    const f = await c.req.parseBody();
    const done = assignPublicName(db(), c.req.param('id'), String(f.name ?? ''), c.get('staff').username);
    if (!done.ok && done.code === 'missing') return c.notFound();
    const back = String(f.back ?? '');
    const sendersView = /^\/admin\/senders\?show=(all|trusted)(&q=[^&#]{0,300})?(&after=[0-9a-f-]{1,60})?$/.test(back);
    const to = back === '/admin/senders' || sendersView ? back : '/admin/senders?show=all';
    const msg = done.ok
      ? 'nameSet'
      : done.code === 'taken'
        ? 'nameTaken'
        : done.code === 'blocked'
          ? 'nameBlocked'
          : 'nameBad';
    return c.redirect(`${to}${to.includes('?') ? '&' : '?'}msg=${msg}`, 303);
  });

  // Trusting a key (maintainer only, above; the maintainer 2026-12-18): its sends are approved as
  // they arrive, unless a check flags them (trusted.ts).
  app.post('/admin/senders/:id/trust', async (c) => {
    const f = await c.req.parseBody();
    const trusted = f.trusted === 'on';
    const done = setKeyTrusted(db(), c.req.param('id'), trusted, c.get('staff').username);
    if (done === 'missing') return c.notFound();
    const back = String(f.back ?? '');
    const sendersView = /^\/admin\/senders\?show=(all|trusted)(&q=[^&#]{0,300})?(&after=[0-9a-f-]{1,60})?$/.test(back);
    const to = back === '/admin/senders' || sendersView ? back : '/admin/senders?show=trusted';
    const msg = done === 'blocked' ? 'trustBlocked' : trusted ? 'trusted' : 'untrusted';
    return c.redirect(`${to}${to.includes('?') ? '&' : '?'}msg=${msg}`, 303);
  });

  // Senders (maintainer only): blocked keys, every contributor (to block anyone, the maintainer 2026-12-13),
  // and finding one by the reference a blocked install quotes.
  app.get('/admin/senders', (c) => {
    const staff = c.get('staff');
    const ref = (c.req.query('ref') ?? '').slice(0, 20);
    const all = !ref && c.req.query('show') === 'all';
    const trustedView = !ref && c.req.query('show') === 'trusted';
    const name = all ? (c.req.query('q') ?? '').slice(0, 100) : '';
    const afterQ = all ? (c.req.query('after') ?? '') : '';
    const after = /^[0-9a-f-]{1,60}$/.test(afterQ) ? afterQ : '';
    const { rows, more } = listSenders(db(), {
      reference: ref || undefined,
      all,
      trusted: trustedView,
      name,
      after: after || undefined,
    });
    const msg = c.req.query('msg');
    // Where Block / Unblock comes back to: this same view.
    const here = all
      ? `/admin/senders?${new URLSearchParams({ show: 'all', ...(name ? { q: name } : {}), ...(after ? { after } : {}) })}`
      : trustedView
        ? '/admin/senders?show=trusted'
        : '/admin/senders';
    const pageLink = (from: string | null, text: string) =>
      `<a href="/admin/senders?${h(String(new URLSearchParams({ show: 'all', ...(name ? { q: name } : {}), ...(from ? { after: from } : {}) })))}">${text}</a>`;
    const tab = (on: boolean, href: string, text: string) =>
      on ? `<strong>${text}</strong>` : `<a href="${href}">${text}</a>`;
    const tabs = `<p>${tab(!all && !trustedView, '/admin/senders', 'Blocked')} · ${tab(trustedView, '/admin/senders?show=trusted', 'Trusted')} · ${tab(all, '/admin/senders?show=all', 'All contributors')}</p>`;
    const search = trustedView
      ? '<p class="muted">What a trusted key sends (new products, corrections and series) is published as it arrives. Anything a check flags still waits for review: probably already in the catalog, a list entry the catalog doesn’t know, a correction to a product that changed since, or anything approving would refuse. Blocking a key takes its trust away.</p>'
      : all
        ? `<form method="get" action="/admin/senders"><input type="hidden" name="show" value="all"><input type="text" name="q" value="${h(name)}" maxlength="100" placeholder="Name"> <button class="secondary">Search</button>${name ? ' <a href="/admin/senders?show=all">Show everyone</a>' : ''}</form>`
        : `<p class="muted">A blocked install shows its reference (RTK-…) on its Settings → Admin page and is asked to email info@railtally.com quoting it. Look it up here.</p>
      <form method="get" action="/admin/senders"><input type="text" name="ref" value="${h(ref)}" maxlength="20" placeholder="RTK-3F9A21C0"> <button class="secondary">Find</button>${ref ? ' <a href="/admin/senders">Show all blocked</a>' : ''}</form>`;
    const empty = ref
      ? 'No key has that reference.'
      : all
        ? name
          ? 'No contributor has that name.'
          : 'No contributors yet.'
        : trustedView
          ? 'No trusted keys.'
          : 'No blocked keys.';
    const body = `<h1>Senders</h1>
      ${
        new Map([
          ['unblocked', '<p class="good">Unblocked.</p>'],
          ['blocked', '<p class="good">Blocked.</p>'],
          ['trusted', '<p class="good">Trusted: its sends are published as they arrive.</p>'],
          ['untrusted', '<p class="good">No longer trusted: its sends wait for review.</p>'],
          ['nameHidden', '<p class="good">Name hidden: the contributor is shown as anonymous.</p>'],
          ['nameSet', '<p class="good">Public name set: the contributor is now credited by it.</p>'],
          ['nameTaken', '<p class="bad">Another contributor already uses that name.</p>'],
          ['nameBlocked', '<p class="bad">A blocked key can’t be given a public name. Unblock it first.</p>'],
          [
            'nameBad',
            '<p class="bad">That name can’t be used: it needs 2 to 40 characters and no web or email address.</p>',
          ],
          ['nameAllowed', '<p class="good">Name allowed again: the contributor can choose to be credited.</p>'],
          ['trustBlocked', '<p class="bad">A blocked key can’t be trusted. Unblock it first.</p>'],
        ]).get(msg ?? '') ?? ''
      }
      ${tabs}
      ${all ? '<p class="muted">Every install that asked for a submit key, newest first. Names are what the contributor typed and may repeat; the reference tells installs apart.</p>' : ''}
      ${search}
      ${
        rows.length === 0
          ? `<p>${empty}</p>`
          : `<table><thead><tr><th>Reference</th><th>Name</th><th>Credited</th><th>Approved / rejected</th><th>Made</th><th>Last used</th><th>Blocked</th><th>Trusted</th><th></th></tr></thead><tbody>
        ${rows
          .map(
            (
              r,
            ) => `<tr><td><code>${h(r.reference)}</code></td><td>${h(r.displayName)}</td><td>${r.nameHidden ? 'Hidden' : r.credited ? 'Public' : 'Anonymous'}</td><td>${r.approved} / ${r.rejected}</td>
              <td>${h(date(r.createdAt))}</td><td>${h(date(r.lastUsedAt))}</td>
              <td>${r.blocked ? `${h(date(r.blockedAt))}${r.blockedNote ? `<br><span class="muted">${h(r.blockedNote)}</span>` : ''}` : 'No'}</td>
              <td>${r.trusted ? h(date(r.trustedAt)) : 'No'}</td>
              <td>${
                r.blocked
                  ? ''
                  : `<form method="post" action="/admin/senders/${h(encodeURIComponent(r.id))}/trust" class="inline">${csrfField(staff)}
                <input type="hidden" name="back" value="${h(here)}">
                ${r.trusted ? `<button class="secondary" aria-label="Stop trusting ${h(r.displayName)}">Stop trusting</button>` : `<input type="hidden" name="trusted" value="on"><button class="secondary" aria-label="Trust ${h(r.displayName)}">Trust</button>`}
              </form> `
              }<form method="post" action="/admin/senders/${h(encodeURIComponent(r.id))}/hide-name" class="inline">${csrfField(staff)}
                <input type="hidden" name="back" value="${h(here)}">
                ${r.nameHidden ? '<button class="secondary">Allow name</button>' : `<input type="hidden" name="hidden" value="on"><button class="secondary" aria-label="Hide ${h(r.displayName)} from the public pages">Hide name</button>`}
              </form> ${
                r.blocked
                  ? ''
                  : `<form method="post" action="/admin/senders/${h(encodeURIComponent(r.id))}/set-name" class="inline">${csrfField(staff)}
                <input type="hidden" name="back" value="${h(here)}">
                <input type="text" name="name" maxlength="40" placeholder="Public name" aria-label="Public name for ${h(r.displayName)}"> <button class="secondary">Set public name</button>
              </form> `
              }<form method="post" action="/admin/senders/${h(encodeURIComponent(r.id))}/block" class="inline">${csrfField(staff)}
                <input type="hidden" name="back" value="${h(here)}">
                ${r.blocked ? '<button class="secondary">Unblock</button>' : `<input type="hidden" name="blocked" value="on"><input type="text" name="note" maxlength="500" placeholder="Why (kept privately)" aria-label="Why block ${h(r.displayName)} (kept privately)"> <button class="secondary">Block</button>`}
              </form></td></tr>`,
          )
          .join('')}
        </tbody></table>`
      }
      ${all && (after || more) ? `<p>${after ? pageLink(null, '← Back to the newest') : ''}${after && more ? ' · ' : ''}${more ? pageLink(rows.at(-1)?.id ?? null, 'Older →') : ''}</p>` : ''}`;
    return c.html(page('Senders', staff, body));
  });

  app.post('/admin/products/:id/publish', (c) => {
    const id = c.req.param('id');
    const result = publishWaiting(db(), id, c.get('staff').username);
    if (!result.ok) {
      const body = productPage(db(), opts.refs, c.get('staff'), id, result.problems, makerName);
      return body ? c.html(page('Product', c.get('staff'), body), 400) : c.notFound();
    }
    return c.redirect(`/admin/products/${encodeURIComponent(id)}?msg=publishedWaiting`, 303);
  });

  // --- Barcode prefixes (maintainer only, above; the maintainer 2026-12-16) ---
  const prefixesPage_ = (
    c: Context<Env>,
    editing: PrefixRow | null,
    values: Record<string, string> | null,
    problems: string[],
    status: 200 | 400 = 200,
  ) =>
    c.html(
      page(
        'Barcode prefixes',
        c.get('staff'),
        prefixesPage(c.get('staff'), opts.refs, listPrefixes(db()), editing, values, problems, makerName),
        c.req.query('msg'),
      ),
      status,
    );
  app.get('/admin/prefixes', (c) => prefixesPage_(c, null, null, []));
  app.get('/admin/prefixes/:id', (c) => {
    const row = getPrefix(db(), c.req.param('id'));
    return row ? prefixesPage_(c, row, null, []) : c.notFound();
  });
  const savePrefixForm = async (c: Context<Env>, id: string | null) => {
    const f = await c.req.parseBody({ all: true });
    const values: Record<string, string> = {};
    for (const k of [
      'prefix',
      'length',
      'manufacturerKey',
      'numberStart',
      'numberLength',
      'numberFormat',
      'checkedWith',
      'note',
    ])
      values[k] = String(f[k] ?? '').trim();
    const scales = ([] as unknown[])
      .concat(f.scaleKeys ?? [])
      .map(String)
      .filter(Boolean);
    values.scaleKeys = scales.join(',');
    const int = (v: string) => (v === '' ? null : /^\d+$/.test(v) ? Number(v) : Number.NaN);
    const input: PrefixInput = {
      prefix: values.prefix as string,
      length: int(values.length as string) ?? Number.NaN,
      manufacturerKey: values.manufacturerKey as string,
      scaleKeys: scales,
      numberStart: int(values.numberStart as string),
      numberLength: int(values.numberLength as string),
      numberFormat: values.numberFormat || null,
      checkedWith: (values.checkedWith as string).replace(/[\s-]+/g, ''),
      note: values.note || null,
    };
    const editing = id ? getPrefix(db(), id) : null;
    if (id && !editing) return c.notFound();
    const result = savePrefix(db(), opts.refs, id, input, c.get('staff').username);
    if (!result.ok) return prefixesPage_(c, editing, values, result.problems, 400);
    return c.redirect('/admin/prefixes?msg=prefixSaved', 303);
  };
  app.post('/admin/prefixes', (c) => savePrefixForm(c, null));
  app.post('/admin/prefixes/:id/delete', (c) =>
    deletePrefix(db(), c.req.param('id'), c.get('staff').username)
      ? c.redirect('/admin/prefixes?msg=prefixDeleted', 303)
      : c.notFound(),
  );
  app.post('/admin/prefixes/:id', (c) => savePrefixForm(c, c.req.param('id')));

  // --- Tokens for programs (maintainer only, above): Home Assistant's pending:read ---
  app.post('/admin/tokens', async (c) => {
    const staff = c.get('staff');
    const f = await c.req.parseBody();
    const name = String(f.name ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);
    if (!name) return c.html(page('Account', staff, passwordPage(db(), staff, 'Give the token a name.')), 400);
    const token = `rta_${randomBytes(32).toString('base64url')}`;
    const id = newId();
    db()
      .prepare(
        "INSERT INTO api_tokens (id, account_id, name, token_hash, scope, created_at) VALUES (?, ?, ?, ?, 'pending:read', ?)",
      )
      .run(id, staff.id, name, hashToken(token), Date.now());
    audit(db(), {
      actor: staff.username,
      action: 'api_token.create',
      targetType: 'api_tokens',
      targetId: id,
      detail: { name },
    });
    return c.html(page('Account', staff, passwordPage(db(), staff, null, token)));
  });
  app.post('/admin/tokens/:id/revoke', (c) => {
    const staff = c.get('staff');
    const r = db()
      .prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(Date.now(), c.req.param('id'));
    if (r.changes === 0) return c.notFound();
    audit(db(), {
      actor: staff.username,
      action: 'api_token.revoke',
      targetType: 'api_tokens',
      targetId: c.req.param('id'),
      detail: {},
    });
    return c.redirect('/admin/password?msg=tokenRevoked', 303);
  });

  // --- Account ---
  app.get('/admin/password', (c) =>
    c.html(page('Account', c.get('staff'), passwordPage(db(), c.get('staff'), null), c.req.query('msg'))),
  );
  app.post('/admin/password', async (c) => {
    const staff = c.get('staff');
    const f = await c.req.parseBody();
    const next = String(f.next ?? '');
    if (next !== String(f.confirm ?? ''))
      return c.html(page('Account', staff, passwordPage(db(), staff, 'The new passwords don’t match.')), 400);
    const problem = await changePassword(db(), staff, String(f.current ?? ''), next, getCookie(c, COOKIE) ?? '');
    if (problem) return c.html(page('Account', staff, passwordPage(db(), staff, problem)), 400);
    return c.redirect('/admin/password?msg=password', 303);
  });

  return app;
}

// --- Page bodies -----------------------------------------------------------------------

interface UploadRow {
  id: string;
  manufacturer_key: string;
  uploaded_by: string;
  file_name: string;
  licence: string;
  credit: string | null;
  permission: string;
  counts: string;
  applied_at: number | null;
  created_at: number;
}

interface ProductListRow {
  id: string;
  manufacturer_key: string;
  catalog_number: string;
  name: string;
  scale_key: string | null;
  road_name_key: string | null;
  road_number: string | null;
  status: string;
  revision: number;
  updated_at: number;
}

function loginPage(problem: string | null): string {
  return page(
    'Sign in',
    null,
    `<h1>Catalog admin</h1>${problem ? `<p class="bad">${h(problem)}</p>` : ''}
    <form method="post" action="/admin/login">
      <label>Username <input type="text" name="username" autocomplete="username" required></label>
      <label>Password <input type="password" name="password" autocomplete="current-password" required></label>
      <button>Sign in</button>
    </form>
    <p class="muted">Forgot your password? Run <code>node apps/catalog/src/main.ts reset-admin-password &lt;username&gt;</code> on the server.</p>`,
  );
}

function uploadsTable(rows: UploadRow[], makerName: (k: string) => string, full = false): string {
  if (!rows.length) return '<p class="muted">No uploads yet.</p>';
  return `<table><thead><tr><th>When (UTC)</th><th>Manufacturer</th><th>File</th><th>Licence</th><th class="num">Added</th><th class="num">Updated</th><th class="num">Unchanged</th><th class="num">Skipped</th>${full ? '<th>Permission</th><th>By</th>' : ''}</tr></thead><tbody>
  ${rows
    .map((u) => {
      const n = JSON.parse(u.counts) as { created?: number; updated?: number; unchanged?: number; problems?: number };
      return `<tr><td>${h(date(u.applied_at ?? u.created_at))}</td><td>${h(makerName(u.manufacturer_key))}</td><td>${h(u.file_name)}</td>
      <td>${h(u.licence)}${u.credit ? `<br><span class="muted">${h(u.credit)}</span>` : ''}</td>
      <td class="num">${h(n.created ?? 0)}</td><td class="num">${h(n.updated ?? 0)}</td><td class="num">${h(n.unchanged ?? 0)}</td><td class="num">${h(n.problems ?? 0)}</td>
      ${full ? `<td>${h(u.permission)}</td><td>${h(u.uploaded_by)}</td>` : ''}</tr>`;
    })
    .join('')}</tbody></table>`;
}

function uploadForm(
  staff: { csrf: string },
  refs: References,
  problem: string | null,
  values: Record<string, string>,
): string {
  const makers = refs
    .list('manufacturer')
    .map((m) => `<option value="${h(m.key)}"${values.maker === m.key ? ' selected' : ''}>${h(m.name)}</option>`)
    .join('');
  const licence = values.licence || 'CC-BY-4.0';
  const source = values.source || 'manufacturer';
  return `<h1>Upload a catalog</h1>${problem ? `<p class="bad">${h(problem)}</p>` : ''}
  <p class="muted">One manufacturer per file. Columns as in the <a href="/template.csv">template</a>; <code>category</code>, <code>catalog_number</code> and <code>name</code> are required. You'll see a dry run before anything is published.</p>
  <form method="post" action="/admin/upload" enctype="multipart/form-data">${csrfField(staff)}
    <label>Spreadsheet <span class="hint">.xlsx or .csv, up to 20 MB</span><input type="file" name="file" accept=".xlsx,.csv" required></label>
    <label>Manufacturer <span class="hint">must be in seed-data/manufacturers.csv</span><select name="maker" required><option value="">Pick one…</option>${makers}</select></label>
    <label>Whose list</label>
    <label class="hint"><input type="radio" name="source" value="manufacturer"${source === 'manufacturer' ? ' checked' : ''}> The manufacturer's own list (shown as "Source: the manufacturer")</label>
    <label class="hint"><input type="radio" name="source" value="community"${source === 'community' ? ' checked' : ''}> A list we put together from boxes and notes (shown as "Source: the community", always CC0)</label>
    <label class="hint"><input type="checkbox" name="relabel" value="yes"${values.relabel === 'yes' ? ' checked' : ''}> Our own list, uploaded before as the manufacturer's by mistake: relabel the products that carry this same credit line</label>
    <label>Licence <span class="hint">for the manufacturer's own list</span></label>
    <label class="hint"><input type="radio" name="licence" value="CC-BY-4.0"${licence === 'CC-BY-4.0' ? ' checked' : ''}> CC BY 4.0 (anyone sharing the data must credit the maker; the default)</label>
    <label class="hint"><input type="radio" name="licence" value="CC0-1.0"${licence === 'CC0-1.0' ? ' checked' : ''}> CC0 1.0 (public domain, if the maker prefers it)</label>
    <label>Credit line <span class="hint">shown with every product, whatever the licence; leave empty for "Product data from &lt;maker&gt;" (a community list then has none)</span><input type="text" name="credit" maxlength="300" value="${h(values.credit)}"></label>
    <label>Permission <span class="hint">who agreed, when and how; for a list we put together, where the facts came from (kept privately)</span><input type="text" name="permission" maxlength="1000" required value="${h(values.permission)}"></label>
    <label>Currency for MSRP <span class="hint">when a row has none; default USD</span><input type="text" name="currency" maxlength="3" value="${h(values.currency)}"></label>
    <button>Check the file (dry run)</button>
  </form>`;
}

function changeText(v: unknown): string {
  if (Array.isArray(v)) return `${v.length} item(s)`;
  if (v === null || v === undefined || v === '') return '—';
  return String(v);
}

function dryRunPage(staff: { csrf: string }, id: string, plan: UploadPlan, makerName: (k: string) => string): string {
  const fatal = plan.problems.some((p) => p.line <= 1 && !p.message.startsWith('Ignored columns'));
  const o = plan.options;
  const rows = (list: typeof plan.new, limit = 300) =>
    list
      .slice(0, limit)
      .map(
        (r) =>
          `<tr><td class="num">${r.line}</td><td>${h(r.catalogNumber)}</td><td>${h(r.roadNumber)}</td><td>${h(r.name)}</td></tr>`,
      )
      .join('');
  return `<h1>Dry run: ${h(makerName(o.manufacturerKey))}</h1>
  <p>${h(o.fileName)} · ${o.source === 'community' ? (o.relabel ? 'Community list (relabelling our earlier upload)' : 'Community list') : 'Manufacturer’s list'} · ${h(o.licence)}${o.credit ? ` · ${h(o.credit)}` : ''}</p>
  <p><strong>${plan.new.length}</strong> new · <strong>${plan.changed.length}</strong> changed · <strong>${plan.unchanged.length}</strong> unchanged · <strong>${plan.problems.length}</strong> problem(s). Nothing has been written yet.</p>
  ${
    fatal
      ? '<p class="bad">This file can’t be published. Fix the problems below and upload it again.</p>'
      : `<form method="post" action="/admin/upload/${h(id)}/publish">${csrfField(staff)}<button>Publish ${plan.new.length + plan.changed.length} product(s)</button> <a href="/admin/upload">Cancel</a></form>
         ${plan.problems.length ? '<p class="muted">Rows with problems are skipped; fix them and upload again later.</p>' : ''}`
  }
  ${plan.problems.length ? `<h2>Problems</h2><table><thead><tr><th class="num">Line</th><th>What</th></tr></thead><tbody>${plan.problems.map((p) => `<tr><td class="num">${p.line}</td><td>${h(p.message)}</td></tr>`).join('')}</tbody></table>` : ''}
  ${
    plan.changed.length
      ? `<h2>Changed</h2><table><thead><tr><th class="num">Line</th><th>Catalog no.</th><th>Road no.</th><th>Changes</th></tr></thead><tbody>${plan.changed
          .slice(0, 300)
          .map(
            (r) =>
              `<tr><td class="num">${r.line}</td><td>${h(r.catalogNumber)}</td><td>${h(r.roadNumber)}</td><td>${Object.entries(
                r.changes ?? {},
              )
                .map(([k, [a, b]]) => `${h(k.replace(/_/g, ' '))}: ${h(changeText(a))} → ${h(changeText(b))}`)
                .join('<br>')}</td></tr>`,
          )
          .join('')}</tbody></table>`
      : ''
  }
  ${plan.new.length ? `<h2>New</h2><table><thead><tr><th class="num">Line</th><th>Catalog no.</th><th>Road no.</th><th>Name</th></tr></thead><tbody>${rows(plan.new)}</tbody></table>${plan.new.length > 300 ? `<p class="muted">…and ${plan.new.length - 300} more.</p>` : ''}` : ''}`;
}

const refName = (refs: References, kind: RefKind, key: string | null) =>
  key ? (refs.get(kind, key)?.name ?? key) : '';

function productsPage(q: string, rows: ProductListRow[], refs: References, makerName: (k: string) => string): string {
  return `<h1>Products</h1>
  <form method="get" action="/admin/products"><label>Search <span class="hint">catalog number, words or a product id</span><input type="text" name="q" value="${h(q)}"></label><button class="secondary">Search</button></form>
  ${
    rows.length
      ? `<table><thead><tr><th>Manufacturer</th><th>Catalog no.</th><th>Name</th><th>Scale</th><th>Road</th><th>Status</th><th class="num">Rev.</th><th>Updated (UTC)</th></tr></thead><tbody>${rows
          .map(
            (r) =>
              `<tr><td>${h(makerName(r.manufacturer_key))}</td><td><a href="/admin/products/${h(r.id)}">${r.catalog_number ? h(r.catalog_number) : '<span class="muted">only in a set</span>'}</a></td><td>${h(r.name)}</td><td>${h(refName(refs, 'scale', r.scale_key))}</td>
              <td>${h([refName(refs, 'road_name', r.road_name_key), r.road_number].filter(Boolean).join(' '))}</td><td>${h(r.status)}</td><td class="num">${r.revision}</td><td>${h(date(r.updated_at))}</td></tr>`,
          )
          .join(
            '',
          )}</tbody></table>${rows.length === 100 ? '<p class="muted">Showing the first 100; search to narrow it down.</p>' : ''}`
      : '<p class="muted">No products found.</p>'
  }`;
}

/** The form value for a reference: its name if that resolves back to it, otherwise its key. */
function refField(refs: References, kind: RefKind, key: string | null, maker: string): string {
  if (!key) return '';
  const name = refs.get(kind, key)?.name;
  return name && refs.resolve(kind, name, maker)?.key === key ? name : key;
}

function productPage(
  db: CatalogDb,
  refs: References,
  staff: { csrf: string; role: Staff['role'] },
  id: string,
  problems: string[] | null,
  makerName: (k: string) => string,
  typed?: ProductEdit,
): string | null {
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  const p = getProduct(db, id);
  // As published: the strictest licence of its parts and every credit (Antigravity review of 97f46d0).
  const terms = licenceOf(
    row.licence as Licence,
    (row.credit as string | null) ?? null,
    JSON.parse(String(row.releases)) as Release[],
  );
  const maker = row.manufacturer_key as string;
  const v: ProductEdit = typed ?? {
    category: row.category as string,
    catalogNumber: row.catalog_number as string,
    name: row.name as string,
    scale: refField(refs, 'scale', row.scale_key as string | null, maker),
    roadName: refField(refs, 'road_name', row.road_name_key as string | null, maker),
    roadNumber: (row.road_number as string | null) ?? '',
    reportingMark: (row.reporting_mark as string | null) ?? '',
    paintScheme: (row.paint_scheme as string | null) ?? '',
    carType: refField(refs, 'car_type', row.car_type_key as string | null, maker),
    prototypeModel: refField(refs, 'prototype_model', row.prototype_model_key as string | null, maker),
    productLine: refField(refs, 'product_line', row.product_line_key as string | null, maker),
    trackSystem: refField(refs, 'track_system', row.track_system_key as string | null, maker),
    piecesPerPack: String(row.pieces_per_pack),
    isKit: row.is_kit === 1,
    discontinued: row.discontinued === 1,
  };
  const withdrawn = row.status === 'withdrawn';
  const waiting =
    row.status === 'needs_reference'
      ? `<div class="bad"><p>Not public yet: it waits for list entries the sender wrote${waitingEntries(db, id)
          .map((u) => ` · ${h(u.field)}: “${h(u.text)}”`)
          .join('')}. Add them to the seed lists, set them below (or leave them empty), then publish it.</p>${
          staff.role === 'maintainer'
            ? `<form method="post" action="/admin/products/${h(id)}/publish">${csrfField(staff)}<button>Publish</button></form>`
            : ''
        }</div>`
      : '';
  const history = db
    .prepare(
      "SELECT at, actor, action, detail FROM audit_log WHERE target_type = 'products' AND target_id = ? ORDER BY at DESC LIMIT 50",
    )
    .all(id) as { at: number; actor: string; action: string; detail: string }[];
  const field = (name: keyof ProductEdit, label: string, hint = '') =>
    `<label>${h(label)}${hint ? ` <span class="hint">${h(hint)}</span>` : ''}<input type="text" name="${name}" value="${h(v[name])}"${maxLength(name)}></label>`;
  const releases = (
    JSON.parse(row.releases as string) as {
      label: string | null;
      on: string | null;
      msrpMinor: number | null;
      msrpCurrency: string | null;
    }[]
  )
    .map(
      (r) =>
        `<li>${h([r.label, r.on, r.msrpMinor != null ? `${(r.msrpMinor / 100).toFixed(2)} ${r.msrpCurrency}` : null].filter(Boolean).join(' · '))}</li>`,
    )
    .join('');
  return `<p><a href="/admin/products">← Products</a></p>
  <h1>${h(row.name)} <span class="muted">(${h(makerName(maker))} ${h(row.catalog_number)})</span></h1>
  ${problems ? `<div class="bad">${problems.map((x) => `<p>${h(x)}</p>`).join('')}</div>` : ''}${waiting}
  <table><tbody>
    <tr><th>Id</th><td><code>${h(id)}</code></td></tr>
    <tr><th>Status</th><td>${h(row.status)}${row.replaced_by ? ` → <a href="/admin/products/${h(row.replaced_by)}">${h(row.replaced_by)}</a>` : ''} · revision ${h(row.revision)}</td></tr>
    <tr><th>Source and licence</th><td>${h(row.source)} · ${h(terms.licence)}${terms.credits.length ? ` · ${h(terms.credits.join('; '))}` : ''}</td></tr>
    <tr><th>Barcodes</th><td>${p?.identifiers.length ? p.identifiers.map((i) => `${h(i.kind.toUpperCase())} ${h(i.value)}`).join(', ') : '—'}</td></tr>
    <tr><th>Releases</th><td>${releases ? `<ul>${releases}</ul>` : '—'}</td></tr>
    <tr><th>Updated</th><td>${h(date(row.updated_at as number))} UTC</td></tr>
  </tbody></table>
  ${
    withdrawn
      ? '<p class="muted">Withdrawn products can’t be edited.</p>'
      : `<h2>Edit</h2><form method="post" action="/admin/products/${h(id)}">${csrfField(staff)}<div class="grid">
        <label>Category<select name="category">${CATEGORIES.map((cat) => `<option value="${cat}"${v.category === cat ? ' selected' : ''}>${h(cat.replace('_', ' '))}</option>`).join('')}</select></label>
        ${field('name', 'Name')}${field('catalogNumber', 'Catalog number')}${field('scale', 'Scale', 'name or key')}
        ${field('roadName', 'Road name', 'name, mark or key')}${field('roadNumber', 'Road number')}${field('reportingMark', 'Reporting mark', 'only if not the road’s own')}
        ${field('paintScheme', 'Paint scheme')}${field('carType', 'Car type')}${field('prototypeModel', 'Prototype model')}
        ${field('productLine', 'Product line')}${field('trackSystem', 'Track system')}${field('piecesPerPack', 'Pieces per pack')}
        </div>
        <label class="hint"><input type="checkbox" name="isKit"${v.isKit ? ' checked' : ''}> Kit</label>
        <label class="hint"><input type="checkbox" name="discontinued"${v.discontinued ? ' checked' : ''}> Discontinued</label>
        <button>Save</button></form>
        ${
          staff.role !== 'maintainer'
            ? ''
            : `<h2>Withdraw</h2>
        <p class="muted">For a duplicate (paste the id of the product it duplicates) or a mistake (leave it empty). Never deleted: installs that linked it are pointed to the replacement.</p>
        <form method="post" action="/admin/products/${h(id)}/withdraw">${csrfField(staff)}
          <label>Replaced by <span class="hint">product id, optional</span><input type="text" name="replacedBy" maxlength="60"></label>
          <label>Reason<input type="text" name="reason" maxlength="500"></label>
          <button class="secondary">Withdraw</button></form>`
        }`
  }
  <h2>History</h2>${
    history.length
      ? `<table><thead><tr><th>When (UTC)</th><th>Who</th><th>What</th></tr></thead><tbody>${history
          .map(
            (e) =>
              `<tr><td>${h(date(e.at))}</td><td>${h(e.actor)}</td><td>${h(e.action)} <span class="muted">${h(e.detail === '{}' ? '' : e.detail)}</span></td></tr>`,
          )
          .join('')}</tbody></table>`
      : '<p class="muted">No edits yet (uploads are listed under Uploads).</p>'
  }`;
}

function passwordPage(
  db: CatalogDb,
  staff: Staff & { csrf: string },
  problem: string | null,
  newToken?: string,
): string {
  return `<h1>Account</h1><p>${h(staff.displayName)} (${h(staff.username)}, ${h(staff.role)})</p>
  ${problem ? `<p class="bad">${h(problem)}</p>` : ''}
  <h2>Change password</h2>
  <form method="post" action="/admin/password">${csrfField(staff)}
    <label>Current password<input type="password" name="current" autocomplete="current-password" required></label>
    <label>New password <span class="hint">at least ${MIN_PASSWORD_LENGTH} characters</span><input type="password" name="next" autocomplete="new-password" required></label>
    <label>New password again<input type="password" name="confirm" autocomplete="new-password" required></label>
    <button>Change password</button>
  </form>${staff.role === 'maintainer' ? tokensSection(db, staff, newToken) : ''}`;
}

// --- Review pages ----------------------------------------------------------------------------

const FIELD_LABELS: Record<string, string> = {
  category: 'Category',
  manufacturerKey: 'Manufacturer',
  catalogNumber: 'Catalog number',
  name: 'Name',
  productLineKey: 'Product line',
  scaleKey: 'Scale',
  roadNameKey: 'Road name',
  carTypeKey: 'Car type',
  prototypeModelKey: 'Prototype model',
  trackSystemKey: 'Track system',
  roadNumber: 'Road number',
  reportingMark: 'Reporting mark',
  paintScheme: 'Paint scheme',
  piecesPerPack: 'Pieces per pack',
  isKit: 'Kit',
  attributes: 'Attributes',
};
const REF_KIND = new Map<string, RefKind>([...REF_FIELDS, ['manufacturerKey', 'manufacturer']]);

/** A fact as text for the page: list keys by name. */
function factText(refs: References, field: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  const kind = REF_KIND.get(field);
  if (kind && typeof v === 'string') return refs.get(kind, v)?.name ?? v;
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'object') return JSON.stringify(v) === '{}' ? '—' : JSON.stringify(v);
  return String(v);
}

/** The value a reviewer's form field starts with. */
function editValue(refs: References, field: string, v: unknown, maker: string): string {
  const kind = REF_KIND.get(field);
  if (kind && kind !== 'manufacturer') return refField(refs, kind, (v as string | null) ?? null, maker);
  return v === null || v === undefined ? '' : String(v);
}

function queuePage(batches: QueueBatch[], makerName: (k: string) => string): string {
  if (!batches.length) return '<h1>Review</h1><p class="muted">Nothing is waiting.</p>';
  return `<h1>Review</h1><p class="muted">Oldest first. One row per send from one RailTally install.</p>
  <table><thead><tr><th>Sent (UTC)</th><th>From</th><th>What</th><th class="num">Items</th></tr></thead><tbody>${batches
    .map((b) => {
      const rows = b.groups.flatMap((g) => g.submissions);
      const makers = [
        ...new Set(
          rows.map((r) => (JSON.parse(r.data) as { manufacturerKey?: string }).manufacturerKey).filter(Boolean),
        ),
      ];
      const creates = rows.filter((r) => r.kind === 'create').length;
      const what = [
        creates ? `${creates} new` : '',
        rows.length - creates ? `${rows.length - creates} correction(s)` : '',
        makers.length ? makers.map((m) => makerName(m as string)).join(', ') : '',
      ]
        .filter(Boolean)
        .join(' · ');
      const dupes = rows.filter((r) => r.duplicate_of).length;
      return `<tr><td><a href="/admin/review/${h(encodeURIComponent(b.batchId))}">${h(date(b.createdAt))}</a></td>
        <td>${h(b.from.displayName)} <span class="muted">(${b.from.approved} approved, ${b.from.rejected} rejected${b.from.blocked ? ', blocked' : ''})</span></td>
        <td>${h(what)}${dupes ? ` <span class="muted">· ${dupes} probably already in the catalog</span>` : ''}</td><td class="num">${rows.length}</td></tr>`;
    })
    .join('')}</tbody></table>`;
}

function batchPage(
  db: CatalogDb,
  refs: References,
  staff: Staff & { csrf: string },
  batch: QueueBatch,
  problems: string[] | null,
  makerName: (k: string) => string,
): string {
  const action = `/admin/review/${h(encodeURIComponent(batch.batchId))}`;
  const all = new Map(batch.groups.flatMap((g) => g.submissions).map((s) => [s.id, s]));
  const groups = batch.groups
    .map((g) => {
      const pack = g.submissions.length > 1;
      return `<fieldset style="margin:1rem 0;border:1px solid var(--line);border-radius:.3rem">
        <legend><label class="hint" style="display:inline"><input type="checkbox" name="g:${h(g.groupId)}" checked> ${pack ? `Decide these ${g.submissions.length} together (a pack and the pieces sent with it)` : 'Include in this decision'}</label></legend>
        ${g.submissions.map((s) => submissionBlock(db, refs, s, all, pack, action, makerName)).join('')}
      </fieldset>`;
    })
    .join('');
  const from = batch.from;
  const block =
    staff.role === 'maintainer'
      ? `<form method="post" action="/admin/senders/${h(encodeURIComponent(from.id))}/block" class="inline">${csrfField(staff)}
          <input type="hidden" name="back" value="/admin/review/${h(encodeURIComponent(batch.batchId))}">
          ${from.blocked ? '<button class="secondary">Unblock this key</button>' : '<input type="hidden" name="blocked" value="on"><input type="text" name="note" maxlength="500" placeholder="Why (kept privately)"> <button class="secondary">Block this key</button>'}
        </form>`
      : '';
  return `<p><a href="/admin/review">← Review</a></p>
  <h1>Sent ${h(date(batch.createdAt))} UTC</h1>
  <p>From <strong>${h(from.displayName)}</strong> (<code>${h(from.reference)}</code>) · ${from.approved} approved, ${from.rejected} rejected${from.blocked ? ' · <strong>blocked</strong>' : ''}${from.trusted ? ' · <strong>trusted</strong>' : ''}</p>
  ${block}
  ${problems ? `<div class="bad">${problems.map((x) => `<p>${h(x)}</p>`).join('')}<p>Nothing was decided.</p></div>` : ''}
  <p class="muted">Untick what you'll decide later. The fields on the right are what will be published: change any before approving, and the sender is offered your changes. A list entry they wrote that isn't in the lists: pick one, or leave it empty and the product waits (not public) until you add the entry and publish it.</p>
  <form method="post" action="${action}">${csrfField(staff)}
    ${groups}
    <label>Note for the sender <span class="hint">required to reject; shown in their RailTally</span><textarea name="note" rows="2" maxlength="1000"></textarea></label>
    <button name="decision" value="approve">Approve the ticked</button>
    <button name="decision" value="reject" class="secondary">Reject the ticked</button>
  </form>`;
}

function submissionBlock(
  db: CatalogDb,
  refs: References,
  s: SubmissionRow,
  all: Map<string, SubmissionRow>,
  inPack: boolean,
  action: string,
  makerName: (k: string) => string,
): string {
  const unlisted = JSON.parse(s.unlisted) as { field: string; text: string }[];
  const wrote = (field: string) => unlisted.find((u) => u.field === field)?.text;
  const input = (field: string, value: string) =>
    field === 'category'
      ? `<select name="e:${h(s.id)}:category">${CATEGORIES.map((cat) => `<option value="${cat}"${value === cat ? ' selected' : ''}>${h(cat.replace('_', ' '))}</option>`).join('')}</select>`
      : `<input type="text" name="e:${h(s.id)}:${field}" value="${h(value)}"${maxLength(field)}>`;
  const unlistedHint = (field: string) => {
    const t = wrote(field);
    if (t && field === 'manufacturerKey')
      return `<br><span class="hint">they suggest a new manufacturer, “${h(t)}”: add it to the built-in lists if it's real, then type it here</span>`;
    return t
      ? `<br><span class="hint">they wrote “${h(t)}”, not in the lists</span><br><label class="hint" style="display:inline"><input type="checkbox" name="leave:${h(s.id)}:${field}"> Leave it out</label>`
      : '';
  };
  const note = s.source_note ? `<p class="muted">Their source: ${h(s.source_note)}</p>` : '';
  if (s.kind === 'create') {
    const f = JSON.parse(s.data) as Omit<Facts, 'contents'> & {
      contents: { productId?: string; submissionId?: string; quantity: number }[];
    };
    const maker = f.manufacturerKey;
    const makerShown = maker ? makerName(maker) : `${wrote('manufacturerKey') ?? ''} (suggested)`;
    const rows = EDIT_FIELDS.map(
      (field) =>
        `<tr><th>${h(FIELD_LABELS[field])}</th><td>${h(factText(refs, field, f[field]))}${unlistedHint(field)}</td><td>${input(field, editValue(refs, field, f[field], maker))}</td></tr>`,
    ).join('');
    const r = f.release;
    const extra = [
      ['Kit', f.isKit ? 'yes' : 'no'],
      ['Only sold in a set', f.inSetOnly ? 'yes: no catalog number of its own' : 'no'],
      [
        'Release',
        r
          ? [
              r.label,
              r.on && `${r.on} (${r.precision})`,
              r.msrpMinor != null && `${(r.msrpMinor / 100).toFixed(2)} ${r.msrpCurrency}`,
            ]
              .filter(Boolean)
              .join(' · ')
          : '—',
      ],
      [
        'Barcodes',
        f.identifiers.length ? f.identifiers.map((i) => `${i.kind.toUpperCase()} ${i.value}`).join(', ') : '—',
      ],
      ['Attributes', factText(refs, 'attributes', f.attributes)],
    ]
      .map(([k, v]) => `<tr><th>${h(k)}</th><td colspan="2">${h(v)}</td></tr>`)
      .join('');
    const contents = f.contents.length
      ? `<tr><th>Holds</th><td colspan="2"><ul>${f.contents
          .map((c) => {
            if (c.productId)
              return `<li>${c.quantity} × <a href="/admin/products/${h(c.productId)}">${h(c.productId)}</a></li>`;
            const piece = c.submissionId ? all.get(c.submissionId) : undefined;
            return `<li>${c.quantity} × ${piece ? `${h(label(piece))} <span class="muted">(sent with it)</span>` : '<span class="bad">a piece no longer waiting</span>'}</li>`;
          })
          .join('')}</ul></td></tr>`
      : '';
    const dupe = s.duplicate_of
      ? `<p>Probably already in the catalog: <a href="/admin/products/${h(s.duplicate_of)}">${h(productName(db, s.duplicate_of))}</a></p>`
      : '';
    const same = inPack
      ? ''
      : `<p class="hint">Same as existing: <input type="text" name="same:${h(s.id)}" value="${h(s.duplicate_of)}" maxlength="60" placeholder="product id" style="max-width:20rem">
         <button class="secondary" formaction="${action}/same" name="submission" value="${h(s.id)}">Approve as that product</button></p>`;
    return `<h2>New: ${h(makerShown)} ${h(f.catalogNumber)} <span class="muted">${h(f.name)}</span></h2>${dupe}${note}
      <table><thead><tr><th>Fact</th><th>Sent</th><th>Publish as</th></tr></thead><tbody>${rows}${extra}${contents}</tbody></table>${same}`;
  }
  const current = s.product_id ? getProduct(db, s.product_id) : null;
  if (!current) return `<h2>Correction</h2><p class="bad">The product ${h(s.product_id)} is gone.</p>`;
  const sent = (JSON.parse(s.data) as { changes: Record<string, { from: unknown; to: unknown }> }).changes;
  const cur = current as unknown as Record<string, unknown>;
  const moved = s.base_revision !== null && current.revision !== s.base_revision;
  const rows = EDIT_FIELDS.map((field) => {
    const c = sent[field];
    const value = c ? c.to : cur[field];
    const style = c ? ' style="background:#2e5e4718"' : '';
    const then =
      c && moved && JSON.stringify(c.from) !== JSON.stringify(cur[field])
        ? `<br><span class="hint">was ${h(factText(refs, field, c.from))} when they sent it</span>`
        : '';
    return `<tr${style}><th>${h(FIELD_LABELS[field])}</th><td>${h(factText(refs, field, cur[field]))}${then}</td><td>${c ? h(factText(refs, field, c.to)) : ''}${unlistedHint(field)}</td><td>${input(field, editValue(refs, field, value, current.manufacturerKey))}</td></tr>`;
  }).join('');
  const others = Object.keys(sent)
    .filter((k) => !(EDIT_FIELDS as readonly string[]).includes(k))
    .map(
      (k) =>
        `<tr style="background:#2e5e4718"><th>${h(FIELD_LABELS[k] ?? k)}</th><td>${h(factText(refs, k, cur[k]))}</td><td>${h(factText(refs, k, sent[k]?.to))}</td><td class="muted">as suggested</td></tr>`,
    )
    .join('');
  return `<h2>Correction: <a href="/admin/products/${h(current.id)}">${h(makerName(current.manufacturerKey))} ${h(current.catalogNumber)}</a> <span class="muted">${h(current.name)} · ${h(current.licence)}</span></h2>
    ${moved ? `<p class="bad">The product changed since they sent this (revision ${h(s.base_revision)} then, ${h(current.revision)} now).</p>` : ''}${note}
    <input type="hidden" name="rev:${h(s.id)}" value="${h(current.revision)}">
    <table><thead><tr><th>Fact</th><th>Now</th><th>Suggested</th><th>Publish as</th></tr></thead><tbody>${rows}${others}</tbody></table>`;
}

function productName(db: CatalogDb, id: string): string {
  const p = getProduct(db, id);
  return p ? `${p.catalogNumber} ${p.name}` : id;
}

function tokensSection(db: CatalogDb, staff: { csrf: string }, newToken?: string): string {
  const tokens = db
    .prepare('SELECT id, name, created_at, last_used_at, revoked_at FROM api_tokens ORDER BY created_at DESC')
    .all() as {
    id: string;
    name: string;
    created_at: number;
    last_used_at: number | null;
    revoked_at: number | null;
  }[];
  return `<h2>Tokens for programs</h2>
  <p class="muted">A token reads how many submissions wait and since when (<code>GET /admin/api/pending</code> with <code>Authorization: Bearer &lt;token&gt;</code>), nothing else. For Home Assistant's notification.</p>
  ${newToken ? `<p class="ok">Copy it now; it isn't shown again:<br><code>${h(newToken)}</code></p>` : ''}
  ${
    tokens.length
      ? `<table><thead><tr><th>Name</th><th>Made (UTC)</th><th>Last used</th><th></th></tr></thead><tbody>${tokens
          .map(
            (t) =>
              `<tr><td>${h(t.name)}</td><td>${h(date(t.created_at))}</td><td>${h(date(t.last_used_at))}</td><td>${
                t.revoked_at
                  ? `<span class="muted">revoked ${h(date(t.revoked_at))}</span>`
                  : `<form method="post" action="/admin/tokens/${h(t.id)}/revoke" class="inline">${csrfField(staff)}<button class="link">Revoke</button></form>`
              }</td></tr>`,
          )
          .join('')}</tbody></table>`
      : ''
  }
  <form method="post" action="/admin/tokens">${csrfField(staff)}
    <label>Name <span class="hint">what uses it</span><input type="text" name="name" maxlength="60" required></label>
    <button class="secondary">Make a token</button>
  </form>`;
}

// --- Series on the Review page (§6.7) -------------------------------------------------------

function seriesQueueSection(rows: SeriesSubmissionRow[], makerName: (k: string) => string): string {
  if (!rows.length) return '';
  return `<h2>Series</h2><p class="muted">Oldest first. A series is approved or rejected whole.</p>
  <table><thead><tr><th>Sent (UTC)</th><th>What</th><th class="num">Places</th></tr></thead><tbody>${rows
    .map((r) => {
      const d = JSON.parse(r.data) as CreateData | UpdateData;
      const what =
        r.kind === 'create'
          ? `New: ${makerName(r.manufacturer_key)} “${(d as CreateData).name}”`
          : `Changes to a series of ${makerName(r.manufacturer_key)}`;
      const n =
        r.kind === 'create'
          ? (d as CreateData).entries.length
          : (d as UpdateData).entries.length + (d as UpdateData).remove.length;
      return `<tr><td><a href="/admin/review/series/${h(encodeURIComponent(r.id))}">${h(date(r.created_at))}</a></td>
        <td>${h(what)}${r.duplicate_of ? ' <span class="muted">· probably already in the catalog</span>' : ''}</td><td class="num">${n}</td></tr>`;
    })
    .join('')}</tbody></table>`;
}

/** The reviewer's edits from the series form: `name`, `description`, `p:<i>:<field>`, `drop:<i>:<product>`. */
export function seriesEditsFrom(f: Record<string, unknown>): SeriesReviewEdits {
  const edits: SeriesReviewEdits = {};
  if (typeof f.name === 'string') edits.name = f.name;
  if (typeof f.description === 'string') edits.description = f.description;
  if (typeof f.revision === 'string' && /^\d+$/.test(f.revision)) edits.revision = Number(f.revision);
  const places: NonNullable<SeriesReviewEdits['places']> = {};
  for (const [k, v] of Object.entries(f)) {
    if (typeof v !== 'string') continue;
    const field = /^p:(\d+):(number|label|kind|note)$/.exec(k);
    if (field) {
      const i = Number(field[1]);
      places[i] = { ...places[i], [field[2] as string]: v };
    }
    const drop = /^drop:(\d+):(.+)$/.exec(k);
    if (drop && v === 'on') {
      const i = Number(drop[1]);
      places[i] = { ...places[i], drop: [...(places[i]?.drop ?? []), drop[2] as string] };
    }
  }
  edits.places = places;
  return edits;
}

function seriesPlaceRows(db: CatalogDb, places: PlaceFacts[], current: CatalogSeries | null): string {
  const was = new Map((current?.entries ?? []).map((e) => [e.id, e]));
  return places
    .map((p, i) => {
      const before = p.entryId ? was.get(p.entryId) : undefined;
      const status = !p.entryId
        ? 'new'
        : before
          ? `was ${entryName(before)}${before.kind === 'special' ? ' (special)' : ''}`
          : 'taken out meanwhile';
      const products = p.productIds.length
        ? p.productIds
            .map((id) => {
              const prod = getProduct(db, id);
              return `<label class="hint" style="display:block"><input type="checkbox" name="drop:${i}:${h(id)}"> drop <a href="/admin/products/${h(id)}">${h(prod ? `${prod.catalogNumber} ${prod.name}` : id)}</a></label>`;
            })
            .join('')
        : '<span class="muted">no products yet</span>';
      return `<tr><td class="muted">${h(status)}</td>
        <td><input type="text" name="p:${i}:number" value="${h(p.number)}" maxlength="20" style="max-width:6rem"></td>
        <td><input type="text" name="p:${i}:label" value="${h(p.label)}" maxlength="120"></td>
        <td><select name="p:${i}:kind"><option value="regular"${p.kind === 'regular' ? ' selected' : ''}>regular</option><option value="special"${p.kind === 'special' ? ' selected' : ''}>special</option></select>
          <input type="text" name="p:${i}:note" value="${h(p.note)}" maxlength="200" placeholder="why special"></td>
        <td>${products}</td></tr>`;
    })
    .join('');
}

function seriesReviewPage(
  db: CatalogDb,
  staff: Staff & { csrf: string },
  row: SeriesSubmissionRow,
  problems: string[] | null,
  makerName: (k: string) => string,
): string {
  const action = `/admin/review/series/${h(encodeURIComponent(row.id))}`;
  const from = db
    .prepare('SELECT display_name, approved_count, rejected_count, trusted_at FROM submitter_keys WHERE id = ?')
    .get(row.submitter_key_id) as {
    display_name: string;
    approved_count: number;
    rejected_count: number;
    trusted_at: number | null;
  };
  const head = (title: string) => `<p><a href="/admin/review">← Review</a></p>
  <h1>${title}</h1>
  <p>Sent ${h(date(row.created_at))} UTC by <strong>${h(from.display_name)}</strong> · ${from.approved_count} approved, ${from.rejected_count} rejected${from.trusted_at !== null ? ' · <strong>trusted</strong>' : ''}</p>
  ${row.source_note ? `<p class="muted">Their source: ${h(row.source_note)}</p>` : ''}
  ${problems ? `<div class="bad">${problems.map((x) => `<p>${h(x)}</p>`).join('')}<p>Nothing was decided.</p></div>` : ''}
  ${row.duplicate_of ? `<p class="bad">Probably already in the catalog: ${h(getSeries(db, row.duplicate_of)?.name ?? row.duplicate_of)} (<code>${h(row.duplicate_of)}</code>). Reject it with a note, or rename it.</p>` : ''}`;
  const tail = `<label>Note for the sender <span class="hint">required to reject; shown in their RailTally</span><textarea name="note" rows="2" maxlength="1000"></textarea></label>
    <button name="decision" value="approve">Approve</button>
    <button name="decision" value="reject" class="secondary">Reject</button>`;
  const table = (rows: string) =>
    `<table><thead><tr><th></th><th>Number</th><th>Name</th><th>Kind</th><th>Products in it</th></tr></thead><tbody>${rows}</tbody></table>`;
  if (row.kind === 'create') {
    const d = JSON.parse(row.data) as CreateData;
    return `${head(`New series: ${h(makerName(d.manufacturerKey))} “${h(d.name)}”`)}
    <p class="muted">Published as the community's (CC0). Change anything before approving and the sender is offered your changes. Products a place has none of are cars the catalog doesn't have yet.</p>
    <form method="post" action="${action}">${csrfField(staff)}
      <label>Name<input type="text" name="name" value="${h(d.name)}" maxlength="120"></label>
      <label>Description <span class="hint">optional; the sender's own text is never sent</span><textarea name="description" rows="2" maxlength="1000"></textarea></label>
      <h2>${d.entries.length} places</h2>${table(seriesPlaceRows(db, d.entries, null))}
      ${tail}
    </form>`;
  }
  const current = getSeries(db, row.series_id as string);
  if (!current) return `${head('Changes to a series')}<p class="bad">The series is gone.</p>`;
  const d = JSON.parse(row.data) as UpdateData;
  const moved = row.base_revision !== null && row.base_revision !== current.revision;
  const removed = d.remove
    .map((id) => current.entries.find((e) => e.id === id))
    .filter((e): e is NonNullable<typeof e> => !!e)
    .map((e) => `<li>${h(entryName(e))}</li>`)
    .join('');
  return `${head(`Changes to ${h(makerName(current.manufacturerKey))} “${h(current.name)}”`)}
  ${moved ? `<p class="bad">The series changed since they sent this (revision ${h(row.base_revision)} then, ${h(current.revision)} now). It can't be approved: their places would undo those changes. Reject it with a note so they check for updates and send it again.</p>` : ''}
  <p class="muted">${h(current.licence)}${current.credits.length ? ` · ${h(current.credits.join(', '))}` : ''} · ${current.entries.length} places now. Only the places below change.</p>
  <form method="post" action="${action}">${csrfField(staff)}
    <input type="hidden" name="revision" value="${h(current.revision)}">
    <label>Name${d.name ? ` <span class="hint">was “${h(d.name.from)}”</span>` : ''}<input type="text" name="name" value="${h(d.name?.to ?? current.name)}" maxlength="120"></label>
    <label>Description<textarea name="description" rows="2" maxlength="1000">${h(current.description)}</textarea></label>
    ${d.entries.length ? `<h2>Changed and new places</h2>${table(seriesPlaceRows(db, d.entries, current))}` : ''}
    ${removed ? `<h2>Taken out</h2><ul>${removed}</ul>` : ''}
    ${tail}
  </form>`;
}

/** The Barcode prefixes page: every rule, and a form to add one or change the one being edited. */
function prefixesPage(
  staff: { csrf: string },
  refs: References,
  rows: PrefixRow[],
  editing: PrefixRow | null,
  typed: Record<string, string> | null,
  problems: string[],
  makerName: (key: string) => string,
): string {
  const v = (k: string, fallback: unknown) => h(typed ? (typed[k] ?? '') : (fallback ?? ''));
  const chosenScales = new Set(typed ? (typed.scaleKeys ?? '').split(',') : (editing?.scaleKeys ?? []));
  const maker = typed ? typed.manufacturerKey : editing?.manufacturerKey;
  const number = (r: PrefixRow) =>
    r.numberStart === null
      ? '—'
      : `digits ${r.numberStart + 1}–${r.numberStart + (r.numberLength ?? 0)}${r.numberFormat ? ` as ${h(r.numberFormat)}` : ''}`;
  const table = rows.length
    ? `<table><thead><tr><th>Prefix</th><th>Code length</th><th>Manufacturer</th><th>Scales</th><th>Product number</th><th>Proved by</th><th>Updated</th><th></th></tr></thead><tbody>
      ${rows
        .map(
          (
            r,
          ) => `<tr><td><code>${h(r.prefix)}</code></td><td>${r.length === 13 ? '13 (UPC/EAN)' : r.length}</td><td>${h(makerName(r.manufacturerKey))}</td>
          <td>${h(r.scaleKeys.map((k) => refs.get('scale', k)?.name ?? k).join(', ') || '—')}</td><td>${number(r)}</td>
          <td><code>${h(r.checkedWith)}</code>${r.note ? `<br><span class="muted">${h(r.note)}</span>` : ''}</td>
          <td>${h(date(r.updatedAt))}<br><span class="muted">${h(r.updatedBy)}</span></td>
          <td><a href="/admin/prefixes/${h(encodeURIComponent(r.id))}">Edit</a></td></tr>`,
        )
        .join('')}</tbody></table>`
    : '<p>No prefixes yet.</p>';
  const action = editing ? `/admin/prefixes/${h(encodeURIComponent(editing.id))}` : '/admin/prefixes';
  const makers = refs
    .list('manufacturer')
    .map((m) => `<option value="${h(m.key)}"${m.key === maker ? ' selected' : ''}>${h(m.name)}</option>`)
    .join('');
  const scales = refs
    .list('scale')
    .map(
      (s) =>
        `<label class="hint" style="display:inline-block;margin-right:1rem"><input type="checkbox" name="scaleKeys" value="${h(s.key)}"${chosenScales.has(s.key) ? ' checked' : ''}> ${h(s.name)}</label>`,
    )
    .join('');
  return `<h1>Barcode prefixes</h1>
    <p class="muted">When a box barcode matches nothing in a collection or in this catalog, RailTally uses these rules to suggest the maker, and the product number when it is in the code. Installs read the list at most once a week, so a change reaches them within a week. Add a rule only with a real barcode from a box or a trusted listing that proves it.</p>
    ${table}
    <h2>${editing ? `Change ${h(editing.prefix)}` : 'Add a prefix'}</h2>
    ${problems.length ? `<div class="bad"><ul>${problems.map((p) => `<li>${h(p)}</li>`).join('')}</ul></div>` : ''}
    <form method="post" action="${action}">${csrfField(staff)}
      <div class="grid">
        <div><label>Prefix <span class="hint">(digits; for UPC write it with a leading 0, so UPC 022899… is 0022899)</span></label><input type="text" name="prefix" value="${v('prefix', editing?.prefix)}" maxlength="19" required></div>
        <div><label>Code length <span class="hint">(13 for UPC, EAN and JAN; 10 for a maker's own 10-digit code)</span></label><input type="number" name="length" min="4" max="20" value="${v('length', editing?.length ?? 13)}" required></div>
        <div><label>Manufacturer</label><select name="manufacturerKey" required><option value="">Pick one</option>${makers}</select></div>
      </div>
      <label>Scales <span class="hint">(only one ticked fills the scale; more just record what the maker sells)</span></label><div>${scales}</div>
      <div class="grid">
        <div><label>Product number starts at <span class="hint">(position, counting the first digit as 0; blank if the number isn't in the code)</span></label><input type="number" name="numberStart" min="0" max="19" value="${v('numberStart', editing?.numberStart)}"></div>
        <div><label>Product number length</label><input type="number" name="numberLength" min="1" max="19" value="${v('numberLength', editing?.numberLength)}"></div>
        <div><label>Number format <span class="hint">(optional: # for each digit, e.g. ### ## ###)</span></label><input type="text" name="numberFormat" maxlength="40" value="${v('numberFormat', editing?.numberFormat)}"></div>
      </div>
      <div class="grid">
        <div><label>Proving barcode <span class="hint">(a real one this rule must match)</span></label><input type="text" name="checkedWith" maxlength="20" value="${v('checkedWith', editing?.checkedWith)}" required></div>
        <div><label>Note <span class="hint">(where it came from; not sent to installs)</span></label><input type="text" name="note" maxlength="500" value="${v('note', editing?.note)}"></div>
      </div>
      <button>${editing ? 'Save' : 'Add'}</button>${editing ? ' <a href="/admin/prefixes">Cancel</a>' : ''}
    </form>
    ${editing ? `<form method="post" action="/admin/prefixes/${h(encodeURIComponent(editing.id))}/delete">${csrfField(staff)}<button class="secondary">Delete this prefix</button></form>` : ''}`;
}
