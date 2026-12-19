'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const index = read('index.html');
const guide = read('docs/GUIDE.html');
const app = read('src/app.js');
const sw = read('sw.js');

test('strict CSP denies connections, inline code and third-party resources', () => {
  const policy = index.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/i)?.[1];
  assert.ok(policy, 'CSP meta tag present');
  for (const directive of ["default-src 'self'", "script-src 'self'", "style-src 'self'", "connect-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"]) {
    assert.ok(policy.includes(directive), `missing CSP directive: ${directive}`);
  }
  assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/i);
  const scriptTags = [...index.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.ok(scriptTags.length >= 2);
  for (const [, attrs, body] of scriptTags) {
    assert.match(attrs, /\bsrc="(src\/calc\.js|src\/app\.js)"/);
    assert.equal(body.trim(), '', 'application scripts are external, never inline');
  }
  assert.doesNotMatch(index, /<link[^>]+rel=["']stylesheet["'][^>]+href=["']https?:/i);
  assert.doesNotMatch(index, /<(?:img|iframe|audio|video|source)\b[^>]+(?:src|srcset)=["']https?:/i);
});

test('all local application and guide assets exist; the guide has no script', () => {
  for (const [, ref] of index.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
    if (/^(?:https?:|#|mailto:)/.test(ref)) continue;
    assert.ok(fs.existsSync(path.join(root, ref)), `missing index asset: ${ref}`);
  }
  assert.match(guide, /Content-Security-Policy/);
  assert.doesNotMatch(guide, /<script\b/i);
  assert.equal((guide.match(/class="chapter"/g) || []).length, 6, 'offline guide has six chapters');
  for (const [, ref] of guide.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
    if (/^(?:https?:|#|mailto:)/.test(ref)) continue;
    assert.ok(fs.existsSync(path.join(root, 'docs', ref)), `missing guide asset: ${ref}`);
  }
});

test('calculator module is pure and app code contains no data exfiltration APIs', () => {
  const calc = read('src/calc.js');
  const calcCode = calc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(calcCode, /\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|\blocalStorage\b|\bdocument\b|\bwindow\b/);
  assert.doesNotMatch(app, /\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|navigator\.geolocation|indexedDB|eval\s*\(|new Function/);
  assert.doesNotMatch(index, /<script[^>]+src=["']https?:|<link[^>]+href=["']https?:[^>]+stylesheet/i);
});

test('PWA manifest, icons and offline shell are complete and same-origin', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.name, '取景尺 Framecalc');
  assert.equal(manifest.short_name, '取景尺');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.display, 'standalone');
  for (const icon of manifest.icons) {
    assert.ok(!/^https?:/i.test(icon.src));
    assert.ok(fs.existsSync(path.join(root, icon.src)), `missing manifest icon: ${icon.src}`);
  }
  assert.match(sw, /const CACHE = 'framecalc-v1\.1\.0-r1'/);
  const core = [...sw.matchAll(/^\s*'([^']+)',$/gm)].map((match) => match[1]);
  assert.ok(core.length >= 10, 'core cache list present');
  for (const ref of core) {
    assert.ok(fs.existsSync(ref === './' ? path.join(root, 'index.html') : path.join(root, ref)), `missing SW precache entry: ${ref}`);
  }
  assert.match(sw, /url\.origin !== self\.location\.origin/);
  assert.doesNotMatch(sw, /cache\.put\([^\n]*request[^\n]*\);\s*return cached/);
});

test('delivery files are present and no unreplaced placeholders remain', () => {
  for (const file of ['README.md', 'LICENSE', 'CHANGELOG.md', 'docs/GUIDE.html', 'assets/favicon.svg', 'assets/icon-192.png', 'assets/icon-512.png', 'assets/apple-touch-icon.png']) {
    assert.ok(fs.statSync(path.join(root, file)).size > 0, `${file} is not empty`);
  }
  for (const file of ['index.html', 'src/app.js', 'src/calc.js', 'styles.css', 'docs/GUIDE.html']) {
    assert.doesNotMatch(read(file), /TODO|coming soon|待上线|施工中/, `unfinished placeholder in ${file}`);
  }
  assert.match(read('src/app.js'), /framecalc:v1/, 'documented localStorage key is used');
});

test('service worker activation replaces its own caches without erasing other same-origin caches', async () => {
  const listeners = new Map();
  const deleted = [];
  let claims = 0;
  const existing = ['framecalc-v1.1.0-r0', 'framecalc-v1.1.0-r1', 'another-app-assets'];
  const sandbox = {
    URL,
    Response,
    self: {
      location: { origin: 'https://tools.example' },
      addEventListener: (name, callback) => listeners.set(name, callback),
      skipWaiting: () => Promise.resolve(),
      clients: { claim: () => { claims += 1; return Promise.resolve(); } },
    },
    caches: {
      keys: () => Promise.resolve([...existing]),
      delete: (key) => { deleted.push(key); return Promise.resolve(true); },
      open: () => Promise.reject(new Error('not needed for activation')),
    },
  };
  vm.runInNewContext(sw, sandbox, { filename: 'sw.js' });
  let activation;
  listeners.get('activate')({ waitUntil: (promise) => { activation = promise; } });
  await activation;
  assert.deepEqual(deleted, ['framecalc-v1.1.0-r0']);
  assert.equal(claims, 1);
});
