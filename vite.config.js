import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const publicFiles = ['manifest.webmanifest', 'scan.svg', 'scan-192.png', 'scan-512.png'];

// Precache the complete self-hosted app, including lazy OCR/PDF assets. Cache
// revisions are isolated until the last tab using the previous app closes.
export default defineConfig({
  base: './',
  build: { assetsInlineLimit: 0 },
  plugins: [{
    name: 'scanner-offline',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        const fontNotice = readFileSync(new URL('./node_modules/@expo-google-fonts/gowun-dodum/LICENSE_FONT', import.meta.url));
        this.emitFile({ type: 'asset', fileName: 'licenses/gowun-dodum.txt', source: fontNotice });
        const names = Object.keys(bundle).sort();
        const files = [...new Set(['index.html', ...publicFiles, ...names])];
        const revision = createHash('sha256');
        const worker = readFileSync(new URL('./src/sw.js', import.meta.url), 'utf8');
        revision.update(worker).update(fontNotice).update(names.join('\0'));
        for (const name of publicFiles) revision.update(readFileSync(new URL(`./public/${name}`, import.meta.url)));
        const html = bundle['index.html'];
        if (html?.type === 'asset') revision.update(html.source);
        this.emitFile({
          type: 'asset',
          fileName: 'sw.js',
          source: `const REVISION = ${JSON.stringify(revision.digest('hex').slice(0, 16))};\nconst FILES = ${JSON.stringify(files)};\n${worker}`,
        });
      },
    },
  }],
});
