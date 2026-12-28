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

function pdfRecord({ method = 'local_text', page = 3, offset = 21, batch = '', hit = 7,
  ref = 'P1', digest = '5a'.repeat(32), text = '𠮷 HF-27 correction. Wind speed 7.2 m/s.' } = {}) {
  const key = 'a'.repeat(20);
  const prefix = batch ? batch + '/' : '';
  const url = 'https://example.org/july.pdf';
  return {
    ...item, title: url, url, id: hit, category: 'document', source: 'pdf', kind: 'pdf_excerpt',
    task: prefix + 'pdf/' + key, page, quote: text, snippet: text, via: '',
    locator: 'PDF page ' + page + ' · extracted characters ' + (offset + 1) + '–' + (offset + Array.from(text).length),
    pdf: {
      key, ref: prefix + ref, method, offset, sha256: digest, terms: ['HF-27'],
      ordinals: { 'HF-27': [2, 2] }, context_ordinals: { 'HF-27': [2, 2] },
    },
    ...(batch && { batch, original_hit: 2, collection_id: collection, contribution: 'new_evidence' }),
  };
}

test('a PDF citation preserves its input edition, offset in code points and term occurrences', () => {
  for (const method of ['local_text', 'publisher', 'local_pdf']) {
    const raw = pdfRecord({ method });
    const { docs } = pack(raw);
    assert.equal(docs.length, 1);
    const [doc] = docs;
    assert.equal(doc.web.kind, method === 'publisher' ? 'excerpt' : 'supplied');
    assert.equal(doc.text, raw.quote);
    assert.equal(core.sourceChannel(doc.web), 'pdf');
    assert.equal(core.originalLink(doc.web), raw.url + '#page=3');
    assert.equal(doc.web.date, undefined);
    assert.equal(doc.web.dateKind, undefined);
    assert.deepEqual(doc.web.pdf, {
      ref: 'P1', hit: 7, key: raw.pdf.key, page: 3, method, offset: 21,
      length: raw.quote.length - 1, sha256: raw.pdf.sha256,
      terms: [{ name: 'HF-27', ordinals: [2, 2], context: [2, 2] }],
    });
    assert.deepEqual(combine([], { version: 1, docs }), docs);
  }
});

test('the same PDF passage keeps all search origins and one rank per position and edition', () => {
  const first = pdfRecord({ batch: 'R1' });
  const next = pdfRecord({ batch: 'R2', hit: 10 });
  const other = pdfRecord({ batch: 'R2', ref: 'P2', hit: 11, digest: 'b'.repeat(64) });
  const anotherPage = pdfRecord({ batch: 'R2', ref: 'P3', page: 13, hit: 12 });
  const { docs } = pack(first, next, other, anotherPage, item);
  const files = core.pdfCatalog(docs);
  assert.equal(files.length, 2);
  assert.deepEqual(files.map((file) => [file.pages, file.records]), [[[3, 13], 3], [[3], 1]]);
  assert.equal(core.selectEvidence(docs, { channel: 'pdf' }).length, 3);
  const filters = { channel: 'pdf', edition: files[0].id, page: 3 };
  const groups = core.selectEvidence(docs, filters);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].references.length, 2);
  assert.equal(core.selectEvidence(docs, { ...filters, batch: 'R2' })[0].references.length, 1);
  assert.equal(core.selectEvidence(docs, { ...filters, batch: 'R1', page: 13 }).length, 0);
  const results = selectedSearch(docs, 'correction', filters);
  const data = core.exportMatches('correction', results, {}, filters);
  assert.equal(data.total, 1);
  assert.equal(data.matches[0].sourceIds.length, 2);
  assert.deepEqual(data.sources.map((s) => s.web.pdf.ref), ['R1/P1', 'R2/P1']);
  assert.equal(data.filters.edition, files[0].id);
  assert.equal(data.filters.channel, 'pdf');
  assert.equal(data.filters.page, 3);
});

