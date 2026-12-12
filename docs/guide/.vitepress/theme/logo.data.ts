// Reads the guide's logo file at build time (a VitePress data loader), because Vite won't let
// theme code import a file from public/. See logo.ts for why the logo goes inline.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(new URL('../../public/logo.svg', import.meta.url));

export default {
  watch: [file],
  load(): string {
    return readFileSync(file, 'utf8');
  },
};
