'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../rag-core.js');
const index = (...texts) => core.retrievalIndex(texts.map((text, id) => ({ id, text })));

test('unrelated Chinese function words and random vector collisions never supply an answer', () => {
  const library = index(
    '那个下午天空多云。电车的速度很快。',
    '其他资料。',
    'A capital with rapid progress.',
  );
  const question = '月球背面的样品是什么颜色？';
  assert.deepEqual(core.excerpts(question, library.retrieve(question)), []);
  assert.deepEqual(library.retrieve('API'), []);
  assert.deepEqual(library.retrieve('API', 0), []);
  assert.deepEqual(library.retrieve('and the'), []);
});

test('the evidence list keeps fragments with too little support to quote', () => {
  const library = index('五角星的月球。');
  const hits = library.retrieve('月球背面');
  assert.equal(hits.length, 1);
  assert.deepEqual(core.excerpts('月球背面', hits), []);
});

test('single characters, punctuation and whole numbers retain their identity', () => {
  const library = index(
    '猫喜欢阳光。',
    '５次记录',
    '编号是1935.32。',
    '样品1935.3克。',
    'foo x bar',
  );
  for (const [query, id] of [
    ['猫', 0],
    ['5', 1],
    ['1935.3', 3],
    ['１９３５．３', 3],
    ['x', 4],
  ]) {
    const hits = library.retrieve(query);
    assert.deepEqual(
      hits.map((h) => h.id),
      [id],
    );
    assert.equal(core.excerpts(query, hits)[0].rank, 0);
  }
  assert.equal(library.retrieve('1935.4').length, 0);
});

test('single ISO dates are exact, including when written inside Chinese text', () => {
  const data = ['时间是2024-06-26。', '时间是2024-06-25。', '日期2024-06-251。', '2023-06-25。'];
  assert.deepEqual(
    index(...data)
      .retrieve('2024-06-25')
      .map((h) => h.id),
    [1],
  );
});

test('quoted phrases enforce word boundaries and order without evaluating patterns', () => {
  const data = index(
    'Café  API status.',
    'capital rapid movement',
    '中文API服务。',
    'This is the tool.',
    'API, then Café.',
    'Literal [abc] (x+y).',
  );
  assert.deepEqual(
    data
      .retrieve('"API"')
      .map((h) => h.id)
      .sort(),
    [0, 2, 4],
  );
  assert.deepEqual(
    data.retrieve('“CAFE\u0301 API”').map((h) => h.id),
    [0],
  );
  assert.deepEqual(
    data.retrieve('"the"').map((h) => h.id),
    [3],
  );
  assert.deepEqual(
    data.retrieve('"[abc] (x+y)"').map((h) => h.id),
    [5],
  );
  assert.deepEqual(data.retrieve('"cat" "status"'), []);
  assert.deepEqual(
    data.retrieve('"api" "then"').map((h) => h.id),
    [4],
  );
  assert.equal(core.excerpts('"the"', data.retrieve('"the"'))[0].sentence, 'This is the tool.');
});

test('a result may mention two quoted phrases in separate sentences without supporting one excerpt', () => {
  const data = index('Visit the museum. Tickets cost five.');
  const query = '"museum" "tickets"';
  assert.equal(data.search(query).total, 1);
  assert.deepEqual(core.excerpts(query, data.retrieve(query)), []);
});

test('partial chunks can support the same question without duplicating a sentence', () => {
  const library = index(
    '月球背面带回的样品为深灰色。其他资料。',
    '月球背面带回的样品为深灰色。',
    '电车的速度很快。',
  );
  const query = '月球背面的样品是什么颜色？';
  const hits = library.retrieve(query);
  const lines = core.excerpts(query, hits);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].sentence, '月球背面带回的样品为深灰色。');
  assert.ok(hits[lines[0].rank].text.includes(lines[0].sentence));
});

test('sparse cosine and IDF coverage are independently normalized and blend predictably', () => {
  const library = index('green gold', 'green green field green', 'green field', 'blue');
  const all = library.retrieve('green gold');
  assert.equal(all.length, 3);
  assert.equal(all[0].id, 0);
  assert.equal(all[0].lexical, 1);
  assert.ok(Math.abs(all[0].similarity - 1) < 1e-12);
  assert.ok(all[1].lexical < 0.5);
  for (const h of all) {
    assert.ok(h.similarity >= 0 && h.similarity <= 1 + 1e-12);
    assert.ok(Math.abs(h.score - (0.62 * h.lexical + 0.38 * h.similarity)) < 1e-12);
  }
  for (const h of library.retrieve('gold green', 1)) assert.equal(h.score, h.lexical);
  for (const h of library.retrieve('gold green', 0))
    assert.ok(Math.abs(h.score - h.similarity) < 1e-12);
});

