import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const rootDir = process.cwd();

test('dist includes third-party notices for all production dependencies and links them', () => {
  execFileSync(process.execPath, [join(rootDir, 'node_modules/vite/bin/vite.js'), 'build'], {
    cwd: rootDir,
    stdio: 'pipe',
  });

  const noticesPath = join(rootDir, 'dist/licenses/third-party-notices.txt');
  const fontNoticePath = join(rootDir, 'dist/licenses/gowun-dodum.txt');
  const swPath = join(rootDir, 'dist/sw.js');

  assert.equal(existsSync(noticesPath), true, 'dist/licenses/third-party-notices.txt should exist');
  assert.equal(existsSync(fontNoticePath), true, 'dist/licenses/gowun-dodum.txt should exist');

  const notices = readFileSync(noticesPath, 'utf8');
  const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(rootDir, 'package-lock.json'), 'utf8'));

  for (const name of Object.keys(pkg.dependencies ?? {})) {
    const lockInfo = lock.packages?.[`node_modules/${name}`];
    assert.ok(lockInfo, `package-lock.json should contain ${name}`);
    assert.match(
      notices,
      new RegExp(`- ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}@${lockInfo.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`),
      `third-party-notices.txt should list ${name}@${lockInfo.version}`,
    );
  }

  const sw = readFileSync(swPath, 'utf8');
  assert.match(sw, /licenses\/third-party-notices\.txt/, 'sw.js should precache third-party-notices.txt');
  assert.match(sw, /licenses\/gowun-dodum\.txt/, 'sw.js should precache gowun-dodum.txt');

  const views = readFileSync(join(rootDir, 'src/views.js'), 'utf8');
  assert.match(views, /href="\.\/licenses\/third-party-notices\.txt"/, 'UI should link to third-party-notices.txt');

  assert.match(
    notices,
    /No license or copyright notice file was included in the @tesseract\.js-data\/eng@/,
    'packages without a license file should surface the missing attribution instead of synthesizing copyright',
  );
});
