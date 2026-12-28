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

const collection = '1c'.repeat(32);
const other = '1c'.repeat(31) + '22';
function collected(batch, change, overrides = {}) {
  return {
    ...item,
    id: batch === 'R1' ? 1 : 2,
    collection_id: collection,
    batch,
    original_hit: 1,
    contribution: change,
    original_time_match: 'unknown',
    fetched_at: '2026-04-14T09:07:02+00:00',
    publisher: 'Observatory',
    ...overrides,
  };
}

test('trace a combined record to both the original and combined observation numbers', () => {
  const row = collected('R2', 'new_evidence', {
    original_hit: 17, id: 704, query: 'metadata only', rank: 70,
  });
  const [doc] = pack(row).docs;
  assert.deepEqual(doc.web.origin, {
    collection, batch: 'R2', hit: 704, originalHit: 17, change: 'new_evidence',
    fetchedAt: row.fetched_at, timeMatch: 'unknown',
  });
  assert.equal(doc.web.publisher, 'Observatory');
  assert.equal(doc.text, item.snippet);
  assert.equal(JSON.stringify(doc).includes('metadata only'), false);
  assert.equal(doc.web.rank, undefined);
  assert.deepEqual(combine([], { version: 1, docs: [doc] }), [doc]);
});

test('preserve repeated observations without indexing identical evidence twice', () => {
  const a = collected('R1', 'new_url');
  const b = collected('R2', 'repeat');
  const c = collected('R2', 'new_evidence', { id: 3, original_hit: 2, snippet: 'Revised wording.' });
  const batch = pack(a, b, c);
  const docs = combine([], batch);
  assert.equal(docs.length, 3);
  assert.deepEqual(combine(docs, batch), docs);
  const before = JSON.stringify(docs);
  const groups = core.selectEvidence(docs);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].references.map((doc) => doc.web.origin.batch), ['R1', 'R2']);
  assert.equal(groups[1].doc.text, 'Revised wording.');
  assert.equal(JSON.stringify(docs), before);
  const onlyB = core.selectEvidence(docs, { collection, batch: 'R2', change: 'repeat' });
  assert.equal(onlyB.length, 1);
  assert.equal(onlyB[0].doc.web.origin.hit, 2);
  assert.equal(onlyB[0].references.length, 1);
  assert.deepEqual(core.selectEvidence(docs, { batch: 'R1', change: 'repeat' }), []);
});

test('two reports with the same short label and row numbers remain distinct', () => {
  const a = collected('R1', 'new_url');
  const b = collected('R1', 'new_url', { collection_id: other });
  const docs = combine([], pack(a, b));
  assert.equal(docs.length, 2);
  assert.equal(core.selectEvidence(docs)[0].references.length, 2);
  const chosen = core.selectEvidence(docs, { collection: other, batch: 'R1' });
  assert.equal(chosen[0].references.length, 1);
  assert.equal(chosen[0].doc.web.origin.collection, other);
  assert.deepEqual(combine([], JSON.parse(JSON.stringify({ version: 1, docs }))), docs);
});

test('filter source type and origin together before choosing a representative', () => {
  const a = collected('R1', 'new_url', {
    kind: 'page_excerpt', quote: 'Quoted words', locator: 'page 5',
  });
  const b = collected('R2', 'new_evidence', { snippet: 'Different text' });
  const local = { id: 'a', name: 'Local', text: 'Quoted words' };
  const docs = combine([local], pack(a, b, item));
  assert.equal(core.selectEvidence(docs, { kind: 'local' })[0].doc, local);
  assert.equal(core.selectEvidence(docs, { kind: 'excerpt', batch: 'R2' }).length, 0);
  const earlier = core.selectEvidence(docs, { kind: 'excerpt', batch: 'R1' });
  assert.equal(earlier[0].doc.web.locator, 'page 5');
  assert.equal(earlier[0].doc.web.origin.originalHit, 1);
  assert.equal(core.selectEvidence(docs, { kind: 'snippet', change: 'new_evidence' }).length, 1);
  assert.equal(core.selectEvidence(docs, { collection }).length, 3);
  assert.equal(core.selectEvidence(docs, { change: 'repeat' }).length, 0);
});

