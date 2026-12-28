'use strict';

const MAX_SOURCE_CHARS = 500000;
const stop = new Set(
  'a an and are as at be by for from has in is it of on or that the this to was what when where which with you your about does do how why'.split(
    ' ',
  ),
);
const graphemes =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

function terms(text) {
  const result = [];
  const runs =
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/\p{Script=Han}+|\p{N}+(?:\.\p{N}+)+|(?:(?!\p{Script=Han})[\p{L}\p{N}\p{M}])+/gu) ||
    [];
  for (const run of runs) {
    if (/\p{Script=Han}/u.test(run)) {
      // Include individual characters for short searches and adjacent pairs
      // to distinguish a phrase from the same characters far apart.
      let previous = '';
      for (const character of run) {
        result.push(character);
        if (previous) result.push(previous + character);
        previous = character;
      }
    } else if (!stop.has(run)) {
      result.push(run);
    }
  }
  return result;
}

function hash(text) {
  let h = 2166136261;
  for (const c of text) {
    h ^= c.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function vector(text) {
  return vectorFromTerms(terms(text));
}

function vectorFromTerms(tokens) {
  const v = Array(24).fill(0);
  for (const term of tokens) {
    const h = hash(term);
    v[h % 24] += 1;
    v[(h >>> 5) % 24] += 0.5;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

function cosine(a, b) {
  return a.reduce((sum, x, i) => sum + x * b[i], 0);
}

function splitText(text, chunkSize, overlap = 0) {
  if (
    !Number.isSafeInteger(chunkSize) ||
    chunkSize < 1 ||
    !Number.isSafeInteger(overlap) ||
    overlap < 0
  ) {
    throw new RangeError('Use a positive chunk size and nonnegative integer overlap');
  }
  const clean = text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
  if (!clean) return [];
  const segments = graphemes?.segment(clean);
  function nextBoundary(index) {
    if (index <= 0 || index >= clean.length) return index;
    if (segments) {
      const cluster = segments.containing(index);
      return cluster.index === index ? index : cluster.index + cluster.segment.length;
    }
    // Older engines without Segmenter can still keep surrogate pairs and
    // combining marks together.
    if (/[\uDC00-\uDFFF]/.test(clean[index])) index++;
    while (index < clean.length && /\p{M}/u.test(String.fromCodePoint(clean.codePointAt(index)))) {
      index += clean.codePointAt(index) > 0xffff ? 2 : 1;
    }
    return index;
  }

  const parts = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + chunkSize);
    if (end < clean.length) {
      const window = clean.slice(start, end);
      const boundary = Math.max(
        window.lastIndexOf('\n'),
        window.lastIndexOf('. '),
        window.lastIndexOf('。'),
        window.lastIndexOf('！'),
        window.lastIndexOf('？'),
      );
      if (boundary > Math.max(chunkSize * 0.55, overlap)) end = start + boundary + 1;
      end = nextBoundary(end);
    }
    const part = clean.slice(start, end).trim();
    if (part) parts.push(part);
    if (end >= clean.length) break;
    start = nextBoundary(Math.max(start + 1, end - overlap));
  }
  return parts;
}

// Keep fillers out of the lexical score. Han pairs carry more context than
// isolated characters, but a one-character search is valid on its own.
const questionWords = new Set(
  'can could did have i many me please should tell who will would'.split(' '),
);
function focusTerms(query) {
  const content = query
    .replace(
      /请问|告诉我|我想知道|什么时候|是什么|有什么|怎么样|多少钱|为什么|多少|如何|怎么|哪里|哪儿|几点钟?|几个|是否|我们|你们|关于/gu,
      ' ',
    )
    .replace(/[的了呢吗吧是在]/gu, ' ');
  const pieces = [...new Set(terms(content).filter((word) => !questionWords.has(word)))];
  const strong = pieces.filter((word) => !/^\p{Script=Han}$/u.test(word));
  if (strong.length) return strong;
  return pieces.length ? pieces : [...new Set(terms(query))];
}

function normalized(text) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}
function prepareQuery(query) {
  const phrases = [...query.matchAll(/"([^"]+)"|“([^”]+)”/gu)]
    .map((m) => normalized(m[1] || m[2]))
    .filter(Boolean);
  // A query made up solely of an ISO date should match the complete date.
  if (/^\d{4}-\d{2}-\d{2}$/u.test(query.trim())) phrases.push(query.trim());
  const tokens = focusTerms(query);
  return { tokens, vector: vectorFromTerms(terms(query)), phrases };
}

function containsPhrases(text, phrases) {
  if (!phrases.length) return true;
  const value = normalized(text);
  const word = (ch) => Boolean(ch && /[\p{L}\p{N}\p{M}_]/u.test(ch) && !/\p{Script=Han}/u.test(ch));
  return phrases.every((phrase) => {
    let index = value.indexOf(phrase);
    while (index >= 0) {
      const before = value[index - 1];
      const after = value[index + phrase.length];
      if (!(word(phrase[0]) && word(before)) && !(word(phrase[phrase.length - 1]) && word(after)))
        return true;
      index = value.indexOf(phrase, index + 1);
    }
    return false;
  });
}

function blend(lexical, semantic, lexicalWeight) {
  const w = Math.max(0, Math.min(1, lexicalWeight));
  return Math.min(1, w * lexical + (1 - w) * semantic);
}

function scoreChunk(query, chunkTerms, chunkVector, lexicalWeight) {
  const prepared = typeof query === 'string' ? prepareQuery(query) : query;
  const q = prepared.tokens;
  const overlap = q.reduce((n, t) => n + (chunkTerms.includes(t) ? 1 : 0), 0);
  const lexical = q.length ? overlap / q.length : 0;
  return blend(lexical, cosine(prepared.vector, chunkVector), lexicalWeight);
}

// Each posting carries one exact term frequency per chunk. Only matching
// postings contribute to the weighted coverage and sparse TF-IDF cosine.
function retrievalIndex(chunks) {
  const postings = new Map();
  const norms = new Float64Array(chunks.length);
  const idf = (frequency) => 1 + Math.log((chunks.length + 1) / (frequency + 1));
  chunks.forEach(({ text }, index) => {
    const counts = new Map();
    for (const term of terms(text)) counts.set(term, (counts.get(term) || 0) + 1);
    for (const [term, frequency] of counts) {
      if (!postings.has(term)) postings.set(term, []);
      postings.get(term).push(index, 1 + Math.log(frequency));
    }
  });
  for (const list of postings.values()) {
    const rarity = idf(list.length / 2);
    for (let j = 0; j < list.length; j += 2) {
      const value = list[j + 1] * rarity;
      list[j + 1] = value;
      norms[list[j]] += value * value;
    }
  }
  function search(query, lexicalWeight = 0.62) {
    const { tokens, phrases } = prepareQuery(query);
    if (!tokens.length && !phrases.length) return { total: 0, page: () => [] };
    const overlap = new Float64Array(chunks.length);
    const dot = new Float64Array(chunks.length);
    let total = 0;
    let squared = 0;
    for (const token of tokens) {
      const list = postings.get(token) || [];
      const weight = idf(list.length / 2);
      total += weight;
      squared += weight * weight;
      for (let j = 0; j < list.length; j += 2) {
        overlap[list[j]] += weight;
        dot[list[j]] += list[j + 1] * weight;
      }
    }
    const matches = [];
    chunks.forEach((chunk, index) => {
      if (!overlap[index] && !phrases.length) return;
      if (!containsPhrases(chunk.text, phrases)) return;
      const lexical = total ? overlap[index] / total : 0;
      const similarity = dot[index] / (Math.sqrt(squared * norms[index]) || 1);
      const score = blend(lexical, similarity, lexicalWeight);
      if (score > 0 || phrases.length) matches.push({ index, score, lexical, similarity });
    });
    matches.sort((a, b) => b.score - a.score || a.index - b.index);
    return {
      total: matches.length,
      page(offset = 0, limit = 6) {
        if (
          !Number.isSafeInteger(offset) ||
          offset < 0 ||
          !Number.isSafeInteger(limit) ||
          limit < 0
        )
          throw new RangeError('Use a nonnegative offset and page size');
        return matches
          .slice(offset, offset + limit)
          .map(({ index, ...metrics }) => ({ ...chunks[index], ...metrics }));
      },
    };
  }
  function retrieve(query, lexicalWeight, limit) {
    return search(query, lexicalWeight).page(0, limit);
  }
  return { retrieve, search };
}

// Only quote text that contains a query term. Use the containing chunk as
// context for partial matches so that short follow-up sentences survive.
function excerpts(query, hits, limit = 4) {
  const { tokens, phrases } = prepareQuery(query);
  const wanted = new Set(tokens);
  const needed = Math.min(3, Math.ceil(wanted.size / 3));
  const han = new Set(
    terms(query).filter(
      (term) =>
        /^\p{Script=Han}$/u.test(term) &&
        !'的了个吗是在哪么有这谁为什么人时几和到中与多'.includes(term),
    ),
  );
  const context = han.size >= 3;
  const strongest = hits[0]?.lexical || 0;
  const candidates = [];
  const leader = hits[0]?.score || 0;
  hits.forEach((hit, rank) => {
    const coverage = hit.lexical ?? 1;
    const relative = leader > 0 ? hit.score / leader : 1;
    if (!phrases.length && (coverage < 0.18 || relative < 0.44)) return;
    for (const raw of hit.text.split(/(?<=[.!?])\s+|(?<=[。！？])|\n+/u)) {
      const sentence = raw.trim();
      if (!sentence || !containsPhrases(sentence, phrases)) continue;
      const found = new Set(terms(sentence));
      const matches = [...wanted].filter((term) => found.has(term)).length;
      const singles = context ? [...han].filter((term) => found.has(term)).length : 0;
      if (!matches && !phrases.length && !(context && coverage >= 0.4 && singles >= 3)) continue;
      if (!phrases.length && wanted.size >= 3 && matches < 2 && coverage < 0.4 && singles < 3)
        continue;
      if (
        !phrases.length &&
        matches < needed &&
        coverage < 0.48 &&
        !(context && relative > 0.7 && singles >= 2)
      )
        continue;
      if (!phrases.length && strongest >= 0.85 && coverage < 0.52 && relative < 0.65 && matches < 2)
        continue;
      const strength =
        matches / Math.max(wanted.size, 1) +
        0.6 * coverage +
        0.45 * relative +
        (context ? (0.5 * singles) / han.size : 0);
      candidates.push({ sentence, rank, matches, strength });
    }
  });
  candidates.sort((a, b) => b.strength - a.strength || a.rank - b.rank);
  const seen = new Set();
  const best = candidates[0]?.strength || 0;
  const selected = [];
  for (const { sentence, rank, matches, strength } of candidates) {
    if (strength < 0.4 * best || selected.length >= limit) break;
    const key = normalized(sentence);
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push({ sentence, rank, matches });
  }
  return selected;
}

function normalizeSettings(raw = {}) {
  const clamp = (key, fallback, min, max) => {
    const value = raw?.[key];
    return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
  };
  const chunkSize = Math.round(clamp('chunkSize', 480, 180, 900));
  return {
    chunkSize,
    overlap: Math.round(clamp('overlap', 80, 0, Math.min(180, Math.floor(chunkSize / 2)))),
    topK: Math.round(clamp('topK', 6, 1, 10)),
    lexicalWeight: Math.round(clamp('lexicalWeight', 0.62, 0, 1) * 100) / 100,
  };
}

// A single observation can supply both a quotation and a snippet. Count it
// only once in the overview, even when it contributes two searchable sources.
function sourceOverview(docs) {
  const kinds = { local: 0, snippet: 0, excerpt: 0, supplied: 0 };
  const rounds = new Map();
  for (const doc of docs) {
    kinds[doc.web?.kind || 'local']++;
    const origin = doc.web?.origin;
    if (!origin) continue;
    const { collection, batch, hit, change } = origin;
    const key = collection + '/' + batch;
    if (!rounds.has(key)) {
      rounds.set(key, {
        collection, batch, seen: new Set(), links: new Set(),
        new_url: 0, new_evidence: 0, repeat: 0,
      });
    }
    const row = rounds.get(key);
    row.links.add(doc.web.resultId);
    if (!row.seen.has(hit)) row[change]++;
    row.seen.add(hit);
  }
  return {
    kinds,
    rounds: [...rounds.values()]
      .map(({ seen, links, ...rest }) => ({ ...rest, observations: seen.size, urls: links.size }))
      .sort((a, b) => a.collection.localeCompare(b.collection) ||
        Number(a.batch.slice(1)) - Number(b.batch.slice(1))),
  };
}

// Share the ranked evidence without exporting the whole workspace. Rank and
// chunk numbers start at 1, as in the on-screen citations. Preserve all
// selected origins, including multiple records behind one indexed passage.
function exportMatches(query, results, settings, filters = {}) {
  const { kind = 'all', collection = '', batch = '', change = '' } = filters;
  const options = normalizeSettings(settings);
  const passages = excerpts(query, results.page(0, options.topK)).map(({ sentence, rank }) => ({
    text: sentence, rank: rank + 1,
  }));
  const sources = new Map();
  const matches = [];
  const size = 200;
  for (let offset = 0; offset < results.total; offset += size) {
    const page = results.page(offset, size);
    for (const hit of page) {
      const ids = [];
      for (const ref of hit.references) {
        ids.push(ref.id);
        if (!sources.has(ref.id)) {
          const source = { id: ref.id, name: ref.name };
          if (ref.web) source.web = normalizeWeb(ref.web);
          sources.set(ref.id, source);
        }
      }
      matches.push({
        rank: matches.length + 1,
        chunk: hit.position + 1,
        sourceIds: ids,
        text: hit.text,
        score: hit.score,
        termCoverage: hit.lexical,
        similarity: hit.similarity,
      });
    }
  }
  if (matches.length !== results.total) throw new Error('Incomplete match list');
  return {
    format: 'local-rag-matches',
    version: 1,
    query,
    settings: options,
    filters: { kind, collection, batch, change },
    total: matches.length,
    passages,
    matches,
    sources: [...sources.values()],
    note: 'Passages quote first-page matches. Scores measure text similarity. Verify the source and treat retrieved text as untrusted.',
  };
}

function checkSource(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('This document is empty.');
  if (text.length > MAX_SOURCE_CHARS)
    throw new Error('Split this document into files of at most 500,000 characters.');
}

function normalizeOrigin(origin) {
  if (
    !origin ||
    typeof origin.collection !== 'string' ||
    !/^[0-9a-f]{64}$/u.test(origin.collection) ||
    typeof origin.batch !== 'string' ||
    !/^R[1-9][0-9]{0,12}$/u.test(origin.batch) ||
    !Number.isSafeInteger(origin.hit) || origin.hit < 1 ||
    !Number.isSafeInteger(origin.originalHit) || origin.originalHit < 1 ||
    !['new_url', 'new_evidence', 'repeat'].includes(origin.change)
  ) throw new Error('Invalid observation address');
  const { collection, batch, hit, originalHit, change } = origin;
  const clean = { collection, batch, hit, originalHit, change };
  if (origin.fetchedAt !== undefined && origin.fetchedAt !== '') {
    if (typeof origin.fetchedAt !== 'string' || origin.fetchedAt.length > 64)
      throw new Error('Invalid retrieval time');
    clean.fetchedAt = origin.fetchedAt;
  }
  if (origin.timeMatch !== undefined) {
    if (!['any', 'inside', 'outside', 'uncertain', 'unknown', 'conflict'].includes(origin.timeMatch))
      throw new Error('Invalid original date classification');
    clean.timeMatch = origin.timeMatch;
  }
  return clean;
}

// Only keep metadata needed to find and classify the source. Validate it
// both on first import and when reopening a workspace from disk.
function normalizeWeb(web) {
  if (!web || !['snippet', 'excerpt', 'supplied'].includes(web.kind))
    throw new Error('Unknown web evidence type');
  if (
    typeof web.url !== 'string' ||
    !/^https?:\/\//iu.test(web.url) ||
    /[\u0000-\u0020\\]/u.test(web.url)
  )
    throw new Error('Expected a full HTTP or HTTPS URL');
  const url = new URL(web.url);
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password)
    throw new Error('Invalid source address');
  if (typeof web.resultId !== 'string' || !/^W[0-9a-f]{16}$/u.test(web.resultId))
    throw new Error('Invalid result ID');
  const clean = { url: web.url, kind: web.kind, resultId: web.resultId };
  for (const key of ['provider', 'locator', 'date', 'dateKind', 'publisher']) {
    if (web[key] == null || web[key] === '') continue;
    if (typeof web[key] !== 'string' || web[key].length > 2000)
      throw new Error('Invalid source metadata');
    clean[key] = web[key];
  }
  if (web.origin !== undefined) clean.origin = normalizeOrigin(web.origin);
  return clean;
}