test('every matching chunk can be paged without gaps or repeats, including ties', () => {
  const library = index(...Array(37).fill('a warm afternoon'), 'different');
  const result = library.search('warm');
  assert.equal(result.total, 37);
  const collected = [];
  for (let offset = 0; offset < result.total; offset += 6)
    collected.push(...result.page(offset, 6).map((h) => h.id));
  assert.deepEqual(
    collected,
    Array.from({ length: 37 }, (_, i) => i),
  );
  assert.equal(library.retrieve('warm').length, 6);
  assert.deepEqual(result.page(37), []);
  assert.deepEqual(result.page(0, 0), []);
  assert.throws(() => result.page(-1), RangeError);
  assert.throws(() => result.page(0, 1.2), RangeError);
  assert.deepEqual(library.search('unrelated').page(), []);
});

test('the ranking uses only text and exposes no input metadata as a match', () => {
  const library = core.retrievalIndex([
    { name: 'wizard.txt', url: 'https://example.org/wizard', text: 'blue train' },
  ]);
  assert.equal(library.search('wizard').total, 0);
  const result = library.retrieve('train');
  assert.equal(result[0].name, 'wizard.txt');
  assert.equal(result[0].url, 'https://example.org/wizard');
});

function book(text, size, overlap = 0) {
  const pieces = core.splitPassages(text, size, overlap);
  assert.deepEqual(pieces.map((p) => p.text), core.splitText(text, size, overlap));
  return core.retrievalIndex(pieces.map((p) => ({ ...p, documentId: 'doc' })));
}

test('literal phrases cross a cut, keeping the original whitespace and offsets', () => {
  const query = '"7.2 m/s"';
  for (const gap of [' ', '   ', '\t', '\n   ']) {
    const source = 'wind reads 7.2' + gap + 'm/s today';
    const hits = book(source, 14).retrieve(query);
    assert.equal(hits.length, 1);
    const [hit] = hits;
    assert.deepEqual([hit.position, hit.endPosition, hit.documentId], [0, 1, 'doc']);
    assert.equal(hit.text, source);
    assert.equal(hit.lexical, 1);
    assert.ok(hit.similarity > 0 && hit.similarity <= 1);
    assert.equal(core.excerpts(query, hits)[0].sentence, source);
  }
});

test('never join unrelated records or a filtered, reordered or edited run', () => {
  const query = '"lunar station"';
  const a = core.splitPassages('lunar station', 5);
  const b = core.splitPassages('lunar station', 5);
  const search = (chunks) => core.retrievalIndex(chunks).search(query).total;
  assert.equal(search(a), 1);
  assert.equal(search([a[0], b[1], b[2]]), 0);
  assert.equal(search(a.map(({ text, position }) => ({ text, position }))), 0);
  assert.equal(search([a[0], a[2]]), 0);
  assert.equal(search([a[0], a[2], a[1]]), 0);
  assert.equal(search([{ ...a[0], documentId: 'a' }, a[1], a[2]]), 0);
  assert.equal(search([a[0], { ...a[1], text: 'changed' }, a[2]]), 0);
  assert.equal(search([a[0], { ...a[1], position: 12 }, a[2]]), 0);
  assert.equal(search(a.slice(1)), 0);
  assert.throws(() => core.passageText(a[0], 42), RangeError);
});

test('overlapping chunks do not duplicate text and long phrases can span many chunks', () => {
  const hits = book('xyz lunar station next', 10, 3).retrieve('"lunar station"');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, 'xyz lunar station');
  const [long] = book('aaa bbb ccc ddd eee fff', 5, 1).retrieve('"aaa bbb ccc ddd eee"');
  assert.deepEqual([long.position, long.endPosition], [0, 4]);
  assert.equal(long.text, 'aaa bbb ccc ddd eee f');
  const covered = book('abc monsoon abc', 12, 9).retrieve('"monsoon"');
  assert.equal(covered.length, 2);
  assert.ok(covered.every((h) => h.endPosition == null));
});