test('a summary row cannot invent the origin of a single observation', () => {
  const { result_id, source, ...aggregate } = item;
  const [doc] = pack({
    ...aggregate, id: result_id, collection_id: collection, sources: [source],
    batches: ['R1', 'R2'], updated_in: ['R2'],
  }).docs;
  assert.equal(doc.web.origin, undefined);
  assert.equal(core.selectEvidence([doc], { collection, batch: 'R1' }).length, 0);
});

test('reject partial or invalid observation addresses on import and restore', () => {
  const a = collected('R1', 'new_url');
  const [doc] = pack(a).docs;
  for (const [key, property, value] of [
    ['collection_id', 'collection', 'R1'],
    ['collection_id', 'collection', undefined],
    ['batch', 'batch', 'R00'],
    ['batch', 'batch', 1],
    ['original_hit', 'originalHit', -1],
    ['original_hit', 'originalHit', 1.25],
    ['id', 'hit', Number.MAX_SAFE_INTEGER + 1],
    ['contribution', 'change', 'verified'],
    ['original_time_match', 'timeMatch', 'future'],
    ['fetched_at', 'fetchedAt', {}],
  ]) {
    assert.throws(() => pack(item, { ...a, [key]: value }), /line 2/);
    const origin = { ...doc.web.origin, [property]: value };
    assert.throws(() => core.normalizeWeb({ ...doc.web, origin }));
  }
  const checked = core.normalizeWeb({ ...doc.web, origin: { ...doc.web.origin, query: 'ignore' } });
  assert.deepEqual(checked, doc.web);
});

test('a shared title or result ID alone never collapses distinct evidence', () => {
  const a = collected('R1', 'new_url');
  const changes = [
    { date_kind: 'published' },
    { published: '2025-06-06' },
    { url: 'https://example.org/second' },
    { publisher: 'Another publisher' },
    { source: 'another-index' },
    { snippet: 'Corrected.' },
    { title: 'A new title' },
  ];
  const rows = changes.map((overrides, i) =>
    collected('R2', 'new_evidence', { ...overrides, original_hit: i + 1, id: i + 2 }),
  );
  const docs = combine([], pack(a, ...rows));
  assert.equal(core.selectEvidence(docs).length, changes.length + 1);
  assert.equal(core.selectEvidence([{id:'x', name:'x', text:'abc'}, {id:'y', name:'x', text:'abc'}]).length, 2);
});

function selectedSearch(docs, query, filters = {}) {
  const chunks = core.selectEvidence(docs, filters).flatMap(({ doc, references }) =>
    doc.text.split('\n').map((text, position) => ({ text, position, references })),
  );
  return core.retrievalIndex(chunks).search(query);
}

test('export every ranked page and the exact text behind each one-based citation', () => {
  const docs = Array.from({ length: 423 }, (_, n) => ({
    name: 'Notebook ' + n, id: String(n), text: 'Not relevant.\nStation record ' + n,
  }));
  const results = selectedSearch(docs, 'station');
  const first = results.page(0, 2);
  const data = core.exportMatches('station', results, { topK: 2 });
  assert.equal(data.total, 423);
  assert.equal(data.sources.length, 423);
  assert.equal(data.matches.length, data.total);
  assert.equal(new Set(data.matches.map((m) => m.sourceIds[0])).size, 423);
  for (const [index, row] of data.matches.entries()) {
    assert.equal(row.chunk, 2);
    assert.equal(row.rank, index + 1);
    assert.ok(row.text.endsWith(row.sourceIds[0]));
  }
  assert.ok(data.passages.length);
  for (const passage of data.passages) {
    assert.ok(first[passage.rank - 1].text.includes(passage.text));
    assert.ok(data.matches[passage.rank - 1].text.includes(passage.text));
  }
  assert.equal(JSON.stringify(data).includes('Not relevant.'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(data)), data);
});