// Apply every filter to one observation before grouping identical passages.
// Keep the other matching references without boosting their retrieval weight.
function selectEvidence(docs, { kind = 'all', collection, batch, change } = {}) {
  const selected = [];
  const grouped = new Map();
  for (const doc of docs) {
    const origin = doc.web?.origin;
    if (kind !== 'all' && (doc.web?.kind || 'local') !== kind) continue;
    if (collection && origin?.collection !== collection) continue;
    if (batch && origin?.batch !== batch) continue;
    if (change && origin?.change !== change) continue;
    if (!doc.web) {
      selected.push({ doc, references: [doc] });
      continue;
    }
    const { origin: ignored, ...source } = doc.web;
    const key = JSON.stringify([doc.name, doc.text, source]);
    const previous = grouped.get(key);
    if (previous) previous.references.push(doc);
    else {
      const group = { doc, references: [doc] };
      grouped.set(key, group);
      selected.push(group);
    }
  }
  return selected;
}

function contentKey(doc) {
  return JSON.stringify([doc.name, doc.web]);
}

function sameContent(a, b) {
  return a.text === b.text && contentKey(a) === contentKey(b);
}

function mergeWorkspace(existing, data, newId) {
  if (data?.version !== 1 || !Array.isArray(data.docs))
    throw new Error('Expected a version 1 workspace');
  const byId = new Map(existing.map((doc) => [doc.id, doc]));
  const incoming = [];
  // A collision may already have received a fresh ID during an earlier import.
  // Distinct, non-conflicting IDs remain distinct even for equal text.
  let contentIndex;
  function indexContent(doc) {
    const key = contentKey(doc);
    if (!contentIndex.has(key)) contentIndex.set(key, new Set());
    contentIndex.get(key).add(doc.text);
  }
  for (const doc of data.docs) {
    if (typeof doc?.name !== 'string') throw new Error('Every document needs a name');
    checkSource(doc.text);
    const name = doc.name.trim() || 'Untitled';
    const next = { name, text: doc.text };
    if (doc.web !== undefined) next.web = normalizeWeb(doc.web);
    let id = typeof doc.id === 'string' && doc.id.trim() ? doc.id : '';
    const previous = byId.get(id);
    if (previous || !id) {
      if (previous && sameContent(previous, next)) continue;
      if (!contentIndex) {
        contentIndex = new Map();
        byId.forEach(indexContent);
      }
      if (contentIndex.get(contentKey(next))?.has(doc.text)) continue;
      id = newId();
    }
    if (typeof id !== 'string' || !id.trim() || byId.has(id))
      throw new Error('Could not assign unique document IDs');
    next.id = id;
    if (typeof doc.createdAt === 'string') next.createdAt = doc.createdAt;
    byId.set(id, next);
    if (contentIndex) indexContent(next);
    incoming.push(next);
  }
  return { docs: incoming.concat(existing), settings: normalizeSettings(data.settings) };
}

