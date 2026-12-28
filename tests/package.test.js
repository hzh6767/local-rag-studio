'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const portable = require('../scripts/package.cjs');

test('the portable file embeds the four distribution scripts in the same order', () => {
  const html = portable();
  const scripts = [...html.matchAll(/<script>\n([\s\S]*?)\n<\/script>/gu)].map((m) => m[1]);
  const files = ['rag-core.js', 'web-sources.js', 'workspace-store.js', 'app.js'];
  const expected = files.map((file) =>
    fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n'),
  );
  assert.deepEqual(scripts, expected);
  assert.equal(portable(), html);
});

test('the portable build includes the license and a restrictive resource policy', () => {
  const html = portable();
  assert.match(html, /MIT License/);
  assert.match(html, /Content-Security-Policy[^>]+default-src 'none'/);
  assert.doesNotMatch(html, /<script[^>]+src=/i);
  assert.doesNotMatch(html, /<link[^>]+href="https?:/i);
});

test('the built-in demonstration embeds only the allowlisted fictional readings, preview and original', () => {
  const example = (name) => fs.readFileSync(path.join(__dirname, '..', 'examples', name));
  const html = portable();
  const raw = /<script type="application\/json" id="ocr-example-data">([^<]+)<\/script>/u.exec(html)[1];
  const { lines, image, pdf } = JSON.parse(raw);
  assert.equal(lines, example('decimal-passages.jsonl').toString('utf8').replace(/\r\n/g, '\n'));
  assert.equal(image, 'data:image/png;base64,' + example('decimal-detail.png').toString('base64'));
  assert.equal(pdf, 'data:application/pdf;base64,' + example('OCR-Decimal.pdf').toString('base64'));
  assert.ok(!raw.includes('observations.pdf'));
});