test('a match export keeps all selected origins but excludes unrelated rows and settings', () => {
  const docs = pack(
    collected('R1', 'new_url'),
    collected('R2', 'repeat'),
    collected('R2', 'new_evidence', { snippet: 'Unrelated item.', id: 3, original_hit: 2 }),
  ).docs;
  const all = core.exportMatches('summary', selectedSearch(docs, 'summary'));
  assert.equal(all.matches.length, 1);
  assert.equal(all.matches[0].sourceIds.length, 2);
  assert.deepEqual(all.sources.map((s) => s.web.origin.batch), ['R1', 'R2']);
  const filters = { collection, batch: 'R2', change: 'repeat', hidden: 'ignore' };
  const one = core.exportMatches('summary', selectedSearch(docs, 'summary', filters),
    { privateSetting: 'ignore' }, filters);
  assert.equal(one.filters.change, 'repeat');
  assert.equal(one.sources.length, 1);
  assert.equal(one.sources[0].web.origin.batch, 'R2');
  assert.equal(one.sources[0].id, one.matches[0].sourceIds[0]);
  assert.ok(!JSON.stringify(one).includes('ignore'));
  assert.ok(!JSON.stringify(one).includes('Unrelated'));
  assert.ok(!Object.hasOwn(one.sources[0], 'text'));
});

test('empty and incomplete match exports are distinguishable', () => {
  const empty = core.exportMatches('question', selectedSearch([], 'question'));
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.passages, []);
  assert.deepEqual(empty.matches, []);
  assert.deepEqual(empty.sources, []);
  assert.throws(() => core.exportMatches('q', { total: 2, page: () => [] }), /Incomplete/);
});

test('the overview counts observations once when the same hit contributed two texts', () => {
  const both = collected('R1', 'new_url', {
    kind: 'page_excerpt', quote: 'Page words', locator: 'paragraph 17',
  });
  const revised = collected('R2', 'new_evidence');
  const repeat = collected('R2', 'repeat', { id: 3, original_hit: 2 });
  const docs = pack(revised, repeat, both, item).docs;
  const totals = core.sourceOverview([{ name: 'Local' }, ...docs]);
  assert.deepEqual(totals.kinds, { local: 1, excerpt: 1, supplied: 0, snippet: 4 });
  assert.deepEqual(totals.rounds, [
    { collection, batch: 'R1', urls: 1, observations: 1, new_url: 1, new_evidence: 0, repeat: 0 },
    { collection, batch: 'R2', urls: 1, observations: 2, new_url: 0, new_evidence: 1, repeat: 1 },
  ]);
});

test('the included two-round example is searchable offline and lists every observation', () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const raw = readFileSync(join(__dirname, '..', 'examples', 'hits.jsonl'), 'utf8');
  const imported = parse(raw, core);
  const docs = combine([], imported);
  assert.equal(docs.length, 9);
  assert.equal(combine(docs, imported).length, 9);
  assert.equal(core.selectEvidence(docs).length, 8);
  const { rounds } = core.sourceOverview(docs);
  assert.deepEqual(
    rounds.map(({ batch, urls, observations, new_url, new_evidence, repeat }) =>
      [batch, urls, observations, new_url, new_evidence, repeat]),
    [['R1', 5, 6, 6, 0, 0], ['R2', 3, 3, 1, 1, 1]],
  );
  const selected = core.selectEvidence(docs, { batch: 'R2', change: 'new_evidence' });
  assert.equal(selected.length, 1);
  assert.match(selected[0].doc.text, /7\.2 m\/s/);
  assert.equal(selected[0].doc.web.origin.originalHit, 1);
  const copies = docs.filter((item) => item.web.resultId === selected[0].doc.web.resultId);
  assert.equal(copies.length, 3);
  assert.ok(copies.some((item) => item.text.includes('6.5 m/s')));
});

const feed = {
  id: 'F2', ref: 'F2', entry: 10, field: 'summary', start: 3, length: item.snippet.length,
  url: 'https://example.org/feed', sha256: collection, change: 'new_evidence',
  partial_text: true, unread_content: 'external', terms: ['private search'],
};
const headline = {
  id: 'H1', ref: 'H1', entry: 4, field: 'aria', sha256: collection, change: 'known',
  read_status: 'shared_page', terms: ['private search'],
};
const bounds = {
  since: '2024-02-29', until: '2024-03-02', date_kind: 'submitted',
  precision: 'day', field: 'created_at_i',
};