test('PDF exact addresses distinguish report batches, pages and hashes', () => {
  const { docs } = pack(pdfRecord({ batch: 'R12', ref: 'P11', page: 2 }), pdfRecord({ page: 22 }));
  const first = core.referenceKeys(docs[0].web);
  assert.ok(first.includes(core.exactAddress(' R12/P11 # 2 ')));
  assert.ok(!first.includes(core.exactAddress('R12/P11#22')));
  assert.ok(!first.includes(core.exactAddress('P11#2')));
  assert.ok(core.referenceKeys(docs[1].web).includes(core.exactAddress('P1#22')));
  assert.ok(first.includes(core.exactAddress(core.editionId(docs[0].web))));
});

test('aggregate PDF summaries and old transcripts never acquire invented locators', () => {
  const raw = pdfRecord();
  delete raw.pdf.ordinals;
  delete raw.pdf.context_ordinals;
  const summary = { url: raw.url, id: raw.result_id, title: raw.title, kind: raw.kind,
    sources: ['pdf'], snippet: raw.snippet };
  const { docs } = pack(raw, summary);
  assert.deepEqual(docs[0].web.pdf.terms, [{ name: 'HF-27' }]);
  assert.equal(docs[1].web.kind, 'snippet');
  assert.equal(docs[1].web.pdf, undefined);
  assert.equal(core.originalLink(docs[1].web), raw.url);
});

test('invalid page receipts and inconsistent PDF quotes cannot enter a workspace', () => {
  const raw = pdfRecord();
  for (const change of [
    { page: 0 }, { page: 4 }, { page: true }, { source: 'web' }, { url: raw.url + '#page=6' },
    { url: raw.url + '?edition=1' }, { url: 'http://example.org/report.pdf' }, { pdf: null },
    { quote: 'different' }, { quote: '' }, { category: 'web' }, { task: 'unrelated' },
    { pdf: { ...raw.pdf, sha256: 'bad' } }, { pdf: { ...raw.pdf, method: 'inferred' } },
    { pdf: { ...raw.pdf, ref: 'R2/P1' } }, { pdf: { ...raw.pdf, offset: -1 } },
    { pdf: { ...raw.pdf, terms: [] } }, { pdf: { ...raw.pdf, ordinals: {} } },
    { pdf: { ...raw.pdf, context_ordinals: { 'HF-27': [1, 3] } } },
    { pdf: { ...raw.pdf, ordinals: { 'HF-27': [true, 2] } } },
  ]) assert.throws(() => pack(item, { ...raw, ...change }), /line 2/);
  const [doc] = pack(raw).docs;
  assert.throws(() => combine([], { version: 1, docs: [{ ...doc, text: doc.text + 'x' }] }));
  assert.throws(() => core.reviewSource(doc.web));
});

test('PDF term labels, hashes and URLs never become retrieval text', () => {
  const raw = pdfRecord();
  raw.pdf.terms = ['termNotInQuote'];
  raw.pdf.ordinals = { termNotInQuote: [2, 2] };
  raw.pdf.context_ordinals = {};
  const docs = pack(raw).docs;
  for (const term of ['termNotInQuote', raw.pdf.sha256, 'july']) assert.equal(selectedSearch(docs, term).total, 0);
});

function pdfSearch(docs, query, filters) {
  const chunks = core.selectEvidence(docs, filters).flatMap(({ doc, references }) =>
    core.splitPassages(doc.text, 480).map((chunk) => ({
      ...chunk, web: doc.web, references, documentId: doc.id,
    })),
  );
  return core.retrievalIndex(chunks).search(query);
}

test('PDF context can carry the value after a matched sentence without becoming a match', () => {
  const sample = '𠮷 | HF-27. Correction to wind speed. The final reading is 7.2 m/s. Other changes.';
  const { docs } = pack(pdfRecord({ text: sample }));
  for (const q of ['wind speed', '"wind speed"']) {
    const result = pdfSearch(docs, q);
    const { passages, total, matches } = core.exportMatches(q, result, {});
    assert.equal(total, 1);
    assert.equal(passages.length, 1);
    assert.equal(passages[0].text, 'Correction to wind speed.');
    assert.deepEqual(passages[0].context.map((p) => [p.side, p.text]), [
      ['before', '𠮷 | HF-27.'], ['after', 'The final reading is 7.2 m/s. Other changes.'],
    ]);
    for (const row of [passages[0], ...passages[0].context]) {
      const { start, end } = row.sourceRange;
      assert.equal(matches[0].text.slice(start, end), row.text);
      assert.equal(row.pdfRange.page, 3);
      assert.equal(Array.from(sample).slice(row.pdfRange.start - 21, row.pdfRange.end - 21).join(''), row.text);
    }
  }
  const separate = '"wind speed" "7.2 m/s"';
  assert.equal(pdfSearch(docs, separate).total, 1);
  assert.deepEqual(core.excerpts(separate, pdfSearch(docs, separate).page()), []);
});

