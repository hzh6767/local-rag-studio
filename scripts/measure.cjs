'use strict';
// Measure retrieval on SQuAD 1.1 or CMRC 2018 dev files, supplied locally.
// Paragraph IDs and reference strings are kept out of query scoring.
// Pass a historical rag-core.js path as the last argument for comparison.
const fs = require('node:fs');
const path = require('node:path');
const [file, part = 'explore', version] = process.argv.slice(2);
if (!file || !['explore', 'held', 'all'].includes(part)) {
  throw new Error('Usage: node scripts/measure.cjs data.json [explore|held|all] [core-path]');
}
const core = version ? require(path.resolve(version)) : require('../rag-core.js');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const parameters = core.normalizeSettings();
const chunks = [];
const questions = [];
let documents = 0;
for (const [i, row] of data.data.entries()) {
  for (const paragraph of row.paragraphs) {
    const document = documents++;
    const args = [paragraph.context, parameters.chunkSize, parameters.overlap];
    const pieces = core.splitPassages
      ? core.splitPassages(...args)
      : core.splitText(...args).map((text) => ({ text }));
    for (const piece of pieces) chunks.push({ document, ...piece });
    if (part === 'explore' && i % 5 !== 0) continue;
    if (part === 'held' && i % 5 === 0) continue;
    for (const q of paragraph.qas) {
      const answers = q.answers.map((a) => clean(a.text)).filter(Boolean);
      if (answers.length) questions.push({ document, question: q.question, answers });
    }
  }
}
function clean(text) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}
function oldEngine() {
  const corpus = chunks.map((c) => {
    const terms = core.terms(c.text);
    return { ...c, terms, vector: core.vectorFromTerms(terms) };
  });
  return {
    retrieve(query, lexicalWeight, topK) {
      const p = core.prepareQuery(query);
      const scores = [];
      for (const chunk of corpus) {
        const score = core.scoreChunk(p, chunk.terms, chunk.vector, lexicalWeight);
        if (score > 0.02) scores.push({ chunk, score });
      }
      return scores
        .sort((a, b) => b.score - a.score)
        .slice(0, topK)
        .map((h) => h.chunk);
    },
  };
}
const start = performance.now();
const engine = core.retrievalIndex ? core.retrievalIndex(chunks) : oldEngine();
const indexed = performance.now();
const counts = {
  first: 0,
  topK: 0,
  reciprocalRank: 0,
  firstPassage: 0,
  cited: 0,
  referenceInCitation: 0,
  abstained: 0,
  passageCount: 0,
  passagesFromOtherParagraphs: 0,
  onlyOtherParagraphs: 0,
};
const latencies = [];
if (!questions.length) throw new Error('No answerable questions in this partition');
for (const item of questions) {
  const t = performance.now();
  const hits = engine.retrieve(item.question, parameters.lexicalWeight, parameters.topK);
  const quotes = core.excerpts(item.question, hits);
  latencies.push(performance.now() - t);
  const rank = hits.findIndex((h) => h.document === item.document);
  const supported = quotes.filter((q) => hits[q.rank].document === item.document);
  const hasReference = supported.some((q) =>
    item.answers.some((a) => clean(q.sentence).includes(a)),
  );
  counts.first += +(rank === 0);
  counts.topK += +(rank >= 0);
  counts.reciprocalRank += rank >= 0 ? 1 / (rank + 1) : 0;
  counts.firstPassage += +(quotes.length > 0 && hits[quotes[0].rank].document === item.document);
  counts.cited += +(supported.length > 0);
  counts.referenceInCitation += +hasReference;
  counts.abstained += +(quotes.length === 0);
  counts.passageCount += quotes.length;
  counts.passagesFromOtherParagraphs += quotes.length - supported.length;
  counts.onlyOtherParagraphs += +(quotes.length > 0 && supported.length === 0);
}
latencies.sort((a, b) => a - b);
const percentile = (q) => Number(latencies[Math.floor(latencies.length * q)]?.toFixed(3));
counts.reciprocalRank = Number((counts.reciprocalRank / questions.length).toFixed(4));
console.log(
  JSON.stringify(
    {
      file: path.basename(file),
      part,
      documents,
      chunks: chunks.length,
      questions: questions.length,
      parameters,
      ...counts,
      indexMs: Math.round(indexed - start),
      runMs: Math.round(performance.now() - indexed),
      medianMs: percentile(0.5),
      p95Ms: percentile(0.95),
    },
    null,
    2,
  ),
);