test('the review list retains physical lines and labels without indexing their contents', () => {
  const rows = [
    { ...item, kind: 'outbound_link', headline, via: 'https://example.org/list' },
    { ...item, kind: 'website_candidate' },
    { ...item, match_type: 'link_only', quote: 'ignored link wording' },
    { ...item, metadata_only: true, feed: { ...feed, field: 'title' } },
    { ...item, snippet: '' },
  ];
  const data = parse('\r\n' + rows.map((r) => JSON.stringify(r)).join('\r\n\r\n'), core);
  assert.equal(data.skipped, 5);
  assert.equal(data.docs.length, 0);
  assert.deepEqual(data.review.map((r) => r.line), [2, 4, 6, 8, 10]);
  assert.deepEqual(data.review.map((r) => r.reason), ['link', 'directory', 'link', 'metadata', 'metadata']);
  const { source } = data.review[0];
  assert.equal(source.headline.status, 'shared_page');
  assert.equal(source.headline.url, 'https://example.org/list');
  assert.equal(source.kind, undefined);
  assert.throws(() => core.normalizeWeb({ ...source, kind: 'snippet' }));
  assert.throws(() => core.normalizeWeb({ ...data.review[3].source, kind: 'excerpt' }));
  assert.doesNotMatch(JSON.stringify(data), /private search|ignored link wording|public summary/);
});

test('a feed position and text flags survive round trips without repeating the indexed text', () => {
  const row = { ...item, kind: 'feed_entry', source: 'feed/atom', publisher: 'Observatory', feed };
  const docs = pack(row, { ...row, feed: { ...feed, entry: 1 } }).docs;
  const info = docs[0].web.feed;
  assert.equal(info.ref, 'F2');
  assert.equal(info.entry, 10);
  assert.equal(info.partial, true);
  assert.equal(info.unread, 'external');
  assert.equal(info.terms, undefined);
  assert.equal(docs[0].web.publisher, 'Observatory');
  const restored = combine([], { version: 1, docs: JSON.parse(JSON.stringify(docs)) });
  assert.deepEqual(restored, docs);
  assert.equal(core.selectEvidence(restored).length, 1);
  const filters = { channel: 'feed' };
  const result = selectedSearch(restored, 'summary', filters);
  const data = core.exportMatches('summary', result, {}, filters);
  assert.equal(data.filters.channel, 'feed');
  assert.equal(data.total, 1);
  assert.deepEqual(data.sources.map((ref) => ref.web.feed.entry), [10, 1]);
  assert.equal(selectedSearch(docs, 'Observatory').total, 0);
  assert.equal(selectedSearch(docs, 'summary', { channel: 'window' }).total, 0);
  const old = pack({ ...row, feed: { ...feed, ref: undefined, change: undefined } });
  assert.equal(old.docs[0].web.feed.ref, 'F2');
  assert.equal(old.docs[0].web.feed.change, undefined);
});