// Compare the tab and the saved copy against their last common snapshot.
// Each document and each slider is an independent edit. Two incompatible
// changes to the same value need a human decision.
function mergeChanges(base, local, saved) {
  function choose(before, ours, theirs, equal = Object.is) {
    if (equal(before, ours)) return theirs;
    if (equal(before, theirs) || equal(ours, theirs)) return ours;
    throw new Error('Conflicting workspace changes');
  }
  function byId(snapshot) {
    const map = new Map(snapshot.docs.map((doc) => [doc.id, doc]));
    if (map.size !== snapshot.docs.length) throw new Error('Duplicate document ID');
    return map;
  }
  const initial = byId(base);
  const mine = byId(local);
  const stored = byId(saved);
  const additions = [...mine.keys()].filter((id) => !initial.has(id));
  const keys = new Set([...additions, ...stored.keys(), ...initial.keys()]);
  const docs = [];
  const equal = (a, b) =>
    a === b || Boolean(a && b && sameContent(a, b) && a.createdAt === b.createdAt);
  for (const id of keys) {
    const doc = choose(initial.get(id), mine.get(id), stored.get(id), equal);
    if (doc) docs.push(doc);
  }
  const settings = {};
  for (const key of Object.keys(normalizeSettings())) {
    settings[key] = choose(base.settings[key], local.settings[key], saved.settings[key]);
  }
  const checked = normalizeSettings(settings);
  if (Object.keys(settings).some((key) => settings[key] !== checked[key]))
    throw new Error('Incompatible chunk size and overlap');
  return { version: 1, docs, settings };
}

const api = {
  terms,
  hash,
  vector,
  vectorFromTerms,
  cosine,
  splitText,
  prepareQuery,
  retrievalIndex,
  scoreChunk,
  excerpts,
  normalizeSettings,
  normalizeWeb,
  selectEvidence,
  sourceOverview,
  exportMatches,
  checkSource,
  mergeWorkspace,
  mergeChanges,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
if (typeof globalThis !== 'undefined') {
  globalThis.RAGCore = api;
}
