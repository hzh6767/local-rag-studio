'use strict';

// Synthetic placement test. Only the import format comes from the printed
// example. These test strings and positions are not PDF or OCR outputs.
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const engine = process.argv.slice(2).find((arg) => arg !== '--extended');
const core = engine ? require(resolve(engine)) : require('../rag-core.js');
const parse = require('../web-sources.js');
const source = readFileSync(join(__dirname, '../examples/decimal-passages.jsonl'), 'utf8');
const template = JSON.parse(source.split('\n')[0]);
const positive = [
  ['12.70', '12.70'], ['12.70', '-12.70'], ['12.70', '−12.70%'],
  ['12.70', '＋１２．７０％'], ['12.70', '12.70‰'], ['"12.70"', '１２．７０'],
  ['+12.70', '+12.70'], ['−12.70%', '−12.70%'], ['-12.70', '－１２．７０'],
  ['12.70‰', '12.70‰'], ['12.70%', '１２．７０％'], ['"12.70 mm"', '12.70 mm'],
  ['"−12.70 m/s"', '−12.70 m/s'], ['12,70', '12,70'], ['1,270.50', '-1,270.50'],
  ['١٢٫٧٠', '١٢٫٧٠٪'], ['"١٢٫٧٠"', '١٢٫٧٠'], ['−.75', '−.75'],
  ['1.27e-03', '1.27e-03'], ['+1.27e-03%', '+1.27e-03%'], ['"12.70毫米"', '12.70毫米'],
];
const negative = [
  ['12.70', '1270'], ['12.70', '12.700'], ['12.70', '112.70'], ['12.70', '99,12.70'],
  ['12.70', '12.70,42'], ['"12.70"', '-12.70'], ['"12.70"', '+12.70'], ['"12.70"', '12.70%'],
  ['"12.70"', '12.70‰'], ['"12.70"', '−12.70'], ['"12.70 mm"', '-12.70 mm'],
  ['"12.70 mm"', '1,012.70 mm'], ['"12.70 mm"', '22.12.70 mm'], ['"12.70 mm"', '12.70 m'],
  ['−12.70', '+12.70'], ['12.70%', '12.70‰'], ['12.70%', '−12.70%'], ['-12.70', '-12.70%'],
  ['12,7', '12,70'], ['"١٢٫٧٠"', '١٢٫٧٠٪'], ['١٢', '١٢٫٧٠'], ['٧٠', '١٢٫٧٠'],
  ['-12.70', 'HF-12.70'], ['1.27e-03', '1.27e+03'], ['.75', '4.75'], ['75', '.75'],
];

function hash(text) {
  return createHash('sha256').update(text).digest('hex');
}

function placement(value, cut, overlap, size) {
  const offset = 73;
  const text = '𠮷' + '·'.repeat(size - cut - 3) + ' ' + value + ' check';
  const length = Array.from(text).length;
  const row = {
    ...template, quote: text, snippet: text,
    locator: 'PDF page 1 · extracted characters ' + (offset + 1) + '–' + (offset + length),
    pdf: {
      ...template.pdf, offset, terms: [value], ordinals: { [value]: [1, 1] },
      context_ordinals: {}, sha256: hash('placement ' + text),
      ocr: { ...template.pdf.ocr, text_sha256: hash(text) },
    },
  };
  const [doc] = parse(JSON.stringify(row), core).docs;
  const chunks = core.splitPassages(text, size, overlap).map((chunk) =>
    ({ ...chunk, web: doc.web, references: [doc], documentId: doc.id }));
  const index = core.retrievalIndex(chunks);
  return (query) => {
    const result = index.search(query);
    const matches = result.page(0, 10);
    const excerpts = core.excerpts(query, matches);
    const partial = matches.some((r) => !r.text.includes(value)) || excerpts.some((r) => !r.sentence.includes(value));
    const wrongPosition = excerpts.some((r) => !r.pdfRange || !r.sourceRange ||
      text.slice(r.sourceRange.start, r.sourceRange.end) !== r.sentence ||
      Array.from(text).slice(r.pdfRange.start - offset, r.pdfRange.end - offset).join('') !== r.sentence);
    return { matched: result.total > 0, cited: excerpts.length > 0, partial, wrongPosition };
  };
}

