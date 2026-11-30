import { canvasBlob, detectDocument, imageCanvas } from './vision.js';
import { dialogHeader, icon, message, openDialog, setBusy } from './ui.js';

function sceneDifference(a, b) {
  let drift = 0;
  for (let i = 0; i < 4; i++) {
    drift = Math.max(drift, Math.hypot(a.corners[i].x - b.corners[i].x, a.corners[i].y - b.corners[i].y));
  }
  let light = 0;
  for (let i = 0; i < a.fingerprint.length; i++) light += Math.abs(a.fingerprint[i] - b.fingerprint[i]);
  return { drift, light: light / a.fingerprint.length };
}

export function openScanner({ importOnly, append, onFinish }) {
  const liveCamera = !importOnly && typeof navigator.mediaDevices?.getUserMedia === 'function';
  let mode = 'document';
  let saved = 0;
  let stream;
  let ended = false;
  let starting = false;
  let busy = false;
  let timer;
  let observer;
  let lastFrame;
  let lastCapture;
  let stableFrames = 0;

  const dialog = openDialog('scanner-dialog', `
    ${dialogHeader(importOnly ? '사진 가져오기' : '새 스캔', '스캔한 사진은 이 기기에만 저장됩니다.')}
    <div class="scanner-body">
      <div class="scanner-options">
        <fieldset class="segmented" aria-label="스캔 유형">
          <label><input type="radio" name="mode" value="document" checked><span>${icon('file')}문서</span></label>
          <label><input type="radio" name="mode" value="book"><span>${icon('book')}책 · 두 장</span></label>
        </fieldset>
        ${liveCamera ? '<label class="switch"><input type="checkbox" data-auto>자동 촬영</label>' : ''}
      </div>
      ${importOnly ? `<label class="drop-zone" for="scan-files" tabindex="0">
        <span class="drop-icon">${icon('images')}</span><strong>사진을 선택하거나 여기에 놓기</strong>
        <span>여러 장을 한 번에 가져올 수 있어요.</span>
      </label>` : `<div class="camera-stage">
        <video playsinline muted hidden aria-label="카메라 미리보기"></video>
        <svg class="camera-outline" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true" hidden><polygon/></svg>
        <div class="camera-guides" aria-hidden="true"><i></i><i></i><i></i><i></i><b hidden></b></div>
        <div class="camera-start"><span>${icon('camera')}</span>
          <button type="button" class="button camera-on" data-start>${liveCamera ? '카메라 켜기' : '사진 촬영'}</button>
          <small>${liveCamera ? '카메라 권한이 필요합니다.' : '기기에 따라 카메라 또는 사진 선택 창이 열립니다.'}</small>
        </div>
      </div>`}
      <p class="scan-status" role="status">${importOnly ? '펼친 책을 가져올 때는 책 모드를 선택하세요.' : liveCamera ? '종이의 모서리가 화면에 모두 보이도록 맞춰 주세요.' : '실시간 미리보기를 사용할 수 없어요. 사진을 찍거나 기존 사진을 선택하세요.'}</p>
      <input id="scan-files" type="file" accept="image/*,.heic,.heif" multiple hidden>
      ${!importOnly && !liveCamera ? '<input type="file" accept="image/*" capture="environment" data-capture hidden>' : ''}
      <div class="scanner-controls">
        ${importOnly ? '' : `<button type="button" class="button quiet" data-file>${icon('images')}<span>사진 선택</span></button>
          ${liveCamera ? `<button type="button" class="shutter" aria-label="촬영" data-shutter disabled>${icon('camera')}</button>` : ''}`}
        <button type="button" class="button primary" data-done>${importOnly ? '닫기' : '완료'}</button>
      </div>
    </div>`, () => {
    ended = true;
    clearTimeout(timer);
    observer?.disconnect();
    stream?.getTracks().forEach((track) => track.stop());
    if (video) video.srcObject = null;
    onFinish(saved);
  });

  const video = dialog.querySelector('video');
  const polygon = dialog.querySelector('polygon');
  const outline = dialog.querySelector('.camera-outline');
  const stage = dialog.querySelector('.camera-stage');
  const startButton = dialog.querySelector('[data-start]');
  const files = dialog.querySelector('#scan-files');
  const capture = dialog.querySelector('[data-capture]');
  const drop = dialog.querySelector('.drop-zone');
  const status = dialog.querySelector('.scan-status');
  const done = dialog.querySelector('[data-done]');
  const shutter = dialog.querySelector('[data-shutter]');
  const auto = dialog.querySelector('[data-auto]');
  const say = (text) => { if (status.textContent !== text) status.textContent = text; };
  const noteSaved = (count) => {
    saved += count;
    done.textContent = `완료 · ${saved}장`;
  };

  function lock(value) {
    busy = value;
    setBusy(dialog, value);
    for (const input of dialog.querySelectorAll('input, [data-file], [data-done]')) input.disabled = value;
    if (shutter) shutter.disabled = value || !stream;
    if (startButton) startButton.disabled = value || starting;
  }

  function fitOverlay() {
    if (!video.videoWidth) return;
    const scale = Math.min(stage.clientWidth / video.videoWidth, stage.clientHeight / video.videoHeight);
    outline.style.width = `${video.videoWidth * scale}px`;
    outline.style.height = `${video.videoHeight * scale}px`;
  }

  async function shoot(frame) {
    if (busy || !stream || video.readyState < 2) return;
    lock(true);
    say('스캔을 보정하는 중…');
    try {
      const pixels = imageCanvas(video);
      const observation = frame ?? detectDocument(pixels, mode);
      const blob = await canvasBlob(pixels);
      noteSaved(await append(blob, { pixels, mode, corners: observation?.corners ?? null }));
      lastCapture = observation;
      stableFrames = 0;
      say('저장했어요. 다음 장을 촬영하거나 완료를 누르세요.');
    } catch (error) {
      auto.checked = false;
      say(message(error, '촬영한 사진을 저장하지 못했어요.'));
    } finally {
      lock(false);
    }
  }

  function tick() {
    if (ended || !stream) return;
    if (!busy && video.readyState >= 2) {
      const frame = detectDocument(video, mode);
      outline.toggleAttribute('hidden', !frame);
      if (frame) {
        polygon.setAttribute('points', frame.corners.map(({ x, y }) => `${x * 1000},${y * 1000}`).join(' '));
        const motion = lastFrame && sceneDifference(lastFrame, frame);
        stableFrames = motion && motion.drift < 0.022 && motion.light < 5 ? stableFrames + 1 : 0;
        if (auto.checked) {
          const change = lastCapture && sceneDifference(lastCapture, frame);
          const changed = !change || change.drift > 0.052 || change.light > 5;
          if (changed && stableFrames >= 4) void shoot(frame);
          else say(changed ? '움직이지 않으면 자동으로 촬영합니다.' : '페이지를 넘기면 다음 장을 촬영합니다.');
        }
      } else {
        stableFrames = 0;
        if (auto.checked) say('종이 테두리가 보이도록 카메라를 움직여 주세요.');
      }
      lastFrame = frame;
    }
    timer = setTimeout(tick, 190);
  }

  async function startCamera() {
    if (starting || stream) return;
    starting = true;
    startButton.disabled = true;
    say('카메라를 여는 중…');
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } } });
      if (ended) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = media;
      video.srcObject = media;
      await video.play();
      if (ended) return;
      video.hidden = false;
      dialog.querySelector('.camera-start').hidden = true;
      shutter.disabled = busy;
      observer = new ResizeObserver(fitOverlay);
      observer.observe(stage);
      fitOverlay();
      tick();
      say('촬영 버튼을 누르거나 자동 촬영을 켜세요.');
    } catch (error) {
      if (ended) return;
      stream?.getTracks().forEach((track) => track.stop());
      stream = undefined;
      video.srcObject = null;
      const denied = error.name === 'NotAllowedError' || error.name === 'SecurityError';
      say(denied ? '카메라 권한이 거부됐어요. 브라우저 설정에서 허용하거나 사진을 가져오세요.' : '카메라를 열 수 없어요. 다른 앱에서 사용 중인지 확인하거나 사진을 가져오세요.');
    } finally {
      starting = false;
      startButton.disabled = busy;
    }
  }

  async function bring(selected) {
    if (!selected.length || busy) return;
    lock(true);
    let imported = 0;
    let failure = '';
    for (const [index, file] of Array.from(selected).entries()) {
      say(`사진을 보정하는 중… ${index + 1} / ${selected.length}`);
      try {
        if (file.type && file.type !== 'application/octet-stream' && !file.type.startsWith('image/')) {
          throw new Error('이미지 파일만 가져올 수 있어요.');
        }
        const count = await append(file, { mode });
        noteSaved(count);
        imported += count;
      } catch (error) {
        failure ||= message(error, '열 수 없는 이미지가 있어요. JPG나 PNG를 선택해 주세요.');
      }
    }
    say(`${imported ? `${imported}장을 저장했어요. ` : ''}${failure || '더 가져오거나 완료를 누르세요.'}`);
    lock(false);
  }

  dialog.addEventListener('change', (event) => {
    if (event.target.name === 'mode') {
      mode = event.target.value;
      lastFrame = lastCapture = null;
      stableFrames = 0;
      const center = dialog.querySelector('.camera-guides b');
      if (center) center.hidden = mode !== 'book';
      if (!stream) say(mode === 'book' ? '펼친 책을 찍으면 왼쪽, 오른쪽 순으로 두 장을 저장해요.' : '종이 한 장을 스캔합니다.');
    }
    if (event.target === auto) {
      stableFrames = 0;
      say(auto.checked ? '종이 테두리가 보이도록 카메라를 맞춰 주세요.' : '자동 촬영을 껐어요. 촬영 버튼으로 스캔하세요.');
    }
  });
  startButton?.addEventListener('click', liveCamera ? startCamera : () => capture.click());
  shutter?.addEventListener('click', () => void shoot());
  dialog.querySelector('[data-file]')?.addEventListener('click', () => files.click());
  function importInput(input) {
    input.addEventListener('change', async () => {
      await bring(input.files);
      input.value = '';
    });
  }
  importInput(files);
  if (capture) importInput(capture);
  done.addEventListener('click', () => dialog.close());
  drop?.addEventListener('keydown', (event) => {
    if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); files.click(); }
  });
  drop?.addEventListener('dragover', (event) => {
    event.preventDefault();
    if (!busy) drop.classList.add('over');
  });
  drop?.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop?.addEventListener('drop', (event) => {
    event.preventDefault();
    drop.classList.remove('over');
    void bring(event.dataTransfer.files);
  });
}
