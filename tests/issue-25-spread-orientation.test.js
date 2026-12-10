import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { build, preview } from 'vite';

async function startHarness(t) {
  const work = await mkdtemp(join(tmpdir(), 'skunk-spread-orientation-'));
  const outDir = join(work, 'site');
  let server;
  let browser;
  t.after(async () => {
    await browser?.close();
    if (server) {
      await new Promise((resolve) => {
        server.httpServer.close(resolve);
        server.httpServer.closeAllConnections();
      });
    }
    await rm(work, { recursive: true, force: true });
  });

  const virtualId = 'virtual:spread-orientation-harness';
  const resolvedVirtualId = `\0${virtualId}`;
  const visionPath = fileURLToPath(new URL('../src/vision.js', import.meta.url));
  await build({
    logLevel: 'error',
    plugins: [{
      name: 'spread-orientation-harness',
      resolveId(id) {
        if (id === virtualId) return resolvedVirtualId;
      },
      load(id) {
        if (id === resolvedVirtualId) {
          return `import * as vision from ${JSON.stringify(visionPath)}; window.__spreadTest = vision;`;
        }
      },
    }],
    build: {
      outDir,
      emptyOutDir: true,
      rollupOptions: {
        input: {
          index: fileURLToPath(new URL('../index.html', import.meta.url)),
          harness: virtualId,
        },
      },
    },
  });
  const harnessFile = (await readdir(join(outDir, 'assets'))).find((name) => /^harness-.*\.js$/.test(name));
  assert.ok(harnessFile, 'expected built harness chunk');
  server = await preview({ logLevel: 'error', build: { outDir }, preview: { host: '127.0.0.1', port: 0 } });
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH || undefined, headless: true });
  const page = await browser.newPage();
  await page.goto(origin);
  await page.evaluate((path) => import(path), `./assets/${harnessFile}`);
  return { page, browser, origin };
}

