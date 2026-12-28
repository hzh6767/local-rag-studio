'use strict';

const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const portable = require('../scripts/package.cjs');

const chrome = process.env.CHROME_BIN ||
  (process.env.GITHUB_ACTIONS && process.platform === 'linux' ? 'google-chrome' : '');
if (!chrome) {
  console.log('Set CHROME_BIN to include the offline browser tests.');
  process.exit(0);
}

// No remote requests, dependency installation or pre-existing browser profile.
// Run the standalone build inside a frame so even 320px is the actual viewport.
async function exercise(width) {
  let count = 0;
  function check(ok, why) {
    if (!ok) throw new Error(why);
    count++;
  }
  const $ = (q) => {
    const node = document.querySelector(q);
    if (!node) throw new Error('Missing ' + q);
    return node;
  };
  const click = (selector) => $(selector).click();
  const set = (selector, value, type = 'input') => {
    $(selector).value = value;
    $(selector).dispatchEvent(new Event(type, { bubbles: true }));
  };
  const select = (selector, value) => set(selector, value, 'change');
  const ask = (value) => {
    set('#query', value);
    click('#ask');
  };
  const fit = () => {
    check(window.innerWidth === width, 'Frame width');
    check(document.documentElement.scrollWidth <= width + 1, 'Horizontal scrolling');
  };
  if (document.documentElement.lang.startsWith('zh')) click('#language');
  fit();
  const collection = 'a1'.repeat(32);
  const result = 'W0123456789abcdef';
  const base = {
    title: 'Station',
    kind: 'search_result',
    source: 'manual',
    result_id: result,
    url: 'https://example.org/station',
    collection_id: collection,
    batch: 'R1',
    contribution: 'new_url',
    snippet: 'The wind speed was 6.5 m/s.',
    id: 1,
    original_hit: 1,
  };
  const rows = [
    base,
    { ...base, batch: 'R2', id: 2, contribution: 'new_evidence',
      snippet: 'Revised wind speed was 7.2 m/s.' },
    { ...base, batch: 'R2', id: 3, original_hit: 10, contribution: 'repeat' },
  ];
  function paste(items) {
    set('#web-text', items.map((row) => JSON.stringify(row)).join('\n'));
    click('#add-web-text');
  }
  const jump = $('[data-jump="query"]');
  check(!jump.getClientRects().length, 'No shortcut before sources are added');
  check($('#origin-controls').hidden, 'Initial controls are hidden');
  check($('#export-matches').disabled, 'Nothing to export before searching');
  paste(rows);
  check($('#web-status').textContent.includes('3 rows · 3 added'), 'Imported 3 records');
  check($('#chunk-count').textContent === '2', 'Repeat is indexed once');
  check(!$('#origin-controls').hidden, 'Origin controls are shown');
  check(Boolean(jump.getClientRects().length) === (width <= 980), 'One-column search shortcut');
  if (width <= 980) {
    jump.click();
    check(document.activeElement === $('#query'), 'Skip imports on a narrow screen');
    click('[data-jump="file-input"]');
    check(document.activeElement === $('#file-input'), 'Return to imports');
  }
  fit();
  ask('6.5');
  check($('.origin-list summary').textContent.startsWith('2 '), 'Two origins for one passage');
  select('#round-scope', collection + '/R1');
  select('#change-scope', 'repeat');
  check($('#chunk-count').textContent === '0', 'Filters must match the same observation');
  select('#round-scope', collection + '/R2');
  check($('#answer').textContent.includes('R2 #10'), 'Repeat is traceable to its original address');
  select('#change-scope', 'new_evidence');
  ask('"7.2 m/s"');
  check($('#answer').textContent.includes('R2 #1'), 'Revised passage');
  check(!$('#export-matches').disabled, 'Matching passages can be exported');
  check($('#hits .origin-line').textContent.includes('Combined #2'), 'Combined position');
  click('.citation');
  check($('mark[aria-current]').textContent.includes('7.2 m/s'), 'Highlight cited passage');
  check($('#hits .source-link').href === base.url, 'Publisher URL');
  click('#language');
  check(document.documentElement.lang === 'zh-CN', 'Chinese interface');
  check($('#ask').textContent === '搜索', 'Localized search button');
  check($('mark[aria-current]').textContent.includes('7.2 m/s'), 'Keep the highlighted citation');
  check($('#query').value === '"7.2 m/s"', 'Question retained');
  check($('#web-status').textContent.includes('新增 3 份资料'), 'Import counts translated');
  check($('#answer').textContent.includes('搜索摘要 · R2 #1'), 'Chinese answer label');
  check($('#answer').textContent.includes('Revised wind speed'), 'No translation of source text');
  check($('#hits .origin-line').textContent.includes('合并后 #2'), 'Chinese source position');
  check($('#change-scope').value === 'new_evidence', 'Change filter retained');
  check($('#round-scope').value === collection + '/R2', 'Selected round retained');
  fit();
  click('[data-view="overview"]');
  check(document.querySelectorAll('.round-card').length === 2, 'Summary covers all rounds');
  check($('.round-card button').textContent.includes('新网址'), 'Translated overview');
  click('.round-card:last-child button:last-child');
  check($('#view-ask').classList.contains('active'), 'Overview opens search');
  check($('#change-scope').value === 'repeat', 'Overview selects repeats');
  check($('#chunk-count').textContent === '1', 'One repeated observation');
  select('#change-scope', 'new_evidence');
  click('#language');
  check($('#ask').textContent === 'Search', 'Return to English');
  fit();
  click('#hits .compare');
  check($('#library-count').textContent === '3 of 3 sources', 'Compare across all rounds');
  check($('#filter-docs').value === result, 'Result filter in the library');
  set('#filter-docs', 'R2 #1');
  check($('#library-count').textContent === '1 of 3 sources', 'Exact address excludes R2 #10');
  check($('#library-docs .doc:not([hidden])').textContent.includes('7.2'), 'Correct original');
  fit();
  click('[data-view="ask"]');
  click('#hits .context');
  check($('details[open] .chunk-view').textContent.includes('7.2 m/s'), 'Library context');
  click('#language');
  check($('details[open] .chunk-view').textContent.includes('7.2 m/s'), 'Keep the open source');
  check($('#library-docs details[open] summary').textContent === '查看片段', 'Translate chunk viewer');
  click('#language');
  click('[data-view="ask"]');
  paste(rows);
  check($('#web-status').textContent.includes('0 added'), 'Reimport adds no duplicates');
  check($('#round-scope').value.endsWith('/R2'), 'Keep scope after a no-op');
  paste([{ ...base, original_hit: -1 }]);
  check($('#web-status').textContent.includes('line 1'), 'Show a malformed address');
  check($('#chunk-count').textContent === '1', 'No partial import');
  select('#round-scope', '');
  select('#change-scope', '');
  set('#top-k', 1);
  ask('wind speed');
  click('#next-page');
  check($('.hit').id === 'evidence-1', 'Second page');
  const second = $('.hit p').textContent;
  set('#query', 'unsubmitted text');
  click('#language');
  check($('.hit').id === 'evidence-1', 'Keep the second page');
  check($('.hit p').textContent === second, 'Same passage on the second page');
  check($('#query').value === 'unsubmitted text', 'Preserve a draft question');
  check($('#match-query').textContent === 'wind speed', 'Retain the displayed query');
  click('#language');
  click('#previous-page');
  check($('.hit').id === 'evidence-0', 'Previous page after changing language');
  ask('6.5');
  $('.origin-list').open = true;
  click('#language');
  check($('.origin-list').open, 'Keep the expanded records');
  click('#language');
  click('#sample');
  select('#source-scope', 'local');
  check($('#origin-controls').hidden, 'Hide inapplicable filters');
  check($('#chunk-count').textContent === '1', 'Keep local sources');
  ask('privacy');
  check($('#answer').textContent.includes('local-rag-guide.md'), 'Local citations still work');
  fit();
  set('#chunk-size', 180);
  set('#overlap', 0);
  const note = 'e'.repeat(173) + ' lunar station. ' + 'f'.repeat(167) + ' APIary.';
  set('#paste', note);
  click('#add-note');
  ask('"lunar station"');
  check($('#match-count').textContent === '1–1 of 1 matching passage', 'One continuous result');
  check($('.hit strong').textContent.endsWith('chunk 1–2'), 'Evidence has a range');
  check($('.citation').textContent.endsWith('#1–2'), 'Cite both chunks');
  check(getComputedStyle($('#docs .doc')).contentVisibility !== 'auto',
    'Measure the first source before scrolling to a citation');
  check(getComputedStyle($('.hit')).contentVisibility !== 'auto',
    'Lay out a full page of hits before navigating to evidence');
  click('.citation');
  check($('mark[aria-current]').textContent.includes('lunar station.'), 'Highlight the original phrase');
  click('.context');
  const view = 'details[open] .chunk-view';
  check($(view).textContent === note.slice(0, 360), 'Inspect both chunks in context');
  check($('details[open] .chunk-pages span').textContent === '1–2 of 3', 'Library has a range');
  click('#language');
  check($(view).textContent === note.slice(0, 360), 'Keep the range when changing language');
  check($('details[open] .chunk-pages span').textContent === '1–2 / 3', 'Translate the range');
  click('details[open] .chunk-pages button:last-child');
  check($(view).textContent === 'ary.', 'Skip past both inspected chunks');
  click('#language');
  click('[data-view="ask"]');
  ask('"API"');
  check($('#match-count').textContent === '1–1 of 1 matching chunk' &&
    $('.hit strong').textContent.includes('local-rag-guide.md'), 'Only the sample has a whole word API');
  fit();
  const fresh = {
    url: 'https://example.org/antarctic', result_id: 'W2222333344445555', publisher: 'Snow station',
    source: 'feed/json', kind: 'feed_entry', title: 'Snow station', snippet: 'xtelescope. telescope.',
  };
  const feed = {
    id: 'F1', ref: 'F1', entry: 1, field: 'text', sha256: collection,
    change: 'new_url', start: 0, length: fresh.snippet.length,
  };
  const windowRow = {
    ...fresh, source: 'hn', kind: 'search_result', snippet: 'New telescope data.',
    window: { since: '2024-04-01', until: '2024-04-02', field: 'created_at_i',
      date_kind: 'submitted', precision: 'day' },
    window_id: 'D2', window_match: 'inside', window_change: 'new_url',
  };
  const linkRows = Array.from({ length: 18 }, (_, i) => ({
    ...fresh, snippet: '', source: 'publisher/links', kind: 'outbound_link',
    title: 'Unindexed firefly H1#1 ' + (i + 1), via: 'https://example.org/news',
    headline: { id: 'H1', ref: 'H1', entry: i + 1, field: 'caption', sha256: collection,
      read_status: i ? 'pending' : 'shared_page', change: 'known' },
  }));
  const batch = [
    { ...fresh, feed }, { ...fresh, feed: { ...feed, entry: 10 } }, windowRow, ...linkRows,
  ];
  paste(batch);
  check($('#web-status').textContent.includes('21 rows · 3 added'), 'Separate sources and leads');
  check(!$('#channel-field').hidden, 'Show channel controls');
  select('#channel-scope', 'feed');
  check($('#chunk-count').textContent === '1', 'Group identical feed text without losing references');
  ask('telescope');
  check($('#answer').textContent.includes('F1#1'), 'Feed address on citation');
  check($('.citation').title.endsWith('[12, 22)'), 'Exact source position');
  click('.citation');
  check($('mark[aria-current]').previousSibling.textContent === 'xtelescope. ', 'Highlight the correct occurrence');
  check($('.hit .discovery').textContent.includes('F1#1'), 'Publisher position on hit');
  fit();
  select('#channel-scope', 'window');
  check($('.hit .discovery').textContent.includes('D2'), 'Window on hit');
  check($('.hit .discovery').textContent.includes('created_at_i'), 'Provider date field');
  click('[data-view="library"]');
  set('#filter-docs', 'F1 #1');
  check($('#library-count').textContent.startsWith('1 of'), 'F1#1 must not match F1#10');
  set('#filter-docs', 'D2');
  check($('#library-count').textContent.startsWith('1 of'), 'Window lookup');
  click('[data-view="ask"]');
  select('#channel-scope', '');
  ask('firefly');
  check($('#match-count').textContent.startsWith('0 '), 'Titles in the review list cannot answer questions');
  check(!$('#show-review').hidden, 'Unindexed rows can be reviewed');
  click('#show-review');
  check($('#view-review').classList.contains('active'), 'Review shortcut');
  check(document.querySelectorAll('#review-list article').length === 16, 'Limit visible review rows');
  check($('#review-count').textContent.includes('of 18'), 'Every row remains accessible');
  check($('#review-list a').rel.includes('noreferrer'), 'Review link privacy');
  fit();
  click('#review-next');
  check(document.querySelectorAll('#review-list article').length === 2, 'Review next page');
  click('#review-list input');
  check($('#review-count').textContent.includes('1 of 18 checked'), 'Progress count');
  click('#language');
  check($('#review-list input').checked && $('#review-count').textContent.includes('17–18'), 'Preserve checks and current page');
  select('#review-progress', 'checked');
  check($('#review-list h3').textContent.endsWith('17'), 'Review progress filter');
  click('#review-reset');
  set('#review-search', 'H1 #1');
  check(document.querySelectorAll('#review-list article').length === 1, 'A label cannot impersonate an address');
  check($('#review-list .discovery').textContent.includes('同页其他地址有摘录'), 'Shared page is not a direct quote');
  set('#review-search', '');
  select('#review-reading', 'pending');
  check($('#review-count').textContent.includes('共 17 条'), 'Filter by read status');
  fit();
  click('#review-reset');
  click('#language');
  click('[data-view="ask"]');
  paste(batch);
  click('#show-review');
  check($('#review-count').textContent.includes('1 of 18 checked'), 'Repeat imports keep progress without new copies');
  click('#review-list .compare');
  check($('#view-library').classList.contains('active') &&
    $('#library-count').textContent.startsWith('3 of'), 'Inspect the indexed evidence for a link');
  fit();
  // The exported page state and the text actually present here may differ.
  click('[data-view="ask"]');
  const sitemap = { id: 'M1', ref: 'M1', entry: 1, field: 'news_title', sha256: collection,
    read_status: 'pending', change: 'known', lastmod: '2026-03-04 10:05:01',
    news_published: '2025-01-02T06:15:00+08:00' };
  const mapped = {
    ...fresh, title: 'Foxglove', via: 'https://example.org/map.xml', source: 'publisher/sitemap',
    kind: 'outbound_link', snippet: '', sitemap,
  };
  const another = {
    ...mapped, title: 'M1#1 lookalike', result_id: 'W3333444455556666', url: 'https://example.org/new',
    sitemap: { ...sitemap, entry: 10, field: 'path', news_published: undefined, read_status: 'read' },
  };
  paste([mapped, another]);
  ask('foxglove');
  check($('#match-count').textContent.startsWith('0 '), 'Sitemap matches are not answers');
  click('#show-review');
  select('#review-kind', 'sitemap');
  check(!$('#read-field').hidden, 'Show report status on map links');
  check(document.querySelectorAll('#review-list article').length === 2, 'Restrict to the map');
  set('#review-search', 'Ｍ１ #1');
  const mapLine = $('#review-list .discovery');
  check(document.querySelectorAll('#review-list article').length === 1, 'M1#1 excludes M1#10');
  check(mapLine.textContent.includes('Sitemap M1#1 · News title') && mapLine.title.endsWith(collection),
    'Show the matched field and snapshot digest');
  check(mapLine.textContent.includes('News published ' + sitemap.news_published) &&
    mapLine.textContent.includes('Last modified ' + sitemap.lastmod + ' (time zone unspecified)'),
    'Publisher clocks are independent');
  check($('#review-list a[href$="map.xml"]').referrerPolicy === 'no-referrer', 'Original map link');
  set('#review-search', 'News title');
  check(!$('#review-download').disabled, 'Find the localized match field');
  click('#language');
  check($('#review-download').disabled, 'Drop old language from the local search labels');
  set('#review-search', '新闻标题');
  check($('#review-list .discovery').textContent.includes('时区未注明'), 'Local time warning');
  check($('#review-list .availability').textContent.includes('搜索摘要'), 'Local snippet');
  fit();
  click('#language');
  set('#review-search', '');
  select('#review-evidence', 'snippet');
  check($('#review-list h3').textContent === 'Foxglove', 'Match an indexed result across channels');
  select('#review-reading', 'read');
  check($('#review-download').disabled, 'Both filters must hold on a single row');
  select('#review-evidence', 'none');
  check(!$('#review-list .discovery').textContent.includes('published'), 'Modified is not published');
  check($('#review-list .availability').textContent.includes('No text') &&
    !document.querySelector('#review-list .compare'), 'Reported read without corresponding local text');
  fit();
  click('[data-view="ask"]');
  const text = {
    ...fresh, result_id: another.result_id, url: another.url, snippet: '',
    source: 'manual', kind: 'manual', quote: 'The observatory opened at noon.',
  };
  paste([text]);
  click('#show-review');
  select('#review-evidence', 'supplied');
  check($('#review-list .availability').textContent.includes('Supplied excerpt'), 'Supplied text becomes available');
  paste([{ ...text, kind: 'page_excerpt', quote: 'The next session starts at 4 pm.' }]);
  check($('#review-download').disabled, 'A page excerpt takes priority over supplied text');
  select('#review-evidence', 'excerpt');
  check($('#review-list .availability').textContent.includes('Page excerpt'), 'Local page excerpt');
  click('#review-list .compare');
  check($('#library-count').textContent.startsWith('2 of'), 'Inspect both kinds of text');
  fit();
  // Keep every record searchable without creating an inspector per source.
  click('[data-view="ask"]');
  const reports = Array.from({ length: 96 }, (_, i) => ({
    url: 'https://example.org/sky/' + i, source: 'manual', kind: 'search_result',
    title: 'Star chart ' + (i + 1), result_id: 'Wb' + String(i).padStart(15, '0'),
    snippet: i === 91 ? 'The heliometer measures the diameter of the Sun.' : 'Instrument record ' + i,
  }));
  paste(reports);
  check(document.querySelectorAll('#docs .doc').length === 32, 'Bound the sidebar');
  check(!$('#browse-library').hidden, 'Offer the complete library');
  click('#browse-library');
  check($('#filter-docs').value === '', 'Browse opens the unfiltered list');
  check(document.querySelectorAll('#library-docs .doc').length === 32, 'Bound the library');
  set('#filter-docs', 'star chart');
  check($('#library-count').textContent.startsWith('96 of'), 'Filter all pages');
  check($('#library-page').options.length === 3, 'Three pages');
  const seen = new Set();
  for (let page = 0; page < 3; page++) {
    if (page) click('#library-next');
    for (const el of document.querySelectorAll('#library-docs .doc strong:first-child')) {
      if (el.textContent.startsWith('Star chart')) seen.add(el.textContent);
    }
    fit();
  }
  check(seen.size === 96, 'Page through all 96 distinct titles');
  check($('#library-next').disabled && $('#library-page').value === '64', 'Last complete page');
  click('#library-back');
  click('#language');
  check($('#library-page').value === '32', 'Keep library page on language change');
  click('#language');
  select('#library-page', '0');
  check($('#library-back').disabled, 'Jump to first page');
  set('#filter-docs', 'Wb000000000000091');
  check($('#library-count').textContent.startsWith('1 of') && $('#library-pages').hidden, 'Locate across pages');
  check(!$('#library-reset').hidden, 'Offer to clear the exact ID');
  click('#library-reset');
  check($('#library-reset').hidden && document.activeElement === $('#filter-docs'), 'Return to the full library');
  check(Math.abs($('#library-back').getBoundingClientRect().top - $('#library-next').getBoundingClientRect().top) < 2,
    'Keep the paging controls together on a narrow screen');
  set('#filter-docs', 'missing label');
  check($('#library-count').textContent.startsWith('0 of') && $('#library-pages').hidden, 'Empty filter');
  click('[data-view="ask"]');
  ask('"heliometer"');
  click('#hits .context');
  check($('#filter-docs').value === '' && $('#library-page').value === '64', 'Find a late source behind filters');
  check($('#library-docs details[open]').textContent.includes('diameter of the Sun'), 'Open the right passage');
  check(document.activeElement === $('#library-docs details[open] summary'), 'Give focus to the inspector');
  click('#library-back');
  click('#library-next');
  check($('#library-docs details[open]').textContent.includes('diameter of the Sun'), 'Remember inspected passage');
  set('#filter-docs', 'star chart');
  select('#library-page', '64');
  click('#library-docs .icon');
  check($('#library-count').textContent.startsWith('95 of') && $('#library-page').value === '64',
    'Preserve a later page when removing a record');
  fit();
  click('[data-view="ask"]');
  const pdfRow = (page, edition, sentence, id, ref) => {
    const key = 'a'.repeat(20);
    const url = 'https://example.org/wind-log.pdf';
    return {
      title: url, id, url, result_id: 'We012345678912345', publisher: 'example.org',
      category: 'document', source: 'pdf', kind: 'pdf_excerpt', task: 'pdf/' + key, page,
      quote: sentence, snippet: sentence, locator: 'PDF page ' + page + ' · extracted characters 1–' +
        Array.from(sentence).length,
      pdf: { key, ref, offset: 0, method: 'local_text', sha256: edition.repeat(64), terms: ['HF-27'],
        ordinals: { 'HF-27': [1, 1] }, context_ordinals: { 'HF-27': [1, 1] } },
    };
  };
  const earlier = pdfRow(1, 'a', 'HF-27 initial report 6.5 m/s.', 6, 'P1');
  const revision = pdfRow(3, 'a', 'HF-27 correction. The final reading is 7.2 m/s.', 7, 'P2');
  const revisedFile = pdfRow(3, 'b', 'HF-27 correction 8.1 m/s.', 8, 'P3');
  paste([earlier, revision, revisedFile]);
  click('[data-view="overview"]');
  check(document.querySelectorAll('#pdf-editions article').length === 2, 'PDF input editions');
  check($('#pdf-editions article').textContent.includes('1, 3'), 'Observed PDF pages');
  fit();
  click('#pdf-editions button');
  check($('#channel-scope').value === 'pdf' && $('#pdf-scope').value.endsWith('a'.repeat(64)),
    'Search selected edition');
  check($('#pdf-page').options.length === 3 && !$('#pdf-page-field').hidden, 'Retain page gaps');
  select('#pdf-page', '3');
  ask('correction');
  check($('#answer').textContent.includes('7.2') && !$('#answer').textContent.includes('8.1'),
    'Keep search inside the selected edition');
  check($('#answer').textContent.includes('P2#3'), 'PDF reference in answer');
  check($('#answer .pdf-context').textContent.includes('7.2 m/s'), 'PDF context preserves the next value');
  check(!$('#hits mark').textContent.includes('7.2 m/s'), 'Context is distinct from a direct match');
  check($('#answer .citation').textContent.includes('p. 3 · chunk 1'), 'Page and chunk are separate');
  check($('#hits .source-link').href === revision.url + '#page=3', 'Link to physical page');
  check($('#hits .source-link').referrerPolicy === 'no-referrer', 'PDF source link privacy');
  check($('#hits .pdf-origin code').textContent === revision.pdf.sha256, 'Complete input digest');
  click('#hits .pdf-origin summary');
  check($('#hits .pdf-origin').textContent.includes('occurrence #1'), 'Page occurrence');
  fit();
  click('#language');
  check($('#pdf-page').value === '3' && $('#pdf-page').selectedOptions[0].textContent.includes('第 3 页'),
    'Translate page control without resetting it');
  check($('#answer').textContent.includes('分页文字'), 'Identify transcript');
  check($('#hits .pdf-origin').open, 'Keep the PDF position open after translation');
  check($('#answer .pdf-context').textContent.includes('下文'), 'Translated adjacent sentence label');
  click('#language');
  select('#pdf-scope', $('#pdf-scope').options[2].value);
  check($('#pdf-page').value === '' && $('#answer').textContent.includes('8.1'), 'Changed PDF edition');
  select('#channel-scope', '');
  check($('#pdf-controls').hidden && !$('#pdf-scope').value && !$('#pdf-page').value,
    'Remove hidden edition and page filters');
  click('[data-view="library"]');
  set('#filter-docs', 'P2#3');
  check($('#library-count').textContent.startsWith('1 of'), 'Exact page address');
  check($('#library-docs .web-preview').textContent.includes('7.2'), 'Linked PDF text');
  click('[data-view="ask"]');
  select('#channel-scope', 'pdf');
  const chosen = $('#pdf-scope').options[1].value;
  select('#pdf-scope', chosen);
  select('#pdf-page', '3');
  click('[data-view="library"]');
  click('#library-docs .icon');
  check($('#pdf-page').value === '3' && $('#chunk-count').textContent === '0',
    'Removing the last record on page 3 does not widen search to other pages');
  check($('#export-matches').disabled && !$('#answer').textContent.includes('8.1'),
    'No automatic answer from another edition');
  set('#filter-docs', 'P1#1');
  click('#library-docs .icon');
  click('[data-view="ask"]');
  check($('#pdf-scope').value === chosen && $('#pdf-scope').selectedOptions[0].textContent.includes('No excerpts left'),
    'Empty PDF edition is still explicit');
  click('#language');
  check($('#pdf-page').selectedOptions[0].textContent.includes('已无摘录'), 'Empty page translated');
  click('#language');
  paste([pdfRow(3, 'c', 'HF-27 correction 9.9 m/s.', 9, 'P4')]);
  check($('#pdf-scope').value === chosen && $('#chunk-count').textContent === '0',
    'Importing a different input keeps the selected edition');
  paste([revision]);
  check($('#pdf-scope').value === chosen && $('#answer').textContent.includes('7.2'),
    'Reimported page resumes the same search');
  fit();
  $('#paste-web').open = true;
  set('#web-text', 'draft search records');
  select('#paste-kind', 'workspace');
  check($('#web-text').hidden && !$('#workspace-text').hidden, 'Switch from search to workspace paste');
  set('#workspace-text', '{');
  click('#add-web-text');
  check($('#workspace-text').value === '{' && $('#web-status').textContent.includes('Cannot read this workspace'),
    'Invalid workspace draft stays available');
  const saved = { version: 1, docs: [{ id: 'note-from-disk', name: 'Archive note', text: 'A recovered igneous sample.' }] };
  set('#workspace-text', '\uFEFF' + JSON.stringify(saved));
  click('#add-web-text');
  check(!$('#workspace-text').value && $('#web-status').textContent.includes('Imported 1'), 'Import pasted workspace');
  check($('#pdf-scope').value === chosen, 'A pasted workspace retains the active PDF selection');
  select('#paste-kind', 'review');
  set('#review-text', JSON.stringify(saved));
  click('#add-web-text');
  check($('#review-text').value && $('#web-status').textContent.includes('Could not load this review list'),
    'Reject a workspace in the review input');
  const incoming = { ...rows[0], title: 'Check this source', kind: 'website_candidate',
    result_id: 'Waa109876543210ab', url: 'https://example.org/archived' };
  const leads = globalThis.parseWebSources(JSON.stringify(incoming), globalThis.RAGCore);
  set('#review-text', JSON.stringify(globalThis.RAGCore.exportReview(leads.review)));
  click('#add-web-text');
  check(!$('#review-text').value && $('#web-status').textContent.includes('1 new row in'), 'Import pasted review');
  select('#paste-kind', 'web');
  check($('#web-text').value === 'draft search records' && !$('#web-text').hidden, 'Keep separate drafts');
  select('#channel-scope', '');
  ask('igneous');
  check($('#answer').textContent.includes('Archive note'), 'Search restored records');
  fit();
  const beforeDemo = $('#chunk-count').textContent;
  click('#try-scan');
  check($('#page-comparison').open && !$('#compare-example').hidden, 'Read-only decimal demo');
  check($('#compare-page').closest('.compare-pager').hidden, 'Sample stays outside the library');
  check($('#compare-rows article mark').textContent === '1270', 'First reading dropped the decimal');
  check($('#compare-rows article:last-child mark').textContent === '12.70', 'Supplemental OCR retained it');
  check(document.querySelectorAll('#compare-rows mark').length === 2, 'Common numbers stay unmarked');
  check($('#compare-example img').src.startsWith('data:image/png;base64,'), 'Self-contained preview');
  check($('#compare-example a').href.startsWith('data:application/pdf;base64,'), 'Sample download');
  fit();
  click('#compare-close');
  check($('#chunk-count').textContent === beforeDemo && $('#query').value === 'igneous', 'Keep query and library');
  const { lines } = JSON.parse($('#ocr-example-data').textContent);
  const sampleRows = lines.trim().split('\n').map((line) => JSON.parse(line));
  paste(sampleRows);
  check(!$('#ocr-field').hidden && $('#web-status').textContent.includes('2 OCR'), 'Import the two scan records');
  select('#ocr-scope', 'numbers');
  check($('#chunk-count').textContent === '2', 'Retain both readings');
  ask('"1270"');
  check($('#answer').textContent.includes('1270') && !$('#answer').textContent.includes('12.70'), 'A distinct query');
  check($('#answer .ocr-note').classList.contains('digits'), 'Visible OCR warning beside the answer');
  check($('#hits .source-kind').textContent.includes('OCR'), 'Machine reading provenance');
  click('#hits .compare-open');
  check($('#page-comparison').open && $('#compare-example').hidden, 'Compare workspace records');
  check(!$('#compare-page').closest('.compare-pager').hidden, 'Imported page selector');
  check($('#compare-rows').textContent.includes('12.70'), 'Alternative remains accessible');
  check($('#compare-copy button').textContent.includes('Compare local PDF'), 'Local copy verification');
  const picker = $('#pdf-copy-file');
  picker.addEventListener('click', (e) => e.preventDefault(), { once: true });
  click('#compare-copy button');
  const transfer = new DataTransfer();
  transfer.items.add(new File(['x'], 'short.pdf', { type: 'application/pdf' }));
  picker.files = transfer.files;
  picker.dispatchEvent(new Event('change'));
  check($('#compare-copy [role=status]').textContent.includes('Checking'), 'Local comparison in progress');
  await Promise.resolve();
  check($('#compare-copy code')?.textContent === sampleRows[0].pdf.sha256, 'Show the entire saved digest on failure');
  check(!$('#compare-copy a').getAttribute('href'), 'No active link for an invalid file');
  fit();
  click('#compare-close');
  select('#ocr-scope', 'exclude');
  check(!$('#answer').textContent.includes('1270'), 'Remove all tagged readings');
  select('#ocr-scope', 'only');
  ask('"12.70"');
  click('#hits .pdf-origin summary');
  check($('#hits .pdf-origin').textContent.includes('2200 px'), 'Source image size');
  check($('#hits .pdf-origin').textContent.includes('chi_sim+eng'), 'Model data');
  click('#language');
  check($('#answer .digits').textContent.includes('数字序列'), 'Translate the OCR warning');
  check($('#ocr-scope').value === 'only', 'Keep the OCR filter');
  fit();
  return count;
}

