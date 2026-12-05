import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const rootDir = process.cwd();

test('dist includes third-party notices for all production dependencies and links them', () => {
  const noticesPath = join(rootDir, 'dist/licenses/third-party-notices.txt');
  const fontNoticePath = join(rootDir, 'dist/licenses/gowun-dodum.txt');
  const swPath = join(rootDir, 'dist/sw.js');

  assert.equal(existsSync(noticesPath), true, 'dist/licenses/third-party-notices.txt should exist');
  assert.equal(existsSync(fontNoticePath), true, 'dist/licenses/gowun-dodum.txt should exist');

  const notices = readFileSync(noticesPath, 'utf8');
  const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(rootDir, 'package-lock.json'), 'utf8'));

  for (const name of Object.keys(pkg.dependencies ?? {})) {
    assert.ok(lock.packages?.[`node_modules/${name}`], `package-lock.json should contain ${name}`);
  }

  for (const [pkgPath, lockInfo] of Object.entries(lock.packages ?? {})) {
    if (!pkgPath || lockInfo.dev) continue;
    const name = pkgPath.replace(/^node_modules\//, '');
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
  assert.doesNotMatch(
    notices,
    /Copyright \(c\) Balearica/,
    'should not synthesize copyright ownership from package author metadata',
  );
  for (const modelPkg of ['@tesseract.js-data/eng@1.0.0', '@tesseract.js-data/kor@1.0.0']) {
    const header = `${modelPkg} (MIT)\n${'='.repeat(72)}\n`;
    const sectionStart = notices.indexOf(header);
    assert.notEqual(sectionStart, -1, `should include section for ${modelPkg}`);
    const bodyStart = sectionStart + header.length;
    const nextSection = notices.indexOf(`\n${'='.repeat(72)}\n`, bodyStart);
    const section = notices.slice(bodyStart, nextSection === -1 ? undefined : nextSection);
    assert.match(section, /https:\/\/github\.com\/naptha\/tessdata/, `${modelPkg} should include upstream repository attribution`);
    assert.match(section, /Apache License, Version 2\.0/, `${modelPkg} should note upstream Apache-2.0 license`);
    assert.match(section, /TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION/, `${modelPkg} should include Apache-2.0 license text`);
    assert.match(section, /http:\/\/www\.apache\.org\/licenses\//, `${modelPkg} should include Apache-2.0 license URL`);
    assert.match(section, /Permission is hereby granted, free of charge/, `${modelPkg} should include declared MIT license text`);
  }
});