test('a shared PDF heading can introduce different values in two input editions', () => {
  const sentence = 'HF-27 风速更正。';
  const { docs } = pack(
    pdfRecord({ text: sentence + '读数现为6.5米每秒。' }),
    pdfRecord({ text: sentence + '读数现为7.2米每秒。', ref: 'P2', digest: '6b'.repeat(32) }),
  );
  const q = '风速更正';
  const hits = pdfSearch(docs, q).page();
  const quotations = core.excerpts(q, hits);
  assert.equal(quotations.length, 2);
  for (const row of quotations) {
    assert.equal(row.sentence, sentence);
    assert.equal(row.context.length, 1);
    assert.equal(row.context[0].text, hits[row.rank].text.slice(sentence.length));
  }
});

test('neighbor text never crosses a line or duplicates another selected sentence', () => {
  const text = 'Earlier record.\nHF-27 reading. Check the station. HF-27 update.\nNext record.';
  const { docs } = pack(pdfRecord({ text }));
  const q = '"HF-27"';
  const quotes = core.excerpts(q, pdfSearch(docs, q).page());
  assert.deepEqual(quotes.map((row) => row.sentence), ['HF-27 reading.', 'HF-27 update.']);
  assert.deepEqual(quotes.flatMap((row) => (row.context || []).map((part) => part.text)), ['Check the station.']);
  const both = pack(pdfRecord({ text: 'HF-27 reading. HF-27 update.' })).docs;
  assert.ok(core.excerpts(q, pdfSearch(both, q).page()).every((row) => !row.context));
});

test('physical page coordinates survive cuts after supplementary code points', () => {
  const text = '𠮷'.repeat(90) + ' HF-27\nreading for 𠮷 station. The reading is 7.2 m/s.';
  const [doc] = pack(pdfRecord({ text, page: 32, offset: 149 })).docs;
  const query = '"HF-27 reading"';
  const chunks = core.splitPassages(text, 186, 0)
    .map((chunk) => ({ ...chunk, references: [doc], web: doc.web }));
  const found = core.retrievalIndex(chunks).search(query);
  const data = core.exportMatches(query, found, {});
  assert.equal(data.matches.length, 1);
  assert.equal(data.matches[0].endChunk, 2);
  assert.equal(data.passages.length, 1);
  for (const row of [...data.matches, ...data.passages, ...data.passages[0].context]) {
    assert.equal(row.pdfRange.page, 32);
    assert.equal(text.slice(row.sourceRange.start, row.sourceRange.end), row.text);
    assert.equal(Array.from(text).slice(row.pdfRange.start - 149, row.pdfRange.end - 149).join(''), row.text);
  }
  const fake = { text, position: 0, references: [doc], web: doc.web, pdfRange: { page: 10, start: 3, end: 6 } };
  assert.equal(core.retrievalIndex([fake]).retrieve(query)[0].pdfRange, undefined);
});

test('the distributed PDF walkthrough imports two versions and exposes both checks on page 3', () => {
  const input = require('node:fs').readFileSync(require('node:path').join(__dirname, '../examples/pdf-passages.jsonl'), 'utf8');
  const { docs, review } = parse(input, core);
  assert.deepEqual([docs.length, core.selectEvidence(docs).length, review.length], [5, 4, 0]);
  const files = core.pdfCatalog(docs);
  assert.equal(files.length, 2);
  assert.deepEqual(files.map((f) => f.pages), [[1, 3], [1, 3]]);
  const result = pdfSearch(docs, 'wind speed');
  const data = core.exportMatches('wind speed', result, {});
  assert.equal(data.total, 2);
  assert.equal(data.sources.length, 3);
  const revised = data.passages.find((row) => row.text.startsWith('Correction'));
  assert.equal(revised.context[0].text, 'The final reading is 7.2 m/s. 更正后的风速为 7.2 m/s。');
  assert.equal(revised.pdfRange.page, 3);
  assert.equal(data.matches[revised.rank - 1].sourceIds.length, 2);
});

