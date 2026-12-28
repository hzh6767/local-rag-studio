'use strict';

// Import matching text only. Titles, URLs, suggested queries and directory
// entries are useful for navigation but cannot substitute for a passage.
function parseWebSources(input, core) {
  const docs = [];
  let lines = 0;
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
      if (
        ['website_candidate', 'outbound_link'].includes(row.kind) ||
        row.match_type === 'link_only'
      ) {
        skipped++;
        continue;
      }
      const aggregate = !row.result_id && Array.isArray(row.sources);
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
        source.publisher = row.publisher;
        source.origin = {
          collection: row.collection_id,
          batch: row.batch,
          hit: row.id,
          originalHit: row.original_hit,
          change: row.contribution,
          fetchedAt: row.fetched_at,
          timeMatch: row.original_time_match,
        };
      }
      const snippet = (row.snippet ?? '').trim();
      const quote = aggregate ? '' : (row.quote ?? '').trim();
      function add(text, kind) {
        core.checkSource(text);
        const web = core.normalizeWeb({
          ...source,
          kind,
          locator: kind === 'snippet' ? undefined : row.locator,
        });
        const name = row.title.trim() || new URL(web.url).host;
        // A stable hint for repeat imports. mergeWorkspace always compares
        // full content and metadata before treating a collision as a copy.
        const id =
          'web-' + web.resultId + '-' + core.hash(JSON.stringify([name, text, web])).toString(36);
        docs.push({ id, name, text, web });
      }
      if (quote) add(quote, row.kind === 'page_excerpt' ? 'excerpt' : 'supplied');
      if (snippet && snippet !== quote) add(snippet, 'snippet');
      if (!quote && !snippet) skipped++;
    } catch {
      throw new Error(
        'Cannot import line ' +
          (index + 1) +
          '. Choose hits.jsonl or results.jsonl from Wide Web Search.',
      );
    }
  }
  if (!lines) throw new Error('The search file is empty.');
  return { version: 1, docs, lines, skipped };
}

if (typeof module !== 'undefined' && module.exports) module.exports = parseWebSources;
if (typeof globalThis !== 'undefined') globalThis.parseWebSources = parseWebSources;