test('spread rotation splits a horizontal gutter without changing upright or document turns', { timeout: 60_000 }, async (t) => {
  const { page, browser, origin } = await startHarness(t);
  const result = await page.evaluate(async () => {
    const { detectSpreadGutter, erasureToSource, fullCorners, renderPages } = window.__spreadTest;
    const corners = fullCorners();

    function sheet(width, height, paint) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#f4f1e8';
      ctx.fillRect(0, 0, width, height);
      paint(ctx);
      return canvas;
    }

    const horizontal = sheet(960, 640, (ctx) => {
      ctx.fillStyle = '#3a342c';
      ctx.fillRect(0, 300, 960, 40);
      ctx.fillStyle = '#e02020';
      ctx.fillRect(440, 70, 80, 80);
      ctx.fillStyle = '#2020e0';
      ctx.fillRect(440, 470, 80, 80);
    });
    const upright = sheet(960, 640, (ctx) => {
      ctx.fillStyle = '#3a342c';
      ctx.fillRect(460, 0, 40, 640);
      ctx.fillStyle = '#e02020';
      ctx.fillRect(140, 260, 80, 80);
      ctx.fillStyle = '#2020e0';
      ctx.fillRect(720, 260, 80, 80);
    });
    const singleSheet = sheet(480, 360, (ctx) => {
      ctx.fillStyle = '#e02020';
      ctx.fillRect(36, 28, 48, 48);
    });

    function tally(canvas) {
      const { data, width, height } = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
      let red = 0;
      let blue = 0;
      let redX = 0;
      let redY = 0;
      for (let i = 0, p = 0; i < data.length; i += 4, p++) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (r > 180 && g < 90 && b < 90) {
          red++;
          redX += p % width;
          redY += Math.floor(p / width);
        } else if (b > 180 && r < 90 && g < 90) blue++;
      }
      return {
        red,
        blue,
        width,
        height,
        redAt: red ? { x: redX / red / Math.max(1, width - 1), y: redY / red / Math.max(1, height - 1) } : null,
      };
    }

    function book(source, extra) {
      return renderPages(source, {
        mode: 'book',
        corners,
        split: 0.5,
        straighten: false,
        filter: 'color',
        turns: 0,
        erasures: [],
        ...extra,
      }, 640);
    }

    const turned = {};
    for (const spreadTurns of [1, 3]) {
      const pages = book(horizontal, { spreadTurns }).map(tally);
      const detected = detectSpreadGutter(horizontal, corners, spreadTurns);
      const autoPages = book(horizontal, { spreadTurns, split: null }).map(tally);
      turned[spreadTurns] = { pages, detected, autoPages };
    }

    const absent = book(upright, { spreadTurns: undefined, split: null }).map(tally);
    const zero = book(upright, { spreadTurns: 0, split: null }).map(tally);
    const saved = renderPages(upright, {
      mode: 'book',
      corners,
      split: 0.5,
      straighten: false,
      filter: 'color',
      turns: 0,
      erasures: [],
    }, 640).map(tally);

    const docBase = {
      mode: 'document',
      corners,
      split: null,
      straighten: false,
      filter: 'color',
      erasures: [],
    };
    const docFlat = tally(renderPages(singleSheet, { ...docBase, turns: 0 }, 480)[0]);
    const docTurned = tally(renderPages(singleSheet, { ...docBase, turns: 1 }, 480)[0]);
    const docSpreadIgnored = tally(renderPages(singleSheet, { ...docBase, turns: 1, spreadTurns: 1 }, 480)[0]);

    const oriented = book(horizontal, { spreadTurns: 1 }).map(tally);
    const side = oriented[0].red > oriented[1].red ? 0 : 1;
    const spot = erasureToSource(horizontal, {
      mode: 'book',
      corners,
      split: 0.5,
      straighten: false,
      filter: 'color',
      turns: 0,
      spreadTurns: 1,
      erasures: [],
    }, side, { ...oriented[side].redAt, radius: 0.12 });
    const erased = book(horizontal, { spreadTurns: 1, erasures: [spot] }).map(tally).map(({ red, blue }) => ({ red, blue }));

    return { turned, absent, zero, saved, docFlat, docTurned, docSpreadIgnored, erased, side };
  });

  for (const spreadTurns of [1, 3]) {
    const { pages, detected, autoPages } = result.turned[spreadTurns];
    assert.ok(detected > 0.4 && detected < 0.6, `detected gutter ${detected}`);
    const [left, right] = pages;
    const topOnRight = spreadTurns === 1;
    const top = topOnRight ? right : left;
    const bottom = topOnRight ? left : right;
    assert.ok(top.red > 200 && top.blue < 20, `top mark page ${spreadTurns}`);
    assert.ok(bottom.blue > 200 && bottom.red < 20, `bottom mark page ${spreadTurns}`);
    assert.deepEqual(autoPages.map(({ red, blue }) => ({ red: red > 100, blue: blue > 100 })), [
      { red: left.red > 100, blue: left.blue > 100 },
      { red: right.red > 100, blue: right.blue > 100 },
    ]);
  }

  for (const pages of [result.absent, result.zero, result.saved]) {
    assert.equal(pages.length, 2);
    assert.ok(pages[0].red > 200 && pages[0].blue < 20);
    assert.ok(pages[1].blue > 200 && pages[1].red < 20);
  }

  assert.ok(result.docFlat.red > 80);
  assert.ok(result.docFlat.width > result.docFlat.height);
  assert.ok(result.docTurned.height > result.docTurned.width);
  assert.ok(result.docTurned.red > 80);
  assert.deepEqual(result.docTurned, result.docSpreadIgnored);

  const beforeErase = result.turned[1].pages;
  assert.ok(
    result.erased[result.side].red < beforeErase[result.side].red,
    `erasure missed its page ${JSON.stringify({ side: result.side, erased: result.erased, before: beforeErase })}`,
  );
  assert.deepEqual(result.erased[1 - result.side], {
    red: beforeErase[1 - result.side].red,
    blue: beforeErase[1 - result.side].blue,
  });

  const ui = await browser.newPage();
  const png = await ui.evaluate(() => {
    const sheet = document.createElement('canvas');
    sheet.width = 640;
    sheet.height = 420;
    const ctx = sheet.getContext('2d');
    ctx.fillStyle = '#f4f1e8';
    ctx.fillRect(0, 0, 640, 420);
    ctx.fillStyle = '#3a342c';
    ctx.fillRect(300, 0, 40, 420);
    return sheet.toDataURL('image/png').split(',')[1];
  });
  await ui.goto(origin);
  await ui.getByRole('heading', { name: '아직 스캔한 문서가 없어요' }).waitFor();
  await ui.locator('.hero').getByRole('button', { name: '사진 가져오기' }).click();
  const importDialog = ui.getByRole('dialog');
  await importDialog.getByText('책 · 두 장', { exact: true }).click();
  await importDialog.locator('input[type=file]').setInputFiles({
    name: 'spread.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  });
  await importDialog.getByRole('button', { name: '완료 · 2장' }).click();
  await importDialog.waitFor({ state: 'hidden' });
  await ui.getByRole('button', { name: '자르기 · 보정' }).first().click();
  const editor = ui.getByRole('dialog');
  await editor.getByRole('button', { name: '펼친 면 회전' }).click();
  await editor.getByText('가로 책등을 세운 뒤 나눕니다').waitFor();
  await editor.getByRole('button', { name: '오른쪽으로 회전' }).click();
  await editor.getByRole('button', { name: '펼친 면 회전' }).click();
  await editor.getByText('원래 방향으로 나눕니다').waitFor();
});
