/*!
 * Framecalc 取景尺 — local UI, persistence, clipboard and SVG diagrams.
 * Depends only on window.Framecalc from calc.js. No network requests.
 */
(function () {
  'use strict';

  const F = globalThis.Framecalc;
  if (!F) throw new Error('Framecalc calculation engine did not load.');

  const STORAGE_KEY = 'framecalc:v1';
  const MODES = ['frame', 'dof', 'nd'];
  const MODE_LABELS = { frame: '取景', dof: '景深', nd: '减光' };
  const FIELDS = {
    frame: {
      sensor: 'frameSensor',
      focalMm: 'frameFocal',
      distanceM: 'frameDistance',
      sensorWidthMm: 'frameWidth',
      sensorHeightMm: 'frameHeight',
    },
    dof: {
      sensor: 'dofSensor',
      focalMm: 'dofFocal',
      aperture: 'dofAperture',
      distanceM: 'dofDistance',
      sensorWidthMm: 'dofWidth',
      sensorHeightMm: 'dofHeight',
    },
    nd: {
      baseShutter: 'ndBase',
      stops: 'ndStops',
    },
  };
  const FORM_IDS = { frame: 'form-frame', dof: 'form-dof', nd: 'form-nd' };
  const RESULT_IDS = {
    frame: { invalid: 'frameInvalid', result: 'frameResult', summary: 'frameErrorSummary', status: 'frameStatus', copy: 'frameCopy' },
    dof: { invalid: 'dofInvalid', result: 'dofResult', summary: 'dofErrorSummary', status: 'dofStatus', copy: 'dofCopy' },
    nd: { invalid: 'ndInvalid', result: 'ndResult', summary: 'ndErrorSummary', status: 'ndStatus', copy: 'ndCopy' },
  };

  const byId = (id) => document.getElementById(id);
  const controls = {};
  let state = { mode: 'frame' };
  let storageAvailable = true;
  let toastTimer = null;
  let lastReset = null;

  function makeDefaultState() {
    return {
      mode: 'frame',
      frame: { ...F.DEFAULTS.frame },
      dof: { ...F.DEFAULTS.dof },
      nd: { ...F.DEFAULTS.nd },
    };
  }

  function cleanText(value, fallback) {
    return typeof value === 'string' ? value.slice(0, 80) : fallback;
  }

  function restoreState() {
    const fresh = makeDefaultState();
    try {
      const raw = globalThis.localStorage.getItem(STORAGE_KEY);
      if (!raw) return fresh;
      const saved = JSON.parse(raw);
      if (!saved || typeof saved !== 'object') return fresh;
      if (MODES.includes(saved.mode)) fresh.mode = saved.mode;
      for (const mode of MODES) {
        if (!saved[mode] || typeof saved[mode] !== 'object') continue;
        for (const key of Object.keys(fresh[mode])) {
          const value = cleanText(saved[mode][key], fresh[mode][key]);
          if (key === 'sensor' && !F.SENSORS[value]) continue;
          fresh[mode][key] = value;
        }
      }
    } catch (_) {
      // Storage can be unavailable or hold old, malformed data. The calculator
      // remains fully usable; the save cue explains the state after init.
      storageAvailable = false;
    }
    return fresh;
  }

  function saveState() {
    try {
      globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      storageAvailable = true;
    } catch (_) {
      storageAvailable = false;
    }
    const cue = byId('saveCueText');
    if (cue) cue.textContent = storageAvailable ? '已自动保存在本机' : '本机存储不可用 · 仍可计算';
  }

  function buildControls() {
    for (const mode of MODES) {
      controls[mode] = {};
      for (const [key, id] of Object.entries(FIELDS[mode])) controls[mode][key] = byId(id);
    }
  }

  function readMode(mode) {
    const data = {};
    for (const [key, element] of Object.entries(controls[mode])) data[key] = element.value;
    return data;
  }

  function writeMode(mode, data) {
    for (const [key, element] of Object.entries(controls[mode])) {
      if (Object.prototype.hasOwnProperty.call(data, key)) element.value = data[key];
    }
  }

  function formatCoverage(widthM, heightM) {
    const largest = Math.max(widthM, heightM);
    if (largest >= 1000) return `${F.formatNumber(widthM / 1000, 2)} × ${F.formatNumber(heightM / 1000, 2)} km`;
    if (largest >= 1) return `${F.formatNumber(widthM, 2)} × ${F.formatNumber(heightM, 2)} m`;
    if (largest >= 0.01) return `${F.formatNumber(widthM * 100, 1)} × ${F.formatNumber(heightM * 100, 1)} cm`;
    return `${F.formatNumber(widthM * 1000, 1)} × ${F.formatNumber(heightM * 1000, 1)} mm`;
  }

  function formatArea(areaM2) {
    if (areaM2 >= 1e6) return `${F.formatNumber(areaM2 / 1e6, 2)} km²`;
    if (areaM2 >= 1) return `${F.formatNumber(areaM2, 2)} m²`;
    if (areaM2 >= 1e-4) return `${F.formatNumber(areaM2 * 1e4, 1)} cm²`;
    return `${F.formatNumber(areaM2 * 1e6, 1)} mm²`;
  }

  function formatSpanM(metres) {
    if (metres >= 1000) return `${F.formatNumber(metres / 1000, 2)} km`;
    if (metres >= 1) return `${F.formatNumber(metres, 2)} m`;
    if (metres >= 0.01) return `${F.formatNumber(metres * 100, 1)} cm`;
    return `${F.formatNumber(metres * 1000, 1)} mm`;
  }

  function simpleAspect(width, height) {
    let best = { left: width, right: height, error: Infinity };
    for (let right = 1; right <= 24; right += 1) {
      const left = Math.max(1, Math.round((width / height) * right));
      const error = Math.abs(width / height - left / right);
      if (error < best.error - 1e-12) best = { left, right, error };
    }
    return best.error < 0.012 ? `${best.left} : ${best.right}` : `${F.formatNumber(width, 1)} : ${F.formatNumber(height, 1)}`;
  }

  function exactSeconds(seconds) {
    const digits = seconds < 0.001 ? 6
      : (seconds < 0.01 ? 5
        : (seconds < 1 ? 4 : (seconds < 1000 ? 3 : 2)));
    return `${F.formatNumber(seconds, digits)} 秒`;
  }

  function setStatus(mode, valid) {
    const status = byId(RESULT_IDS[mode].status);
    status.textContent = valid ? '实时重算' : '请检查输入';
    status.classList.toggle('is-error', !valid);
  }

  function clearErrors(mode) {
    const form = byId(FORM_IDS[mode]);
    for (const error of form.querySelectorAll('[data-error-for]')) {
      error.textContent = '';
      const field = error.closest('.field');
      if (field) field.classList.remove('is-invalid');
    }
    for (const element of form.querySelectorAll('[aria-invalid="true"]')) element.removeAttribute('aria-invalid');
  }

  function showErrors(mode, errors) {
    clearErrors(mode);
    const form = byId(FORM_IDS[mode]);
    for (const [key, message] of Object.entries(errors)) {
      const error = form.querySelector(`[data-error-for="${key}"]`);
      if (error) {
        error.textContent = message;
        const field = error.closest('.field');
        if (field) field.classList.add('is-invalid');
      }
      const element = form.querySelector(`[name="${key}"]`);
      if (element) element.setAttribute('aria-invalid', 'true');
    }
  }

  function setValidity(mode, result) {
    const ids = RESULT_IDS[mode];
    const valid = Boolean(result.ok);
    showErrors(mode, valid ? {} : result.errors);
    setStatus(mode, valid);
    byId(ids.invalid).hidden = valid;
    byId(ids.result).hidden = !valid;
    byId(ids.copy).disabled = !valid;
    if (!valid) {
      const summary = byId(ids.summary);
      summary.replaceChildren();
      for (const message of Object.values(result.errors)) {
        const item = document.createElement('li');
        item.textContent = message;
        summary.appendChild(item);
      }
    }
    return valid;
  }

  function renderFrame(data, result) {
    const valid = setValidity('frame', result);
    byId('frameCustomRow').hidden = data.sensor !== 'custom';
    if (!valid) return;

    const covered = formatCoverage(result.coverage.widthM, result.coverage.heightM);
    const context = `${formatSpanM(result.distanceM)} 处 · ${result.sensor.name} · ${F.formatNumber(result.sensor.widthMm, 1)} × ${F.formatNumber(result.sensor.heightMm, 1)} mm`;
    byId('frameContext').textContent = context;
    byId('frameHeadline').textContent = `画面覆盖 ${covered}`;
    byId('frameDeck').textContent = `以画面中心为基准：左右各延伸 ${formatSpanM(result.coverage.widthM / 2)}，上下各延伸 ${formatSpanM(result.coverage.heightM / 2)}。`;
    byId('frameFovH').textContent = `${F.formatNumber(result.fov.horizontalDeg, 1)}°`;
    byId('frameFovV').textContent = `${F.formatNumber(result.fov.verticalDeg, 1)}°`;
    byId('frameFovD').textContent = `${F.formatNumber(result.fov.diagonalDeg, 1)}°`;
    byId('frameEquiv').textContent = `${F.formatNumber(result.equivalentFocalMm, 1)} mm`;
    byId('frameCrop').textContent = `${F.formatNumber(result.cropFactor, 2)} ×`;
    byId('frameArea').textContent = formatArea(result.coverage.areaM2);
    byId('frameAspectLabel').textContent = simpleAspect(result.sensor.widthMm, result.sensor.heightMm);
    byId('frameVfWidth').textContent = `宽 ${formatSpanM(result.coverage.widthM)}`;
    byId('frameVfHeight').textContent = `高 ${formatSpanM(result.coverage.heightM)}`;
    byId('frameViewfinder').setAttribute('aria-label', `取景比例示意：横向覆盖 ${formatSpanM(result.coverage.widthM)}，纵向覆盖 ${formatSpanM(result.coverage.heightM)}`);

    const maxWidth = 270;
    const maxHeight = 96;
    const aspect = result.sensor.widthMm / result.sensor.heightMm;
    const width = aspect >= maxWidth / maxHeight ? maxWidth : maxHeight * aspect;
    const height = width / aspect;
    const rect = byId('frameViewRect');
    rect.setAttribute('x', String(150 - width / 2));
    rect.setAttribute('y', String(60 - height / 2));
    rect.setAttribute('width', String(width));
    rect.setAttribute('height', String(height));
  }

  function renderDof(data, result) {
    const valid = setValidity('dof', result);
    byId('dofCustomRow').hidden = data.sensor !== 'custom';
    if (!valid) return;

    const isInfinite = !Number.isFinite(result.farMm);
    const nearText = F.formatDistance(result.nearMm);
    const farText = isInfinite ? '∞' : F.formatDistance(result.farMm);
    byId('dofContext').textContent = `${result.sensor.name} · ${F.formatNumber(result.focalMm, 1)} mm · f/${F.formatNumber(result.aperture, 1)} · 对焦 ${F.formatDistance(result.focusMm)}`;
    byId('dofHeadline').textContent = isInfinite
      ? `从 ${nearText} 起，一直清晰到 ∞`
      : `清晰范围约 ${nearText}–${farText}`;
    byId('dofDeck').textContent = isInfinite
      ? `已到超焦距附近：焦点后直到无限远，近界约 ${nearText}。`
      : `焦点前约 ${F.formatDistance(result.inFrontMm)}，焦点后约 ${F.formatDistance(result.behindMm)}。`;
    byId('dofNear').textContent = nearText;
    byId('dofFar').textContent = farText;
    byId('dofTotal').textContent = isInfinite ? '∞' : F.formatDistance(result.totalMm);
    byId('dofHyper').textContent = F.formatDistance(result.hyperfocalMm);
    byId('dofCoc').textContent = `${F.formatNumber(result.cocMm, 4)} mm`;
    byId('dofMag').textContent = F.formatMagnification(result.magnification);
    byId('dofFocus').textContent = F.formatDistance(result.focusMm);

    const xLeft = 28;
    const xRight = 392;
    const span = xRight - xLeft;
    const zone = byId('dofZoneRect');
    const focusLine = byId('dofFocusLine');
    const focusDot = byId('dofFocusDot');
    const nearDot = byId('dofNearDot');
    const farDot = byId('dofFarDot');
    const farArrow = byId('dofFarArrow');
    let xNear;
    let xFar;
    let xFocus;
    if (isInfinite) {
      xNear = 68 + 150 * Math.min(1, result.nearMm / result.focusMm);
      xFar = xRight - 4;
      xFocus = Math.min(xFar - 24, xNear + 105 + 42 * Math.min(1, result.nearMm / result.focusMm));
      // SVG graphics elements are not HTMLElements and do not implement the
      // `hidden` IDL property. Toggle the attribute so the UA rule applies.
      farArrow.removeAttribute('hidden');
      farDot.setAttribute('hidden', '');
    } else {
      const lo = Math.max(0, result.nearMm - result.totalMm * 0.12);
      const hi = result.farMm + result.totalMm * 0.12;
      const toX = (value) => xLeft + (span * (value - lo)) / (hi - lo);
      xNear = toX(result.nearMm);
      xFar = toX(result.farMm);
      xFocus = toX(result.focusMm);
      farArrow.setAttribute('hidden', '');
      farDot.removeAttribute('hidden');
      farDot.setAttribute('cx', xFar.toFixed(2));
    }
    const zoneX = Math.min(xFar - 4, Math.max(xLeft, xNear));
    zone.setAttribute('x', zoneX.toFixed(2));
    zone.setAttribute('y', '36');
    zone.setAttribute('width', Math.max(2, xFar - zoneX).toFixed(2));
    zone.setAttribute('height', '16');
    focusLine.setAttribute('x1', xFocus.toFixed(2));
    focusLine.setAttribute('x2', xFocus.toFixed(2));
    focusDot.setAttribute('cx', xFocus.toFixed(2));
    nearDot.setAttribute('cx', Math.max(xLeft, xNear).toFixed(2));
  }

  function appendPower(element, stops, factor) {
    element.replaceChildren();
    element.appendChild(document.createTextNode('2'));
    const sup = document.createElement('sup');
    sup.textContent = F.formatNumber(stops, 2);
    element.appendChild(sup);
    element.appendChild(document.createTextNode(` = ${F.formatNumber(factor, 2)} ×`));
  }

  function renderNd(data, result) {
    const valid = setValidity('nd', result);
    const rawStops = F.decimal(data.stops);
    for (const button of document.querySelectorAll('[data-nd-preset]')) {
      const active = valid && rawStops === Number(button.dataset.ndPreset);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (!valid) return;

    byId('ndContext').textContent = `基准 ${F.formatShutter(result.baseSeconds)} · 叠加 ${F.formatNumber(result.stops, 2)} 档减光`;
    byId('ndHeadline').textContent = F.formatShutter(result.seconds);
    const cameraRef = byId('ndCameraRef');
    if (result.nearestSeconds === null) {
      cameraRef.textContent = '超过 60 秒 · 请用 B 门，并手动计时';
    } else {
      cameraRef.replaceChildren(document.createTextNode('相机常用档位 · '));
      const strong = document.createElement('strong');
      strong.textContent = F.formatCameraShutter(result.nearestSeconds);
      cameraRef.appendChild(strong);
    }
    byId('ndBaseOut').textContent = F.formatShutter(result.baseSeconds);
    appendPower(byId('ndFactorOut'), result.stops, result.factor);
    byId('ndExactOut').textContent = exactSeconds(result.seconds);
    byId('ndStopsOut').textContent = result.stops > 0 ? `+${F.formatNumber(result.stops, 2)} 档` : '0 档';
    byId('ndRatioOut').textContent = `约 1/${F.formatNumber(result.factor, 2)}`;
    byId('ndPercentOut').textContent = `约 ${F.significant(result.coverageRatio * 100, 3)}%`;
    byId('ndBaseSeconds').textContent = exactSeconds(result.baseSeconds);
  }

  function renderMode(mode, data) {
    if (mode === 'frame') renderFrame(data, F.calculateFrame(data));
    else if (mode === 'dof') renderDof(data, F.calculateDof(data));
    else renderNd(data, F.calculateNd(data));
  }

  function updateMode(mode, options) {
    const opts = options || {};
    const data = readMode(mode);
    state[mode] = data;
    renderMode(mode, data);
    if (opts.save !== false) saveState();
  }

  function activateMode(mode, options) {
    const opts = options || {};
    if (!MODES.includes(mode)) return;
    state.mode = mode;
    for (const button of document.querySelectorAll('[role="tab"]')) {
      const active = button.dataset.mode === mode;
      button.setAttribute('aria-selected', active ? 'true' : 'false');
      button.tabIndex = active ? 0 : -1;
      button.classList.toggle('is-active', active);
    }
    for (const panel of document.querySelectorAll('[role="tabpanel"]')) panel.hidden = panel.dataset.panel !== mode;
    renderMode(mode, readMode(mode));
    if (opts.save !== false) saveState();
    if (opts.focus) byId(`tab-${mode}`).focus();
  }

  function hideToast() {
    if (toastTimer !== null) {
      globalThis.clearTimeout(toastTimer);
      toastTimer = null;
    }
    const toast = byId('toast');
    toast.hidden = true;
    toast.replaceChildren();
  }

  function showToast(message, action) {
    const toast = byId('toast');
    if (toastTimer !== null) globalThis.clearTimeout(toastTimer);
    toast.replaceChildren(document.createTextNode(message));
    if (action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'toast-action';
      button.textContent = action.label;
      button.addEventListener('click', () => {
        hideToast();
        action.run();
      });
      toast.appendChild(button);
    }
    toast.hidden = false;
    toastTimer = globalThis.setTimeout(hideToast, action ? 6500 : 3400);
  }

  function resetMode(mode) {
    const snapshot = { ...readMode(mode) };
    const defaults = { ...F.DEFAULTS[mode] };
    writeMode(mode, defaults);
    updateMode(mode, { save: true });
    lastReset = { mode, snapshot };
    showToast(`${MODE_LABELS[mode]}已恢复默认参数。`, {
      label: '撤销',
      run: () => {
        if (!lastReset || lastReset.mode !== mode) return;
        writeMode(mode, lastReset.snapshot);
        updateMode(mode, { save: true });
        showToast('已撤销，恢复刚才的数值。');
      },
    });
  }

  function summaryFrame(result) {
    return [
      '【取景尺 · 取景】',
      `${result.sensor.name} ${F.formatNumber(result.sensor.widthMm, 1)} × ${F.formatNumber(result.sensor.heightMm, 1)} mm｜${F.formatNumber(result.focalMm, 1)} mm｜距主体 ${formatSpanM(result.distanceM)}`,
      `画面约 ${formatCoverage(result.coverage.widthM, result.coverage.heightM)}；覆盖面积 ${formatArea(result.coverage.areaM2)}。`,
      `水平视角 ${F.formatNumber(result.fov.horizontalDeg, 1)}°｜垂直 ${F.formatNumber(result.fov.verticalDeg, 1)}°｜对角 ${F.formatNumber(result.fov.diagonalDeg, 1)}°。`,
      `全画幅等效焦距约 ${F.formatNumber(result.equivalentFocalMm, 1)} mm；对角线裁切系数 ${F.formatNumber(result.cropFactor, 2)}×。`,
      '估算口径：按无限远对焦的直线镜头；近摄呼吸与镜头畸变未计入。',
    ].join('\n');
  }

  function summaryDof(result) {
    const isInfinite = !Number.isFinite(result.farMm);
    return [
      '【取景尺 · 景深】',
      `${result.sensor.name}｜${F.formatNumber(result.focalMm, 1)} mm｜f/${F.formatNumber(result.aperture, 1)}｜对焦 ${F.formatDistance(result.focusMm)}`,
      isInfinite
        ? `清晰范围：${F.formatDistance(result.nearMm)} 至 ∞。`
        : `清晰范围约 ${F.formatDistance(result.nearMm)}–${F.formatDistance(result.farMm)}；景深总长 ${F.formatDistance(result.totalMm)}。`,
      `超焦距 ${F.formatDistance(result.hyperfocalMm)}；容许弥散圆 ${F.formatNumber(result.cocMm, 4)} mm（对角线 ÷ ${result.cocDivisor}）；放大倍率 ${F.formatMagnification(result.magnification)}。`,
      '估算口径：薄透镜近似，以 100% 观看为参照；缩图、放印、裁切与观看距离都会改变清晰感受。',
    ].join('\n');
  }

  function summaryNd(result) {
    const nearest = result.nearestSeconds === null
      ? '超过 60 秒，建议 B 门并手动计时'
      : `相机常用档位 ${F.formatCameraShutter(result.nearestSeconds)}（仅为就近取整）`;
    return [
      '【取景尺 · 减光长曝】',
      `基准快门 ${F.formatShutter(result.baseSeconds)}｜减光 ${F.formatNumber(result.stops, 2)} 档（${F.formatNumber(result.factor, 2)}×）`,
      `建议曝光 ${F.formatShutter(result.seconds)}（精确值 ${exactSeconds(result.seconds)}）。`,
      `${nearest}；进光量约为原来的 1/${F.formatNumber(result.factor, 2)}，透光比例约 ${F.significant(result.coverageRatio * 100, 3)}%。`,
      '实际 ND 标称、堆叠色偏与长曝互易律需要试拍并用直方图复核。',
    ].join('\n');
  }

  async function copySummary(mode) {
    const data = readMode(mode);
    let result;
    let text;
    if (mode === 'frame') {
      result = F.calculateFrame(data);
      text = summaryFrame(result);
    } else if (mode === 'dof') {
      result = F.calculateDof(data);
      text = summaryDof(result);
    } else {
      result = F.calculateNd(data);
      text = summaryNd(result);
    }
    if (!result.ok) return;
    let copied = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch (_) {
      copied = false;
    }
    if (!copied) {
      try {
        const fallback = document.createElement('textarea');
        fallback.value = text;
        fallback.setAttribute('readonly', '');
        fallback.className = 'clipboard-fallback';
        byId('calculator').appendChild(fallback);
        fallback.select();
        copied = document.execCommand('copy');
        fallback.remove();
      } catch (_) {
        copied = false;
      }
    }
    showToast(copied ? `${MODE_LABELS[mode]}结果已复制。` : '复制没有成功，请手动选择结果文字。');
  }

  function initIntroDialog() {
    const trigger = byId('introTrigger');
    const dialog = byId('toolIntro');
    const closeButton = byId('introClose');
    if (!trigger || !dialog || !closeButton || typeof dialog.showModal !== 'function') return;

    trigger.setAttribute('aria-expanded', 'false');

    function getFocusable() {
      return Array.from(dialog.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
        .filter((element) => !element.hidden && !element.closest('[hidden]') && element.getClientRects().length > 0);
    }

    function dismissIntro() {
      if (!dialog.open) return;
      dialog.close();
      document.documentElement.classList.remove('intro-open');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.focus({ preventScroll: true });
    }

    trigger.addEventListener('click', () => {
      if (dialog.open) return;
      document.documentElement.classList.add('intro-open');
      trigger.setAttribute('aria-expanded', 'true');
      dialog.showModal();
      closeButton.focus({ preventScroll: true });
    });

    for (const button of dialog.querySelectorAll('[data-intro-close]')) {
      button.addEventListener('click', dismissIntro);
    }
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      dismissIntro();
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dismissIntro();
    });
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        dismissIntro();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = getFocusable();
      if (!focusable.length) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    });
  }

  function init() {
    buildControls();
    state = restoreState();
    for (const mode of MODES) writeMode(mode, state[mode]);
    for (const mode of MODES) renderMode(mode, readMode(mode));
    activateMode(state.mode, { save: false });
    saveState();

    for (const mode of MODES) {
      const form = byId(FORM_IDS[mode]);
      form.addEventListener('submit', (event) => event.preventDefault());
      form.addEventListener('input', () => updateMode(mode));
      form.addEventListener('change', () => updateMode(mode));
    }

    for (const button of document.querySelectorAll('[role="tab"]')) {
      button.addEventListener('click', () => activateMode(button.dataset.mode));
      button.addEventListener('keydown', (event) => {
        const index = MODES.indexOf(button.dataset.mode);
        let next = null;
        if (event.key === 'ArrowRight') next = MODES[(index + 1) % MODES.length];
        else if (event.key === 'ArrowLeft') next = MODES[(index - 1 + MODES.length) % MODES.length];
        else if (event.key === 'Home') next = MODES[0];
        else if (event.key === 'End') next = MODES[MODES.length - 1];
        if (next !== null) {
          event.preventDefault();
          activateMode(next, { focus: true });
        }
      });
    }

    for (const button of document.querySelectorAll('[data-reset]')) {
      button.addEventListener('click', () => resetMode(button.dataset.reset));
    }
    for (const button of document.querySelectorAll('[data-nd-preset]')) {
      button.addEventListener('click', () => {
        byId('ndStops').value = button.dataset.ndPreset;
        updateMode('nd');
      });
    }
    for (const button of document.querySelectorAll('[data-copy]')) {
      button.addEventListener('click', () => { copySummary(button.dataset.copy); });
    }
    initIntroDialog();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        // The calculator is complete without offline installation. Local files,
        // private windows and locked-down browsers may refuse registration.
      });
    }
  }

  init();
})();
