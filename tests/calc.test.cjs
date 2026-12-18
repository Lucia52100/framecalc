const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../src/calc.js');

const close = (actual, expected, tolerance = 1e-6) => {
  assert.ok(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)),
    `${actual} should be within ${tolerance} relative of ${expected}`);
};

test('frame: 35 mm on full frame at 5 m gives standard angles and coverage', () => {
  const result = F.calculateFrame({ ...F.DEFAULTS.frame });
  assert.equal(result.ok, true);
  assert.equal(result.sensor.name, '全画幅');
  close(result.fov.horizontalDeg, 54.4322, 2e-5);
  close(result.fov.verticalDeg, 37.8493, 2e-5);
  close(result.fov.diagonalDeg, 63.438, 2e-4);
  close(result.coverage.widthM, 36 / 35 * 5);
  close(result.coverage.heightM, 24 / 35 * 5);
  close(result.coverage.areaM2, result.coverage.widthM * result.coverage.heightM);
  close(result.equivalentFocalMm, 35);
  close(result.cropFactor, 1);
});

test('frame: APS-C crop, equivalent focal length and narrower view', () => {
  const full = F.calculateFrame({ sensor: 'ff', focalMm: '35', distanceM: '5' });
  const apsc = F.calculateFrame({ sensor: 'apsc', focalMm: '35', distanceM: '5' });
  assert.equal(apsc.ok, true);
  const diag = Math.hypot(23.5, 15.6);
  close(apsc.cropFactor, Math.hypot(36, 24) / diag);
  close(apsc.equivalentFocalMm, 35 * apsc.cropFactor);
  assert.ok(apsc.fov.horizontalDeg < full.fov.horizontalDeg);
  assert.ok(apsc.coverage.widthM < full.coverage.widthM);
  close(apsc.coverage.widthM, 23.5 / 35 * 5);
});

test('frame: custom dimensions equal a preset with the same size', () => {
  const preset = F.calculateFrame({ sensor: 'ff', focalMm: '50', distanceM: '10' });
  const custom = F.calculateFrame({ sensor: 'custom', focalMm: '50', distanceM: '10', sensorWidthMm: '36', sensorHeightMm: '24' });
  assert.equal(custom.ok, true);
  assert.equal(custom.sensor.custom, true);
  close(custom.fov.diagonalDeg, preset.fov.diagonalDeg);
  close(custom.coverage.widthM, 7.2);
  close(custom.coverage.heightM, 4.8);
  close(custom.coverage.aspect, 1.5);
});

test('frame: a longer lens narrows the view and a distant subject fills more frame', () => {
  const wide = F.calculateFrame({ sensor: 'ff', focalMm: '24', distanceM: '5' });
  const tele = F.calculateFrame({ sensor: 'ff', focalMm: '85', distanceM: '5' });
  const farther = F.calculateFrame({ sensor: 'ff', focalMm: '24', distanceM: '10' });
  assert.ok(tele.fov.horizontalDeg < wide.fov.horizontalDeg);
  assert.ok(tele.coverage.widthM < wide.coverage.widthM);
  close(farther.coverage.widthM, wide.coverage.widthM * 2);
  close(farther.fov.horizontalDeg, wide.fov.horizontalDeg);
});

test('frame: bad and missing inputs return field-specific Chinese errors', () => {
  const empty = F.calculateFrame({});
  assert.equal(empty.ok, false);
  assert.match(empty.errors.sensor, /画幅/);
  assert.match(empty.errors.focalMm, /1–2000/);
  assert.match(empty.errors.distanceM, /0\.01–100000/);
  const custom = F.calculateFrame({ sensor: 'custom', focalMm: '35', distanceM: '5', sensorWidthMm: '0', sensorHeightMm: 'abc' });
  assert.match(custom.errors.sensorWidthMm, /1–200/);
  assert.match(custom.errors.sensorHeightMm, /1–200/);
  assert.equal(custom.errors.focalMm, undefined);
  assert.equal(F.calculateFrame({ sensor: 'ff', focalMm: '35', distanceM: '1e2' }).ok, false);
});

test('dof: full-frame 50 mm f/2.8 at 3 m matches thin-lens values', () => {
  const result = F.calculateDof({ ...F.DEFAULTS.dof });
  assert.equal(result.ok, true);
  close(result.cocMm, Math.hypot(36, 24) / 1500);
  close(result.hyperfocalMm, 31004.2520, 2e-5);
  close(result.nearMm, 2738.9708, 2e-5);
  close(result.farMm, 3316.0234, 2e-5);
  close(result.totalMm, 577.0526, 2e-5);
  close(result.inFrontMm, 261.0292, 2e-5);
  close(result.behindMm, 316.0234, 2e-5);
  close(result.magnification, 50 / 2950);
  assert.equal(result.backgroundBlurContext, 'farLonger');
});