async function report(width) {
  try {
    const passed = await exercise(width);
    window.parent.document.body.textContent = 'Checks passed ' + passed;
  } catch (e) {
    window.parent.document.body.textContent = 'Check failed ' + encodeURIComponent(e.message);
  }
}

const temp = mkdtempSync(join(tmpdir(), 'rag-browser-'));
try {
  const page = join(temp, 'browser.html');
  for (const width of [320, 768, 1280]) {
    const html = portable().replace('</body>', () =>
      '<script>' + exercise + '\n(' + report + ')(' + width + ');</script></body>');
    const escaped = html.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
    writeFileSync(page, '<!doctype html><meta charset="utf-8"><body><iframe width="' +
      width + '" height="900" srcdoc="' + escaped + '"></iframe></body>');
    const run = spawnSync(chrome, [
      '--headless', '--no-first-run', '--disable-background-networking', '--disable-sync',
      '--user-data-dir=' + join(temp, 'profile-' + width), '--dump-dom', pathToFileURL(page).href,
    ], { encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024 });
    if (run.error) throw run.error;
    if (run.status !== 0) throw new Error('Chrome exited early. ' + run.stderr.slice(-800));
    const output = run.stdout.match(/<body[^>]*>Checks passed (\d+)\s*<\/body>/);
    if (!output) {
      const error = run.stdout.match(/<body[^>]*>Check failed ([^<]*)<\/body>/);
      throw new Error(error ? decodeURIComponent(error[1].trim()) : 'No browser test result');
    }
    console.log('Portable browser checks passed ' + output[1] + ' at ' + width + 'px');
  }
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