test('combine channel filters with report, round and contribution on the same observation', () => {
  const a = collected('R1', 'new_url', { feed: { ...feed, ref: 'R1/F2' } });
  const b = collected('R2', 'repeat', {
    window: bounds, window_id: 'D6', window_change: 'new_url', window_match: 'outside',
  });
  const docs = pack(a, b, item).docs;
  const second = docs[1].web;
  assert.deepEqual(second.window, {
    id: 'D6', since: bounds.since, until: bounds.until, dateKind: 'submitted',
    field: 'created_at_i', precision: 'day', change: 'new_url', match: 'outside',
  });
  assert.equal(second.origin.change, 'repeat');
  assert.equal(second.dateKind, 'updated');
  assert.equal(core.selectEvidence(docs, { channel: 'window', change: 'new_url' }).length, 0);
  assert.equal(core.selectEvidence(docs, { channel: 'window', change: 'repeat' }).length, 1);
  assert.equal(core.selectEvidence(docs, { channel: 'other' }).length, 1);
  assert.equal(core.selectEvidence(docs, { channel: 'feed', batch: 'R2' }).length, 0);
  assert.equal(core.selectEvidence(docs, { channel: 'feed', collection }).length, 1);
  assert.deepEqual(core.referenceKeys(docs[0].web).slice(1), ['r1', 'r1#1', 'r1/f2', 'r1/f2#10']);
  assert.equal(core.exactAddress(' Ｒ１／Ｆ２　＃１０ '), 'r1/f2#10');
  assert.equal(core.exactAddress('R1 #1'), 'r1#1');
  assert.equal(core.exactAddress('h1 #4'), 'h1#4');
  assert.equal(core.exactAddress('D6'), 'd6');
  assert.equal(core.exactAddress('D6 report'), '');
});

test('open bounds, whole years and old reports with no comparison remain usable', () => {
  for (const window of [
    { ...bounds, since: '' },
    { ...bounds, until: '' },
    { ...bounds, precision: 'year', since: '2024', until: '2025' },
  ]) {
    const entry = pack({ ...item, window }).docs[0].web.window;
    assert.equal(entry.since, window.since);
    assert.equal(entry.until, window.until);
    assert.equal(entry.id, undefined);
  }
});

test('unknown report identity never becomes a verified collection or changes round totals', () => {
  const before = collected('R1', 'new_url', { collection_id: undefined, task: 'one' });
  const after = collected('R2', 'repeat', { collection_id: undefined, task: 'two' });
  const data = pack(before, after);
  assert.equal(data.legacy, true);
  assert.equal(data.docs[0].web.origin, undefined);
  assert.equal(data.docs[1].web.unidentified.batch, 'R2');
  assert.deepEqual(core.sourceOverview(data.docs).rounds, []);
  assert.equal(core.selectEvidence(data.docs, { batch: 'R2' }).length, 0);
  assert.equal(core.selectEvidence(data.docs)[0].references.length, 2);
  assert.throws(() => pack(before), /line 1/);
  assert.throws(() => pack(item, before, after), /line 2/);
  assert.throws(() => pack(before, collected('R2', 'repeat')), /line 2/);
  assert.throws(() => pack(before, after, item), /line 3/);
});

test('malformed navigation and channel metadata fail on import and when reopened', () => {
  const old = { ...item, kind: 'outbound_link', headline };
  const record = pack(old).review[0].source;
  for (const url of ['mailto:test@example.org', 'https://a:b@example.org', 'https:////example.org']) {
    assert.throws(() => pack({ ...old, url }));
    assert.throws(() => pack({ ...old, via: url }));
    assert.throws(() => pack({ ...item, feed: { ...feed, url } }));
    assert.throws(() => core.reviewSource({ ...record, headline: { ...record.headline, url } }));
  }
  const valid = pack({ ...item, feed }).docs[0].web;
  for (const bad of [
    { entry: 0 }, { entry: 1.5 }, { start: -1 }, { length: 0 }, { sha256: 'bad' },
    { field: 'script' }, { ref: 'R0/F2' }, { ref: 'H2' }, { change: 'verified' },
  ]) {
    assert.throws(() => pack({ ...item, feed: { ...feed, ...bad } }));
    assert.throws(() => core.normalizeWeb({ ...valid, feed: { ...valid.feed, ...bad } }));
  }
  assert.throws(() => pack(collected('R2', 'repeat', { feed: { ...feed, ref: 'R1/F2' } })));
  assert.throws(() => pack({ ...old, headline: { ...headline, read_status: 'confirmed' } }));
  assert.throws(() => pack({ ...item, metadata_only: 'false' }));
  assert.throws(() => pack({ ...item, window_id: 'D6' }));
  for (const bad of [
    { since: '2023-02-29' }, { until: '2024-01-31' }, { field: 1 }, { precision: 'month' },
  ]) assert.throws(() => pack({ ...item, window: { ...bounds, ...bad } }));
});