test('PDF abbreviations cannot truncate a nearby reading and table columns stay separate', () => {
  const text = 'Elsewhere 9.8 m/s\tHF-27 wind speed. Revised data. Approx. 7.2 m/s.\tOther station 5.1 m/s.';
  const docs = pack(pdfRecord({ text })).docs;
  const q = '"wind speed"';
  const [quote] = core.excerpts(q, pdfSearch(docs, q).page());
  assert.equal(quote.sentence, 'HF-27 wind speed.');
  assert.deepEqual(quote.context.map((p) => p.text), ['Revised data. Approx. 7.2 m/s.']);
  const cross = '"m/s HF-27"';
  const candidates = pdfSearch(docs, cross).page();
  assert.equal(candidates.length, 1);
  assert.deepEqual(core.excerpts(cross, candidates), []);
  const other = '"station"';
  const [station] = core.excerpts(other, pdfSearch(docs, other).page());
  assert.equal(station.sentence, 'Other station 5.1 m/s.');
  assert.equal(station.context, undefined);
});

test('never present a cut PDF measurement as a shorter number in a citation', () => {
  for (const value of ['173.25', '－１２．５', '−3.7e-18', '2025-07-03', '31.05%', '1,205.06', '٧٫٢']) {
    for (const first of [true, false]) {
      const lead = first ? 'HF-27 wind speed reached ' : 'HF-27 recorded ';
      const tail = first ? ' in the forecast.' : ' for wind speed.';
      for (let cut = 1; cut < value.length; cut++) {
        const text = 'x'.repeat(179 - lead.length - cut) + ' ' + lead + value + tail;
        const [doc] = pack(pdfRecord({ text })).docs;
        const chunks = core.splitPassages(doc.text, 180, 0)
          .map((chunk) => ({ ...chunk, web: doc.web, references: [doc] }));
        const data = core.retrievalIndex(chunks);
        for (const q of ['"wind speed"', 'wind speed']) {
          const [row] = core.excerpts(q, data.retrieve(q));
          assert.ok(row.sentence.includes('wind speed'));
          const index = text.indexOf(value);
          assert.ok(row.sourceRange.end <= index || row.sourceRange.start >= index + value.length);
          const part = row.context.find((r) => r.text.includes(value));
          assert.equal(part.extendsChunk, true);
          assert.equal(text.slice(part.sourceRange.start, part.sourceRange.end), part.text);
          assert.equal(text.slice(part.pdfRange.start - 21, part.pdfRange.end - 21), part.text);
        }
      }
    }
  }
});

function scanned(overrides = {}, fields = {}) {
  const raw = pdfRecord({ method: 'local_pdf', ...overrides });
  raw.pdf.ocr = {
    engine: 'tesseract', languages: 'chi_sim+eng', full_page: true, edge: 1600,
    text_sha256: 'e'.repeat(64), words: 18, low_confidence: 2, ...fields,
  };
  return raw;
}

test('OCR markers survive import, normalization, workspace and all ranked exports', () => {
  const first = scanned({ batch: 'R1', hit: 2 }, { disagreement: 'numbers' });
  const second = scanned({ batch: 'R2', hit: 7 }, { disagreement: 'numbers', edge: 2200 });
  const docs = combine([], pack(first, second));
  assert.deepEqual(docs.map((d) => d.web.pdf.ocr), [first.pdf.ocr, second.pdf.ocr]);
  first.pdf.ocr.words = 500;
  assert.equal(docs[0].web.pdf.ocr.words, 18);
  const results = pdfSearch(docs, '"HF-27"', { ocr: 'numbers' });
  const report = core.exportMatches('"HF-27"', results, {}, { ocr: 'numbers' });
  assert.equal(report.total, 1);
  assert.equal(report.filters.ocr, 'numbers');
  const status = { records: 2, total: 2, lowConfidence: true, different: true, numbersDiffer: true };
  assert.deepEqual(report.matches[0].recognition, status);
  assert.deepEqual(report.passages[0].recognition, status);
  assert.equal(report.passages[0].pdfRange.page, 3);
  assert.deepEqual(report.sources.map((s) => s.web.pdf.ocr.edge), [1600, 2200]);
  assert.match(report.note, /OCR/);
  assert.deepEqual(core.pdfCatalog(docs)[0].recognition, { records: 2, pages: [3], different: [3], numbers: [3] });
  for (const key of ['tesseract', 'chi_sim', 'e'.repeat(64), 'numbers'])
    assert.equal(pdfSearch(docs, key).total, 0);
});

