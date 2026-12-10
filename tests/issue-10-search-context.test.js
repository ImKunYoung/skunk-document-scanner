import assert from 'node:assert/strict';
import test from 'node:test';
import { collectOcrPages, searchExcerpts } from '../src/store.js';
import { libraryResults } from '../src/views.js';

function page(id, text) {
  return { id, ocr: text == null ? null : { text } };
}

test('ocr page numbers follow document order, not ocr-only order', () => {
  const pages = [page('p1', ''), page('p2', '둘째에서 찾음')];
  const collected = collectOcrPages(pages);
  assert.deepEqual(collected.ocrPages, [{ id: 'p2', number: 2, text: '둘째에서 찾음' }]);
  const hits = searchExcerpts({ title: '다른 제목', ocrPages: collected.ocrPages }, '찾음');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].pageNumber, 2);
  assert.equal(hits[0].pageId, 'p2');
  assert.match(libraryResults([{
    id: 'doc',
    title: '문서',
    updatedAt: 1,
    pageCount: 2,
    cover: null,
    ocrTexts: ['둘째에서 찾음'],
    matches: hits,
  }], '찾음', () => ''), /2페이지/);
  assert.doesNotMatch(libraryResults([{
    id: 'doc',
    title: '문서',
    updatedAt: 1,
    pageCount: 2,
    cover: null,
    ocrTexts: ['둘째에서 찾음'],
    matches: hits,
  }], '찾음', () => ''), /1페이지/);
});

test('reordering and deleting pages changes collectOcrPages', () => {
  const first = collectOcrPages([page('a', '가'), page('b', '나')]);
  assert.deepEqual(first.ocrPages.map((item) => item.number), [1, 2]);
  const reordered = collectOcrPages([page('b', '나'), page('a', '가')]);
  assert.deepEqual(reordered.ocrPages.map((item) => [item.id, item.number]), [['b', 1], ['a', 2]]);
  const deleted = collectOcrPages([page('b', '나')]);
  assert.deepEqual(deleted.ocrPages.map((item) => item.id), ['b']);
  assert.equal(deleted.ocrTexts.includes('가'), false);
});

test('korean query excerpts the original string', () => {
  const hits = searchExcerpts({
    ocrPages: [{ id: 'k', number: 1, text: '앞 한글 뒤' }],
  }, '한글');
  assert.equal(hits.length, 1);
  assert.match(hits[0].excerpt, /한글/);
  assert.equal(hits[0].excerpt.includes('한글'.normalize('NFKC') === '한글' ? '한글' : '___'), true);
  assert.equal(hits[0].excerpt, '앞 한글 뒤');
});

test('html-like ocr is escaped in library results', () => {
  const excerpt = '<img onerror=alert(1)>';
  const html = libraryResults([{
    id: 'doc',
    title: '문서',
    updatedAt: 1,
    pageCount: 1,
    cover: null,
    ocrTexts: [excerpt],
    matches: [{ pageId: 'p', pageNumber: 3, excerpt }],
  }], 'img', () => '');
  assert.match(html, /&lt;img/);
  assert.equal(html.includes('<img'), false);
  assert.match(html, /3페이지/);
});

test('empty query and title-only matches invent no page excerpt', () => {
  const summary = {
    title: '한글 제목',
    ocrPages: [{ id: 'p', number: 1, text: '본문' }],
    ocrTexts: ['본문'],
  };
  assert.deepEqual(searchExcerpts(summary, ''), []);
  assert.deepEqual(searchExcerpts(summary, '   '), []);
  assert.deepEqual(searchExcerpts(summary, '제목'), []);
  const html = libraryResults([{
    id: 'doc',
    title: '한글 제목',
    updatedAt: 1,
    pageCount: 1,
    cover: null,
    ocrTexts: ['본문'],
  }], '제목', () => '');
  assert.equal(html.includes('search-hits'), false);
  assert.match(html, /document-card-open/);
});

test('legacy summaries without ocrPages yield no guessed page', () => {
  assert.deepEqual(searchExcerpts({ ocrTexts: ['앞 한글 뒤'], title: '문서' }, '한글'), []);
});