test('cuts inside words, decimals and dates cannot manufacture matches', () => {
  for (const [sample, query] of [
    ['APIary', '"api"'],
    ['_API', '"api"'],
    ['𐐀API', '"api"'],
    ['API𐐀', '"api"'],
    ['3.42', '42'],
    ['42.0', '42'],
    ['1935.32', '1935.3'],
    ['11935.3', '1935.3'],
    ['2024-06-251', '2024-06-25'],
  ]) {
    for (let size = 1; size <= sample.length; size++) {
      assert.equal(book(sample, size).search(query).total, 0, sample + ' at ' + size);
    }
    assert.equal(index(sample).search(query).total, 0, sample);
  }
  const hits = book('API. APIary', 8).retrieve('"API"');
  assert.deepEqual(core.excerpts('"API"', hits).map((e) => e.sentence), ['API.']);
});

test('canonical forms, compatibility expansions and Unicode edges preserve the original source', () => {
  for (const [sample, query] of [
    ['🌝  ﬀ  女 😎 city', '"ff 女 😎 city"'],
    ['中文ＡＰＩ接口', '"api"'],
    ['ΟΔΟΣ', '"οδος"'],
    ['Cafe\u0301 de lune', '“CAFÉ de LUNE”'],
    ['检验日期２０２４－０６－２５。', '2024-06-25'],
    ['样品１９３５．３克。', '1935.3'],
    ['上次检验１２３４号', '１２３４'],
  ]) {
    for (let size = 1; size <= sample.length; size++) {
      const hits = book(sample, size, Math.floor(size / 2)).retrieve(query);
      assert.ok(hits.length > 0, sample + ' at ' + size);
      assert.ok(hits.every((h) => sample.includes(h.text)));
      assert.ok(core.excerpts(query, hits).length > 0);
    }
  }
});

test('a single quote can contain an initial or a line break without adjoining other sentences', () => {
  const text = 'Earlier. A. Smith\nspoke here. Later.';
  const query = '"A. Smith spoke"';
  const hits = book(text, 80).retrieve(query);
  assert.equal(core.excerpts(query, hits)[0].sentence, 'A. Smith\nspoke here.');
  assert.deepEqual(core.excerpts('"A." "here"', hits), []);
});

test('multiple quoted terms crossing a cut must remain local and order independent', () => {
  const search = book('xyz lunar station ok', 14);
  for (const query of ['"lunar" "station"', '"station" "lunar"', '"station" "lunar" "lunar"']) {
    const hits = search.retrieve(query);
    assert.equal(hits.length, 1);
    assert.deepEqual([hits[0].position, hits[0].endPosition], [0, 1]);
    assert.equal(core.excerpts(query, hits).length, 1);
  }
  assert.equal(book('lunar ' + 'x'.repeat(16) + ' station', 14).search('"lunar" "station"').total, 0);
});

test('a range is pageable and exported with all origins but no surrounding source', () => {
  const source = 'a'.repeat(172) + ' lunar station. ' + 'b'.repeat(180) + 'private tail';
  const references = [{ id: 'a', name: 'reading' }, { id: 'b', name: 'reading' }];
  const pieces = core.splitPassages(source, 180).map((piece) => ({ ...piece, references }));
  const query = '"lunar station"';
  const results = core.retrievalIndex(pieces).search(query);
  assert.equal(results.total, 1);
  assert.deepEqual(results.page(1), []);
  const [hit] = results.page();
  assert.deepEqual(Object.getOwnPropertySymbols(hit), []);
  assert.ok(!JSON.stringify(hit).includes('private tail'));
  const out = core.exportMatches(query, results, { chunkSize: 180, overlap: 0 });
  assert.equal(out.matches[0].chunk, 1);
  assert.equal(out.matches[0].endChunk, 2);
  assert.deepEqual(out.matches[0].sourceIds, ['a', 'b']);
  assert.equal(out.matches[0].text, source.slice(0, 360));
  assert.equal(out.passages[0].rank, 1);
  assert.ok(!JSON.stringify(out).includes('private tail'));
});

test('ordinary words survive cuts while partial words never become searchable', () => {
  for (const [sample, query, wrong] of [
    ['APIary', 'apiary', 'API'],
    ['astronomy', 'astronomy', 'ronomy'],
    ['ΟΔΟΣ', 'οδος', 'ΟΔΟ'],
    ['试验ＡＰＩary观测', 'apiary', 'API'],
    ['ﬀlight', 'fflight', 'light'],
    ['衛星42.5千克', '42.5', '42 station'],
  ]) {
    for (let size = 1; size <= sample.length; size++) {
      for (const overlap of [0, Math.floor(size / 2)]) {
        const library = book(sample, size, overlap);
        const hits = library.retrieve(query);
        assert.ok(hits.length, sample + ' at ' + size);
        assert.ok(hits.every((hit) => hit.lexical === 1 && sample.includes(hit.text)));
        assert.ok(core.excerpts(query, hits).length);
        assert.equal(library.search(wrong).total, 0, wrong + ' at ' + size);
      }
    }
  }
});