test('dof: focusing at or beyond hyperfocal reaches infinity', () => {
  const atH = F.calculateDof({ sensor: 'ff', focalMm: '50', aperture: '2.8', distanceM: String(31004.2520 / 1000) });
  assert.equal(atH.ok, true);
  assert.equal(atH.farMm, Infinity);
  assert.equal(atH.totalMm, Infinity);
  assert.equal(atH.behindMm, Infinity);
  assert.equal(atH.backgroundBlurContext, 'farInfinity');
  close(atH.nearMm, atH.hyperfocalMm / 2, 2e-4);
  const beyond = F.calculateDof({ sensor: 'ff', focalMm: '50', aperture: '2.8', distanceM: '100' });
  assert.equal(beyond.farMm, Infinity);
  assert.ok(beyond.nearMm > atH.nearMm);
});

test('dof: stopping down deepens the zone; longer focal or closer focus shallows it', () => {
  const wideOpen = F.calculateDof({ sensor: 'ff', focalMm: '50', aperture: '2.8', distanceM: '3' });
  const stopped = F.calculateDof({ sensor: 'ff', focalMm: '50', aperture: '8', distanceM: '3' });
  assert.ok(stopped.totalMm > wideOpen.totalMm);
  assert.ok(stopped.hyperfocalMm < wideOpen.hyperfocalMm);
  const longer = F.calculateDof({ sensor: 'ff', focalMm: '85', aperture: '2.8', distanceM: '3' });
  assert.ok(longer.totalMm < wideOpen.totalMm);
  const closer = F.calculateDof({ sensor: 'ff', focalMm: '50', aperture: '2.8', distanceM: '1.5' });
  assert.ok(closer.totalMm < wideOpen.totalMm);
  assert.ok(closer.magnification > wideOpen.magnification);
});

test('dof: smaller sensor uses a smaller circle of confusion (stricter blur) at equal focal and aperture', () => {
  const full = F.calculateDof({ sensor: 'ff', focalMm: '50', aperture: '2.8', distanceM: '3' });
  const apsc = F.calculateDof({ sensor: 'apsc', focalMm: '50', aperture: '2.8', distanceM: '3' });
  close(apsc.cocMm, Math.hypot(23.5, 15.6) / 1500);
  assert.ok(apsc.cocMm < full.cocMm);
  assert.ok(apsc.totalMm < full.totalMm);
  assert.ok(apsc.hyperfocalMm > full.hyperfocalMm);
  assert.equal(apsc.cocDivisor, 1500);
});

test('dof: custom sensor is supported and invalid values are explained', () => {
  const custom = F.calculateDof({ sensor: 'custom', sensorWidthMm: '30', sensorHeightMm: '20', focalMm: '50', aperture: '4', distanceM: '3' });
  assert.equal(custom.ok, true);
  close(custom.cocMm, Math.hypot(30, 20) / 1500);
  const invalid = F.calculateDof({ sensor: 'ff', focalMm: '50', aperture: '0', distanceM: '0.05' });
  assert.equal(invalid.ok, false);
  assert.match(invalid.errors.aperture, /0\.7–128/);
  assert.match(invalid.errors.distanceM, /大于焦距/);
  const noWidth = F.calculateDof({ sensor: 'custom', focalMm: '50', aperture: '4', distanceM: '3', sensorHeightMm: '20' });
  assert.match(noWidth.errors.sensorWidthMm, /1–200/);
});

test('shutter parser accepts photographic fractions, decimals and unit suffixes', () => {
  for (const [text, expected] of [['1/125', 0.008], [' 1 / 60 s ', 1 / 60], ['0.5', 0.5], ['2s', 2], ['2秒', 2], ['1.5″', 1.5], ['3"', 3], ['1/125秒', 0.008]]) {
    const parsed = F.parseShutter(text);
    assert.equal(parsed.ok, true, text);
    close(parsed.seconds, expected);
  }
});

