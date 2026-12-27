(() => {
  'use strict';

  const core = globalThis.RAGCore;
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const storageKey = 'local-rag-studio';
  const labels = {
    snippet: 'Search snippet',
    excerpt: 'Page excerpt',
    supplied: 'Supplied excerpt',
  };
  const scope = $('#source-scope');
  const state = {
    docs: [],
    chunks: [],
    settings: core.normalizeSettings(),
    lastQuery: '',
    hasEvaluated: false,
  };
  const index = new Map();
  const inspections = new Map();
  let library = core.retrievalIndex([]);
  let noticeTimer;

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function action(label, handler, className = 'secondary') {
    const button = element('button', label, className);
    button.type = 'button';
    button.addEventListener('click', handler);
    return button;
  }

  function uuid() {
    return (
      globalThis.crypto?.randomUUID?.() ||
      'd' + Date.now().toString(36) + Math.random().toString(36).slice(2)
    );
  }

  function notice(message) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => toast.classList.remove('show'), 3200);
  }

  function workspace() {
    return { version: 1, docs: state.docs, settings: state.settings };
  }

  const store = globalThis.createWorkspaceStore({
    core,
    read: () => localStorage.getItem(storageKey),
    write: (value) => localStorage.setItem(storageKey, value),
    lock: (commit) => (navigator.locks ? navigator.locks.request(storageKey, commit) : commit()),
    snapshot: () => ({
      ...workspace(),
      docs: [...state.docs],
      settings: { ...state.settings },
    }),
    apply(data) {
      state.docs = [...data.docs];
      state.settings = { ...data.settings };
      syncControls();
      rebuild(false);
    },
    warn(message, conflict) {
      $('#ingest-status').textContent = message;
      $('#choose-copy').hidden = !conflict;
    },
    newId: uuid,
  });
  window.addEventListener('pagehide', store.flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') store.flush();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) store.load();
  });
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === storageKey) store.load();
  });
  $('#use-saved').addEventListener('click', () => {
    if (confirm('Discard the changes in this tab and open the saved copy?')) store.load(true);
  });
  $('#save-this-tab').addEventListener('click', () => {
    if (confirm('Replace the saved workspace with the documents and settings in this tab?'))
      store.save(true);
  });

  function refreshResults() {
    if (state.lastQuery) answer(state.lastQuery);
    if (state.hasEvaluated) runEval();
  }

  function refreshIndex() {
    const webAvailable = state.docs.some((doc) => doc.web);
    $('#scope-label').hidden = !webAvailable;
    if (!webAvailable) scope.value = 'all';
    const selected = state.chunks.filter(
      (row) => scope.value === 'all' || (row.web?.kind || 'local') === scope.value,
    );
    library = core.retrievalIndex(selected);
    $('#chunk-count').textContent = selected.length;
    refreshResults();
  }

  function rebuild(save = true) {
    index.clear();
    const { chunkSize, overlap } = state.settings;
    for (const doc of state.docs) {
      const chunks = core.splitText(doc.text, chunkSize, overlap).map((text, position) => ({
        documentId: doc.id,
        name: doc.name,
        web: doc.web,
        position,
        text,
      }));
      index.set(doc.id, chunks);
    }
    state.chunks = [...index.values()].flat();
    renderDocs();
    refreshIndex();
    if (save) store.save();
  }

  function makeDoc(name, text) {
    core.checkSource(text);
    return { id: uuid(), name, text, createdAt: new Date().toISOString() };
  }

  function addDoc(name, text) {
    try {
      state.docs.unshift(makeDoc(name, text));
      rebuild();
      notice('Indexed ' + name);
      return true;
    } catch (error) {
      notice(error.message);
      return false;
    }
  }

  async function importSources(files) {
    const incoming = [];
    const errors = [];
    for (const file of files) {
      try {
        incoming.push(makeDoc(file.name, await file.text()));
      } catch (error) {
        errors.push(file.name + ' · ' + error.message);
      }
    }
    if (incoming.length) {
      state.docs.unshift(...incoming);
      rebuild();
    }
    if (errors.length) notice('Skipped ' + errors.length + '. ' + errors[0]);
    else if (incoming.length) notice('Indexed ' + incoming.length + ' file(s).');
  }

  async function importWeb(input) {
    const output = $('#web-status');
    output.textContent = 'Reading search records…';
    $('#import-web').disabled = true;
    $('#add-web-text').disabled = true;
    try {
      const pasted = typeof input === 'string';
      const batch = globalThis.parseWebSources(pasted ? input : await input.text(), core);
      const before = state.docs.length;
      const imported = core.mergeWorkspace(state.docs, batch, uuid);
      const count = imported.docs.length - before;
      const added = imported.docs.slice(0, count);
      const quotes = added.filter((doc) => doc.web.kind !== 'snippet').length;
      if (count) {
        state.docs = imported.docs;
        scope.value = 'all';
        rebuild();
      }
      output.textContent =
        batch.lines +
        ' rows · ' +
        count +
        ' added (' +
        quotes +
        ' excerpts, ' +
        (count - quotes) +
        ' snippets) · ' +
        (batch.docs.length - count) +
        ' duplicates · ' +
        batch.skipped +
        ' rows without usable text.';
      if (pasted && batch.docs.length) $('#web-text').value = '';
      notice('Added ' + count + ' web source(s).');
    } catch (error) {
      if (error.name === 'NotReadableError') {
        output.textContent =
          'The browser could not read this file. Paste the JSONL text below to import it.';
        $('#paste-web').open = true;
        $('#web-text').focus();
      } else {
        output.textContent = error.message || 'Cannot read search records.';
      }
    } finally {
      $('#import-web').disabled = false;
      $('#add-web-text').disabled = false;
    }
  }

  function sourceInfo(web) {
    const info = element('div', undefined, 'web-info');
    const domain = new URL(web.url).host;
    const link = element('a', 'Open source · ' + domain, 'source-link');
    link.href = web.url;
    link.target = '_blank';
    link.title = web.url;
    link.rel = 'noopener noreferrer nofollow';
    link.referrerPolicy = 'no-referrer';
    const date = web.date ? (web.dateKind || 'date') + ' ' + web.date : '';
    const parts = [web.provider, date, web.resultId, web.locator].filter(Boolean);
    info.append(element('strong', labels[web.kind], 'source-kind'), link, parts.join(' · '));
    return info;
  }

  function filterDocs() {
    const term = $('#filter-docs').value.trim().normalize('NFKC').toLowerCase();
    const rows = $$('#library-docs .doc');
    let visible = 0;
    for (const row of rows) {
      row.hidden = !row.dataset.search.includes(term);
      if (!row.hidden) visible++;
    }
    $('#library-count').textContent = visible + ' of ' + rows.length + ' sources';
  }

  function chunkViewer(id, chunks) {
    const details = element('details');
    const summary = element('summary', 'Inspect chunks');
    const content = element('p', '', 'chunk-view');
    const counter = element('span');
    const controls = element('div', undefined, 'chunk-pages');
    let page = 0;
    const previous = action('Previous', () => show(page - 1));
    const next = action('Next', () => show(page + 1));
    function show(i) {
      page = i;
      counter.textContent = page + 1 + ' of ' + chunks.length;
      previous.disabled = page === 0;
      next.disabled = page === chunks.length - 1;
      content.textContent = chunks[page].text;
    }
    details.addEventListener('toggle', () => {
      if (details.open) show(page);
      else content.textContent = '';
    });
    inspections.set(id, (position) => {
      $('#filter-docs').value = '';
      filterDocs();
      $('[data-view="library"]').click();
      details.open = true;
      show(position);
      summary.focus();
      summary.scrollIntoView({ block: 'center' });
    });
    controls.append(previous, counter, next);
    details.append(summary, content, controls);
    return details;
  }

  function renderDocs() {
    inspections.clear();
    for (const box of [$('#docs'), $('#library-docs')]) {
      box.replaceChildren();
      if (!state.docs.length) box.append(element('p', 'No documents indexed yet.', 'empty'));
      for (const doc of state.docs) {
        const chunks = index.get(doc.id);
        const row = element('div', undefined, 'doc');
        const info = element('div');
        info.append(
          element('strong', doc.name),
          element(
            'span',
            chunks.length +
              (chunks.length === 1 ? ' chunk · ' : ' chunks · ') +
              doc.text.length.toLocaleString() +
              ' chars',
          ),
        );
        if (box.id === 'library-docs') {
          row.dataset.search = [
            doc.name,
            doc.web?.resultId,
            doc.web ? new URL(doc.web.url).host : '',
          ]
            .join(' ')
            .normalize('NFKC')
            .toLowerCase();
          if (doc.web) info.append(sourceInfo(doc.web));
          if (chunks.length) info.append(chunkViewer(doc.id, chunks));
        } else if (doc.web) {
          info.append(element('span', labels[doc.web.kind] + ' · ' + new URL(doc.web.url).host));
        }
        const remove = action(
          'Remove',
          () => {
            state.docs = state.docs.filter((item) => item.id !== doc.id);
            rebuild();
            notice('Removed ' + doc.name);
          },
          'icon',
        );
        remove.setAttribute('aria-label', 'Remove ' + doc.name);
        row.append(info, remove);
        box.append(row);
      }
    }
    filterDocs();
  }

  function evidenceText(text, excerpts) {
    const p = element('p');
    let cursor = 0;
    const quotes = excerpts
      .map(({ sentence }) => ({ sentence, start: text.indexOf(sentence) }))
      .sort((a, b) => a.start - b.start);
    for (const { sentence, start } of quotes) {
      if (start < cursor) continue;
      p.append(text.slice(cursor, start), element('mark', sentence));
      cursor = start + sentence.length;
    }
    p.append(text.slice(cursor));
    return p;
  }

  function renderHits(results, excerpts) {
    const box = $('#hits');
    const size = state.settings.topK;
    const previous = $('#previous-page');
    const next = $('#next-page');
    let offset = 0;
    function show(start) {
      offset = start;
      const hits = results.page(start, size);
      previous.disabled = start === 0;
      next.disabled = start + hits.length >= results.total;
      $('#evidence-pages').hidden = results.total <= size;
      $('#match-count').textContent = results.total
        ? start + 1 + '–' + (start + hits.length) + ' of ' + results.total + ' matching chunks'
        : '0 matching chunks';
      box.replaceChildren();
      if (!hits.length)
        box.append(element('p', 'No matching evidence. Try a broader question.', 'empty'));
      hits.forEach((hit, index) => {
        const rank = start + index;
        const article = element('article', undefined, 'hit');
        article.id = 'evidence-' + rank;
        article.tabIndex = -1;
        const header = element('header');
        header.append(
          element('strong', '[' + (rank + 1) + '] ' + hit.name + ' · chunk ' + (hit.position + 1)),
          element('span', 'Score ' + hit.score.toFixed(3)),
        );
        const scores = element(
          'div',
          'Term coverage ' +
            Math.round(hit.lexical * 100) +
            '% · TF-IDF cosine ' +
            hit.similarity.toFixed(3),
          'small',
        );
        const context = action(
          'Inspect in library',
          () => inspections.get(hit.documentId)?.(hit.position),
          'context',
        );
        article.append(
          header,
          scores,
          evidenceText(
            hit.text,
            excerpts.filter((e) => e.rank === rank),
          ),
          context,
        );
        if (hit.web) article.append(sourceInfo(hit.web));
        box.append(article);
      });
      box.scrollTop = 0;
    }
    previous.onclick = () => {
      show(Math.max(0, offset - size));
      if (previous.disabled) next.focus();
    };
    next.onclick = () => {
      if (offset + size < results.total) show(offset + size);
      if (next.disabled) previous.focus();
    };
    show(0);
    return (rank, sentence) => {
      if (offset !== 0) show(0);
      const article = $('#evidence-' + rank);
      $$('#hits mark[aria-current]').forEach((node) => node.removeAttribute('aria-current'));
      const selected = [...article.querySelectorAll('mark')].find(
        (mark) => mark.textContent === sentence,
      );
      selected?.setAttribute('aria-current', 'true');
      article.focus();
      (selected || article).scrollIntoView({ block: 'center' });
    };
  }

  function answer(query) {
    const start = performance.now();
    state.lastQuery = query;
    $('#match-query').textContent = query;
    const results = library.search(query, state.settings.lexicalWeight);
    const hits = results.page(0, state.settings.topK);
    const excerpts = core.excerpts(query, hits);
    const focus = renderHits(results, excerpts);
    const body = $('#answer');
    body.classList.toggle('empty', !excerpts.length);
    body.replaceChildren();
    if (!excerpts.length) {
      body.textContent = hits.length
        ? 'No passage matched closely enough to quote. Review the ranked evidence below.'
        : 'No evidence matched this question yet.';
    }
    for (const { sentence, rank } of excerpts) {
      const source = hits[rank];
      const p = element('p');
      if (source.web) p.append(element('span', labels[source.web.kind] + ' · ', 'source-kind'));
      p.append(sentence + ' ');
      const label = '[' + (rank + 1) + '] ' + source.name + '#' + (source.position + 1);
      const citation = action(label, () => focus(rank, sentence), 'citation');
      citation.setAttribute('aria-label', label + ' · ' + sentence.slice(0, 80));
      p.append(citation);
      body.append(p);
    }
    $('#latency').textContent = Math.round(performance.now() - start) + ' ms';
  }

  function runEval() {
    state.hasEvaluated = true;
    const cases = [
      ['privacy', ['privacy', 'browser']],
      ['retrieval', ['retrieval', 'chunk']],
      ['api', ['api', 'server']],
    ];
    let found = 0;
    let reciprocal = 0;
    const out = $('#eval-results');
    out.replaceChildren();
    for (const [query, expected] of cases) {
      const { lexicalWeight, topK } = state.settings;
      const rank = library.retrieve(query, lexicalWeight, topK).findIndex((hit) => {
        const words = new Set(core.terms(hit.text));
        return expected.some((term) => words.has(term));
      });
      if (rank >= 0) {
        found++;
        reciprocal += 1 / (rank + 1);
      }
      out.append(
        element('p', query + ' · ' + (rank >= 0 ? 'hit at rank ' + (rank + 1) : 'miss'), 'small'),
      );
    }
    $('#hit-rate').textContent = Math.round((found / cases.length) * 100) + '%';
    $('#mrr').textContent = (reciprocal / cases.length).toFixed(2);
    $('#eval-count').textContent = cases.length;
  }

  function exportWorkspace() {
    const data = { ...workspace(), exportedAt: new Date().toISOString() };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = element('a');
    link.href = url;
    link.download = 'local-rag-workspace.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function importWorkspace(file) {
    try {
      const data = JSON.parse(await file.text());
      const before = state.docs.length;
      const imported = core.mergeWorkspace(state.docs, data, uuid);
      if (!before) state.settings = imported.settings;
      state.docs = imported.docs;
      syncControls();
      rebuild();
      notice(
        'Imported ' +
          (state.docs.length - before) +
          ' source(s). ' +
          (before ? 'Current settings retained.' : 'Workspace settings restored.'),
      );
    } catch {
      notice(
        'Cannot read this workspace. Check the JSON format and the 500,000 character limit per source.',
      );
    }
  }

  const controls = [
    ['chunkSize', '#chunk-size', '#chunk-label'],
    ['overlap', '#overlap', '#overlap-label'],
    ['topK', '#top-k', '#top-k-label'],
    ['lexicalWeight', '#lexical-weight', '#lexical-label'],
  ];
  function syncControls() {
    $('#overlap').max = Math.min(180, Math.floor(state.settings.chunkSize / 2));
    for (const [key, slider, label] of controls) {
      const percent = key === 'lexicalWeight';
      const value = percent ? Math.round(state.settings[key] * 100) : state.settings[key];
      $(slider).value = value;
      $(label).textContent = value + (percent ? '%' : '');
    }
  }
  for (const [key, slider] of controls) {
    $(slider).addEventListener('input', (event) => {
      const value = Number(event.target.value);
      state.settings[key] = key === 'lexicalWeight' ? value / 100 : value;
      state.settings = core.normalizeSettings(state.settings);
      syncControls();
      if (key === 'chunkSize' || key === 'overlap') rebuild();
      else {
        refreshResults();
        store.save();
      }
    });
  }

  $('#sample').addEventListener('click', () =>
    addDoc(
      'local-rag-guide.md',
      'Privacy: documents remain in this browser and the local engine makes no network requests. ' +
        'Retrieval: text is split into overlapping chunks, ranked by term coverage and TF-IDF similarity, and returned with citations. ' +
        'Evaluation: hit rate and mean reciprocal rank measure whether expected evidence appears near the top. ' +
        'API providers should be connected behind a server boundary so secrets never enter static client code.',
    ),
  );
  $('#export-workspace').addEventListener('click', exportWorkspace);
  scope.addEventListener('change', refreshIndex);
  $('#filter-docs').addEventListener('input', filterDocs);
  $('#import-web').addEventListener('click', () => $('#web-file').click());
  $('#add-web-text').addEventListener('click', () => importWeb($('#web-text').value));
  $('#web-file').addEventListener('change', (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) importWeb(file);
  });
  $('#import-workspace').addEventListener('click', () => $('#workspace-file').click());
  $('#workspace-file').addEventListener('change', (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) importWorkspace(file);
  });
  $('#file-input').addEventListener('change', (event) => {
    importSources([...event.target.files]);
    event.target.value = '';
  });
  $('#drop').addEventListener('dragover', (event) => {
    event.preventDefault();
    $('#drop').style.borderColor = 'var(--accent)';
  });
  $('#drop').addEventListener('dragleave', () => {
    $('#drop').style.borderColor = '';
  });
  $('#drop').addEventListener('drop', (event) => {
    event.preventDefault();
    $('#drop').style.borderColor = '';
    importSources([...event.dataTransfer.files]);
  });
  $('#add-note').addEventListener('click', () => {
    const text = $('#paste').value.trim();
    if (!text) return notice('Paste a note first');
    const title = $('#note-title').value.trim() || 'pasted-note.md';
    if (addDoc(title, text)) {
      $('#paste').value = '';
      $('#note-title').value = '';
    }
  });
  $('#ask').addEventListener('click', () => {
    const query = $('#query').value.trim();
    if (query) answer(query);
    else notice('Ask a question first');
  });
  $('#query').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) $('#ask').click();
  });
  $('#run-eval').addEventListener('click', runEval);
  $$('.tab').forEach((tab) =>
    tab.addEventListener('click', () => {
      $$('.tab').forEach((item) => {
        item.classList.toggle('active', item === tab);
        item.setAttribute('aria-pressed', String(item === tab));
      });
      $$('.view').forEach((view) =>
        view.classList.toggle('active', view.id === 'view-' + tab.dataset.view),
      );
    }),
  );
  $('#provider-key').addEventListener('input', () => {
    $('#provider-status').textContent = 'Kept in memory only. This static engine never submits it.';
  });
  $('.search-settings').open = window.matchMedia('(min-width: 981px)').matches;
  syncControls();
  rebuild(false);
  store.load();
})();
