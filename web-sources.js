'use strict';

function pdfPassage(row, quote) {
  const pdf = row.pdf;
  if (row.kind !== 'pdf_excerpt' || row.source !== 'pdf' || !pdf || !quote ||
    row.quote !== quote || row.snippet !== quote || row.category !== 'document' ||
    row.task !== (row.batch ? row.batch + '/' : '') + 'pdf/' + pdf.key || row.via || !Array.isArray(pdf.terms)) throw new Error();
  const numbered = pdf.ordinals !== undefined;
  for (const map of [pdf.ordinals, pdf.context_ordinals]) {
    if (map !== undefined && (!map || typeof map !== 'object' || Array.isArray(map) ||
      Object.keys(map).some((name) => !pdf.terms.includes(name)))) throw new Error();
  }
  const terms = pdf.terms.map((name) => {
    if (numbered && !Object.hasOwn(pdf.ordinals, name)) throw new Error();
    const item = { name };
    if (numbered) item.ordinals = pdf.ordinals[name];
    if (pdf.context_ordinals !== undefined && Object.hasOwn(pdf.context_ordinals, name))
      item.context = pdf.context_ordinals[name];
    return item;
  });
  return {
    ref: pdf.ref, key: pdf.key, hit: row.id, method: pdf.method, sha256: pdf.sha256,
    page: row.page, offset: pdf.offset, length: Array.from(quote).length, terms,
    ...(pdf.ocr !== undefined && { ocr: pdf.ocr }),
  };
}

// Import matching text only. Titles, URLs, suggested queries and directory
// entries are useful for navigation but cannot substitute for a passage.
function parseWebSources(input, core) {
  const docs = [];
  const review = [];
  let lines = 0;
  const unidentified = new Set();
  let legacy = false;
  let skipped = 0;
  for (const [index, line] of input
    .replace(/^\uFEFF/u, '')
    .split(/\r\n?|\n/u)
    .entries()) {
    if (!line.trim()) continue;
    lines++;
    try {
      const row = JSON.parse(line);
      if (!row || typeof row.title !== 'string' || typeof row.kind !== 'string') throw new Error();
      if (row.metadata_only !== undefined && typeof row.metadata_only !== 'boolean')
        throw new Error();
      const aggregate = !row.result_id && Array.isArray(row.sources);
      const pdfSummary = aggregate && row.pdf !== undefined;
      if (pdfSummary && (row.kind !== 'pdf_excerpt' || !row.sources.includes('pdf') ||
          !row.pdf || typeof row.pdf !== 'object' || Array.isArray(row.pdf))) throw new Error();
      const reason = pdfSummary ? 'metadata' : row.kind === 'website_candidate' ? 'directory'
        : row.kind === 'outbound_link' || row.match_type === 'link_only' || row.headline || row.sitemap ? 'link'
        : row.metadata_only || row.feed?.field === 'title' ? 'metadata' : '';
      if (aggregate && row.sources.some((item) => typeof item !== 'string')) throw new Error();
      const source = {
        url: row.url,
        resultId: aggregate ? row.id : row.result_id,
        provider: aggregate ? row.sources.join(', ') : row.source,
        date: row.published,
        dateKind: row.date_kind,
      };
      // A result summary may list several batches. Only a hit has one
      // original position we can safely attach to a specific passage.
      if (!aggregate && ['collection_id', 'batch', 'original_hit', 'contribution']
        .some((key) => Object.hasOwn(row, key))) {
        // Pre-release combined files lack a cross-file report ID. Keep
        // only their own positions. A partial or mixed file is still an error.
        const missingID = !Object.hasOwn(row, 'collection_id');
        if (missingID) {
          if (typeof row.task !== 'string' || !row.task || (lines > 1 && !legacy))
            throw new Error();
          legacy = true;
          unidentified.add(row.batch);
        }
        source[missingID ? 'unidentified' : 'origin'] = {
          collection: row.collection_id,
          batch: row.batch,
          hit: row.id,
          originalHit: row.original_hit,
          change: row.contribution,
          fetchedAt: row.fetched_at,
          timeMatch: row.original_time_match,
        };
      }
      if (legacy && !source.unidentified) throw new Error();
      if (row.feed !== undefined) {
        source.feed = {
          ...row.feed,
          // Older standalone feeds had an ID but no derived comparison.
          ref: row.feed.ref === undefined && !source.origin ? row.feed.id : row.feed.ref,
          partial: row.feed.partial_text,
          unread: row.feed.unread_content,
        };
      }
      if (row.headline !== undefined) {
        source.headline = { ...row.headline, status: row.headline.read_status, url: row.via };
      }
      if (row.sitemap !== undefined) {
        source.sitemap = {
          ...row.sitemap, status: row.sitemap.read_status, url: row.via,
          newsPublished: row.sitemap.news_published,
        };
      }
      if (!aggregate && ['window', 'window_id', 'window_change', 'window_match']
        .some((key) => Object.hasOwn(row, key))) {
        source.window = {
          ...row.window,
          id: row.window_id,
          dateKind: row.window.date_kind,
          change: row.window_change,
          match: row.window_match,
        };
      }
      const snippet = reason ? '' : (row.snippet ?? '').trim();
      const quote = reason || aggregate ? '' : (row.quote ?? '').trim();
      if (pdfSummary) {
        // One representative snippet can hide different pages, input
        // editions and OCR readings. A summary never authenticates a quote.
        source.pdfSummary = true;
        delete source.date;
        delete source.dateKind;
      } else if (!aggregate && (row.pdf !== undefined || row.kind === 'pdf_excerpt')) {
        source.pdf = pdfPassage(row, quote);
      }
      // Keep older saved evidence IDs stable when no channel or round is attached.
      if (source.origin || source.unidentified || source.feed || source.window || source.pdf || (!quote && !snippet))
        source.publisher = row.publisher;
      if (!quote && !snippet) {
        const ref = core.reviewSource(source);
        review.push({
          line: index + 1,
          reason: reason || 'metadata',
          name: row.title.trim() || new URL(ref.url).host,
          source: ref,
        });
        skipped++;
        continue;
      }
      function add(text, kind) {
        core.checkSource(text);
        const web = core.normalizeWeb({
          ...source,
          kind,
          locator: kind === 'snippet' ? undefined : row.locator,
        }, text);
        const name = row.title.trim() || new URL(web.url).host;
        // A stable hint for repeat imports. mergeWorkspace always compares
        // full content and metadata before treating a collision as a copy.
        const id =
          'web-' + web.resultId + '-' + core.hash(JSON.stringify([name, text, web])).toString(36);
        docs.push({ id, name, text, web });
      }
      if (quote) add(quote, row.kind === 'page_excerpt' || source.pdf?.method === 'publisher' ? 'excerpt' : 'supplied');
      if (snippet && snippet !== quote) add(snippet, 'snippet');
    } catch {
      throw new Error(
        'Cannot import line ' +
          (index + 1) +
          '. Choose hits.jsonl or results.jsonl from Wide Web Search.',
      );
    }
  }
  if (!lines) throw new Error('The search file is empty.');
  if (legacy && unidentified.size < 2)
    throw new Error('Cannot import line 1. Missing report ID or incomplete legacy report.');
  return { version: 1, docs, review, lines, skipped, legacy };
}

if (typeof module !== 'undefined' && module.exports) module.exports = parseWebSources;
if (typeof globalThis !== 'undefined') globalThis.parseWebSources = parseWebSources;