test('unquoted ranges keep original source text and respect available neighbors', () => {
  const source = 'Sky astronomy is visible.';
  const chunks = core.splitPassages(source, 6);
  const first = core.retrievalIndex(chunks).retrieve('astronomy')[0];
  assert.deepEqual([first.position, first.endPosition], [0, 2]);
  assert.equal(first.text, source.slice(0, 18).trim());
  for (const pieces of [
    chunks.slice(0, 2), chunks.slice(1), [chunks[0], chunks[2]],
    chunks.map((piece, i) => ({ ...piece, documentId: i === 1 ? 'b' : 'a' })),
    chunks.map((piece, i) => i === 1 ? { ...piece, text: 'edited' } : piece),
  ]) {
    assert.equal(core.retrievalIndex(pieces).search('astronomy').total, 0);
  }
  assert.equal(core.retrievalIndex(chunks).search('onomy').total, 0);
});

test('ranked matches and citations retain original newlines and UTF-16 ranges', () => {
  const reference = ' \t🚀 Intro.\r\nWind speed 7.2 \t\r\nm/s today.\rA second line.\r\n ';
  for (const size of [6, 9, 16, 80]) {
    const parts = core.splitPassages(reference, size).map((p) => ({
      ...p, references: [{ id: 'sample', name: 'Sample' }],
    }));
    const book = core.retrievalIndex(parts);
    for (const query of ['"7.2 m/s"', 'second', 'speed']) {
      const results = book.search(query);
      const exported = core.exportMatches(query, results);
      assert.ok(exported.matches.length && exported.passages.length);
      for (const row of [...exported.matches, ...exported.passages]) {
        const { start, end } = row.sourceRange;
        assert.equal(reference.slice(start, end), row.text, query + ' at ' + size);
      }
      if (query.startsWith('"')) assert.ok(exported.passages[0].text.includes('7.2 \t\r\nm/s'));
    }
  }
});

test('source ranges identify the selected sentence even if its text occurs earlier inside a word', () => {
  const source = '   xtelescope. telescope.';
  const hits = book(source, 50).retrieve('telescope');
  const [excerpt] = core.excerpts('telescope', hits);
  assert.equal(excerpt.sentence, 'telescope.');
  assert.equal(excerpt.sourceRange.start, source.lastIndexOf('telescope.'));
  const custom = { text: 'telescope.', sourceRange: { start: 3, end: 13 } };
  const [single] = core.retrievalIndex([custom]).retrieve('telescope');
  assert.equal(single.sourceRange, undefined);
  assert.equal(core.excerpts('telescope', [single])[0].sourceRange, undefined);
});

test('zero offsets and first-chunk singletons are real postings', () => {
  const library = index('horizon beacon', 'beacon today', 'other passage');
  for (const word of ['horizon', 'today', 'beacon']) {
    const hits = library.retrieve(word);
    assert.equal(hits.length, word === 'beacon' ? 2 : 1);
    assert.equal(hits[0].lexical, 1);
    assert.ok(hits[0].similarity > 0);
  }
  assert.equal(library.retrieve('horizon')[0].id, 0);
});

test('word pairs influence cosine but cannot replace terms or literal phrases', () => {
  const library = index('station rover', 'rover station', 'other');
  const hits = library.retrieve('rover station');
  assert.deepEqual(hits.map((hit) => hit.id), [1, 0]);
  assert.deepEqual(hits.map((hit) => hit.lexical), [1, 1]);
  assert.ok(hits[0].similarity > hits[1].similarity);
  assert.deepEqual(library.retrieve('rover station', 1).map((hit) => hit.id), [0, 1]);
  assert.deepEqual(library.retrieve('"rover station"').map((hit) => hit.id), [1]);
  assert.equal(index('rover in the station').search('"rover station"').total, 0);
  assert.equal(index('S').search("what's").total, 0);
  assert.equal(index('S', 'station').search('station’s').total, 1);
  assert.equal(index('S').search('S').total, 1);
});