test('one rank for equal text on the same input and page, with the text layer first in any import order', () => {
  const original = pdfRecord({ hit: 1, method: 'local_pdf', batch: 'R1' });
  const reading = scanned({ hit: 2, ref: 'P2', batch: 'R2' }, { disagreement: 'numbers' });
  for (const pair of [[original, reading], [reading, original]]) {
    const docs = pack(...pair).docs;
    const groups = core.selectEvidence(docs);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].references.length, 2);
    assert.equal(groups[0].doc.web.pdf.hit, 1);
    assert.equal(groups[0].references[0].web.pdf.hit, 1);
    const result = pdfSearch(docs, 'HF-27');
    assert.equal(result.total, 1);
    const first = result.page(0)[0];
    assert.equal(first.web.pdf.ocr, undefined);
    assert.equal(first.recognition.total, 2);
    assert.equal(first.recognition.records, 1);
    assert.equal(first.recognition.numbersDiffer, true);
    const file = core.pdfCatalog(docs)[0];
    for (const [ocr, hit] of [['only', 2], ['exclude', 1], ['numbers', 2], ['different', 2], ['weak', 2]]) {
      const filters = { edition: file.id, page: 3, ocr };
      const report = core.exportMatches('HF-27', pdfSearch(docs, 'HF-27', filters), {}, filters);
      assert.equal(report.sources.length, 1);
      assert.equal(report.sources[0].web.pdf.hit, hit);
      assert.equal(!!report.matches[0].recognition, hit === 2);
      assert.equal(!!report.passages[0].recognition, hit === 2);
    }
    assert.equal(core.selectEvidence(docs, { batch: 'R1', ocr: 'numbers' }).length, 0);
    assert.equal(core.selectEvidence(docs, { batch: 'R2', ocr: 'exclude' }).length, 0);
    assert.equal(core.selectEvidence(docs, { page: 2, ocr: 'only' }).length, 0);
  }
});

test('distinct OCR readings keep separate values and original page ranges', () => {
  const first = scanned({ hit: 1, text: 'HF-27 12.70 mm' }, { disagreement: 'numbers' });
  const other = scanned({ hit: 2, text: 'HF-27 1270 mm', ref: 'P2' },
    { edge: 2200, text_sha256: '4'.repeat(64), disagreement: 'numbers', low_confidence: 0 });
  const same = scanned({ page: 4, hit: 3, text: 'HF-27 12.70 mm', ref: 'P3' }, { low_confidence: 0, disagreement: 'text' });
  const empty = scanned({ page: 5, hit: 4, text: 'HF-27 12.70 mm', ref: 'P4' }, { low_confidence: 0, disagreement: 'empty' });
  const docs = pack(first, other, same, empty, item).docs;
  assert.equal(core.selectEvidence(docs, { ocr: 'only' }).length, 4);
  assert.equal(core.selectEvidence(docs, { ocr: 'exclude' }).length, 1);
  assert.equal(core.selectEvidence(docs, { ocr: 'numbers' }).length, 2);
  assert.equal(core.selectEvidence(docs, { ocr: 'different' }).length, 4);
  assert.equal(core.selectEvidence(docs, { ocr: 'weak' }).length, 1);
  assert.equal(core.selectEvidence(docs, { ocr: 'only', kind: 'snippet' }).length, 0);
  assert.throws(() => core.selectEvidence(docs, { ocr: 'any-text' }), /OCR/);
  for (const [query, hit] of [['"12.70 mm"', 1], ['"1270 mm"', 2]]) {
    const result = pdfSearch(docs, query, { ocr: 'numbers' });
    assert.equal(result.total, 1);
    const reading = result.page(0)[0];
    assert.equal(reading.web.pdf.hit, hit);
    assert.equal(reading.pdfRange.page, 3);
    assert.equal(reading.recognition.numbersDiffer, true);
  }
  assert.deepEqual(core.pdfCatalog(docs)[0].recognition, { records: 4, pages: [3, 4, 5], different: [3, 4, 5], numbers: [3] });
});

