// App version bundle-src helper tests. Run: npm test (node:test via tsx).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractBundleSrc, getLoadedBundleSrc } from '../src/lib/app-version.ts';

test('extractBundleSrc: finds the hashed bundle in a sample built index.html', () => {
  const html = `<!doctype html>
<html lang="en">
  <head>
    <script>console.log('theme');</script>
    <script type="module" crossorigin src="/assets/index-10_H4Fxl.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index-Cgl9G8ZG.css">
    <script id="vite-plugin-pwa:register-sw" src="/registerSW.js"></script>
  </head>
  <body><div id="root"></div></body>
</html>`;

  assert.equal(extractBundleSrc(html), '/assets/index-10_H4Fxl.js');
});

test('extractBundleSrc: handles single quotes and ignores non-bundle or commented scripts', () => {
  const html = `<!doctype html>
<html>
  <head>
    <!-- <script type="module" src="/assets/index-OLD123.js"></script> -->
    <script src="/registerSW.js"></script>
    <script data-src="/assets/index-WRONG.js" src="/other.js"></script>
    <script src='/assets/index-AbC99_z.js' type='module'></script>
  </head>
</html>`;

  assert.equal(extractBundleSrc(html), '/assets/index-AbC99_z.js');
});

test('extractBundleSrc: returns null when no hashed bundle script is present (e.g. dev mode)', () => {
  const devHtml = `<!doctype html>
<html>
  <head>
    <script src="/registerSW.js"></script>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>`;

  assert.equal(extractBundleSrc(devHtml), null);
  assert.equal(extractBundleSrc(''), null);
});

test('getLoadedBundleSrc: returns null safely outside a browser DOM', () => {
  assert.equal(getLoadedBundleSrc(), null);
});
