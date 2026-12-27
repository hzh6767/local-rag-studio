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
