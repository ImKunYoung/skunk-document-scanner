import { decodeImage, detectDocument, detectGutter, erasureToSource, fullCorners, imageCanvas, renderPages } from './vision.js';
import { dialogHeader, icon, message, openDialog, setBusy } from './ui.js';

const filters = { auto: '자동 보정', color: '원본 색상', gray: '회색조', bw: '흑백' };
const cornerNames = ['왼쪽 위', '오른쪽 위', '오른쪽 아래', '왼쪽 아래'];
const fraction = (value) => Math.max(0, Math.min(1, value));
const DISCARD_WARNING = '저장하지 않은 보정 내용이 있어요. 변경을 버리고 닫을까요?';

export async function openEditor({ source, side, sides, save, onSaved }) {
  const pixels = await decodeImage(source.blob);
  const settings = structuredClone(source.settings);
  settings.erasures ??= [];
  const initial = JSON.stringify(settings);
  const hasChanges = () => JSON.stringify(settings) !== initial;
  const book = settings.mode === 'book';
  let activeSide = side;
  let tab = 'crop';
  let erase = false;
  let frame;
  let changed = false;
  let working = false;
  let confirmingDiscard = false;
  let focusBeforeDiscard = null;
  let warningBeforeDiscard = '';
  let autoSplit;

  const dialog = openDialog('editor-dialog', `
    ${dialogHeader('자르기 · 보정', book ? '같은 사진에서 만든 두 페이지의 테두리와 보정을 함께 바꿉니다.' : '원본 사진을 그대로 보관하고, 스캔 결과만 바꿉니다.')}
    <div class="editor-body">
      <div class="editor-display">
        <div class="segmented edit-tabs" aria-label="편집 화면">
          <button type="button" data-tab="crop" aria-pressed="true">테두리</button>
          <button type="button" data-tab="result" aria-pressed="false">미리보기</button>
        </div>
        <div class="crop-stage"><div class="source-sheet">
          <svg class="crop-outline" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true"><polygon/></svg>
          ${cornerNames.map((name, index) => `<button type="button" class="corner-handle" aria-label="${name} 모서리" data-corner="${index}"></button>`).join('')}
        </div></div>
        <div class="result-stage" aria-label="보정 결과" hidden></div>
        <p class="editor-hint" data-crop-hint>모서리를 끌어서 종이의 테두리에 맞춰 주세요.</p>
        <p class="editor-hint" data-result-hint hidden>저장 전 스캔 결과를 확인하세요.</p>
      </div>
      <div class="edit-controls">
        <div class="field"><label for="scan-filter">색상</label><select id="scan-filter">${Object.entries(filters).map(([value, name]) => `<option value="${value}"${value === settings.filter ? ' selected' : ''}>${name}</option>`).join('')}</select></div>
        <button type="button" class="button secondary" data-rotate>${icon('rotate')}오른쪽으로 회전</button>
        <div class="edit-pair">
          <button type="button" class="button secondary" data-detect>${icon('scan')}자동 테두리</button>
          <button type="button" class="button quiet" data-full>전체 사진</button>
        </div>
        ${book ? `<div class="book-controls">
          ${sides.length > 1 ? `<label class="field">미리 볼 페이지<select data-side><option value="0"${side === 0 ? ' selected' : ''}>왼쪽</option><option value="1"${side === 1 ? ' selected' : ''}>오른쪽</option></select></label>` : ''}
          <label class="field">책등 위치 <input aria-label="책등 위치" data-split type="range" min="25" max="75" step="any" value="${(settings.split ?? 0.5) * 100}"></label>
          <button type="button" class="button quiet" data-auto-split>자동으로 나누기</button>
          <label class="switch"><input type="checkbox" data-straighten ${settings.straighten ? 'checked' : ''}>책 곡면 펴기</label>
        </div>` : ''}
        <div class="erase-controls">
          <button type="button" class="button secondary" data-erase aria-pressed="false">${icon('erase')}가림 지우기</button>
          <div data-erase-tools hidden>
            <label class="field">지우개 크기 <input data-radius type="range" min="2" max="15" value="6"></label>
            <button type="button" class="button quiet" data-undo>이 페이지에서 한 번 되돌리기</button>
          </div>
          <small>지정한 영역을 주변 종이 색으로 채웁니다. 가려진 글자는 복구되지 않습니다.</small>
        </div>
      </div>
    </div>
    <footer class="dialog-footer"><p class="inline-message" role="status"></p><div class="actions-row" data-discard-confirm hidden><button type="button" class="button secondary" data-keep-editing>계속 편집</button><button type="button" class="button danger" data-discard-changes>변경 버리기</button></div><button type="button" class="button primary" data-save>보정 저장</button></footer>`, () => {
    cancelAnimationFrame(frame);
    pixels.close?.();
    if (changed) onSaved();
  });

  const sourceSheet = dialog.querySelector('.source-sheet');
  sourceSheet.prepend(imageCanvas(pixels, 900));
  const polygon = sourceSheet.querySelector('polygon');
  const handles = [...sourceSheet.querySelectorAll('[data-corner]')];
  const controls = dialog.querySelector('.edit-controls');
  const result = dialog.querySelector('.result-stage');
  const crop = dialog.querySelector('.crop-stage');
  const warning = dialog.querySelector('.inline-message');
  const discardConfirm = dialog.querySelector('[data-discard-confirm]');
  const keepEditingButton = dialog.querySelector('[data-keep-editing]');
  const discardChangesButton = dialog.querySelector('[data-discard-changes]');
  const saveButton = dialog.querySelector('[data-save]');
  const undo = dialog.querySelector('[data-undo]');
  const radius = dialog.querySelector('[data-radius]');
  const splitInput = dialog.querySelector('[data-split]');

  const automaticSplit = () => autoSplit ??= detectGutter(pixels, settings.corners);
  const effectiveSettings = () => (book && settings.split == null ? { ...settings, split: automaticSplit() } : settings);
  const renderEditedPages = (maxSide) => renderPages(pixels, effectiveSettings(), maxSide);
  let legacyChecked = false;
  function upgradeLegacyErasures() {
    if (legacyChecked) return;
    legacyChecked = true;
    if (!settings.erasures.some((spot) => spot && !Number.isFinite(spot.sx))) return;
    const baseSettings = book && source.settings.split == null
      ? { ...source.settings, split: detectGutter(pixels, source.settings.corners) }
      : source.settings;
    settings.erasures = settings.erasures.map((spot) => (
      !spot || Number.isFinite(spot.sx) ? spot : erasureToSource(pixels, baseSettings, spot.side, spot)
    ));
  }

  function setDiscardPrompt(open) {
    if (open && !confirmingDiscard) {
      focusBeforeDiscard = dialog.contains(document.activeElement) && !discardConfirm.contains(document.activeElement)
        ? document.activeElement
        : null;
      warningBeforeDiscard = warning.textContent;
    }
    confirmingDiscard = open;
    discardConfirm.hidden = !open;
    saveButton.hidden = open;
    if (open) {
      warning.textContent = DISCARD_WARNING;
      keepEditingButton.focus();
    } else {
      if (warning.textContent === DISCARD_WARNING) warning.textContent = warningBeforeDiscard;
      warningBeforeDiscard = '';
    }
  }

  function drawOutline() {
    polygon.setAttribute('points', settings.corners.map(({ x, y }) => `${x * 1000},${y * 1000}`).join(' '));
    settings.corners.forEach(({ x, y }, index) => {
      handles[index].style.left = `${x * 100}%`;
      handles[index].style.top = `${y * 100}%`;
    });
  }

  function refresh() {
    if (confirmingDiscard) setDiscardPrompt(false);
    cancelAnimationFrame(frame);
    drawOutline();
    undo.disabled = !settings.erasures.some((item) => item.side === activeSide);
    frame = requestAnimationFrame(() => {
      if (working) return;
      try {
        if (splitInput) splitInput.valueAsNumber = (settings.split ?? automaticSplit()) * 100;
        if (tab === 'result') {
          const previews = renderEditedPages(650);
          result.replaceChildren(previews[activeSide]);
        }
        if (confirmingDiscard) warningBeforeDiscard = '';
        else warning.textContent = '';
        saveButton.disabled = false;
      } catch (error) {
        const failure = message(error, '모서리를 서로 교차하지 않게 맞춰 주세요.');
        if (confirmingDiscard) warningBeforeDiscard = failure;
        else warning.textContent = failure;
        result.replaceChildren();
        saveButton.disabled = true;
      }
    });
  }

  function showTab(next) {
    tab = next;
    crop.hidden = next !== 'crop';
    result.hidden = next !== 'result';
    dialog.querySelector('[data-crop-hint]').hidden = crop.hidden;
    dialog.querySelector('[data-result-hint]').hidden = result.hidden;
    for (const button of dialog.querySelectorAll('[data-tab]')) button.setAttribute('aria-pressed', String(button.dataset.tab === next));
    refresh();
  }

  function setPoint(event, index) {
    upgradeLegacyErasures();
    const bounds = sourceSheet.getBoundingClientRect();
    settings.corners[index] = { x: fraction((event.clientX - bounds.left) / bounds.width), y: fraction((event.clientY - bounds.top) / bounds.height) };
    autoSplit = undefined;
    refresh();
  }

  handles.forEach((handle, index) => {
    handle.addEventListener('pointerdown', (event) => {
      if (working || event.button !== 0) return;
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener('pointermove', (event) => {
      if (!working && handle.hasPointerCapture(event.pointerId)) setPoint(event, index);
    });
    handle.addEventListener('keydown', (event) => {
      const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!direction || working) return;
      event.preventDefault();
      upgradeLegacyErasures();
      const { x, y } = settings.corners[index];
      const step = event.shiftKey ? 0.04 : 0.01;
      settings.corners[index] = { x: fraction(x + direction[0] * step), y: fraction(y + direction[1] * step) };
      autoSplit = undefined;
      refresh();
    });
  });

  result.addEventListener('click', (event) => {
    if (!erase || working || !(event.target instanceof HTMLCanvasElement)) return;
    const bounds = event.target.getBoundingClientRect();
    const spot = {
      x: fraction((event.clientX - bounds.left) / bounds.width),
      y: fraction((event.clientY - bounds.top) / bounds.height),
      radius: radius.valueAsNumber / 100,
    };
    settings.erasures.push(erasureToSource(pixels, effectiveSettings(), activeSide, spot));
    refresh();
  });

  dialog.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || working) return;
    if (button.dataset.tab) showTab(button.dataset.tab);
    else if (button.hasAttribute('data-rotate')) {
      upgradeLegacyErasures();
      settings.turns = (settings.turns + 1) % 4;
      showTab('result');
    } else if (button.hasAttribute('data-detect')) {
      const outline = detectDocument(pixels, settings.mode);
      if (outline) {
        upgradeLegacyErasures();
        settings.corners = outline.corners;
        autoSplit = undefined;
        showTab('crop');
      } else {
        if (confirmingDiscard) setDiscardPrompt(false);
        warning.textContent = '테두리를 찾지 못했어요. 모서리를 직접 맞춰 주세요.';
      }
    } else if (button.hasAttribute('data-full')) {
      upgradeLegacyErasures();
      settings.corners = fullCorners();
      autoSplit = undefined;
      showTab('crop');
    } else if (button.hasAttribute('data-auto-split')) {
      try {
        upgradeLegacyErasures();
        automaticSplit();
        settings.split = null;
        showTab('result');
      } catch (error) {
        if (confirmingDiscard) setDiscardPrompt(false);
        warning.textContent = message(error, '먼저 테두리 네 점을 맞춰 주세요.');
      }
    } else if (button.hasAttribute('data-erase')) {
      erase = !erase;
      button.setAttribute('aria-pressed', String(erase));
      dialog.querySelector('[data-erase-tools]').hidden = !erase;
      result.classList.toggle('erasing', erase);
      dialog.querySelector('[data-result-hint]').textContent = erase ? '미리보기에서 지울 곳을 누르세요.' : '저장 전 스캔 결과를 확인하세요.';
      if (erase) showTab('result');
      else if (confirmingDiscard) setDiscardPrompt(false);
    } else if (button === undo) {
      const index = settings.erasures.findLastIndex((item) => item.side === activeSide);
      if (index !== -1) settings.erasures.splice(index, 1);
      showTab('result');
    }
  });
  dialog.addEventListener('change', (event) => {
    const target = event.target;
    if (target.id === 'scan-filter') settings.filter = target.value;
    else if (target.hasAttribute('data-straighten')) {
      upgradeLegacyErasures();
      settings.straighten = target.checked;
    } else if (target.hasAttribute('data-side')) activeSide = Number(target.value);
    else return;
    showTab('result');
  });
  splitInput?.addEventListener('input', () => {
    upgradeLegacyErasures();
    settings.split = splitInput.valueAsNumber / 100;
    showTab('result');
  });
  dialog.addEventListener('cancel', (event) => {
    if (event.defaultPrevented || working || !hasChanges()) return;
    event.preventDefault();
    setDiscardPrompt(true);
  });
  keepEditingButton.addEventListener('click', () => {
    if (working) return;
    setDiscardPrompt(false);
    const fallback = saveButton.disabled ? dialog.querySelector('[data-close]') : saveButton;
    const target = focusBeforeDiscard?.isConnected && !focusBeforeDiscard.disabled && !focusBeforeDiscard.closest('[hidden]')
      ? focusBeforeDiscard
      : fallback;
    focusBeforeDiscard = null;
    target?.focus();
  });
  discardChangesButton.addEventListener('click', () => {
    if (working) return;
    confirmingDiscard = false;
    dialog.close();
  });
  saveButton.addEventListener('click', async () => {
    if (!hasChanges()) { dialog.close(); return; }
    working = true;
    setBusy(dialog, true);
    controls.inert = true;
    saveButton.disabled = true;
    keepEditingButton.disabled = true;
    discardChangesButton.disabled = true;
    warning.textContent = '보정한 이미지를 저장하고 있어요…';
    try {
      const renders = renderEditedPages();
      await save(settings, renders);
      changed = true;
      dialog.close();
    } catch (error) {
      warning.textContent = message(error, '보정을 저장하지 못했어요.');
    } finally {
      working = false;
      controls.inert = false;
      setBusy(dialog, false);
      saveButton.disabled = false;
      keepEditingButton.disabled = false;
      discardChangesButton.disabled = false;
    }
  });
  refresh();
}
