import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const publicFiles = ['manifest.webmanifest', 'scan.svg', 'scan-192.png', 'scan-512.png'];

const MIT_LICENSE_TEXT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const OCR_MODEL_ATTRIBUTION = [
  'Upstream repository: https://github.com/naptha/tessdata (LICENSE: Apache License, Version 2.0)',
  'Source traineddata: https://github.com/tesseract-ocr/tessdata and https://github.com/tesseract-ocr/tessdata_best (Apache-2.0)',
].join('\n');

function buildThirdPartyNotices(rootDir) {
  const lock = JSON.parse(readFileSync(join(rootDir, 'package-lock.json'), 'utf8'));
  const entries = [];
  for (const [pkgPath, info] of Object.entries(lock.packages ?? {})) {
    if (!pkgPath || info.dev) continue;
    const name = pkgPath.replace(/^node_modules\//, '');
    const dir = join(rootDir, pkgPath);
    let source = info.resolved || '';
    try {
      const meta = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      const repo = typeof meta.repository === 'string' ? meta.repository : meta.repository?.url;
      source = meta.homepage || repo || source;
    } catch {}
    let noticeFiles = [];
    if (existsSync(dir)) {
      noticeFiles = readdirSync(dir)
        .filter((f) => /^(licen[sc]e|notice|copying|copyright)/i.test(f))
        .sort();
    }
    const texts = noticeFiles.map((f) => ({
      file: f,
      content: readFileSync(join(dir, f), 'utf8').trim(),
    }));
    if (!texts.length) {
      const parts = [
        `No license or copyright notice file was included in the ${name}@${info.version} package (declared license: ${info.license || 'UNKNOWN'}).`,
      ];
      if (name === '@tesseract.js-data/eng' || name === '@tesseract.js-data/kor') {
        parts.push(OCR_MODEL_ATTRIBUTION);
      }
      if (info.license === 'MIT') {
        parts.push(`Declared license text (MIT):\n\n${MIT_LICENSE_TEXT}`);
      }
      texts.push({
        file: 'NOTICE',
        content: parts.join('\n\n'),
      });
    }
    entries.push({ name, version: info.version, license: info.license || 'UNKNOWN', source, texts });
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));

  const lines = [
    'THIRD-PARTY SOFTWARE NOTICES AND INFORMATION',
    '==============================================',
    '',
    'This distribution includes third-party code, OCR models, WebAssembly binaries,',
    'and fonts. Each component is listed below with its version, license, and source.',
    '',
    ...entries.map((e) => `- ${e.name}@${e.version} (${e.license})${e.source ? ` — ${e.source}` : ''}`),
    '',
  ];

  for (const e of entries) {
    if (!e.texts.length) continue;
    lines.push('='.repeat(72));
    lines.push(`${e.name}@${e.version} (${e.license})`);
    lines.push('='.repeat(72));
    for (const t of e.texts) {
      if (e.texts.length > 1) lines.push(`[${t.file}]`);
      lines.push(t.content, '');
    }
  }
  return `${lines.join('\n')}\n`;
}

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
        const thirdPartyNotices = buildThirdPartyNotices(fileURLToPath(new URL('.', import.meta.url)));
        this.emitFile({ type: 'asset', fileName: 'licenses/third-party-notices.txt', source: thirdPartyNotices });
        const names = Object.keys(bundle).sort();
        const files = [...new Set(['index.html', ...publicFiles, 'licenses/gowun-dodum.txt', 'licenses/third-party-notices.txt', ...names])];
        const revision = createHash('sha256');
        const worker = readFileSync(new URL('./src/sw.js', import.meta.url), 'utf8');
        revision.update(worker).update(fontNotice).update(thirdPartyNotices).update(names.join('\0'));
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
