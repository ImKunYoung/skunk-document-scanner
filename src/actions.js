import { dialogHeader, escape, icon, message, openDialog, setBusy } from './ui.js';

export function openRecognition({ doc, page, save, onSaved }) {
  let updated = false;
  const dialog = openDialog('action-dialog ocr-dialog', `
    ${dialogHeader('문자 인식', '사진의 글자를 기기에서 읽어 텍스트로 변환합니다.')}
    <form class="action-body" data-recognize>
      <div class="form-columns">
        <label class="field">언어<select name="language"><option value="kor+eng">한국어 + 영어</option><option value="kor">한국어</option><option value="eng">영어</option></select></label>
        <label class="field">범위<select name="scope"><option value="current">현재 페이지</option>${doc.pages.length > 1 ? '<option value="all">모든 페이지 (다시 인식)</option>' : ''}</select></label>
      </div>
      <button type="submit" class="button primary">${icon('text')}문자 인식 시작</button>
      <progress max="1" value="0" aria-label="문자 인식 진행률" hidden></progress>
      <p class="inline-message" role="status"></p>
      <label class="field">현재 페이지 텍스트<textarea rows="6" placeholder="문자 인식 결과가 여기에 표시됩니다."></textarea></label>
      <div class="actions-row"><button type="button" class="button secondary" data-copy>${icon('copy')}복사</button>
        <button type="button" class="button secondary" data-text-save>텍스트 저장</button>
        <button type="button" class="button quiet" data-text-discard hidden>수정 취소</button></div>
    </form>`, () => { if (updated) onSaved(); });

  const form = dialog.querySelector('form');
  const progress = dialog.querySelector('progress');
  const status = dialog.querySelector('.inline-message');
  const textarea = dialog.querySelector('textarea');
  const saveButton = dialog.querySelector('[data-text-save]');
  const discard = dialog.querySelector('[data-text-discard]');
  const copy = dialog.querySelector('[data-copy]');
  textarea.value = page.ocr?.text ?? '';
  let text = textarea.value.trim();
  const hasDraft = () => textarea.value.trim() !== text;

  function sync(busy = false) {
    setBusy(dialog, busy);
    for (const control of form.elements) control.disabled = busy;
    const dirty = hasDraft();
    saveButton.disabled = busy || !dirty;
    discard.hidden = !dirty;
    copy.disabled = busy || !textarea.value.trim();
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (dialog.hasAttribute('aria-busy')) return;
    if (hasDraft()) { status.textContent = '수정한 텍스트를 먼저 저장해 주세요.'; return; }
    const language = form.elements.language.value;
    const pages = form.elements.scope.value === 'all' ? doc.pages : [page];
    sync(true);
    progress.hidden = false;
    progress.value = 0;
    status.textContent = '문자 인식기를 여는 중…';
    try {
      const { recognizePages } = await import('./output.js');
      const results = await recognizePages(pages.map((item) => item.image), language, (value) => {
        progress.value = value;
        status.textContent = `글자를 읽는 중… ${Math.round(value * 100)}%`;
      });
      const byId = new Map(pages.map((item, index) => [item.id, results[index]]));
      await save(byId);
      updated = true;
      textarea.value = byId.get(page.id).text;
      text = textarea.value.trim();
      status.textContent = results.some((item) => item.text) ? '문자 인식을 완료했어요.' : '읽을 수 있는 글자가 없어요. 더 선명한 사진으로 다시 스캔해 주세요.';
    } catch (error) {
      status.textContent = message(error, '문자 인식을 완료하지 못했어요. 잠시 후 다시 시도해 주세요.');
    } finally {
      progress.hidden = true;
      sync();
    }
  });

  textarea.addEventListener('input', () => sync());
  dialog.addEventListener('cancel', (event) => {
    if (event.defaultPrevented || !hasDraft()) return;
    event.preventDefault();
    status.textContent = '닫으려면 수정한 텍스트를 저장하거나 수정을 취소해 주세요.';
    textarea.focus();
  });
  discard.addEventListener('click', () => {
    textarea.value = text;
    status.textContent = '저장된 텍스트로 되돌렸어요.';
    sync();
  });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(textarea.value);
      status.textContent = '텍스트를 복사했어요.';
    } catch {
      textarea.focus();
      textarea.select();
      status.textContent = '클립보드에 접근하지 못했어요. 선택한 텍스트를 복사해 주세요.';
    }
  });
  saveButton.addEventListener('click', async () => {
    const next = textarea.value.trim();
    sync(true);
    try {
      await save(new Map([[page.id, next ? { text: next, lines: [] } : null]]));
      updated = true;
      text = next;
      textarea.value = text;
      status.textContent = '텍스트를 저장했어요.';
    } catch (error) {
      status.textContent = message(error, '텍스트를 저장하지 못했어요.');
    } finally {
      sync();
    }
  });
  sync();
}

