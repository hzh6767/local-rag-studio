'use strict';
// Place each phrase or near miss at every UTF-16 cut in the sample, including
// both ends. Pass another rag-core.js to run the same cases on older versions.
const path = require('node:path');
const core = process.argv[2] ? require(path.resolve(process.argv[2])) : require('../rag-core.js');
const positives = [
  ['lunar station', '"lunar station"'],
  ['cafe\u0301\t  station', '“CAFÉ station”'],
  ['月球背面的样品', '"月球背面"'],
  ['中文ＡＰＩ接口', '"api"'],
  ['🌕🚀 发射', '"🌕🚀 发射"'],
  ['x+y (m/s)', '"x+y (m/s)"'],
  ['A. Smith', '"A. Smith"'],
  ['first\nsecond', '"first second"'],
  ['the', '"the"'],
  ['ﬀ  Ⅴ', '"ff V"'],
  ['１９３５．３克', '1935.3'],
  ['检验日期2024-06-25。', '2024-06-25'],
  ['速度４２千米', '42'],
  ['wind and waves', '"waves" "wind"'],
];
const negatives = [
  ['APIary', '"api"'],
  ['_API', '"api"'],
  ['API_uses', '"api"'],
  ['𐐀API', '"api"'],
  ['API𐐀', '"api"'],
  ['tapioca', '"api"'],
  ['42.0', '42'],
  ['0.42', '42'],
  ['1935.32', '1935.3'],
  ['11935.3', '1935.3'],
  ['2024-06-251', '2024-06-25'],
  ['12024-06-25', '2024-06-25'],
  ['station lunar', '"lunar station"'],
  ['first second', '"firstsecond"'],
];

const words = [
  ['astronomy', 'astronomy'],
  ['APIary', 'apiary'],
  ['中文ＡＰＩ接口', 'API'],
  ['自动检索', '检索'],
  ['𠮷野家', '𠮷野'],
  ['ΟΔΟΣ', 'οδος'],
  ['cafE\u0301', 'café'],
  ['Réseau', 'RÉSEAU'],
  ['ﬀlight', 'fflight'],
  ['satellite42', 'satellite42'],
  ['Москва', 'Москва'],
];
const fragments = [
  ['APIary', 'API'],
  ['tapi', 'api'],
  ['𐐀API', 'api'],
  ['API𐐀', 'api'],
  ['stationary', 'station'],
  ['日文ＡＰＩary操作', 'API'],
  ['village', 'age'],
  ['satellite42', 'satellite'],
  ['satellite42', '42 station'],
  ['42.0', '42 station'],
  ['0.42', '42 station'],
  ['2037.10', '2037 station'],
];

function count(examples, expected) {
  let cases = 0;
  let wrong = 0;
  let cited = 0;
  const failures = [];
  for (const [sample, query] of examples) {
    for (const size of [180, 480, 900]) {
      for (const overlap of [0, 1, 8, 80, Math.min(180, size / 2)]) {
        for (let cut = 0; cut <= sample.length; cut++) {
          const left = 'p'.repeat(size - cut - 1) + ' ';
          const source = left + sample + ' ' + 'q'.repeat(16);
          const chunks = core.splitPassages
            ? core.splitPassages(source, size, overlap)
            : core.splitText(source, size, overlap).map((text) => ({ text }));
          const hits = core.retrievalIndex(chunks).retrieve(query);
          const excerpts = core.excerpts(query, hits);
          cases++;
          cited += +(excerpts.length > 0);
          if (Boolean(hits.length) !== expected) {
            wrong++;
            if (failures.length < 4) failures.push({ sample, query, size, overlap, cut });
          }
          if (hits.some((h) => !source.includes(h.text)) ||
            excerpts.some((e) => !hits[e.rank].text.includes(e.sentence))) {
            throw new Error('Evidence must come verbatim from the source');
          }
          if (!process.argv[2]) {
            for (const row of [...hits, ...excerpts]) {
              const { start, end } = row.sourceRange;
              if (source.slice(start, end) !== (row.text ?? row.sentence))
                throw new Error('The recorded offsets must reproduce each match and citation');
            }
          }
        }
      }
    }
  }
  return { cases, wrong, cited, failures };
}
const result = {
  positive: count(positives, true), negative: count(negatives, false),
  words: count(words, true), fragments: count(fragments, false),
};
console.log(JSON.stringify(result, null, 2));
if (!process.argv[2] && (
  result.positive.wrong || result.negative.wrong || result.words.wrong || result.fragments.wrong ||
  result.words.cited !== result.words.cases || result.fragments.cited ||
  result.positive.cited !== result.positive.cases || result.negative.cited
)) process.exitCode = 1;