test('repeat frequencies are symmetric and pairs follow the original question', () => {
  const library = index('green', 'green green', 'green green green');
  const hits = library.retrieve('green green');
  assert.equal(hits[0].id, 1);
  assert.ok(Math.abs(hits[0].similarity - 1) < 1e-12);
  assert.ok(hits.every((h) => h.lexical === 1 && h.similarity <= 1 + 1e-12));
  const loop = index('north east road', 'east north road');
  assert.equal(loop.retrieve('north east north road')[0].id, 1);
});

test('large vocabularies preserve order without collisions or query-dependent keys', () => {
  const words = Array.from({ length: 65536 }, (_, i) => 'x' + i);
  const docs = [];
  for (let i = 0; i < words.length; i += 256) docs.push(words.slice(i, i + 256).join(' '));
  const library = index(...docs, 'zebra zinnia', 'zinnia zebra');
  const first = library.retrieve('zinnia zebra');
  assert.equal(first.length, 2);
  assert.equal(first[0].text, 'zinnia zebra');
  assert.ok(Math.abs(first[0].similarity - 1) < 1e-12);
  assert.equal(library.search('unknown terms').total, 0);
  assert.deepEqual(library.retrieve('zinnia zebra'), first);
  assert.equal(library.retrieve('x0 x1')[0].id, 0);
});

test('generated multilingual cuts agree with whole-document lookup and preserve ranges', () => {
  let seed = 0x1e40000;
  const sample = (items) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return items[Math.floor((seed / 4294967296) * items.length)];
  };
  const words = [
    'API', 'APIary', '42.9', 'ＡＰＩ', '1234', 'ΓΣ', '𠮷野', '𝖠𝖡', 'ﬀ', '㎏', '月球',
    '駅', 'cafe\u0301', 'Яблоко', '衛星', 'launch', 'ไทย', '42', '🚀', '1234.5',
  ];
  const joins = ['', ' ', '\n', '\t ', '\r\n', '-', '’', '。', '. ', '.', '_'];
  for (let i = 0; i < 40; i++) {
    const pieces = Array.from({ length: 10 }, () => sample(words) + sample(joins));
    const text = ' \t' + pieces.join('') + '\r\n';
    const queries = new Set([...core.terms(text), 'API', 'ary', '42 kg', '月', '野', '４２.９']);
    const full = index(text);
    for (const size of [1, 5, 9, 17]) {
      const overlap = sample([0, 1, 2]) % size;
      const library = core.retrievalIndex(core.splitPassages(text, size, overlap));
      for (const query of queries) {
        const result = library.search(query);
        assert.equal(!!result.total, !!full.search(query).total, query + ' in ' + text);
        const hits = result.page(0, result.total);
        for (const row of [...hits, ...core.excerpts(query, hits)]) {
          const { start, end } = row.sourceRange;
          assert.equal(text.slice(start, end), row.text ?? row.sentence);
        }
      }
    }
  }
});

test('quoted fractions without a leading zero still respect the attached measurement sign', () => {
  for (const value of ['.72', '٫٧٢', '.15e+2']) {
    for (const sign of ['+', '-', '−', '±', '∓']) {
      const reading = sign + value;
      const entries = index('仪器读数 ' + reading + ' mm');
      assert.equal(entries.search('"' + value + '"').total, 0);
      assert.equal(entries.search(value).total, 1);
      assert.equal(entries.search(reading).total, 1);
      assert.equal(entries.search('"' + reading + '"').total, 1);
    }
  }
});

test('numeric retrieval keeps an attached unit across cuts without accepting a longer code', () => {
  for (const value of ['-12.70mm', '+12.70m/s²', '−12.70毫米', '12.70km/h', '12.70μg', '12.70mmHg']) {
    for (let cut = 1; cut < value.length; cut++) {
      const pieces = book('read ' + value + ' today', 5 + cut);
      const hits = pieces.retrieve('12.70');
      assert.ok(hits.length > 0);
      assert.ok(hits.every((hit) => hit.text.includes(value)), value);
      assert.ok(core.excerpts('12.70', hits).some((row) => row.sentence.includes(value)), value);
    }
  }
  for (const suffix of ['m1', 'mm_X', 'm/salt', 'molecule', 'cm777', 'ss', 'GHzX'])
    assert.equal(index('read 12.70' + suffix).search('12.70').total, 0);
  assert.equal(index('read 12.70m/s').search('"12.70m"').total, 0);
  assert.equal(index('read 12.70 m/s').search('"12.70 m"').total, 0);
});