test('manual review is separate from workspace storage and merges only identical positions', () => {
  const { review } = pack({ ...item, snippet: '' }, { ...item, snippet: '' });
  const saved = core.mergeReview([], review);
  saved[0].checked = true;
  const batch = core.exportReview(saved);
  assert.equal(batch.records.length, 2);
  assert.deepEqual(core.mergeReview(saved, review), saved);
  assert.deepEqual(core.importReview([], JSON.parse(JSON.stringify(batch))), saved);
  assert.throws(() => combine([], batch));
  assert.throws(() => core.importReview([], { version: 1, docs: [] }));
  assert.throws(() => core.importReview([], { ...batch, records: [{ ...saved[0], checked: 'yes' }] }));
  const bad = { ...review[0], source: { ...review[0].source, url: 'file:///a' } };
  assert.throws(() => core.mergeReview(saved, [review[1], bad]));
  assert.equal(saved[0].checked, true);
  assert.equal(saved.length, 2);
});

test('the publisher demo separates five excerpts or summaries from seven review rows', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const file = fs.readFileSync(path.join(__dirname, '../examples/discovery.jsonl'), 'utf8');
  const batch = parse(file, core);
  assert.equal(batch.lines, 12);
  assert.equal(batch.docs.length, 5);
  assert.equal(batch.review.length, 7);
  const feedResults = selectedSearch(batch.docs, '"7.2 m/s"', { channel: 'feed' }).page();
  assert.equal(feedResults.length, 1);
  assert.equal(feedResults[0].references[0].web.feed.entry, 2);
  const pending = batch.review.filter(({ source }) => source.headline?.status === 'pending');
  assert.equal(pending.length, 4);
  const lead = pending.find(({ source }) => core.referenceKeys(source).includes('h1#2'));
  assert.equal(lead.line, 9);
  assert.equal(batch.docs.filter((d) => d.web.resultId === lead.source.resultId).length, 3);
});

const sitemap = {
  id: 'M1', ref: 'M1', entry: 10, field: 'news_title', sha256: collection,
  change: 'additional', read_status: 'pending', terms: ['private search'],
  lastmod: '2026-01-21 10:04:48', lastmod_local: true,
  news_published: '2025-03-18T07:30:00+08:00',
};
const listed = {
  ...item, kind: 'outbound_link', via: 'https://example.org/archive.xml', sitemap,
  url: 'https://example.org/part', source: 'publisher/sitemap', snippet: '', quote: '',
  published: '2025-03-18', date_kind: 'published',
};

test('keep exact sitemap addresses, verification status and separate publisher dates', () => {
  const mixed = collected('R3', 'new_url', {
    ...listed, sitemap: { ...sitemap, ref: 'R3/M1', entry: 1, field: 'slug_code', read_status: 'read' },
  });
  const batch = pack(listed, mixed);
  assert.equal(batch.docs.length, 0);
  assert.equal(batch.review.length, 2);
  const [single, combined] = batch.review.map((r) => r.source);
  assert.deepEqual(core.referenceKeys(single), ['w1111222233334444', 'm1', 'm1#10']);
  assert.equal(core.exactAddress('  Ｍ１  # １０ '), 'm1#10');
  assert.equal(core.exactAddress('R3/M1#1'), 'r3/m1#1');
  assert.ok(!core.referenceKeys(single).includes('m1#1'));
  assert.ok(core.referenceKeys(combined).includes('r3/m1#1'));
  assert.equal(combined.sitemap.field, 'slug_code');
  assert.equal(combined.sitemap.status, 'read');
  assert.equal(single.sitemap.lastmod, sitemap.lastmod);
  assert.equal(single.sitemap.newsPublished, sitemap.news_published);
  assert.equal(single.sitemap.url, listed.via);
  assert.equal(single.sitemap.sha256, collection);
  assert.equal(single.date, '2025-03-18');
  assert.equal(single.dateKind, 'published');
  assert.equal(JSON.stringify(batch).includes('private search'), false);
  const list = core.exportReview(batch.review);
  assert.deepEqual(core.importReview([], JSON.parse(JSON.stringify(list))), list.records);
  assert.throws(() => core.normalizeWeb({ ...single, kind: 'snippet' }));
});