test('reject inconsistent OCR records in the import and saved workspace', () => {
  const first = scanned();
  const { docs } = pack(first);
  for (const edit of [
    { engine: 'local' }, { full_page: 1 }, { languages: 'eng+eng' }, { languages: 'chi_sim+osd' },
    { languages: 'eng+fra+deu+chi_sim' }, { languages: null }, { languages: '' }, { text_sha256: 'BAD' },
    { edge: 0 }, { edge: '2200' }, { edge: null }, { words: NaN }, { words: 100001 },
    { words: 0 }, { words: 1.5 }, { low_confidence: -1 }, { low_confidence: 19 },
    { low_confidence: false }, { disagreement: 'digits' }, { disagreement: null },
  ]) {
    const row = scanned({}, edit);
    assert.throws(() => pack(item, row), /line 2/);
    const clone = structuredClone(docs);
    clone[0].web.pdf.ocr = row.pdf.ocr;
    assert.throws(() => combine([], { version: 1, docs: clone }));
  }
  for (const value of [null, false, [], {}, 'tesseract']) {
    const row = scanned();
    row.pdf.ocr = value;
    assert.throws(() => pack(row), /line 1/);
  }
  assert.throws(() => pack(scanned({ method: 'local_text' })), /line 1/);
});

test('an aggregate PDF with an article summary goes to review without silently dropping the other rows', () => {
  const raw = scanned();
  const summary = { url: raw.url, id: raw.result_id, title: raw.title, kind: raw.kind, pdf: raw.pdf,
    page: raw.page, sources: ['pdf'], snippet: raw.snippet, published: '2025-07-03', date_kind: 'updated' };
  const batch = pack(item, summary);
  assert.equal(batch.docs.length, 1);
  assert.equal(batch.review.length, 1);
  assert.equal(batch.skipped, 1);
  const [record] = core.importReview([], core.exportReview(batch.review));
  assert.equal(record.source.pdfSummary, true);
  assert.equal(record.source.pdf, undefined);
  assert.equal(record.source.date, undefined);
  assert.equal(record.source.url, raw.url);
  assert.equal(record.line, 2);
  assert.throws(() => core.normalizeWeb({ ...record.source, kind: 'snippet' }));
  assert.equal(selectedSearch(batch.docs, 'HF-27').total, 0);
  for (const patch of [{ sources: ['pdf2'] }, { pdf: null }, { url: 'https://example.org/news' }])
    assert.throws(() => pack(item, { ...summary, ...patch }), /line 2/);
});

test('the offline correction example has three OCR records, one duplicate and two distinct readings', async () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const path = (name) => join(__dirname, '..', 'examples', name);
  const { docs } = parse(readFileSync(path('ocr-passages.jsonl'), 'utf8'), core);
  const [file] = core.pdfCatalog(docs);
  assert.equal(docs.length, 5);
  assert.equal(core.selectEvidence(docs).length, 4);
  assert.equal(core.selectEvidence(docs, { ocr: 'only' }).length, 3);
  assert.deepEqual(file.pages, [1, 2, 3]);
  assert.equal(file.recognition.records, 3);
  for (const [query, page] of [['"21.75 mm"', 2], ['"19.50 mm"', 3]]) {
    assert.equal(pdfSearch(docs, query, { ocr: 'exclude' }).total, 0);
    const result = pdfSearch(docs, query);
    const report = core.exportMatches(query, result, {});
    assert.equal(report.total, 1);
    assert.equal(report.passages[0].pdfRange.page, page);
    assert.equal(report.passages[0].recognition.records, 1);
    assert.equal(report.sources[0].web.pdf.ocr.languages, 'eng');
  }
  const bytes = readFileSync(path('OCR-Observations.pdf'));
  const { subtle } = require('node:crypto').webcrypto;
  const verified = await core.checkPdfCopy(new Blob([bytes], { type: 'text/plain' }), file.sha256, subtle);
  assert.equal(verified.status, 'match');
  assert.equal(verified.actual, file.sha256);
  assert.equal(verified.copy.type, 'application/pdf');
  assert.deepEqual(Buffer.from(await verified.copy.arrayBuffer()), bytes);
  bytes[11] ^= 1;
  const changed = await core.checkPdfCopy(new Blob([bytes]), file.sha256, subtle);
  assert.equal(changed.status, 'different');
  assert.notEqual(changed.actual, file.sha256);
  assert.equal(changed.copy, undefined);
});