export function openExport(doc) {
  const recognized = doc.pages.filter((page) => page.ocr?.text?.trim()).length;
  const imageDescription = doc.pages.length === 1 ? '한 장의 이미지' : '페이지 순서대로 담은 ZIP';
  let url;
  let file;
  const dialog = openDialog('action-dialog', `
    ${dialogHeader('내보내기', `${doc.pages.length}장 · ${doc.title}`)}
    <div class="action-body">
      <div class="export-formats">
        <button type="button" class="format-row" data-format="pdf"><span class="format-icon pdf">PDF</span><span><strong>PDF 문서 · A4 맞춤</strong><small>모든 페이지를 A4 세로 크기로${recognized ? ' · 텍스트 검색 가능' : ''}</small></span>${icon('chevron')}</button>
        <button type="button" class="format-row" data-format="pdf-original"><span class="format-icon pdf">PDF</span><span><strong>PDF 문서 · 원본 크기</strong><small>페이지마다 이미지 크기 사용${recognized ? ' · 텍스트 검색 가능' : ''}</small></span>${icon('chevron')}</button>
        <button type="button" class="format-row" data-format="jpg"><span class="format-icon jpg">JPG</span><span><strong>JPG 이미지</strong><small>${imageDescription}</small></span>${icon('chevron')}</button>
        <button type="button" class="format-row" data-format="txt" ${recognized ? '' : 'disabled'}><span class="format-icon txt">TXT</span><span><strong>텍스트 파일</strong><small>${recognized ? `문자 인식 결과 ${recognized}장` : '먼저 문자 인식을 실행해 주세요'}</small></span>${icon('chevron')}</button>
      </div>
      <p class="inline-message" role="status"></p>
      <div class="export-ready" hidden><p class="filename"></p><div class="actions-row"><a class="button primary" download>${icon('download')}파일 저장</a>
        <button type="button" class="button secondary" data-share hidden>${icon('share')}공유</button></div></div>
    </div>`, () => { if (url) URL.revokeObjectURL(url); });
  const ready = dialog.querySelector('.export-ready');
  const anchor = ready.querySelector('a');
  const share = ready.querySelector('[data-share]');
  const status = dialog.querySelector('.inline-message');
  const formats = [...dialog.querySelectorAll('[data-format]:not(:disabled)')];
  for (const button of formats) button.addEventListener('click', async () => {
    ready.hidden = true;
    if (url) { URL.revokeObjectURL(url); url = undefined; }
    setBusy(dialog, true);
    formats.forEach((item) => { item.disabled = true; });
    status.textContent = '이 기기에서 파일을 만드는 중…';
    try {
      const { exportDocument } = await import('./output.js');
      const { blob, filename } = await exportDocument(doc, button.dataset.format);
      url = URL.createObjectURL(blob);
      file = prepareShareFile(blob, filename);
      const canShare = Boolean(file && navigator.canShare?.({ files: [file] }));
      anchor.href = url;
      anchor.download = filename;
      ready.querySelector('.filename').textContent = filename;
      share.hidden = !canShare;
      ready.hidden = false;
      status.textContent = canShare
        ? '파일을 준비했어요.'
        : '파일을 준비했어요. 이 형식이나 환경에서는 공유할 수 없어 파일 저장을 사용해 주세요.';
    } catch (error) {
      console.error('Scan export failed:', error);
      status.textContent = message(error, '파일을 만들지 못했어요.');
    } finally {
      formats.forEach((item) => { item.disabled = false; });
      setBusy(dialog, false);
    }
  });
  share.addEventListener('click', async () => {
    try { await navigator.share({ files: [file] }); }
    catch (error) { if (error.name !== 'AbortError') status.textContent = '공유할 수 없어요. 파일 저장을 사용해 주세요.'; }
  });
}

const SHAREABLE_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'text/plain']);

export function prepareShareFile(blob, filename) {
  const type = (blob.type || '').split(';')[0].trim().toLowerCase();
  if (!SHAREABLE_TYPES.has(type)) return null;
  return new File([blob], filename, { type });
}

export function openConfirm({ title, description, confirm, onSaved }) {
  let removed = false;
  const dialog = openDialog('action-dialog', `
    ${dialogHeader(title)}
    <div class="action-body"><p class="confirmation">${escape(description)}</p><p class="inline-message" role="status"></p></div>
    <footer class="dialog-footer"><button type="button" class="button secondary" data-cancel>취소</button>
      <button type="button" class="button danger" data-confirm>삭제</button></footer>`, () => { if (removed) onSaved(); });
  const remove = dialog.querySelector('[data-confirm]');
  const cancel = dialog.querySelector('[data-cancel]');
  cancel.addEventListener('click', () => dialog.close());
  remove.addEventListener('click', async () => {
    setBusy(dialog, true);
    remove.disabled = cancel.disabled = true;
    try {
      await confirm();
      removed = true;
      dialog.close();
    } catch (error) {
      dialog.querySelector('.inline-message').textContent = message(error, '삭제하지 못했어요.');
    } finally {
      remove.disabled = cancel.disabled = false;
      setBusy(dialog, false);
    }
  });
}

export function openRename(doc, save, onSaved) {
  let renamed = false;
  const dialog = openDialog('action-dialog', `
    ${dialogHeader('문서 이름 변경')}
    <form class="action-body rename-form"><label class="field">문서 이름<input name="title" required maxlength="120" value="${escape(doc.title)}" autofocus></label>
      <p class="inline-message" role="status"></p><button class="button primary" type="submit">이름 저장</button></form>`, () => { if (renamed) onSaved(); });
  const form = dialog.querySelector('form');
  form.elements.title.select();
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const title = form.elements.title.value.trim();
    const status = dialog.querySelector('.inline-message');
    if (!title) { status.textContent = '문서 이름을 입력해 주세요.'; return; }
    if (title === doc.title) { dialog.close(); return; }
    setBusy(dialog, true);
    for (const control of form.elements) control.disabled = true;
    try {
      await save(title);
      renamed = true;
      dialog.close();
    } catch (error) {
      status.textContent = message(error, '이름을 저장하지 못했어요.');
    } finally {
      for (const control of form.elements) control.disabled = false;
      setBusy(dialog, false);
    }
  });
}
