'use strict';

// Move a corrected reading across chunk cuts. The prefix has two UTF-16
// units per character, so page offsets cannot be copied from JS slices.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const core = require('../rag-core.js');
const parse = require('../web-sources.js');

const template = JSON.parse(
  readFileSync(join(__dirname, '../examples/pdf-passages.jsonl'), 'utf8').split('\n')[3],
);
const examples = [
  ['"记录风速"', '更正HF-27观测站的记录风速。', '修订读数为7.2米每秒。'],
  ['"wind speed"', 'Correction to HF-27 wind speed on July 3, 2025.', 'The final reading is 7.2 m/s.'],
];
const offset = 497;

function record(text) {
  const size = Array.from(text).length;
  assert.ok(size <= 300);
  const pdf = { ...template.pdf, offset };
  const locator = 'PDF page 3 · extracted characters ' + (offset + 1) + '–' + (offset + size);
  const raw = { ...template, snippet: text, quote: text, locator, pdf };
  return parse(JSON.stringify(raw), core).docs[0];
}

function verify(output, doc) {
  const context = output.passages.flatMap((row) => row.context || []);
  const page = Array.from(doc.text);
  for (const row of [...output.matches, ...output.passages, ...context]) {
    const { start, end } = row.sourceRange;
    assert.equal(doc.text.slice(start, end), row.text);
    const pdf = row.pdfRange;
    assert.equal(pdf.page, 3);
    assert.equal(page.slice(pdf.start - offset, pdf.end - offset).join(''), row.text);
  }
  for (const row of output.passages) {
    const hit = output.matches[row.rank - 1];
    assert.ok(hit.text.includes(row.text));
    for (const part of row.context || []) {
      const outside = part.sourceRange.start < hit.sourceRange.start || part.sourceRange.end > hit.sourceRange.end;
      assert.equal(Boolean(part.extendsChunk), outside);
    }
  }
}

function measure([query, heading, reading]) {
  const counts = { cases: 0, match: 0, citation: 0, readingInCitedChunk: 0, readingInContext: 0 };
  const limit = Math.min(300 - reading.length - heading.length - 4, 255);
  for (let position = 0; position < limit; position += 2) {
    const doc = record('𠮷'.repeat(position) + 'a. ' + heading + ' ' + reading);
    for (const chunkSize of [180, 221, 253, 300, 480]) {
      for (const overlap of [0, 40, 80]) {
        const chunks = core.splitPassages(doc.text, chunkSize, overlap).map((chunk) => ({
          ...chunk, web: doc.web, references: [doc], documentId: doc.id,
        }));
        const search = core.retrievalIndex(chunks).search(query);
        const out = core.exportMatches(query, search, { chunkSize, overlap });
        counts.cases++;
        if (out.total) counts.match++;
        if (out.passages.length) counts.citation++;
        if (out.passages.some((p) => out.matches[p.rank - 1].text.includes(reading)))
          counts.readingInCitedChunk++;
        if (out.passages.some((p) => p.context?.some((c) => c.text.includes(reading))))
          counts.readingInContext++;
        verify(out, doc);
      }
    }
  }
  for (const key of ['match', 'citation', 'readingInContext']) assert.equal(counts[key], counts.cases);
  return counts;
}
for (const example of examples) console.log('PDF', example[0], JSON.stringify(measure(example)));
