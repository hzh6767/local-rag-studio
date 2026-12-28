'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('local paired evaluation shows changes in both directions and exports no passages', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-rag-benchmark-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const data = path.join(dir, 'fixture.json');
  const core = path.join(__dirname, '..', 'rag-core.js');
  const baseline = path.join(dir, 'reversed.cjs');
  const script = path.join(__dirname, '..', 'scripts', 'measure.cjs');
  const paragraphs = ['copper signal', 'gold signal'].map((context) => ({
    context,
    qas: [{ question: 'signal', answers: [{ text: context }] }],
  }));
  fs.writeFileSync(data, JSON.stringify({ data: [{ paragraphs }] }));
  // Invert the tie to make the two methods return different correct first hits.
  fs.writeFileSync(baseline, [
    'const core = require(' + JSON.stringify(core) + ');',
    'module.exports = { ...core, retrievalIndex(rows) {',
    '  return core.retrievalIndex(rows.slice().reverse());',
    '} };',
  ].join('\n'));
  const output = execFileSync(process.execPath, [script, data, 'all', '--compare', baseline], {
    encoding: 'utf8',
  });
  assert.doesNotMatch(output, /signal|copper|gold/);
  const report = JSON.parse(output);
  assert.equal(report.before.first, 1);
  assert.equal(report.after.first, 1);
  assert.deepEqual(report.changes.first, { both: 0, beforeOnly: 1, afterOnly: 1, neither: 0 });
  assert.equal(report.changes.topK.both, 2);
  assert.equal(report.changes.cited.both, 2);
  assert.equal(report.changes.abstained.neither, 2);
});
