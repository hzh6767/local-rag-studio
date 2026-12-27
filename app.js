(() => {
  'use strict';

  const core = globalThis.RAGCore;
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const storageKey = 'local-rag-studio';
  const state = {
    docs: [],
    chunks: [],
    settings: core.normalizeSettings(),
    lastQuery: '',
    hasEvaluated: false,
  };
  const index = new Map();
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

  function rebuild(save = true) {
    index.clear();
    const { chunkSize, overlap } = state.settings;
    for (const doc of state.docs) {
      const chunks = core.splitText(doc.text, chunkSize, overlap).map((text, position) => {
        const terms = core.terms(text);
        return { name: doc.name, position, text, terms, vector: core.vectorFromTerms(terms) };
      });
      index.set(doc.id, chunks);
    }
    state.chunks = [...index.values()].flat();
    renderDocs();
    $('#chunk-count').textContent = state.chunks.length;
    refreshResults();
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

  function chunkViewer(chunks) {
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
    controls.append(previous, counter, next);
    details.append(summary, content, controls);
    return details;
  }

  function renderDocs() {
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
        if (box.id === 'library-docs' && chunks.length) info.append(chunkViewer(chunks));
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
  }

  function retrieve(query) {
    const prepared = core.prepareQuery(query);
    const { lexicalWeight, topK } = state.settings;
    return state.chunks
      .map((chunk) => ({
        ...chunk,
        score: core.scoreChunk(prepared, chunk.terms, chunk.vector, lexicalWeight),
      }))
      .filter((hit) => hit.score > 0.02)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  }

  function renderHits(hits) {
    const box = $('#hits');
    box.replaceChildren();
    if (!hits.length)
      box.append(element('p', 'No matching evidence. Try a broader question.', 'empty'));
    hits.forEach((hit, rank) => {
      const article = element('article', undefined, 'hit');
      article.id = 'evidence-' + rank;
      article.tabIndex = -1;
      const header = element('header');
      header.append(
        element('strong', '[' + (rank + 1) + '] ' + hit.name + ' · chunk ' + (hit.position + 1)),
        element('span', (hit.score * 100).toFixed(1) + '%'),
      );
      article.append(header, element('p', hit.text));
      box.append(article);
    });
    box.scrollTop = 0;
  }

  function answer(query) {
    const start = performance.now();
    state.lastQuery = query;
    const hits = retrieve(query);
    const excerpts = core.excerpts(query, hits);
    renderHits(hits);
    const body = $('#answer');
    body.classList.toggle('empty', !excerpts.length);
    body.replaceChildren();
    if (!excerpts.length) {
      body.textContent = hits.length
        ? 'Only vector matches found. Review the ranked evidence below.'
        : 'No evidence matched this question yet.';
    }
    for (const { sentence, rank } of excerpts) {
      const source = hits[rank];
      const p = element('p', sentence + ' ');
      const label = '[' + (rank + 1) + '] ' + source.name + '#' + (source.position + 1);
      p.append(action(label, () => $('#evidence-' + rank).focus(), 'citation'));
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
      const rank = retrieve(query).findIndex((hit) =>
        expected.some((term) => hit.text.toLowerCase().includes(term)),
      );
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
        'Retrieval: text is split into overlapping chunks, scored with lexical and semantic similarity, and returned with citations. ' +
        'Evaluation: hit rate and mean reciprocal rank measure whether expected evidence appears near the top. ' +
        'API providers should be connected behind a server boundary so secrets never enter static client code.',
    ),
  );
  $('#export-workspace').addEventListener('click', exportWorkspace);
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
