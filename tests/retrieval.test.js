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
