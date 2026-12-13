// The web app is plain static files served by apps/server. `npm run dev -w @railtally/web`
// runs Vite on :5173 and forwards API calls to a server on :8080.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { thirdPartyNotices } from '../../scripts/third-party-notices.ts';

const server = process.env.RAILTALLY_DEV_SERVER ?? 'http://localhost:8080';

/** Every file under `dir`, as /paths. */
function filesUnder(dir: string, base = dir): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return filesUnder(full, base);
    return [`/${path.relative(base, full).split(path.sep).join('/')}`];
  });
}

/**
 * Writes dist/sw.js from sw-template.js after the build: the list of files to cache for
 * offline use (everything but source maps and pdf.js) and a version that changes with them.
 */
function serviceWorker(): Plugin {
  let outDir = 'dist';
  let root = '.';
  return {
    name: 'railtally-service-worker',
    apply: 'build',
    configResolved(config) {
      root = config.root;
      outDir = path.resolve(config.root, config.build.outDir);
    },
    writeBundle() {
      const files = filesUnder(outDir)
        // pdf.js (invoice autofill, ~1.7 MB) loads when someone reads an invoice; phones don't
        // download it up front.
        .filter((f) => !f.endsWith('.map') && f !== '/sw.js' && !/^\/assets\/pdf[.-]/.test(f))
        .sort();
      const hash = createHash('sha256');
      for (const f of files) hash.update(f).update(readFileSync(path.join(outDir, f)));
      const version = hash.digest('hex').slice(0, 12);
      const template = readFileSync(path.join(root, 'sw-template.js'), 'utf8');
      const sw = template
        .replace("'__VERSION__'", JSON.stringify(version))
        .replace('__PRECACHE__', JSON.stringify(files));
      writeFileSync(path.join(outDir, 'sw.js'), sw);
    },
  };
}

/**
 * Writes dist/third-party-notices.txt: the licences of every package the bundle took code from
 * (pre-beta review, 2026-12-10). Served at /third-party-notices.txt and shipped wherever dist is.
 */
function notices(): Plugin {
  return {
    name: 'railtally-third-party-notices',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'third-party-notices.txt',
        source: thirdPartyNotices(
          this.getModuleIds(),
          "RailTally web app: third-party notices.\nThe server has its own: THIRD-PARTY-NOTICES.txt in the Windows app's folder; in the Docker image, /app/THIRD-PARTY-NOTICES.txt, with the GPL and LGPL texts in /app/licenses.",
        ),
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), notices(), serviceWorker()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    chunkSizeWarningLimit: 900,
    rolldownOptions: {
      output: {
        // The libraries every page uses, in their own file: an app update that leaves them
        // alone keeps that file's name, so browsers keep their copy (React audit RP-10).
        // pdf.js and the barcode reader stay separate: they load only when needed.
        advancedChunks: {
          groups: [
            {
              name: 'vendor',
              test: /node_modules[\\/](react|react-dom|scheduler|react-router|@mantine|@tanstack|i18next|react-i18next|@tabler|@floating-ui|dayjs|clsx)[\\/]/,
            },
          ],
        },
      },
    },
  },
  server: {
    proxy: {
      '/api': server,
      '/auth': server,
      '/setup': server,
      '/healthz': server,
    },
  },
});
