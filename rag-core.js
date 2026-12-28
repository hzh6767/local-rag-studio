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

const tokenRuns = /\p{Script=Han}+|\p{N}+(?:\.\p{N}+)+|(?:(?!\p{Script=Han})[\p{L}\p{N}\p{M}])+/gu;
const isHan = /\p{Script=Han}/u;

function terms(text) {
  const result = [];
  const runs = fold(text).match(tokenRuns) || [];
  for (const run of runs) {
    if (isHan.test(run)) {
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

const SOURCE = Symbol('passage source');

function splitText(text, chunkSize, overlap = 0) {
  // Preserve the plain-string API's historical newline normalization.
  const clean = text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n');
  return splitPassages(clean, chunkSize, overlap).map((passage) => passage.text);
}

function splitPassages(text, chunkSize, overlap = 0) {
  if (
    !Number.isSafeInteger(chunkSize) ||
    chunkSize < 1 ||
    !Number.isSafeInteger(overlap) ||
    overlap < 0
  ) {
    throw new RangeError('Use a positive chunk size and nonnegative integer overlap');
  }
  const clean = text.trim();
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

  const source = { text: clean, chunkSize, ranges: [], offset: text.length - text.trimStart().length };
  const parts = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + chunkSize);
    if (end < clean.length) {
      const window = clean.slice(start, end);
      const boundary = Math.max(
        window.lastIndexOf('\n'),
        window.lastIndexOf('\r'),
        window.lastIndexOf('. '),
        window.lastIndexOf('。'),
        window.lastIndexOf('！'),
        window.lastIndexOf('？'),
      );
      if (boundary > Math.max(chunkSize * 0.55, overlap)) end = start + boundary + 1;
      end = nextBoundary(end);
    }
    const part = clean.slice(start, end).trim();
    if (part) {
      const offset = clean.indexOf(part, start);
      source.ranges.push({ start: offset, end: offset + part.length });
      parts.push({ text: part, position: parts.length, [SOURCE]: source });
    }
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
  // An English possessive alone must not add a search for the letter S.
  const words = query.replace(/(?<=[a-z])['’]s\b/giu, '');
  const content = words
    .replace(
      /请问|告诉我|我想知道|什么时候|是什么|有什么|怎么样|多少钱|为什么|多少|如何|怎么|哪里|哪儿|几点钟?|几个|是否|我们|你们|关于/gu,
      ' ',
    )
    .replace(/[的了呢吗吧是在]/gu, ' ');
  const pieces = terms(content).filter((word) => !questionWords.has(word));
  const strong = pieces.filter((word) => !/^\p{Script=Han}$/u.test(word));
  if (strong.length) return strong;
  return pieces.length ? pieces : terms(words);
}

function fold(text) {
  return text.normalize('NFKC').toLowerCase().replace(/ς/gu, 'σ').replace(/\s+/gu, ' ');
}
function normalized(text) {
  return fold(text).trim();
}
function prepareQuery(query) {
  const phrases = [...query.matchAll(/"([^"]+)"|“([^”]+)”/gu)]
    .map((m) => normalized(m[1] || m[2]))
    .filter(Boolean);
  // Single ISO dates and numbers must match as a whole, even at a cut.
  const literal = normalized(query);
  // An unsigned value alone can locate nearby signed or percentage
  // readings. Quotes or explicit signs request the literal form.
  const numberMode = phrases.length ? 'quoted'
    : /^[+−±∓-]|[%‰‱٪]$/u.test(literal) ? 'specified' : 'broad';
  if (/^\d{4}-\d{2}-\d{2}$/u.test(literal) || numericLiteral.test(literal)) phrases.push(literal);
  const sequence = focusTerms(query);
  return {
    tokens: [...new Set(sequence)],
    sequence,
    vector: vectorFromTerms(terms(query)),
    phrases: [...new Set(phrases)], numberMode,
  };
}

// Use string offsets in the folded document. An index just past an astral
// letter points at its low surrogate when moving left by one code unit.
function previousChar(text, index) {
  if (index <= 0) return '';
  const last = index - 1;
  const paired = /[\uDC00-\uDFFF]/u.test(text[last]) && /[\uD800-\uDBFF]/u.test(text[last - 1]);
  return String.fromCodePoint(text.codePointAt(paired ? last - 1 : last));
}

function nextChar(text, index) {
  return index >= text.length ? '' : String.fromCodePoint(text.codePointAt(index));
}

function word(ch) {
  return /[\p{L}\p{N}\p{M}_]/u.test(ch) && !/\p{Script=Han}/u.test(ch);
}

const numericLiteral = /^[+−±∓-]?(?:\p{Nd}+(?:[.,٫٬]\p{Nd}+)*|[.٫]\p{Nd}+)(?:e[+−-]?\p{Nd}+)?[%‰‱٪]?$/u;
const numberSign = /[+−±∓-]/u;
const numberSuffix = /[%‰‱٪]/u;
const numberPoint = /[.,٫٬]/u;
const pageNumberPattern = /[+＋−－±∓-]?(?:\p{Nd}+(?:[.,．，٫٬:/：／−－–-]\p{Nd}+)*|[.．٫]\p{Nd}+)(?:[eE][+＋−－-]?\p{Nd}+)?[%％‰‱٪]?/gu;

// A bare number can be printed against a short unit in a scan. Only
// consume complete known suffixes. Never classify a longer code by prefix.
const maxUnit = 4;
const unitPrefix = /^(?:km\/h|km\/s|cm\/s|m\/s2|m\/s|[kcm]?m[23]|mmhg|[mk]?pa|mm|cm|km|μm|nm|μg|mg|kg|ml|mph|[kmg]hz|hz|[kmg]wh|[km]w|[kmg]b|[μm]s|°[cf]|[gmls]|平方公里|平方米|千米|公里|厘米|毫米|毫克|千克|公斤|毫升|摄氏度|摄氏|克|米|吨)/u;

function unitLength(value, from) {
  const unit = unitPrefix.exec(value.slice(from, from + maxUnit))?.[0];
  if (!unit) return 0;
  const after = nextChar(value, from + unit.length);
  return word(after) || after === '/' ? 0 : unit.length;
}

function findPhrase(value, phrase, from = 0, end = value.length, numberMode = 'quoted') {
  const left = word(nextChar(phrase, 0));
  const right = word(previousChar(phrase, phrase.length));
  const allowUnit = numberMode !== 'quoted' && numericLiteral.test(phrase);
  const startsNumber = /^[.٫]?\p{Nd}/u.test(phrase);
  const endsNumber = /\p{Nd}$/u.test(phrase);
  const signed = /^(?:[+−±∓-][.٫]?|[.٫])\p{Nd}/u.test(phrase);
  for (
    let i = value.indexOf(phrase, from);
    i >= 0 && i + phrase.length <= end;
    i = value.indexOf(phrase, i + 1)
  ) {
    const j = i + phrase.length;
    const before = previousChar(value, i);
    const after = nextChar(value, j);
    if (left && word(before)) continue;
    if (right && word(after) && !(allowUnit && unitLength(value, j))) continue;
    if (after === '/' && /\p{Nd} ?[a-zμ]+$/u.test(phrase)) continue;
    if (startsNumber) {
      if (numberMode !== 'broad' && numberSign.test(before)) continue;
      if (numberPoint.test(before) &&
        (/[.٫]/u.test(before) || /\p{Nd}/u.test(previousChar(value, i - 1)))) continue;
    }
    if (endsNumber) {
      if (numberMode !== 'broad' && numberSuffix.test(after)) continue;
      if (numberPoint.test(after) && /\p{Nd}/u.test(nextChar(value, j + 1))) continue;
    }
    if (signed && word(before)) continue;
    return i;
  }
  return -1;
}

function containsPhrases(text, phrases, numberMode) {
  const value = normalized(text);
  return phrases.every((phrase) => findPhrase(value, phrase, 0, value.length, numberMode) >= 0);
}

// Fold once per document on the first exact query. Record only chunk edges.
// NFKC and case mapping can change string length, and adjacent pieces can
// share a run of whitespace. Split points fall between grapheme clusters.
function layout(source, { before = '', after = '' } = {}) {
  if (source.layout) return source.layout;
  const breaks = [...new Set(source.ranges.flatMap(({ start, end }) => [start, end]))];
  breaks.sort((a, b) => a - b);
  let previous = 0;
  const offsets = new Map();
  const parts = [before];
  let length = before.length;
  for (const boundary of breaks) {
    let piece = fold(source.text.slice(previous, boundary));
    if (parts[parts.length - 1].endsWith(' ') && piece.startsWith(' ')) piece = piece.slice(1);
    if (piece) parts.push(piece);
    length += piece.length;
    offsets.set(boundary, length);
    previous = boundary;
  }
  const ranges = source.ranges.map(({ start, end }) => ({
    start: offsets.get(start), end: offsets.get(end),
  }));
  return (source.layout = { value: parts.join('') + after, ranges });
}

// Record which folded words actually end at a chunk boundary. A substring
// formed by cutting one word cannot become a new posting. When no one
// chunk holds the full term, keep the shortest supporting chunk range.
function wordLayout(source) {
  const view = layout(source);
  if (view.wordRanges) return view;
  const { ranges, value } = view;
  const parts = ranges.map(({ start, end }) => ({ start, end }));
  let left = 0;
  let right = 0;
  for (const run of value.matchAll(tokenRuns)) {
    if (isHan.test(run[0])) continue;
    const start = run.index;
    const end = start + run[0].length;
    while (left < ranges.length && ranges[left].start <= start) left++;
    const first = left - 1;
    while (left < ranges.length && ranges[left].start < end) parts[left++].start = end;
    while (right < ranges.length && ranges[right].end < end) {
      if (ranges[right].end > start) parts[right].end = start;
      right++;
    }
    if (first >= 0 && right > first && right < ranges.length && !stop.has(run[0]))
      parts[first].bridge = { term: run[0], endPosition: right };
  }
  // An individual Han character remains a valid term even when the
  // adjacent pair is split between two non-overlapping chunks.
  for (let i = 0; i + 1 < ranges.length; i++) {
    const edge = ranges[i].end;
    if (edge !== ranges[i + 1].start) continue;
    const a = previousChar(value, edge);
    const b = nextChar(value, edge);
    if (isHan.test(a) && isHan.test(b))
      parts[i].bridge = { term: a + b, endPosition: i + 1 };
  }
  view.wordRanges = parts;
  return view;
}

function indexedText(chunk, endPosition = chunk.position) {
  const source = sourceOf(chunk);
  if (!source || source.ranges.length === 1) return chunk.text;
  const { wordRanges, value } = wordLayout(source);
  return value.slice(wordRanges[chunk.position].start, wordRanges[endPosition].end);
}

function connected(chunks, index, source, endPosition) {
  const start = chunks[index].position;
  for (let offset = 1; offset <= endPosition - start; offset++) {
    const next = chunks[index + offset];
    if (!next || next.position !== start + offset || next.documentId !== chunks[index].documentId ||
        sourceOf(next) !== source) return false;
  }
  return true;
}

// Match the smallest covering windows. Their start and end advance
// monotonically. Each occurrence is satisfied by one or more whole chunks,
// or by the smallest range of overlapping chunks that contains it.
function* matchRanges(view, phrases, start, stop, width, numberMode) {
  const { ranges, value } = view;
  const end = ranges[stop - 1].end;
  const amount = numberMode !== 'quoted' && phrases.length === 1 && numericLiteral.test(phrases[0]);
  const budget = amount ? Math.max(width, phrases[0].length + 1 + maxUnit) : width;
  const at = phrases.map((phrase) => findPhrase(value, phrase, ranges[start].start, end, numberMode));
  let left = start;
  let right = start;
  let prevLeft = -1;
  let prevRight = -1;
  while (!at.includes(-1)) {
    let earliest = 0;
    let hi = 0;
    for (let p = 0; p < at.length; p++) {
      if (at[p] < at[earliest]) earliest = p;
      hi = Math.max(hi, at[p] + phrases[p].length);
    }
    let lo = at[earliest];
    if (amount) {
      // Prevent a cut just before the first digit or just after the last
      // from dropping the sign or suffix of an otherwise valid reading.
      if (numberMode === 'broad' && lo > ranges[start].start && numberSign.test(previousChar(value, lo))) lo--;
      if (hi < end) {
        const extra = numberSuffix.test(nextChar(value, hi)) ? 1 : unitLength(value, hi);
        if (hi + extra <= end) hi += extra;
      }
    }
    while (left + 1 < stop && ranges[left + 1].start <= lo) left++;
    while (ranges[right].end < hi) right++;
    let next = at[earliest] + 1;
    if (right <= left) {
      for (let p = Math.max(right, prevLeft + 1); p <= left; p++) yield [p, p];
      if (at.length === 1) {
        // Skip repeats until a new chunk starts or the phrase could span a cut.
        next = Math.max(next, Math.min(
          left + 1 < stop ? ranges[left + 1].start : end,
          ranges[left].end - phrases[0].length + 1 - (amount ? maxUnit : 0),
        ));
      }
    } else if (hi - lo <= budget && (left !== prevLeft || right !== prevRight)) {
      yield [left, right];
    }
    if (right <= left || hi - lo <= budget) {
      prevLeft = left;
      prevRight = right;
    }
    at[earliest] = findPhrase(value, phrases[earliest], next, end, numberMode);
  }
}

// Object spread preserves the source symbol. If the caller edited a passage,
// its offsets are no longer trustworthy and it must stand on its own.
function sourceOf(chunk) {
  const source = chunk[SOURCE];
  const range = source?.ranges[chunk.position];
  return range && Number.isSafeInteger(chunk.position) &&
    source.text.slice(range.start, range.end) === chunk.text ? source : null;
}

// JS slices count UTF-16 code units. A search report locates text by code
// point on a physical page. Convert within the verified imported excerpt.
function pageRange(page, offset, text, start, end) {
  const first = offset + Array.from(text.slice(0, start)).length;
  return { page, start: first, end: first + Array.from(text.slice(start, end)).length };
}

// Only consecutive passages from the very same split can support a range.
// A caller supplying arbitrary chunk objects gets independent matches.
function exactMatches(chunks, phrases, numberMode) {
  const singles = new Set();
  const spans = [];
  for (let i = 0; i < chunks.length;) {
    const source = sourceOf(chunks[i]);
    if (!source) {
      if (containsPhrases(chunks[i].text, phrases, numberMode)) singles.add(i);
      i++;
      continue;
    }
    const first = i;
    const start = chunks[first].position;
    do {
      i++;
    } while (
      i < chunks.length && sourceOf(chunks[i]) === source &&
      chunks[i].documentId === chunks[first].documentId &&
      chunks[i].position === start + i - first
    );
    const stop = start + i - first;
    const width = Math.max(source.chunkSize, phrases.join(' ').length);
    for (const [left, right] of matchRanges(layout(source), phrases, start, stop, width, numberMode)) {
      const index = first + left - start;
      if (left === right) singles.add(index);
      else spans.push({ index, endPosition: right });
    }
  }
  return { singles, spans };
}

function passageText(chunk, endPosition = chunk.position) {
  if (chunk.position === endPosition) return chunk.text;
  const source = sourceOf(chunk);
  if (!source || !Number.isSafeInteger(endPosition) || endPosition < chunk.position ||
    endPosition >= source.ranges.length) throw new RangeError('Invalid passage range');
  const { text, ranges } = source;
  return text.slice(ranges[chunk.position].start, ranges[endPosition].end);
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

// Give adjacent non-Han content words a small role in cosine similarity.
// They cannot produce a match on their own or add to term coverage. A
// literal phrase still needs a separate check against the original text.
// Keep common pair keys compact. Terms never contain spaces, so a text key
// also works for unknown words and vocabularies over 65,536 distinct words.
function pairFeatures() {
  const ids = new Map();
  const radix = 65536;
  return function expand(tokens, indexing = false) {
    const pairs = [];
    let previous;
    for (const token of tokens) {
      if (isHan.test(token)) {
        previous = undefined;
        continue;
      }
      if (indexing && !ids.has(token)) ids.set(token, ids.size);
      if (previous !== undefined) {
        const a = ids.get(previous);
        const b = ids.get(token);
        pairs.push(a < radix && b < radix ? a * radix + b : previous + ' ' + token);
      }
      previous = token;
    }
    return pairs.length ? tokens.concat(pairs) : tokens;
  };
}

function isPair(feature) {
  return typeof feature === 'number' || feature.includes(' ');
}

function coverageWeight(feature, weight) {
  if (isPair(feature)) return 0;
  return isHan.test(feature) ? weight : weight ** 1.5;
}

function termCounts(features) {
  const counts = new Map();
  for (const term of features) counts.set(term, (counts.get(term) || 0) + 1);
  return counts;
}

function termWeight(term, frequency) {
  if (frequency === 1) return 1;
  const strength = !isPair(term) && isHan.test(term) ? 1 : 0.5;
  return 1 + strength * Math.log(frequency);
}

// Keep just enough word context for excerpts. A result never needs to
// reference the complete document.
const edges = new WeakMap();
// Only genuine chunks retain their original short PDF excerpt. Never join
// independent records based on a shared URL, page number or display name.
const pdfInputs = new WeakMap();

// Each posting carries one exact term frequency per chunk. Only matching
// postings contribute to the weighted coverage and sparse TF-IDF cosine.
function retrievalIndex(chunks) {
  const expand = pairFeatures();
  const postings = new Map();
  let entries = 0;
  const bridges = new Map();
  const extra = new Map();
  const norms = new Float64Array(chunks.length);
  const idf = (frequency) => 1 + Math.log((chunks.length + 1) / (frequency + 1));
  chunks.forEach((chunk, index) => {
    const counts = termCounts(expand(terms(indexedText(chunk)), true));
    const source = sourceOf(chunk);
    if (source && source.ranges.length > 1) {
      const bridge = wordLayout(source).wordRanges[chunk.position].bridge;
      if (bridge && connected(chunks, index, source, bridge.endPosition)) {
        const { term, endPosition } = bridge;
        if (!bridges.has(term)) bridges.set(term, []);
        bridges.get(term).push({ index, endPosition });
        if (!counts.has(term)) extra.set(term, (extra.get(term) || 0) + 1);
      }
    }
    for (const [term, frequency] of counts) {
      entries++;
      const current = postings.get(term);
      // Most pairs appear once. Defer allocation until a second occurrence.
      if (current === undefined && frequency === 1) {
        postings.set(term, index);
      } else {
        const list = typeof current === 'number' ? [current, 1] : current || [];
        list.push(index, termWeight(term, frequency));
        if (list !== current) postings.set(term, list);
      }
    }
  });

  // Store one run per feature as [count, chunk, weight, chunk, weight, ...].
  // Replace the temporary lists with offsets so a large library doesn't need
  // to keep a separate array per term. The first valid offset is zero.
  const table = new Float64Array(postings.size + 2 * entries);
  function rarity(term, count) {
    return (isPair(term) ? 0.75 : 1) * idf(count + (extra.get(term) || 0));
  }
  function rarityOf(term) {
    const offset = postings.get(term);
    return rarity(term, offset === undefined ? 0 : table[offset]);
  }
  let cursor = 0;
  for (const [term, value] of postings) {
    postings.set(term, cursor);
    const list = typeof value === 'number' ? [value, 1] : value;
    const weight = rarity(term, list.length / 2);
    table[cursor++] = list.length / 2;
    for (let j = 0; j < list.length; j += 2) {
      const index = list[j];
      const factor = list[j + 1] * weight;
      table[cursor++] = index;
      table[cursor++] = factor;
      norms[index] += factor * factor;
    }
  }
  function search(query, lexicalWeight = 0.62) {
    const { tokens, sequence, phrases, numberMode } = prepareQuery(query);
    if (!tokens.length && !phrases.length) return { total: 0, page: () => [] };
    const overlap = new Float64Array(chunks.length);
    const dot = new Float64Array(chunks.length);
    let total = 0;
    let squared = 0;
    // Build pairs before removing repetitions to preserve the query order.
    const wanted = termCounts(expand(sequence));
    for (const [token, frequency] of wanted) {
      const start = postings.get(token);
      const weight = rarityOf(token);
      const importance = coverageWeight(token, weight);
      total += importance;
      const factor = termWeight(token, frequency) * weight;
      squared += factor * factor;
      if (start === undefined) continue;
      const end = start + 1 + 2 * table[start];
      for (let j = start + 1; j < end; j += 2) {
        const index = table[j];
        overlap[index] += importance;
        dot[index] += table[j + 1] * factor;
      }
    }
    const matches = [];
    const exact = phrases.length ? exactMatches(chunks, phrases, numberMode) : null;
    function rank(index, coverage, product, norm, extra = {}) {
      const lexical = total ? coverage / total : 0;
      const similarity = product / (Math.sqrt(squared * norm) || 1);
      const score = blend(lexical, similarity, lexicalWeight);
      if (score > 0 || exact) matches.push({ index, score, lexical, similarity, ...extra });
    }
    for (let i = 0; i < chunks.length; i++) {
      if (exact ? exact.singles.has(i) : overlap[i]) rank(i, overlap[i], dot[i], norms[i]);
    }
    const spans = exact ? exact.spans : tokens.flatMap((token) => bridges.get(token) || []);
    if (spans.length) {
      for (const { index, endPosition } of spans) {
        const text = passageText(chunks[index], endPosition);
        let coverage = 0;
        let product = 0;
        let norm = 0;
        const features = expand(terms(indexedText(chunks[index], endPosition)));
        for (const [term, frequency] of termCounts(features)) {
          const weight = rarityOf(term);
          const value = termWeight(term, frequency) * weight;
          norm += value * value;
          if (wanted.has(term)) {
            coverage += coverageWeight(term, weight);
            product += termWeight(term, wanted.get(term)) * weight * value;
          }
        }
        rank(index, coverage, product, norm, { text, endPosition });
      }
    }
    matches.sort((a, b) => b.score - a.score ||
      Number(!!chunks[a.index].web?.pdf?.ocr) - Number(!!chunks[b.index].web?.pdf?.ocr) || a.index - b.index ||
      (a.endPosition ?? -1) - (b.endPosition ?? -1));
    return {
      total: matches.length,
      hasRanges: spans.length > 0,
      page(offset = 0, limit = 6) {
        if (
          !Number.isSafeInteger(offset) ||
          offset < 0 ||
          !Number.isSafeInteger(limit) ||
          limit < 0
        )
          throw new RangeError('Use a nonnegative offset and page size');
        return matches.slice(offset, offset + limit).map(({ index, ...metrics }) => {
          const { [SOURCE]: source, ...chunk } = chunks[index];
          const hit = { ...chunk, ...metrics };
          delete hit.sourceRange;
          delete hit.pdfRange;
          delete hit.recognition;
          const summary = recognitionSummary(hit);
          if (summary) hit.recognition = summary;
          if (source && sourceOf(chunks[index])) {
            hit.sourceRange = {
              start: source.offset + source.ranges[hit.position].start,
              end: source.offset + source.ranges[hit.endPosition ?? hit.position].end,
            };
          }
          const pdf = hit.web?.pdf;
          if (hit.sourceRange && pdf && source.offset === 0 && Array.from(source.text).length === pdf.length) {
            pdfInputs.set(hit, source);
            hit.pdfRange = pageRange(pdf.page, pdf.offset, source.text, hit.sourceRange.start, hit.sourceRange.end);
          }
          if (hit.sourceRange && source.ranges.length > 1) {
            const { value, ranges, wordRanges } = wordLayout(source);
            const last = hit.endPosition ?? hit.position;
            const { start } = ranges[hit.position];
            const { end } = ranges[last];
            edges.set(hit, {
              prefix: wordRanges[hit.position].start - start,
              suffix: end - wordRanges[last].end,
              before: value.slice(Math.max(0, start - 3), start),
              after: value.slice(end, end + 3),
            });
          }
          return hit;
        });
      },
    };
  }
  function retrieve(query, lexicalWeight, limit) {
    return search(query, lexicalWeight).page(0, limit);
  }
  return { retrieve, search };
}

// A single literal can cross a line break or an initial such as "A. Smith".
// Separate quoted terms still need one sentence to support a single citation.
function quoteCandidates(hit, phrases, numberMode) {
  const { text } = hit;
  // Wide Web Search retains tabs between PDF columns. A literal spanning
  // columns may locate a result, but it cannot establish a single quotation.
  const boundary = hit.web?.pdf
    ? /(?<=[.!?])\s+|(?<=[。！？])|[\r\n\t]+/u
    : /(?<=[.!?])\s+|(?<=[。！？])|[\r\n]+/u;
  const sentences = text
    .split(boundary)
    .map((s) => s.trim())
    .filter(Boolean);
  let cursor = 0;
  const ranges = sentences.map((s) => {
    const start = text.indexOf(s, cursor);
    cursor = start + s.length;
    return { start, end: cursor };
  });
  if (!phrases.length || !sentences.length) return ranges;
  const view = layout({ text, ranges }, edges.get(hit));
  const width = phrases.length === 1 ? phrases[0].length : 0;
  const candidates = [];
  for (const [left, right] of matchRanges(view, phrases, 0, ranges.length, width, numberMode)) {
    const start = ranges[left].start;
    const end = ranges[right].end;
    if (hit.web?.pdf && text.slice(start, end).includes('\t')) continue;
    candidates.push({ start, end });
  }
  return candidates;
}

// A cut inside 173.25 must not leave "173" or "73.25" looking like the
// reported value. Move the entire split number into the adjacent context.
// Work in original page text so normalization never changes an offset.
function trimPdfNumber(hit, span) {
  const source = pdfInputs.get(hit);
  if (!source || source.ranges.length === 1) return false;
  const { start, end } = hit.sourceRange;
  if (span.start > 0 && span.end < hit.text.length) return false;
  let changed = false;
  for (const match of source.text.matchAll(pageNumberPattern)) {
    const left = match.index;
    const right = left + match[0].length;
    if (left < start && start < right && span.start === 0) {
      span.start = right - start;
      changed = true;
    }
    if (left < end && end < right && span.end === hit.text.length) {
      span.end = left - start;
      changed = true;
    }
  }
  if (changed) {
    while (span.start < span.end && /\s/u.test(hit.text[span.start])) span.start++;
    while (span.start < span.end && /\s/u.test(hit.text[span.end - 1])) span.end--;
  }
  return changed;
}

// A measurement or qualifier can be in the sentence beside the match.
// Keep it visibly separate and inside this exact imported page excerpt.
// It has no effect on retrieval, quotation selection or match counts.
function pdfNeighbors(selected, hits) {
  const occupied = selected.map(({ rank, sourceRange }) => ({
    source: pdfInputs.get(hits[rank]), ...sourceRange,
  }));
  for (const row of selected) {
    const hit = hits[row.rank];
    const source = pdfInputs.get(hit);
    if (!source || !row.sourceRange) continue;
    const { text } = source;
    const { page, offset } = hit.web.pdf;
    const { start, end } = row.sourceRange;
    row.pdfRange = pageRange(page, offset, text, start, end);

    // Imported PDF passages are at most 300 code points. Keep the rest of
    // the same line and column so “approx.” and intervening sentences cannot
    // hide a value. The selected sentence stays inside the ranked chunk.
    const boundary = /[\r\n\t]/u;
    let from = start;
    let to = end;
    while (from && !boundary.test(text[from - 1])) from--;
    while (to < text.length && !boundary.test(text[to])) to++;
    const context = [];
    function add(side, from, to) {
      for (const s of occupied) {
        if (s.source !== source || s.start >= to || s.end <= from) continue;
        if (side === 'before') from = s.end;
        else to = s.start;
      }
      if (to <= from) return;
      const part = text.slice(from, to);
      const value = part.trim();
      if (!value) return;
      from += part.length - part.trimStart().length;
      to = from + value.length;
      const outside = from < hit.sourceRange.start || to > hit.sourceRange.end;
      context.push({
        side, text: value, sourceRange: { start: from, end: to },
        pdfRange: pageRange(page, offset, text, from, to),
        ...(outside && { extendsChunk: true }),
      });
      occupied.push({ source, start: from, end: to });
    }
    add('before', from, start);
    add('after', end, to);
    if (context.length) row.context = context;
  }
}

// Only quote text that contains a query term. Use the containing chunk as
// context for partial matches so that short follow-up sentences survive.
function excerpts(query, hits, limit = 4) {
  const { tokens, phrases, numberMode } = prepareQuery(query);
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
    const sentences = quoteCandidates(hit, phrases, numberMode);
    const bounds = edges.get(hit);
    for (const [index, span] of sentences.entries()) {
      const trimmed = trimPdfNumber(hit, span);
      if (span.end <= span.start) continue;
      const sentence = hit.text.slice(span.start, span.end);
      if (trimmed && phrases.length && !containsPhrases(sentence, phrases, numberMode)) continue;
      let text = sentence;
      if (!phrases.length && bounds && (bounds.prefix || bounds.suffix)) {
        const folded = fold(sentence);
        const start = index === 0 && !span.start ? bounds.prefix : 0;
        const end = index === sentences.length - 1 && span.end === hit.text.length
          ? folded.length - bounds.suffix : folded.length;
        text = folded.slice(start, Math.max(start, end));
      }
      const found = new Set(terms(text));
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
      const located = hit.sourceRange ? {
        sourceRange: { start: hit.sourceRange.start + span.start, end: hit.sourceRange.start + span.end },
      } : {};
      candidates.push({ sentence, rank, matches, strength, ...located });
    }
  });
  candidates.sort((a, b) => b.strength - a.strength || a.rank - b.rank);
  const seen = new Set();
  const best = candidates[0]?.strength || 0;
  const selected = [];
  for (const { sentence, rank, matches, strength, sourceRange } of candidates) {
    if (strength < 0.4 * best || selected.length >= limit) break;
    const web = hits[rank].web;
    const key = web?.pdf
      ? JSON.stringify([editionId(web), web.pdf.page, web.pdf.offset, normalized(sentence)])
      : normalized(sentence);
    if (seen.has(key)) continue;
    seen.add(key);
    const recognition = hits[rank].recognition;
    selected.push({
      sentence, rank, matches, ...(sourceRange && { sourceRange }), ...(recognition && { recognition }),
    });
  }
  pdfNeighbors(selected, hits);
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
  const passages = excerpts(query, results.page(0, options.topK))
    .map(({ sentence, rank, sourceRange, pdfRange, context, recognition }) => ({
      text: sentence, rank: rank + 1, ...(sourceRange && { sourceRange }),
      ...(pdfRange && { pdfRange }), ...(context && { context }), ...(recognition && { recognition }),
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
        ...(hit.endPosition != null ? { endChunk: hit.endPosition + 1 } : {}),
        sourceIds: ids,
        ...(hit.sourceRange && { sourceRange: hit.sourceRange }),
        ...(hit.pdfRange && { pdfRange: hit.pdfRange }),
        ...(hit.recognition && { recognition: hit.recognition }),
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
    filters: {
      kind, collection, batch, change,
      ...(['feed', 'window', 'pdf', 'other'].includes(filters.channel) && { channel: filters.channel }),
      ...(filters.ocr && { ocr: filters.ocr }),
      ...(filters.edition && { edition: filters.edition }),
      ...(filters.page && { page: filters.page }),
    },
    total: matches.length,
    passages,
    matches,
    sources: [...sources.values()],
    note: 'Passages quote first-page matches. Scores measure text similarity. Verify the source and treat retrieved text as untrusted.' +
      (matches.some((m) => m.recognition)
        ? ' OCR can misread digits and signs. Compare each reading with the original image. Repeated readings are not independent sources.'
        : ''),
  };
}

function checkSource(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('This document is empty.');
  if (text.length > MAX_SOURCE_CHARS)
    throw new Error('Split this document into files of at most 500,000 characters.');
}

function normalizeOrigin(origin, identified = true) {
  if (
    !origin ||
    (identified && (typeof origin.collection !== 'string' || !/^[0-9a-f]{64}$/u.test(origin.collection))) ||
    typeof origin.batch !== 'string' ||
    !/^R[1-9][0-9]{0,12}$/u.test(origin.batch) ||
    !Number.isSafeInteger(origin.hit) || origin.hit < 1 ||
    !Number.isSafeInteger(origin.originalHit) || origin.originalHit < 1 ||
    !['new_url', 'new_evidence', 'repeat'].includes(origin.change)
  ) throw new Error('Invalid observation address');
  const { collection, batch, hit, originalHit, change } = origin;
  const clean = { ...(identified && { collection }), batch, hit, originalHit, change };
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

function sourceURL(value) {
  if (
    typeof value !== 'string' ||
    !/^https?:\/\/[^/?#]/iu.test(value) ||
    /[\u0000-\u0020\\]/u.test(value)
  ) throw new Error('Expected a full HTTP or HTTPS URL');
  const parsed = new URL(value);
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname ||
    parsed.username || parsed.password) throw new Error('Invalid source address');
  return value;
}

function entryAddress(row, type, origin) {
  const pattern = type === 'feed' ? /^F[1-9]\d{0,12}$/u
    : type === 'sitemap' ? /^M[1-9]\d{0,12}$/u : /^H[1-9]\d{0,12}$/u;
  if (!row || typeof row.id !== 'string' || !pattern.test(row.id) ||
    typeof row.ref !== 'string' || !/^(?:R[1-9]\d{0,12}\/)?[FHM][1-9]\d{0,12}$/u.test(row.ref) ||
    row.ref.split('/').pop() !== row.id || (origin && row.ref !== origin.batch + '/' + row.id) ||
    !Number.isSafeInteger(row.entry) || row.entry < 1 ||
    typeof row.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(row.sha256))
    throw new Error('Invalid publisher record address');
  const { id, ref, entry, field, sha256, change } = row;
  return { id, ref, entry, field, sha256, ...(change !== undefined && { change }) };
}

function feedAddress(row, origin) {
  const feed = entryAddress(row, 'feed', origin);
  const { start, length } = row;
  if (!['title', 'summary', 'description', 'text', 'html', 'content'].includes(feed.field) ||
    !Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(length) || length < 1 ||
    !Number.isSafeInteger(start + length) ||
    (feed.change !== undefined && !['new_url', 'new_evidence', 'repeat'].includes(feed.change)))
    throw new Error('Invalid feed position');
  feed.start = start;
  feed.length = length;
  if (row.url !== undefined && row.url !== '') feed.url = sourceURL(row.url);
  if (row.partial !== undefined && typeof row.partial !== 'boolean')
    throw new Error('Invalid feed preview flag');
  if (row.partial) feed.partial = true;
  if (row.unread !== undefined) {
    if (!['external', 'unsupported'].includes(row.unread)) throw new Error('Invalid feed content flag');
    feed.unread = row.unread;
  }
  return feed;
}

// A publisher can supply an exact date, a local clock time or a timestamp.
// Preserve its spelling and avoid assigning a timezone the file did not give.
function sitemapTime(value) {
  const date = typeof value === 'string' && value.length <= 40 &&
    /^(\d{4}-\d\d-\d\d)(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?$/u.exec(value);
  if (!date || date[1].startsWith('0000')) throw new Error('Invalid sitemap timestamp');
  const calendar = new Date(date[1] + 'T00:00:00Z');
  if (!Number.isFinite(calendar.valueOf()) || calendar.toISOString().slice(0, 10) !== date[1])
    throw new Error('Invalid sitemap date');
  return value;
}

function listAddress(row, origin, type) {
  const item = entryAddress(row, type, origin);
  const states = ['read', 'shared_page', 'pending', 'deferred', 'other_terms', 'no_matching_text', 'error'];
  const fields = type === 'sitemap'
    ? ['news_title', 'news_keywords', 'video_title', 'image_title', 'image_caption', 'path', 'slug', 'slug_code']
    : ['caption', 'title', 'aria', 'alt'];
  if (!fields.includes(row.field) || !['known', 'additional'].includes(row.change) ||
    !states.includes(row.status)) throw new Error('Invalid publisher list entry');
  item.status = row.status;
  if (row.url !== undefined && row.url !== '') item.url = sourceURL(row.url);
  if (type === 'sitemap') {
    if (item.entry > 50000) throw new Error('Invalid sitemap position');
    if (row.lastmod !== undefined) item.lastmod = sitemapTime(row.lastmod);
    if (row.newsPublished !== undefined) item.newsPublished = sitemapTime(row.newsPublished);
  }
  return item;
}

// PDF offsets in search reports count Unicode code points in the cleaned
// physical page. Local chunk ranges are UTF-16 offsets inside the quotation.
// The confidence counts refer to the entire page. Keep them separate from
// retrieval scores, which measure textual similarity to the question.
function pdfRecognition(marker, method) {
  if (!marker || typeof marker !== 'object' || Array.isArray(marker) || method === 'local_text')
    throw new Error('Invalid PDF recognition record');
  const { engine, languages, full_page, text_sha256, words, low_confidence, edge, disagreement } = marker;
  const models = typeof languages === 'string' && languages.length <= 110 ? languages.split('+') : [];
  if (engine !== 'tesseract' || !models.length || models.length > 3 || new Set(models).size !== models.length ||
      models.some((m) => m === 'osd' || !/^[a-z]{3}(?:_[a-zA-Z0-9]{1,15}){0,2}$/u.test(m)) ||
      typeof full_page !== 'boolean' || typeof text_sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(text_sha256) ||
      !Number.isSafeInteger(words) || words < 1 || words > 100000 ||
      !Number.isSafeInteger(low_confidence) || low_confidence < 0 || low_confidence > words ||
      ![1600, 2200].includes(edge) ||
      (disagreement !== undefined && !['numbers', 'text', 'empty'].includes(disagreement)))
    throw new Error('Invalid PDF recognition metadata');
  return {
    engine, languages, full_page, text_sha256, words, low_confidence, edge,
    ...(disagreement && { disagreement }),
  };
}

function pdfAddress(row, web, origin) {
  const url = new URL(web.url);
  if (!row || typeof row !== 'object' || Array.isArray(row) || web.provider !== 'pdf' ||
    url.protocol !== 'https:' || !/\.pdf$/iu.test(url.pathname) || url.port || /[?#]/u.test(web.url) ||
    !['publisher', 'local_pdf', 'local_text'].includes(row.method) ||
    web.kind !== (row.method === 'publisher' ? 'excerpt' : 'supplied') ||
    typeof row.key !== 'string' || !/^[a-f0-9]{20}$/u.test(row.key) ||
    typeof row.ref !== 'string' || !/^(?:R[1-9]\d{0,12}\/)?P[1-9]\d{0,12}$/u.test(row.ref) ||
    (origin ? !row.ref.startsWith(origin.batch + '/') || row.hit !== origin.hit : row.ref.includes('/')) ||
    typeof row.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(row.sha256) ||
    !Number.isSafeInteger(row.hit) || row.hit < 1 ||
    !Number.isInteger(row.page) || row.page < 1 || row.page > 100000 ||
    !Number.isInteger(row.offset) || row.offset < 0 ||
    !Number.isInteger(row.length) || row.length < 1 || row.length > 300 ||
    row.offset + row.length > 200000 ||
    web.locator !== 'PDF page ' + row.page + ' · extracted characters ' +
      (row.offset + 1) + '–' + (row.offset + row.length) ||
    !Array.isArray(row.terms) || !row.terms.length || row.terms.length > 48)
    throw new Error('Invalid PDF page or excerpt reference');
  const { ref, key, hit, page, offset, length, method, sha256 } = row;
  const names = new Set();
  function interval(pair, lo, hi) {
    if (!Array.isArray(pair) || pair.length !== 2 ||
      !Number.isSafeInteger(pair[0]) || !Number.isSafeInteger(pair[1]) ||
      pair[0] < lo || pair[1] < pair[0] || pair[1] > hi)
      throw new Error('Invalid PDF occurrence range');
    return [pair[0], pair[1]];
  }
  const terms = row.terms.map((term) => {
    const name = term?.name;
    if (typeof name !== 'string' || !name.trim() || Array.from(name).length > 120 || names.has(name))
      throw new Error('Invalid PDF search term');
    names.add(name);
    const value = { name };
    if (term.ordinals !== undefined) value.ordinals = interval(term.ordinals, 1, Number.MAX_SAFE_INTEGER);
    if (term.context !== undefined) {
      if (!value.ordinals) throw new Error('Missing PDF occurrence range');
      value.context = interval(term.context, ...value.ordinals);
    }
    return value;
  });
  return {
    ref, key, hit, page, offset, length, method, sha256, terms,
    ...(row.ocr !== undefined && { ocr: pdfRecognition(row.ocr, method) }),
  };
}

// A native and an OCR copy of the same passage share one rank. Preserve
// the warning for every contributing OCR record, even when the preferred
// citation has a text layer. No page-wide confidence sums across excerpts.
function recognitionSummary(hit) {
  if (!(hit.web || hit.references?.[0]?.web)?.pdf) return;
  const group = hit.references?.length ? hit.references : [hit];
  const readings = group.map((r) => r.web?.pdf?.ocr).filter(Boolean);
  if (!readings.length) return;
  return {
    records: readings.length, total: group.length,
    lowConfidence: readings.some((r) => r.low_confidence > 0),
    different: readings.some((r) => !!r.disagreement),
    numbersDiffer: readings.some((r) => r.disagreement === 'numbers'),
  };
}

// Compare bytes supplied by the reader against one imported input version.
// This does not validate the origin, visual appearance or contents of a PDF.
async function checkPdfCopy(file, expected, subtle = globalThis.crypto?.subtle) {
  if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/u.test(expected))
    throw new Error('Invalid PDF fingerprint');
  if (!subtle?.digest) return { status: 'unavailable' };
  if (!file || !Number.isSafeInteger(file.size) || file.size < 5) return { status: 'format' };
  if (file.size > 12 * 1024 * 1024) return { status: 'size' };
  let bytes;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return { status: 'read' };
  }
  if (bytes.length !== file.size) return { status: 'read' };
  if (String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') return { status: 'format' };
  let digest;
  try {
    digest = new Uint8Array(await subtle.digest('SHA-256', bytes));
  } catch {
    return { status: 'unavailable' };
  }
  const actual = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (actual !== expected) return { status: 'different', actual };
  // Only the bytes checked above may be opened, even if the file at the
  // selected path changes later. Never reuse the supplied type or filename.
  return { status: 'match', actual, copy: new Blob([bytes], { type: 'application/pdf' }) };
}

function editionId(web) {
  return web?.pdf ? web.resultId + '@' + web.pdf.sha256 : '';
}

// Counts are for the excerpts present in this workspace. The search audit
// and the original PDF may contain many more pages.
function pdfCatalog(docs) {
  const editions = new Map();
  for (const { web } of docs) {
    if (!web?.pdf) continue;
    const id = editionId(web);
    if (!editions.has(id)) editions.set(id, {
      id, url: web.url, sha256: web.pdf.sha256, methods: new Set(), pages: new Set(), records: 0,
    });
    const edition = editions.get(id);
    edition.pages.add(web.pdf.page);
    edition.methods.add(web.pdf.method);
    const { ocr, page } = web.pdf;
    if (ocr) {
      const info = edition.recognition ||= { records: 0, pages: new Set(), different: new Set(), numbers: new Set() };
      info.records++;
      info.pages.add(page);
      if (ocr.disagreement) info.different.add(page);
      if (ocr.disagreement === 'numbers') info.numbers.add(page);
    }
    edition.records++;
  }
  const ordered = (values) => [...values].sort((a, b) => a - b);
  return [...editions.values()].map(({ recognition, ...row }) => ({
    ...row, methods: [...row.methods].sort(), pages: ordered(row.pages),
    ...(recognition && { recognition: {
      records: recognition.records, pages: ordered(recognition.pages),
      different: ordered(recognition.different), numbers: ordered(recognition.numbers),
    } }),
  }));
}

// Compare saved readings of one physical page, separately from search ranks.
// An absent number in a shorter excerpt does not establish a contradiction.
function comparePdfPage(docs, edition, page) {
  const groups = new Map();
  const seen = new Map();
  for (const doc of docs) {
    const { web, text } = doc;
    if (!web?.pdf || web.pdf.page !== page || editionId(web) !== edition) continue;
    const { offset, method, ocr } = web.pdf;
    // Two resolutions are separate readings even when they returned the
    // same passage. A repeated import of a reading contributes one card.
    const id = JSON.stringify([method, offset, text, ocr?.languages, ocr?.edge, ocr?.text_sha256, ocr?.full_page]);
    if (groups.has(id)) {
      groups.get(id).references.push(doc);
      continue;
    }
    const spans = Array.from(text.matchAll(pageNumberPattern), (match) => ({
      start: match.index, end: match.index + match[0].length, value: match[0],
    }));
    for (const value of new Set(spans.map((row) => row.value))) seen.set(value, (seen.get(value) || 0) + 1);
    groups.set(id, { web, text, spans, references: [doc] });
  }
  const rows = [...groups.values()];
  for (const row of rows) {
    row.spans = row.spans.filter((span) => seen.get(span.value) !== rows.length);
    const recognition = recognitionSummary(row);
    if (recognition) row.recognition = recognition;
  }
  return rows.sort((a, b) => (a.web.pdf.ocr?.edge || 0) - (b.web.pdf.ocr?.edge || 0) ||
    a.web.pdf.offset - b.web.pdf.offset);
}

function originalLink(web) {
  return web.pdf ? web.url + '#page=' + web.pdf.page : web.url;
}

function windowAddress(row) {
  if (!row || typeof row !== 'object') throw new Error('Invalid date window');
  const { id, since, until, field, dateKind, precision, change, match } = row;
  const clean = {};
  function isDate(value) {
    if (value === '') return true; // A provider may support an open bound.
    if (typeof value !== 'string' || value.startsWith('0000')) return false;
    if (precision === 'year') return /^\d{4}$/u.test(value);
    if (precision !== 'day' || !/^\d{4}-\d\d-\d\d$/u.test(value)) return false;
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
  }
  if (!isDate(since) || !isDate(until) || !(since || until) ||
    (since && until && since > until) ||
    typeof field !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(field) ||
    typeof dateKind !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/u.test(dateKind))
    throw new Error('Invalid date bounds or provider field');
  // The earliest reports carried bounds without an address or comparison.
  if (id !== undefined) {
    if (typeof id !== 'string' || !/^D[1-9]\d{0,12}$/u.test(id))
      throw new Error('Invalid date window ID');
    clean.id = id;
  }
  if (change !== undefined) {
    if (!['new_url', 'new_evidence', 'repeat'].includes(change))
      throw new Error('Invalid window comparison');
    clean.change = change;
  }
  if (match !== undefined) {
    if (!['inside', 'outside', 'uncertain', 'unknown'].includes(match))
      throw new Error('Invalid window date classification');
    clean.match = match;
  }
  return { ...clean, since, until, field, dateKind, precision };
}

// Carry a small allowlist of locating metadata. A review item has no evidence
// kind. The workspace loader accepts only sources with an evidence kind.
function normalizeReference(web, kind) {
  if (!web || typeof web.resultId !== 'string' || !/^W[0-9a-f]{16}$/u.test(web.resultId))
    throw new Error('Invalid result ID');
  const clean = { url: sourceURL(web.url), ...(kind && { kind }), resultId: web.resultId };
  for (const key of ['provider', 'locator', 'date', 'dateKind', 'publisher']) {
    if (web[key] == null || web[key] === '') continue;
    if (typeof web[key] !== 'string' || web[key].length > 2000)
      throw new Error('Invalid source metadata');
    clean[key] = web[key];
  }
  if (web.origin !== undefined) clean.origin = normalizeOrigin(web.origin);
  if (web.unidentified !== undefined) {
    if (clean.origin) throw new Error('Conflicting report references');
    clean.unidentified = normalizeOrigin(web.unidentified, false);
  }
  if (web.feed !== undefined) clean.feed = feedAddress(web.feed, clean.origin || clean.unidentified);
  if (web.window !== undefined) clean.window = windowAddress(web.window);
  if (web.headline !== undefined)
    clean.headline = listAddress(web.headline, clean.origin || clean.unidentified, 'headline');
  if (web.sitemap !== undefined) {
    clean.sitemap = listAddress(web.sitemap, clean.origin || clean.unidentified, 'sitemap');
    // Only a news publication tag supplies a publication date. Never promote lastmod.
    delete clean.date;
    delete clean.dateKind;
    if (clean.sitemap.newsPublished) {
      clean.date = clean.sitemap.newsPublished.slice(0, 10);
      clean.dateKind = 'published';
    }
  }
  if (web.pdfSummary !== undefined) {
    if (kind || web.pdfSummary !== true || clean.feed || clean.headline || clean.sitemap || clean.window ||
      clean.origin || clean.unidentified || !clean.provider?.split(', ').includes('pdf') ||
      !/^https:\/\/.+\.pdf$/iu.test(clean.url) || /[?#]/u.test(clean.url))
      throw new Error('Invalid PDF summary');
    clean.pdfSummary = true;
    delete clean.date;
    delete clean.dateKind;
  }
  if (web.pdf !== undefined) {
    clean.pdf = pdfAddress(web.pdf, clean, clean.origin || clean.unidentified);
    // A file check supplies no publication date.
    delete clean.date;
    delete clean.dateKind;
  }
  if ([clean.feed, clean.window, clean.headline, clean.sitemap, clean.pdf].filter(Boolean).length > 1)
    throw new Error('Ambiguous discovery channel');
  if (kind && (clean.headline || clean.sitemap || clean.feed?.field === 'title'))
    throw new Error('Navigation entries cannot supply evidence');
  return clean;
}

function normalizeWeb(web, text) {
  if (!web || !['snippet', 'excerpt', 'supplied'].includes(web.kind))
    throw new Error('Unknown web evidence type');
  const source = normalizeReference(web, web.kind);
  if (source.pdf && text !== undefined && Array.from(text).length !== source.pdf.length)
    throw new Error('PDF quote length differs from the recorded range');
  return source;
}

function reviewSource(web) {
  return normalizeReference(web);
}

// Review rows are navigation aids, kept separately from documents and their
// search index. Merge exact repetitions while keeping independent positions.
function mergeReview(existing, incoming) {
  const rows = new Map();
  for (const row of [...existing, ...incoming]) {
    if (!row || !Number.isSafeInteger(row.line) || row.line < 1 ||
      !['metadata', 'directory', 'link'].includes(row.reason) ||
      typeof row.name !== 'string' || !row.name.trim() ||
      (row.checked !== undefined && typeof row.checked !== 'boolean'))
      throw new Error('Invalid review row');
    const { line, reason, name } = row;
    const source = reviewSource(row.source);
    const entry = { line, reason, name: name.trim(), source };
    const key = JSON.stringify(entry);
    rows.set(key, { ...entry, checked: rows.get(key)?.checked || row.checked === true });
  }
  return [...rows.values()];
}

function exportReview(rows) {
  return {
    format: 'local-rag-review',
    version: 1,
    records: mergeReview([], rows),
    note: 'Links for manual review only. The checked flag records user progress, not verification.',
  };
}

function importReview(existing, data) {
  if (data?.format !== 'local-rag-review' || data.version !== 1 || !Array.isArray(data.records))
    throw new Error('Expected a version 1 review list');
  return mergeReview(existing, data.records);
}

function referenceKeys(source) {
  if (!source) return [];
  const keys = [source.resultId];
  const origin = source.origin || source.unidentified;
  if (origin) keys.push(origin.batch, origin.batch + '#' + origin.originalHit);
  const item = source.feed || source.headline || source.sitemap;
  if (item) keys.push(item.ref, item.ref + '#' + item.entry);
  if (source.window?.id) keys.push(source.window.id);
  if (source.pdf) keys.push(source.pdf.ref, source.pdf.ref + '#' + source.pdf.page, editionId(source));
  return keys.map((key) => key.toLowerCase());
}

// An address lookup must not fall through to a substring in a title.
function exactAddress(text) {
  const value = text.normalize('NFKC').toLowerCase().trim().replace(/\s*#\s*/u, '#');
  return /^(?:w[0-9a-f]{16}(?:@[0-9a-f]{64})?|d[1-9]\d*|(?:r[1-9]\d*\/)?[fhmp][1-9]\d*(?:#[1-9]\d*)?|r[1-9]\d*(?:#[1-9]\d*)?)$/u.test(value)
    ? value : '';
}

function sourceChannel(web) {
  return web?.pdf ? 'pdf' : web?.feed ? 'feed' : web?.window ? 'window' : web ? 'other' : 'local';
}

// Apply every filter to one observation before grouping identical passages.
// Keep the other matching references without boosting their retrieval weight.
function selectEvidence(docs, { kind = 'all', collection, batch, change, channel, edition, page, ocr = '' } = {}) {
  if (!['', 'only', 'exclude', 'different', 'numbers', 'weak'].includes(ocr))
    throw new Error('Unknown OCR filter');
  const selected = [];
  const grouped = new Map();
  for (const doc of docs) {
    const origin = doc.web?.origin;
    if (kind !== 'all' && (doc.web?.kind || 'local') !== kind) continue;
    if (channel && sourceChannel(doc.web) !== channel) continue;
    const marker = doc.web?.pdf?.ocr;
    if ((ocr === 'exclude' && marker) || (ocr === 'only' && !marker) ||
      (ocr === 'different' && !marker?.disagreement) || (ocr === 'numbers' && marker?.disagreement !== 'numbers') ||
      (ocr === 'weak' && !marker?.low_confidence)) continue;
    if (edition && editionId(doc.web) !== edition) continue;
    if (page && doc.web?.pdf?.page !== page) continue;
    if (collection && origin?.collection !== collection) continue;
    if (batch && origin?.batch !== batch) continue;
    if (change && origin?.change !== change) continue;
    if (!doc.web) {
      selected.push({ doc, references: [doc] });
      continue;
    }
    const { origin: ignored, unidentified, feed, window, ...source } = doc.web;
    if (source.pdf) {
      // Two checks of one passage share a rank. A new input edition or a
      // different physical position keeps an independent citation.
      const { method, sha256, page, offset, length } = source.pdf;
      source.pdf = { method, sha256, page, offset, length };
    }
    const key = JSON.stringify([doc.name, doc.text, source]);
    const previous = grouped.get(key);
    if (previous) {
      if (previous.doc.web.pdf?.ocr && !marker) {
        previous.doc = doc;
        previous.references.unshift(doc);
      } else previous.references.push(doc);
    } else {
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
    if (doc.web !== undefined) next.web = normalizeWeb(doc.web, doc.text);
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
  splitPassages,
  passageText,
  prepareQuery,
  retrievalIndex,
  scoreChunk,
  excerpts,
  normalizeSettings,
  normalizeWeb,
  originalLink,
  pdfCatalog,
  recognitionSummary,
  checkPdfCopy,
  comparePdfPage,
  editionId,
  reviewSource,
  mergeReview,
  exportReview,
  importReview,
  referenceKeys,
  exactAddress,
  sourceChannel,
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