let failed = false;
for (const [set, cases] of [['positive', positive], ['negative', negative]]) {
  const expected = set === 'positive';
  const counts = { placements: 0, matched: 0, cited: 0, partial: 0, wrongPosition: 0, failed: 0 };
  const errors = [];
  for (const [q, value] of cases) {
    for (const size of [36, 90, 180]) {
      for (const overlap of [0, 1, 3, 12]) {
        for (let cut = 0; cut <= value.length; cut++) {
          const result = placement(value, cut, overlap, size)(q);
          counts.placements++;
          for (const [k, on] of Object.entries(result)) counts[k] += Number(on);
          if (result.matched !== expected || result.cited !== expected || result.partial || result.wrongPosition) {
            failed = true;
            counts.failed++;
            if (errors.length < 8) errors.push({ q, value, cut, overlap, size, ...result });
          }
        }
      }
    }
  }
  console.log('Numeric ' + set, JSON.stringify(counts));
  for (const e of errors) console.error(JSON.stringify(e));
}

// A separate development sweep for signs, leading decimal points, several
// scripts and attached units. Overlapping cut positions are intentional.
function sweep() {
  const magnitudes = ['2', '7.2', '12.70', '0.072', '1,250.02', '1,272', '77,22', '.72',
    '12e-2', '.15e+2', '٧٫٢', '٫٧٢', '١٠٬٢٢٢٫٧', '１２．７'];
  const signs = ['', '+', '-', '−', '±', '∓'];
  const suffixes = ['', '%', '‰', '‱', '٪'];
  const units = ['mm', 'cm', 'KM/H', 'km/s', 'm/s', 'cm/s', 'm/s²', 'mmHg', 'μm', 'mg', 'MHz',
    'kPa', 'kWh', 'MW', 'MB', 'L', 'g', 's', '平方米', '平方公里', '吨', '米', '毫米', '°C', '°Ｆ',
    'm³', 'km²', 'µg', 'cm²', 'mm³'];
  const counts = { positions: 0, queries: 0, wrong: 0 };
  const errors = [];
  function check(value, queries) {
    for (let cut = 0; cut <= value.length; cut++) {
      for (const overlap of [0, 1, 3, 10]) {
        const examine = placement(value, cut, overlap, 52);
        counts.positions++;
        for (const [query, wanted] of new Map(queries)) {
          counts.queries++;
          const result = examine(query);
          if (result.matched !== wanted || result.cited !== wanted || result.partial || result.wrongPosition) {
            failed = true;
            counts.wrong++;
            if (errors.length < 8) errors.push({ value, query, cut, overlap, ...result });
          }
        }
      }
    }
  }
  for (const magnitude of magnitudes) {
    for (const sign of signs) {
      for (const suffix of suffixes) {
        const value = sign + magnitude + suffix;
        check(value, [[magnitude, true], ['"' + value + '"', true],
          ['"' + magnitude + '"', !sign && !suffix], [value, true]]);
      }
    }
  }
  for (const magnitude of ['12.70', '2', '７．２']) {
    for (const sign of ['', '−']) {
      for (const unit of units) {
        const value = sign + magnitude + unit;
        check(value, [[magnitude, true], [sign + magnitude, true], ['"' + value + '"', true]]);
      }
    }
  }
  for (const suffix of ['mm_X', 'cm72', 'km/hv', 'mlq', 'g77', 'kg0', 'hz2', 'metering', 'slope', 'MBR']) {
    check('12.70' + suffix, [['12.70', false]]);
  }
  console.log('Numeric sweep', JSON.stringify(counts));
  for (const e of errors) console.error(JSON.stringify(e));
}

if (process.argv.includes('--extended')) sweep();
if (failed) process.exitCode = 1;