test('copy comparison handles missing features and unreadable inputs without retaining a file', async () => {
  const { subtle } = require('node:crypto').webcrypto;
  const digest = 'd'.repeat(64);
  const sample = new Blob(['%PDF-1.7']);
  const broken = { size: 20, arrayBuffer() { throw new Error('cannot read'); } };
  for (const [file, status, api] of [
    [sample, 'unavailable', null],
    [sample, 'unavailable', { digest() { throw new Error('not available'); } }],
    [new Blob(['%DOC-1.7']), 'format', subtle],
    [new Blob(['%PD']), 'format', subtle],
    [broken, 'read', subtle],
    [{ ...broken, size: 12 * 1024 * 1024 + 1 }, 'size', subtle],
    [{ size: 8, arrayBuffer: async () => new ArrayBuffer(0) }, 'read', subtle],
  ]) assert.deepEqual(await core.checkPdfCopy(file, digest, api), { status });
  await assert.rejects(() => core.checkPdfCopy(sample, 'bad', subtle));
});

test('same-page comparison keeps the observed decimal readings separate, including all positions', () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const lines = readFileSync(join(__dirname, '..', 'examples', 'decimal-passages.jsonl'), 'utf8');
  const { docs } = parse(lines, core);
  const [edition] = core.pdfCatalog(docs);
  const groups = core.comparePdfPage([docs[1], ...docs], edition.id, 1);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.references.length), [1, 2]);
  assert.deepEqual(groups.map((g) => g.web.pdf.ocr.edge), [1600, 2200]);
  assert.deepEqual(groups.map((g) => g.spans.map((span) => span.value)), [['1270'], ['12.70']]);
  for (const g of groups) {
    assert.equal(g.recognition.numbersDiffer, true);
    assert.equal(g.text.slice(g.spans[0].start, g.spans[0].end), g.spans[0].value);
    assert.ok(g.text.includes('2026-10-01'));
  }
  assert.deepEqual(core.comparePdfPage(docs, edition.id, 2), []);
  assert.deepEqual(core.comparePdfPage(docs, edition.id + 'x', 1), []);
  assert.deepEqual(core.comparePdfPage([docs[0]], edition.id, 1)[0].spans, []);
  assert.equal(pdfSearch(docs, '"1270"').total, 1);
  assert.equal(pdfSearch(docs, '"12.70"').total, 1);
  assert.equal(pdfSearch(docs, '"CN-8926"').total, 2);
});

test('comparison spans keep signs, multilingual numbers and UTF-16 positions from the actual excerpt', () => {
  const prefix = '𠮷 HF-27 2025-02-01 ۱۲٬۳۴۵ ';
  const a = scanned({ page: 3, text: prefix + '−10.52% and ١٢٫٥', hit: 1 });
  const b = scanned({ page: 3, text: prefix + '+10.52% and ١٢٫٤', hit: 2 }, { edge: 2200 });
  const unrelated = scanned({ page: 3, text: prefix + '+10.52%', digest: '4'.repeat(64) });
  const { docs } = pack(a, b, unrelated);
  const groups = core.comparePdfPage(docs, core.editionId(docs[0].web), 3);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.spans.map((s) => s.value)), [['−10.52%', '١٢٫٥'], ['+10.52%', '١٢٫٤']]);
  for (const g of groups) {
    for (const span of g.spans) assert.equal(g.text.slice(span.start, span.end), span.value);
    assert.equal(g.spans[0].start, prefix.length);
  }
});