test('shutter parser rejects zero, negative, malformed and out-of-range inputs', () => {
  for (const text of ['', '0', '0s', '-1', '1/0', '0/125', 'abc', '1/125/2', '1/10000', '3601', '1,5']) {
    const parsed = F.parseShutter(text);
    assert.equal(parsed.ok, false, text);
    assert.equal(typeof parsed.error, 'string');
  }
  assert.match(F.parseShutter('').error, /请输入基准快门/);
  assert.match(F.parseShutter('abc').error, /1\/125/);
  assert.match(F.parseShutter('1/0').error, /大于 0/);
  assert.match(F.parseShutter('1/10000').error, /1\/8000/);
});

test('nd: default ND1000 10 stops turns 1/125 s into 8.192 s', () => {
  const result = F.calculateNd({ ...F.DEFAULTS.nd });
  assert.equal(result.ok, true);
  close(result.baseSeconds, 1 / 125);
  close(result.seconds, 8.192, 1e-12);
  close(result.factor, 1024);
  close(result.coverageRatio, 1 / 1024);
  assert.equal(result.nearestSeconds, 8);
  assert.equal(F.nearestStandardShutter(result.seconds), 8);
});

test('nd: zero stops is identity and every extra stop doubles time', () => {
  const zero = F.calculateNd({ baseShutter: '1/60', stops: '0' });
  close(zero.seconds, 1 / 60);
  close(zero.factor, 1);
  const one = F.calculateNd({ baseShutter: '1/60', stops: '1' });
  close(one.seconds, 1 / 30);
  const six = F.calculateNd({ baseShutter: '1/60', stops: '6' });
  close(six.seconds, 1.0666666666666667);
  assert.equal(six.nearestSeconds, 1);
  const fractional = F.calculateNd({ baseShutter: '1/125', stops: '1.5' });
  close(fractional.factor, 2 ** 1.5);
  close(fractional.seconds, 0.008 * 2 ** 1.5);
});

test('nd: long and very long results use camera reference or manual timing', () => {
  assert.equal(F.calculateNd({ baseShutter: '30', stops: '1' }).nearestSeconds, 60);
  const long = F.calculateNd({ baseShutter: '30', stops: '1.1' });
  assert.ok(long.seconds > 60);
  assert.equal(long.nearestSeconds, null);
  const veryLong = F.calculateNd({ baseShutter: '3600', stops: '24' });
  assert.equal(veryLong.ok, true);
  assert.ok(Number.isFinite(veryLong.seconds));
  assert.equal(veryLong.nearestSeconds, null);
});

test('nd: invalid stop or shutter input returns targeted errors', () => {
  const bad = F.calculateNd({ baseShutter: 'nope', stops: '25' });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.baseShutter, /1\/125/);
  assert.match(bad.errors.stops, /0–24/);
  assert.match(F.calculateNd({ baseShutter: '1s', stops: '-1' }).errors.stops, /0–24/);
  assert.match(F.calculateNd({ baseShutter: '1/125', stops: '1e2' }).errors.stops, /0–24/);
});

test('formatting: shutter intervals read naturally at every scale', () => {
  assert.equal(F.formatShutter(1 / 125), '1/125 秒');
  assert.equal(F.formatShutter(1 / 62.5), '1/62.5 秒');
  assert.equal(F.formatShutter(0.3), '0.3 秒');
  assert.equal(F.formatShutter(8.192), '8.19 秒');
  assert.equal(F.formatShutter(90), '1 分 30 秒');
  assert.equal(F.formatShutter(3720), '1 小时 2 分');
  assert.equal(F.formatShutter(90000), '1 天 1 小时');
  assert.equal(F.formatShutter(86400 * 365.25 * 3), '3 年');
  assert.equal(F.formatCameraShutter(8), '8 秒');
  assert.equal(F.formatCameraShutter(0.3), '0.3 秒');
  assert.equal(F.formatCameraShutter(1 / 125), '1/125 秒');
  assert.equal(F.formatShutter(Infinity), '—');
});

test('formatting: distances, magnification and plain values stay compact', () => {
  assert.equal(F.formatDistance(Infinity), '∞');
  assert.equal(F.formatDistance(2738.97), '2.74 m');
  assert.equal(F.formatDistance(999), '99.9 cm');
  assert.equal(F.formatDistance(1000), '1 m');
  assert.equal(F.formatDistance(1234567), '1.23 km');
  assert.equal(F.formatMagnification(0.5), '1 : 2');
  assert.equal(F.formatMagnification(2), '2 ×');
  assert.equal(F.formatMagnification(1 / 50), '1 : 50');
  assert.equal(F.formatNumber(1.2300, 4), '1.23');
  assert.equal(F.formatNumber(Infinity, 2), '∞');
});