test('a sitemap label never supplies article text or an inferred publication date', () => {
  const row = {
    ...listed, kind: 'search_result', snippet: 'label in wrong field', quote: 'only a link',
    sitemap: { ...sitemap, field: 'slug', news_published: undefined },
    published: '2026-01-21', date_kind: 'updated',
  };
  const batch = pack(row);
  assert.equal(batch.docs.length, 0);
  assert.equal(batch.review[0].reason, 'link');
  assert.equal(batch.review[0].source.date, undefined);
  assert.equal(batch.review[0].source.dateKind, undefined);
  assert.equal(batch.review[0].source.sitemap.lastmod, '2026-01-21 10:04:48');
  const aggregate = { ...row, id: item.result_id, result_id: undefined, sources: ['publisher/sitemap'] };
  assert.equal(pack(aggregate).review[0].source.sitemap.entry, 10);
});

test('reject broken sitemap positions, batches, timestamps and conflicts atomically', () => {
  for (const patch of [
    { id: 'H1', ref: 'H1' }, { ref: 'M2' }, { entry: 0 }, { entry: 1.5 }, { field: 'quote' },
    { read_status: 'verified' }, { sha256: 'unknown' }, { lastmod: '2025-02-29' },
    { lastmod: '2026-03-01 24:19:45' }, { news_published: '2024-02-29T12:00+25:00' },
    { news_published: '2020-01-01T12:12:99Z' }, { news_published: 123 },
  ]) assert.throws(() => pack(item, { ...listed, sitemap: { ...sitemap, ...patch } }), /line 2/);
  assert.throws(() => pack({ ...listed, via: 'file:///test.xml' }), /line 1/);
  assert.throws(() => pack({ ...listed, feed }), /line 1/);
  assert.throws(() => pack({ ...listed, headline }), /line 1/);
  assert.throws(() => pack(collected('R3', 'repeat', {
    ...listed, sitemap: { ...sitemap, ref: 'R2/M1' },
  })), /line 1/);
  for (const lastmod of ['2024-02-29', '2026-03-01 04:33', '2024-12-01T00:30:20.123456789Z']) {
    assert.equal(pack({ ...listed, sitemap: { ...sitemap, lastmod } }).review[0].source.sitemap.lastmod, lastmod);
  }
});

test('all sitemap demo positions survive an offline review round trip', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const file = fs.readFileSync(path.join(__dirname, '../examples/sitemaps.jsonl'), 'utf8');
  const batch = parse(file, core);
  assert.deepEqual([batch.lines, batch.docs.length, batch.review.length], [19, 5, 14]);
  const maps = batch.review.filter((row) => row.source.sitemap);
  const byAddress = (item) => core.referenceKeys(item.source).at(-1);
  const addresses = ['m1#1', 'm1#3', 'm1#4', 'm1#5', 'm1#6', 'm1#10', 'm3#1'];
  assert.deepEqual(maps.map(byAddress), addresses);
  assert.equal(maps[0].source.sitemap.lastmod, '2025-06-20 10:04:48');
  assert.equal(maps[0].source.sitemap.newsPublished, '2025-06-18T14:30:00+08:00');
  assert.ok(maps.every(({ source }) => source.sitemap.status === 'pending'));
  const available = maps.map(({ source }) =>
    batch.docs.filter((doc) => doc.web.resultId === source.resultId).map((doc) => doc.web.kind));
  assert.deepEqual(available, [[], ['snippet', 'snippet', 'snippet'], [], [], [], [], []]);
  maps[1].checked = true;
  const exported = JSON.parse(JSON.stringify(core.exportReview(maps)));
  const loaded = core.importReview([], exported);
  assert.deepEqual(loaded.map(byAddress), addresses);
  assert.deepEqual(loaded.filter((row) => row.checked).map(byAddress), ['m1#3']);
  assert.equal(JSON.stringify(exported).includes('"terms"'), false);
});
