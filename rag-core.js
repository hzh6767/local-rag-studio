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
      .normalize('NFC')
      .toLowerCase()
      .match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}\p{M}])+/gu) || [];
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

function prepareQuery(query) {
  const tokens = terms(query);
  return { tokens, vector: vectorFromTerms(tokens) };
}

function scoreChunk(query, chunkTerms, chunkVector, lexicalWeight) {
  const prepared = typeof query === 'string' ? prepareQuery(query) : query;
  const q = prepared.tokens;
  const overlap = q.reduce((n, t) => n + (chunkTerms.includes(t) ? 1 : 0), 0);
  const lexical = q.length ? overlap / q.length : 0;
  const semantic = cosine(prepared.vector, chunkVector);
  const w = Math.max(0, Math.min(1, lexicalWeight));
  return Math.min(1, w * lexical + (1 - w) * semantic);
}

// Keep the link to the actual source while ranking individual sentences.
// Overlap may put the same sentence in two chunks.
function excerpts(query, hits, limit = 4) {
  const wanted = new Set(terms(query));
  const seen = new Set();
  const candidates = [];
  hits.forEach((hit, rank) => {
    for (const raw of hit.text.split(/(?<=[.!?])\s+|(?<=[。！？])|\n+/u)) {
      const sentence = raw.trim();
      if (!sentence || seen.has(sentence)) continue;
      seen.add(sentence);
      const matches = [...new Set(terms(sentence))].filter((term) => wanted.has(term)).length;
      if (matches) candidates.push({ sentence, rank, matches });
    }
  });
  return candidates.sort((a, b) => b.matches - a.matches || a.rank - b.rank).slice(0, limit);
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

function checkSource(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('This document is empty.');
  if (text.length > MAX_SOURCE_CHARS)
    throw new Error('Split this document into files of at most 500,000 characters.');
}

function sameContent(a, b) {
  return a.name === b.name && a.text === b.text;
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
    if (!contentIndex.has(doc.name)) contentIndex.set(doc.name, new Set());
    contentIndex.get(doc.name).add(doc.text);
  }
  for (const doc of data.docs) {
    if (typeof doc?.name !== 'string') throw new Error('Every document needs a name');
    checkSource(doc.text);
    const name = doc.name.trim() || 'Untitled';
    let id = typeof doc.id === 'string' && doc.id.trim() ? doc.id : '';
    const previous = byId.get(id);
    if (previous || !id) {
      if (previous && sameContent(previous, { name, text: doc.text })) continue;
      if (!contentIndex) {
        contentIndex = new Map();
        byId.forEach(indexContent);
      }
      if (contentIndex.get(name)?.has(doc.text)) continue;
      id = newId();
    }
    if (typeof id !== 'string' || !id.trim() || byId.has(id))
      throw new Error('Could not assign unique document IDs');
    const next = { id, name, text: doc.text };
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
  scoreChunk,
  excerpts,
  normalizeSettings,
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
