/*!
 * Framecalc 取景尺 — pure optics and exposure calculation engine.
 * Works in the browser (window.Framecalc) and Node.js (module.exports).
 * No DOM, network, clock, random or storage access belongs in this file.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Framecalc = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const FULL_FRAME_DIAGONAL_MM = Math.hypot(36, 24);
  const COC_DIVISOR = 1500;

  const SENSORS = Object.freeze({
    ff: Object.freeze({ key: 'ff', name: '全画幅', short: '36 × 24 mm', widthMm: 36, heightMm: 24 }),
    apsc: Object.freeze({ key: 'apsc', name: 'APS-C · 索尼 / 尼康 / 富士', short: '23.5 × 15.6 mm', widthMm: 23.5, heightMm: 15.6 }),
    apscCanon: Object.freeze({ key: 'apscCanon', name: 'APS-C · 佳能', short: '22.3 × 14.9 mm', widthMm: 22.3, heightMm: 14.9 }),
    m43: Object.freeze({ key: 'm43', name: 'M4/3', short: '17.3 × 13 mm', widthMm: 17.3, heightMm: 13 }),
    oneInch: Object.freeze({ key: 'oneInch', name: '1 英寸', short: '13.2 × 8.8 mm', widthMm: 13.2, heightMm: 8.8 }),
    medium: Object.freeze({ key: 'medium', name: '44 × 33 中画幅', short: '43.8 × 32.9 mm', widthMm: 43.8, heightMm: 32.9 }),
    custom: Object.freeze({ key: 'custom', name: '自定义画幅', short: '自己填写宽 × 高', widthMm: null, heightMm: null }),
  });

  const LIMITS = Object.freeze({
    frame: Object.freeze({
      focalMm: Object.freeze({ min: 1, max: 2000 }),
      distanceM: Object.freeze({ min: 0.01, max: 100000 }),
      sensorWidthMm: Object.freeze({ min: 1, max: 200 }),
      sensorHeightMm: Object.freeze({ min: 1, max: 200 }),
    }),
    dof: Object.freeze({
      focalMm: Object.freeze({ min: 1, max: 2000 }),
      aperture: Object.freeze({ min: 0.7, max: 128 }),
      distanceM: Object.freeze({ min: 0.05, max: 100000 }),
      sensorWidthMm: Object.freeze({ min: 1, max: 200 }),
      sensorHeightMm: Object.freeze({ min: 1, max: 200 }),
    }),
    nd: Object.freeze({
      stops: Object.freeze({ min: 0, max: 24 }),
      shutterSeconds: Object.freeze({ min: 1 / 8000, max: 3600 }),
    }),
  });

  const DEFAULTS = Object.freeze({
    frame: Object.freeze({ sensor: 'ff', focalMm: '35', distanceM: '5', sensorWidthMm: '36', sensorHeightMm: '24' }),
    dof: Object.freeze({ sensor: 'ff', focalMm: '50', aperture: '2.8', distanceM: '3', sensorWidthMm: '36', sensorHeightMm: '24' }),
    nd: Object.freeze({ baseShutter: '1/125', stops: '10' }),
  });

  // Whole and third-stop shutter settings commonly found on cameras.
  const STANDARD_SHUTTERS = Object.freeze([
    1 / 8000, 1 / 6400, 1 / 5000, 1 / 4000, 1 / 3200, 1 / 2500,
    1 / 2000, 1 / 1600, 1 / 1250, 1 / 1000, 1 / 800, 1 / 640,
    1 / 500, 1 / 400, 1 / 320, 1 / 250, 1 / 200, 1 / 160,
    1 / 125, 1 / 100, 1 / 80, 1 / 60, 1 / 50, 1 / 40,
    1 / 30, 1 / 25, 1 / 20, 1 / 15, 1 / 13, 1 / 10,
    1 / 8, 1 / 6, 1 / 5, 1 / 4, 0.3, 0.4, 0.5, 0.6, 0.8,
    1, 1.3, 1.6, 2, 2.5, 3.2, 4, 5, 6, 8, 10, 13, 15,
    20, 25, 30, 40, 50, 60,
  ]);

  function decimal(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
    const text = String(raw == null ? '' : raw).trim();
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return NaN;
    return Number(text);
  }

  function bounded(raw, limit) {
    const value = decimal(raw);
    if (!Number.isFinite(value) || value < limit.min || value > limit.max) return null;
    return value;
  }

  function errorFor(limit, unit) {
    return `请输入 ${formatPlain(limit.min)}–${formatPlain(limit.max)} ${unit}之间的数值。`;
  }

  function trimZeros(text) {
    return text.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  }

  function formatPlain(value) {
    if (value === 0) return '0';
    const absolute = Math.abs(value);
    if (absolute >= 1e6 || absolute < 1e-4) {
      return trimZeros(value.toExponential(4).replace('e', ' × 10^'));
    }
    return trimZeros(value.toFixed(6));
  }

  function formatNumber(value, digits = 2) {
    if (!Number.isFinite(value)) return value > 0 ? '∞' : '—';
    return trimZeros(value.toFixed(digits));
  }

  function significant(value, digits = 4) {
    if (!Number.isFinite(value) || value === 0) return formatNumber(value, 0);
    if (Math.abs(value) >= 1000) return Math.round(value).toLocaleString('en-US');
    const magnitude = Math.floor(Math.log10(Math.abs(value)));
    const places = Math.max(0, digits - 1 - magnitude);
    return trimZeros(value.toFixed(Math.min(places, 8)));
  }

  function sensorFor(sensorKey, widthRaw, heightRaw, kind) {
    const errors = {};
    const preset = SENSORS[sensorKey];
    if (!preset) {
      errors.sensor = '请选择一个画幅。';
      return { errors };
    }
    if (sensorKey !== 'custom') {
      return {
        errors,
        sensor: {
          key: preset.key,
          name: preset.name,
          short: preset.short,
          widthMm: preset.widthMm,
          heightMm: preset.heightMm,
          diagonalMm: Math.hypot(preset.widthMm, preset.heightMm),
          custom: false,
        },
      };
    }
    const widthMm = bounded(widthRaw, LIMITS[kind].sensorWidthMm);
    const heightMm = bounded(heightRaw, LIMITS[kind].sensorHeightMm);
    if (widthMm === null) errors.sensorWidthMm = errorFor(LIMITS[kind].sensorWidthMm, 'mm');
    if (heightMm === null) errors.sensorHeightMm = errorFor(LIMITS[kind].sensorHeightMm, 'mm');
    if (Object.keys(errors).length) return { errors };
    return {
      errors,
      sensor: {
        key: 'custom',
        name: '自定义画幅',
        short: `${formatNumber(widthMm, 2)} × ${formatNumber(heightMm, 2)} mm`,
        widthMm,
        heightMm,
        diagonalMm: Math.hypot(widthMm, heightMm),
        custom: true,
      },
    };
  }

  /**
   * Rectilinear lens geometry. Angles and coverage are for a lens focused
   * at (or near) infinity; focus breathing can change real-world framing.
   */
  function calculateFrame(raw) {
    const input = raw || {};
    const errors = {};
    const sensorResult = sensorFor(input.sensor, input.sensorWidthMm, input.sensorHeightMm, 'frame');
    Object.assign(errors, sensorResult.errors);
    const focalMm = bounded(input.focalMm, LIMITS.frame.focalMm);
    const distanceM = bounded(input.distanceM, LIMITS.frame.distanceM);
    if (focalMm === null) errors.focalMm = errorFor(LIMITS.frame.focalMm, 'mm');
    if (distanceM === null) errors.distanceM = errorFor(LIMITS.frame.distanceM, 'm');
    if (Object.keys(errors).length) return { ok: false, errors };

    const sensor = sensorResult.sensor;
    const fovDeg = (dimension) => 2 * Math.atan(dimension / (2 * focalMm)) * 180 / Math.PI;
    const diagonalFovDeg = 2 * Math.atan(sensor.diagonalMm / (2 * focalMm)) * 180 / Math.PI;
    const cropFactor = FULL_FRAME_DIAGONAL_MM / sensor.diagonalMm;
    const coverageWidthM = distanceM * sensor.widthMm / focalMm;
    const coverageHeightM = distanceM * sensor.heightMm / focalMm;
    return {
      ok: true,
      errors: {},
      sensor,
      focalMm,
      distanceM,
      cropFactor,
      equivalentFocalMm: focalMm * cropFactor,
      fov: {
        horizontalDeg: fovDeg(sensor.widthMm),
        verticalDeg: fovDeg(sensor.heightMm),
        diagonalDeg: diagonalFovDeg,
      },
      coverage: {
        widthM: coverageWidthM,
        heightM: coverageHeightM,
        areaM2: coverageWidthM * coverageHeightM,
        aspect: sensor.widthMm / sensor.heightMm,
      },
    };
  }

  /**
   * Thin-lens depth of field around a subject distance. Distances in the
   * result are millimetres, matching the internal focal length and CoC.
   * c = sensor diagonal / 1500 is a conventional viewing assumption, not
   * an intrinsic property of a sensor.
   */
  function calculateDof(raw) {
    const input = raw || {};
    const errors = {};
    const sensorResult = sensorFor(input.sensor, input.sensorWidthMm, input.sensorHeightMm, 'dof');
    Object.assign(errors, sensorResult.errors);
    const focalMm = bounded(input.focalMm, LIMITS.dof.focalMm);
    const aperture = bounded(input.aperture, LIMITS.dof.aperture);
    const distanceM = bounded(input.distanceM, LIMITS.dof.distanceM);
    if (focalMm === null) errors.focalMm = errorFor(LIMITS.dof.focalMm, 'mm');
    if (aperture === null) errors.aperture = errorFor(LIMITS.dof.aperture, '');

    let focusMm = null;
    if (distanceM === null) {
      errors.distanceM = errorFor(LIMITS.dof.distanceM, 'm');
    } else if (focalMm !== null && distanceM <= focalMm / 1000) {
      errors.distanceM = `对焦距离需大于焦距（${formatNumber(focalMm / 1000, 2)} m）。`;
    } else {
      focusMm = distanceM * 1000;
    }
    if (Object.keys(errors).length) return { ok: false, errors };

    const sensor = sensorResult.sensor;
    const cocMm = sensor.diagonalMm / COC_DIVISOR;
    const hyperfocalMm = focalMm * focalMm / (aperture * cocMm) + focalMm;
    const nearMm = focusMm * (hyperfocalMm - focalMm) / (hyperfocalMm + focusMm - 2 * focalMm);
    // Typed values such as 31.004252 m can land a fraction below the exact
    // H by floating-point rounding; treat that as the hyperfocal boundary.
    const farMm = focusMm >= hyperfocalMm * (1 - 1e-9)
      ? Infinity
      : focusMm * (hyperfocalMm - focalMm) / (hyperfocalMm - focusMm);
    const totalMm = Number.isFinite(farMm) ? farMm - nearMm : Infinity;
    return {
      ok: true,
      errors: {},
      sensor,
      focalMm,
      aperture,
      focusMm,
      focusM: focusMm / 1000,
      cocMm,
      hyperfocalMm,
      hyperfocalM: hyperfocalMm / 1000,
      cocDivisor: COC_DIVISOR,
      nearMm,
      farMm,
      totalMm,
      inFrontMm: focusMm - nearMm,
      behindMm: Number.isFinite(farMm) ? farMm - focusMm : Infinity,
      magnification: focalMm / (focusMm - focalMm),
      backgroundBlurContext: farMm === Infinity ? 'farInfinity' : (farMm - focusMm > focusMm - nearMm ? 'farLonger' : 'nearLonger'),
    };
  }

  /**
   * Accept photographic shutter strings: 1/125, 0.5, 2s, 2秒, 2″.
   * Returns seconds or null with a human-readable error.
   */
  function parseShutter(raw) {
    const text = String(raw == null ? '' : raw).trim().toLowerCase().replace(/\s+/g, '');
    if (!text) return { ok: false, error: '请输入基准快门，例如 1/125 或 2s。' };
    const fraction = text.match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)(?:s|秒|"|″)?$/);
    let seconds;
    if (fraction) {
      const numerator = Number(fraction[1]);
      const denominator = Number(fraction[2]);
      if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || numerator <= 0 || denominator <= 0) {
        return { ok: false, error: '快门分子和分母都必须是大于 0 的数。' };
      }
      seconds = numerator / denominator;
    } else {
      const match = text.match(/^(\d+(?:\.\d+)?|\.\d+)(?:s|秒|"|″)?$/);
      if (!match) return { ok: false, error: '请用 1/125、0.5、2s 或 2秒这样的正数写法。' };
      seconds = Number(match[1]);
    }
    const limit = LIMITS.nd.shutterSeconds;
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds < limit.min || seconds > limit.max) {
      return { ok: false, error: `基准快门需在 1/8000 秒到 3600 秒之间。` };
    }
    return { ok: true, seconds };
  }

  function calculateNd(raw) {
    const input = raw || {};
    const errors = {};
    const parsed = parseShutter(input.baseShutter);
    if (!parsed.ok) errors.baseShutter = parsed.error;
    const stops = bounded(input.stops, LIMITS.nd.stops);
    if (stops === null) errors.stops = errorFor(LIMITS.nd.stops, '档');
    if (Object.keys(errors).length) return { ok: false, errors };

    const factor = Math.pow(2, stops);
    const seconds = parsed.seconds * factor;
    const nearestSeconds = seconds <= 60 ? nearestStandardShutter(seconds) : null;
    return {
      ok: true,
      errors: {},
      baseSeconds: parsed.seconds,
      stops,
      factor,
      seconds,
      nearestSeconds,
      coverageRatio: 1 / factor,
    };
  }

  function nearestStandardShutter(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 60) return null;
    let best = STANDARD_SHUTTERS[0];
    let distance = Infinity;
    for (const candidate of STANDARD_SHUTTERS) {
      const current = Math.abs(Math.log2(candidate / seconds));
      if (current < distance) {
        best = candidate;
        distance = current;
      }
    }
    return best;
  }

  function formatShutter(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return '—';
    if (seconds < 0.5) {
      const denominator = 1 / seconds;
      const rounded = Math.round(denominator);
      if (Math.abs(denominator - rounded) < 1e-6 * Math.max(1, denominator)) return `1/${rounded} 秒`;
      if (denominator < 10) return `${trimZeros(seconds.toFixed(2))} 秒`;
      return `1/${trimZeros(denominator.toFixed(1))} 秒`;
    }
    if (seconds < 60) return `${trimZeros(seconds.toFixed(2))} 秒`;
    if (seconds < 3600) {
      const minutes = Math.floor(seconds / 60);
      const rest = seconds - minutes * 60;
      return `${minutes} 分 ${trimZeros(rest.toFixed(1))} 秒`;
    }
    if (seconds < 86400) {
      const hours = Math.floor(seconds / 3600);
      const minutes = Math.floor((seconds - hours * 3600) / 60);
      return `${hours} 小时 ${minutes} 分`;
    }
    if (seconds < 86400 * 365.25) {
      const days = Math.floor(seconds / 86400);
      const hours = Math.floor((seconds - days * 86400) / 3600);
      return `${days} 天 ${hours} 小时`;
    }
    const years = seconds / (86400 * 365.25);
    return `${significant(years, 3)} 年`;
  }

  function formatCameraShutter(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return '—';
    if (seconds < 1) {
      const denominator = Math.round(1 / seconds);
      if (Math.abs(seconds - 1 / denominator) < 1e-9) return `1/${denominator} 秒`;
      return `${trimZeros(seconds.toFixed(1))} 秒`;
    }
    return `${trimZeros(seconds.toFixed(1))} 秒`;
  }

  function formatDistance(mm, digits = 2) {
    if (mm === Infinity) return '∞';
    if (!Number.isFinite(mm)) return '—';
    if (mm < 10) return `${trimZeros(mm.toFixed(1))} mm`;
    if (mm < 1000) return `${trimZeros((mm / 10).toFixed(1))} cm`;
    if (mm < 1e6) return `${trimZeros((mm / 1000).toFixed(digits))} m`;
    return `${trimZeros((mm / 1e6).toFixed(digits))} km`;
  }

  function formatMagnification(m) {
    if (!Number.isFinite(m) || m <= 0) return '—';
    if (m >= 1) return `${formatNumber(m, 2)} ×`;
    return `1 : ${significant(1 / m, 3)}`;
  }

  return {
    SENSORS,
    LIMITS,
    DEFAULTS,
    COC_DIVISOR,
    STANDARD_SHUTTERS,
    decimal,
    sensorFor,
    calculateFrame,
    calculateDof,
    parseShutter,
    calculateNd,
    nearestStandardShutter,
    formatShutter,
    formatCameraShutter,
    formatDistance,
    formatMagnification,
    formatNumber,
    significant,
  };
});
