'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../rag-core.js');
const parse = require('../web-sources.js');
const item = {
  source: 'encyclopedia',
  result_id: 'W1111222233334444',
  url: 'https://example.org/find?q=record#section',
  title: 'Sample',
  snippet: 'A public summary.',
  kind: 'search_result',
  published: '2025-05-06',
  date_kind: 'updated',
};
const pack = (...items) => parse(items.map((x) => JSON.stringify(x)).join('\n'), core);
const combine = (docs, batch) => core.mergeWorkspace(docs, batch, () => 'renamed').docs;

test('keep the recorded URL, provider, result ID and date type without indexing the query', () => {
  const batch = pack({ ...item, query: 'unseen', angle: 'specific' });
  assert.equal(batch.lines, 1);
  assert.equal(batch.skipped, 0);
  const [doc] = batch.docs;
  assert.equal(doc.text, item.snippet);
  assert.deepEqual(doc.web, {
    kind: 'snippet',
    url: item.url,
    provider: item.source,
    resultId: item.result_id,
    date: item.published,
    dateKind: 'updated',
  });
  assert.equal(JSON.stringify(doc).includes('unseen'), false);
  assert.deepEqual(combine([], JSON.parse(JSON.stringify(batch))), batch.docs);
});

test('page and supplied excerpts are distinguishable from search summaries', () => {
  const row = { ...item, quote: 'Actual wording.', locator: 'paragraph 4', kind: 'page_excerpt' };
  const data = pack(row, { ...row, kind: 'user_excerpt', snippet: row.quote });
  assert.deepEqual(
    data.docs.map((x) => x.web.kind),
    ['excerpt', 'snippet', 'supplied'],
  );
  assert.equal(data.docs[0].text, row.quote);
  assert.equal(data.docs[0].web.locator, row.locator);
  assert.equal(data.docs[1].web.locator, undefined);
  assert.equal(data.docs[2].web.locator, row.locator);
  const only = pack({ ...row, snippet: row.quote });
  assert.equal(only.docs.length, 1);
});

test('an aggregate results row never implies an independently retained quote', () => {
  const { result_id, source, ...result } = item;
  const data = pack({
    ...result,
    id: result_id,
    sources: ['one', source],
    kind: 'page_excerpt',
    quote: 'ignored',
  });
  assert.equal(data.docs.length, 1);
  assert.equal(data.docs[0].web.kind, 'snippet');
  assert.equal(data.docs[0].web.provider, 'one, encyclopedia');
});

test('report title-only and unvisited directory links separately', () => {
  const data = pack(
    { ...item, snippet: '' },
    { ...item, kind: 'outbound_link' },
    { ...item, kind: 'website_candidate' },
    { ...item, match_type: 'link_only' },
    item,
  );
  assert.equal(data.lines, 5);
  assert.equal(data.skipped, 4);
  assert.equal(data.docs.length, 1);
});

test('repeat imports preserve independent providers and changes to a snippet', () => {
  const data = pack(
    item,
    item,
    { ...item, source: 'two' },
    { ...item, snippet: 'Revised summary.' },
  );
  const first = combine([], data);
  assert.equal(first.length, 3);
  assert.deepEqual(combine(first, data), first);
  assert.deepEqual(combine([], { version: 1, docs: first }), first);
});

test('equal IDs with different provenance retain both sources, even with identical text', () => {
  const [a, b] = pack(item, { ...item, url: 'https://example.net/data' }).docs;
  b.id = a.id;
  const data = { version: 1, docs: [b] };
  const merged = combine([a], data);
  assert.equal(merged.length, 2);
  assert.equal(new Set(merged.map((d) => d.web.url)).size, 2);
  assert.deepEqual(combine(merged, data), merged);
  assert.throws(() =>
    core.mergeChanges(
      { docs: [], settings: core.normalizeSettings() },
      { docs: [a], settings: core.normalizeSettings() },
      { docs: [b], settings: core.normalizeSettings() },
    ),
  );
});

test('a malformed line stops the import at the original line number', () => {
  const line = JSON.stringify(item);
  assert.throws(() => parse(line + '\r\n\n{bad', core), /line 3/);
  assert.throws(() => pack(item, { ...item, result_id: 'wrong' }), /line 2/);
  assert.throws(() => pack(item, { ...item, snippet: {} }), /line 2/);
  assert.throws(() => parse('\r\n', core), /empty/);
  assert.deepEqual(parse('\uFEFF' + line + '\r\n', core), pack(item));
});

test('reject unsuitable links on both ingestion and workspace restore', () => {
  const [doc] = pack(item).docs;
  for (const url of [
    'not a link',
    'file:///test',
    'https://person:pass@example.org/',
    'data:,no',
    'https://bad host/',
  ]) {
    assert.throws(() => pack({ ...item, url }), /line 1/);
    assert.throws(() => combine([], { version: 1, docs: [{ ...doc, web: { ...doc.web, url } }] }));
  }
});

test('extra fields in workspace metadata never become links, text or settings', () => {
  const [doc] = pack(item).docs;
  const loaded = combine([], {
    version: 1,
    docs: [{ ...doc, web: { ...doc.web, apiKey: 'ignored', query: 'ignored' } }],
  });
  assert.deepEqual(loaded, [doc]);
  assert.throws(() => core.normalizeWeb({ ...doc.web, kind: 'unknown' }));
});
