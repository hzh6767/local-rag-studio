(() => {
  'use strict';

  const core = globalThis.RAGCore;
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const storageKey = 'local-rag-studio';
  const localeKey = storageKey + '-language';
  let chinese = /^zh(?:-|$)/i.test(navigator.language);
  try {
    const locale = localStorage.getItem(localeKey);
    if (locale === 'zh' || locale === 'en') chinese = locale === 'zh';
  } catch {
    // The interface also works when the browser disallows storage.
  }
  const t = (en, zh) => chinese ? zh : en;
  // Collect only labels in the application shell, before importing user text.
  const staticLabels = [];
  for (const attr of ['', 'placeholder', 'aria-label']) {
    const name = 'data-zh' + (attr ? '-' + attr : '');
    for (const el of $$('[' + name + ']')) {
      const en = attr ? el.getAttribute(attr) : el.textContent;
      const zh = el.getAttribute(name);
      staticLabels.push(() => {
        if (!el.isConnected || (el.id === 'answer' && state.lastQuery)) return;
        if (attr) el.setAttribute(attr, t(en, zh));
        else el.textContent = t(en, zh);
      });
    }
  }
  const labels = {};
  const changes = {};
  let storageWarning = '';
  let webMessage = () => '';

  function languageLabels() {
    document.documentElement.lang = t('en', 'zh-CN');
    document.title = t('Local RAG Studio', 'Local RAG Studio · 本地知识库');
    $('#language').textContent = t('中文', 'English');
    $('#language').lang = t('zh-CN', 'en');
    for (const apply of staticLabels) apply();
    labels.snippet = t('Search snippet', '搜索摘要');
    labels.excerpt = t('Page excerpt', '网页摘录');
    labels.supplied = t('Supplied excerpt', '导入摘录');
    changes.new_url = t('New URL', '新网址');
    changes.new_evidence = t('Additional evidence', '旧网址的新内容');
    changes.repeat = t('Repeated evidence', '重复内容');
    $('#ingest-status').textContent = translatedWarning(storageWarning);
    $('#web-status').textContent = webMessage();
  }

  function translatedWarning(message) {
    if (!message || !chinese) return message;
    if (message.startsWith('Changes are only in this tab.'))
      return '本次修改仅保留在当前标签页。请在关闭前导出 JSON。';
    const reasons = [
      ['The saved workspace was cleared', '其他标签页已清空保存的工作区。'],
      ['The saved workspace could not be read', '无法读取保存的工作区。'],
      ['The saved workspace changed again', '保存的工作区又有新修改。'],
      ['These copies do not share', '两个版本没有近期的共同记录。'],
      ['The two copies could not be combined', '两个版本存在冲突，无法自动合并。'],
    ];
    const reason = reasons.find(([prefix]) => message.startsWith(prefix));
    return reason ? reason[1] + '已暂停自动保存。选择版本前请先导出 JSON 保留当前修改。' : message;
  }

  function webStatus(en, zh) {
    webMessage = () => t(en, zh);
    $('#web-status').textContent = webMessage();
  }

  const scope = $('#source-scope');
  const channelScope = $('#channel-scope');
  const pdfScope = $('#pdf-scope');
  const pdfPage = $('#pdf-page');
  const ocrScope = $('#ocr-scope');
  let editions = [];
  const roundScope = $('#round-scope');
  const changeScope = $('#change-scope');
  const reportNames = new Map();
  const byResult = new Map();
  const textKinds = ['none', 'snippet', 'supplied', 'excerpt'];
  const state = {
    docs: [],
    settings: core.normalizeSettings(),
    lastQuery: '',
    hasEvaluated: false,
  };
  const index = new Map();
  const inspections = new Map();
  const shelf = { size: 32, start: 0, selected: [], shown: [], ranges: new Map(), pdfs: new Set() };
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
      storageWarning = message;
      $('#ingest-status').textContent = translatedWarning(message);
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
    if (confirm(t('Discard the changes in this tab and open the saved copy?', '放弃当前标签页的修改并读取已保存的版本？'))) store.load(true);
  });
  $('#save-this-tab').addEventListener('click', () => {
    if (confirm(t('Replace the saved workspace with the documents and settings in this tab?', '用当前标签页的文档和设置替换已保存的版本？')))
      store.save(true);
  });

  function refreshResults() {
    if (state.lastQuery) answer(state.lastQuery);
    if (state.hasEvaluated) runEval();
  }

  function refreshOrigins() {
    const reports = new Map();
    byResult.clear();
    for (const doc of state.docs) {
      const web = doc.web;
      if (!web) continue;
      // Report status describes an earlier search. Recompute availability
      // from this workspace, including after a removal or a tab merge.
      const entry = byResult.get(web.resultId) || { count: 0, kind: 'none' };
      entry.count++;
      if (textKinds.indexOf(web.kind) > textKinds.indexOf(entry.kind)) entry.kind = web.kind;
      byResult.set(web.resultId, entry);
      const origin = web.origin;
      if (!origin) continue;
      if (!reports.has(origin.collection)) reports.set(origin.collection, new Set());
      reports.get(origin.collection).add(origin.batch);
    }
    const selected = roundScope.value;
    roundScope.replaceChildren(new Option(t('All reports and rounds', '全部报告和轮次'), ''));
    reportNames.clear();
    const keys = [...reports.keys()];
    let width = 8;
    while (new Set(keys.map((key) => key.slice(0, width))).size < keys.length) width += 4;
    for (const [key, batches] of reports) {
      const name = t('Report ', '报告 ') + key.slice(0, width);
      reportNames.set(key, name);
      roundScope.add(new Option(name + t(' · all rounds', ' · 全部轮次'), key));
      const ordered = [...batches].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
      for (const batch of ordered) {
        roundScope.add(new Option(name + ' · ' + batch, key + '/' + batch));
      }
    }
    roundScope.value = selected;
    if (roundScope.selectedIndex < 0) roundScope.value = '';
  }

  function pdfMethod(method) {
    if (method === 'publisher') return t('Publisher PDF', '发布方 PDF');
    if (method === 'local_text') return t('Supplied PDF transcript', '导入的 PDF 分页文字');
    return t('Local PDF', '本地 PDF');
  }

  function evidenceLabel(web) {
    if (!web.pdf) return labels[web.kind];
    return pdfMethod(web.pdf.method) + (web.pdf.ocr ? ' · OCR' : '');
  }

  function recognitionNote(info) {
    const label = info.total > info.records
      ? t('OCR in ' + info.records + ' of ' + info.total + ' records. ',
        info.total + ' 条记录中有 ' + info.records + ' 条来自 OCR。')
      : t('Machine reading. ', '机器识别。');
    const status = info.numbersDiffer
      ? t('Number sequences differ between readings. ', '两次识别的数字序列有差异。')
      : info.different ? t('Page readings differ. ', '两次识别的页内文字有差异。') : '';
    const weak = info.lowConfidence
      ? t('Some words on this page have low confidence. ', '本页有低置信度词。') : '';
    const caution = t('Compare the original image before citing.', '引用前请核对原图。');
    return element('span', label + status + weak + caution, 'ocr-note' + (info.numbersDiffer ? ' digits' : ''));
  }

  function pdfName(url) {
    const path = new URL(url).pathname.split('/').pop();
    try { return decodeURIComponent(path); } catch { return path; }
  }

  function sourceTitle(doc) {
    return doc.web?.pdf && doc.web.url === doc.name ? pdfName(doc.web.url) : doc.name;
  }

  function refreshPdfFilters() {
    const enabled = channelScope.value === 'pdf';
    $('#pdf-controls').hidden = !enabled;
    const id = enabled ? pdfScope.value : '';
    const selected = editions.find((file) => file.id === id);
    const number = id ? pdfPage.value : '';
    const summary = $('#pdf-selected');
    const missing = t('No excerpts left', '已无摘录');
    pdfScope.replaceChildren(new Option(t('All PDF editions', '全部 PDF 版本'), ''));
    if (enabled) for (const file of editions) {
      const url = new URL(file.url);
      const label = file.sha256.slice(0, 12) + ' · ' + pdfName(file.url) + ' · ' + url.host;
      pdfScope.add(new Option(label, file.id));
    }
    // Removing the last matching excerpt must never rerun the previous
    // question against a different version or a different physical page.
    if (id && !selected) pdfScope.add(new Option(missing + ' · ' + id.split('@')[1].slice(0, 12), id));
    pdfScope.value = id;
    summary.hidden = !id;
    if (selected || !id) summary.textContent = selected?.url || '';
    $('#pdf-page-field').hidden = !selected && !number;
    pdfPage.replaceChildren(new Option(t('All imported pages', '全部已导入页面'), ''));
    if (selected) {
      for (const p of selected.pages) pdfPage.add(new Option(t('Page ' + p, '第 ' + p + ' 页'), String(p)));
    }
    if (number && !selected?.pages.includes(Number(number))) {
      const label = t('Page ' + number, '第 ' + number + ' 页');
      pdfPage.add(new Option(label + ' · ' + missing, number));
    }
    pdfPage.value = number;
  }

  // A single temporary copy lives only in this tab. It never enters the
  // workspace, search index, persistence layer or exported evidence.
  const copyInput = $('#pdf-copy-file');
  let requestedHash = '';
  let copyState;
  function resetCopy() {
    if (copyState?.url) URL.revokeObjectURL(copyState.url);
    copyState = undefined;
  }

  function showCopyState(node) {
    const hash = node.dataset.digest;
    const page = node.dataset.page;
    const current = copyState?.hash === hash ? copyState : undefined;
    const button = node.querySelector('button');
    const status = node.querySelector('[role=status]');
    const link = node.querySelector('a');
    const active = current?.status === 'match';
    const label = active ? t('Forget local copy', '移除临时副本') : t('Compare local PDF', '核对本地 PDF');
    button.textContent = label;
    button.setAttribute('aria-label', label + ' · ' + hash.slice(0, 12));
    link.hidden = !active;
    link.removeAttribute('href');
    status.textContent = '';
    status.classList.remove('error');
    if (!current) return;
    if (active) {
      status.textContent = t(
        'File hash matches. This checks the version only. Open trusted files in an up-to-date PDF viewer.',
        '文件校验值相同，仅说明版本一致。请用更新过的阅读器打开可信文件。',
      );
      link.href = current.url + (page ? '#page=' + page : '');
      link.textContent = page
        ? t('Open local copy · page ' + page, '打开本地副本 · 第 ' + page + ' 页')
        : t('Open local copy', '打开本地副本');
      return;
    }
    const messages = {
      waiting: t('Checking file on this device…', '正在本机核对文件…'),
      different: t('File hash differs. Check that you chose the correct edition.', '文件校验值不同。请检查所选文件的版本。'),
      format: t('Choose a file starting with %PDF-.', '请选择以 %PDF- 开头的文件。'),
      size: t('PDF over 12 MiB. Compare the SHA-256 manually.', 'PDF 超过 12 MiB，请手动核对 SHA-256。'),
      read: t('Cannot read this file. Choose it again or compare the SHA-256 manually.',
        '无法读取文件，请重新选择或手动核对 SHA-256。'),
      unavailable: t('Local comparison unavailable. Compare the SHA-256 manually.',
        '此浏览器无法在本地核对文件，请手动比较 SHA-256。'),
    };
    status.textContent = messages[current.status];
    if (current.status === 'waiting') return;
    status.classList.add('error');
    if (current.status === 'different') {
      status.append(element('span', t('Selected SHA-256', '所选文件 SHA-256'), 'digest-label'),
        element('code', current.actual));
    }
    status.append(element('span', t('Recorded SHA-256', '记录中的 SHA-256'), 'digest-label'),
      element('code', hash));
  }

  function updateCopies() {
    for (const node of $$('.local-copy')) showCopyState(node);
  }

  function copyControls(hash, page) {
    const node = element('div', undefined, 'local-copy');
    node.dataset.digest = hash;
    if (page) node.dataset.page = String(page);
    const button = action('', () => {
      if (copyState?.hash === hash && copyState.url) {
        resetCopy();
        updateCopies();
        return;
      }
      requestedHash = hash;
      copyInput.value = '';
      copyInput.click();
    });
    const link = element('a', '', 'source-link');
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const status = element('span', undefined, 'small');
    status.setAttribute('role', 'status');
    node.append(button, status, link);
    showCopyState(node);
    return node;
  }

  copyInput.addEventListener('change', async () => {
    const file = copyInput.files[0];
    const hash = requestedHash;
    copyInput.value = '';
    requestedHash = '';
    if (!file || !hash || !editions.some((file) => file.sha256 === hash)) return;
    resetCopy();
    const request = { hash, status: 'waiting' };
    copyState = request;
    updateCopies();
    try {
      const { status, actual, copy } = await core.checkPdfCopy(file, hash);
      if (copyState !== request) return;
      copyState = { hash, status, actual, ...(copy && { url: URL.createObjectURL(copy) }) };
    } catch {
      if (copyState !== request) return;
      copyState = { hash, status: 'unavailable' };
    }
    updateCopies();
  });

  const comparison = $('#page-comparison');
  const comparePage = $('#compare-page');
  const compareRows = $('#compare-rows');
  const compareMore = $('#compare-more');
  const recognizedEditions = new Map();
  let comparisonFile;
  let exampleDocs;
  let comparisonRows = [];

  function readingCard(row) {
    const { text, web, spans, references } = row;
    const { pdf } = web;
    const scan = pdf.ocr;
    const card = element('article');
    card.tabIndex = -1;
    const tag = scan ? ['OCR', scan.edge + ' px', scan.languages].join(' · ') : pdfMethod(pdf.method);
    const meta = recordLabel(web) + ' · ' + t('Characters ', '字符位置 ') +
      (pdf.offset + 1) + '–' + (pdf.offset + pdf.length);
    card.append(element('h3', tag), element('p', meta, 'small'));
    const passage = element('p', undefined, 'reading-text');
    passage.dir = 'auto';
    let cursor = 0;
    for (const span of spans) {
      passage.append(text.slice(cursor, span.start), element('mark', span.value));
      cursor = span.end;
    }
    passage.append(text.slice(cursor));
    card.append(passage);
    if (scan) {
      const count = scan.low_confidence + ' / ' + scan.words;
      card.append(element('p', t('Low confidence on page · ', '全页低置信度词数 · ') + count, 'small'));
    }
    if (references.length > 1) {
      const refs = element('details', undefined, 'pdf-origin');
      refs.append(element('summary', t('Matching records · ', '相同读法的记录 · ') + references.length));
      refs.addEventListener('toggle', () => {
        if (!refs.open || refs.childElementCount > 1) return;
        for (const ref of references) refs.append(element('p', discoveryLine(ref.web), 'small'));
      });
      card.append(refs);
    }
    return card;
  }

  function addReadings() {
    const start = compareRows.childElementCount;
    for (const row of comparisonRows.slice(start, start + 8)) compareRows.append(readingCard(row));
    const count = compareRows.childElementCount;
    compareMore.hidden = count === comparisonRows.length;
    const n = comparisonRows.reduce((total, row) => total + row.references.length, 0);
    const progress = count + ' / ' + comparisonRows.length;
    const message = t(progress + ' readings shown · ' + n + ' saved records',
      '已显示 ' + progress + ' 种读法，共 ' + n + ' 条记录');
    const differ = comparisonRows.some((row) => row.recognition?.numbersDiffer);
    $('#compare-count').textContent = message + (differ ? t(' · OCR numbers differ', ' · 两次识别的数字有差异') : '');
    if (start) compareRows.children[start]?.focus();
  }

  function showReadings() {
    const page = Number(comparePage.value);
    comparisonRows = core.comparePdfPage(exampleDocs || state.docs, comparisonFile.id, page);
    const prev = $('#compare-prev');
    const next = $('#compare-next');
    const focused = document.activeElement;
    prev.disabled = comparePage.selectedIndex <= 0;
    next.disabled = comparePage.selectedIndex >= comparisonFile.pages.length - 1;
    if ((focused === prev && prev.disabled) || (focused === next && next.disabled)) comparePage.focus();
    compareRows.replaceChildren();
    addReadings();
    const copy = $('#compare-copy');
    copy.replaceChildren();
    if (!exampleDocs && comparisonRows.some((row) => row.web.pdf.method !== 'local_text'))
      copy.append(copyControls(comparisonFile.sha256, page));
    comparison.scrollTop = 0;
  }

  function openComparison(file, page, sample) {
    comparisonFile = file;
    exampleDocs = sample;
    $('#compare-example').hidden = !sample;
    $('.compare-pager').hidden = !!sample;
    $('#compare-help').hidden = !!sample;
    comparison.setAttribute('aria-describedby', sample ? 'example-help' : 'compare-help');
    $('#compare-version').textContent = pdfName(file.url) + ' · ' + new URL(file.url).host +
      ' · SHA-256 ' + file.sha256.slice(0, 12);
    comparePage.replaceChildren();
    for (const number of file.pages)
      comparePage.add(new Option(t('Page ' + number, '第 ' + number + ' 页'), String(number)));
    comparePage.value = String(page);
    showReadings();
    comparison.showModal();
    comparison.scrollTop = 0;
    $('#compare-close').focus();
  }

  const exampleData = $('#ocr-example-data');
  if (exampleData && comparison.showModal) {
    const button = $('#try-scan');
    button.hidden = false;
    button.addEventListener('click', () => {
      const { lines, image, pdf } = JSON.parse(exampleData.textContent);
      const { docs } = globalThis.parseWebSources(lines, core);
      $('#compare-example img').alt = t('Project CN-8926, 12.70 mm, sample 156969',
        '项目 CN-8926，修正值 12.70 毫米，样本编号 156969');
      $('#compare-example img').src = image;
      $('#compare-example a[download$=".pdf"]').href = pdf;
      $('#compare-example a[download$=".jsonl"]').href = 'data:application/x-ndjson;charset=utf-8,' + encodeURIComponent(lines);
      openComparison(core.pdfCatalog(docs)[0], 1, docs);
    });
  }

  function compareAction(file, page) {
    const label = t('Compare saved page excerpts', '对照同页摘录');
    const button = action(label, () => openComparison(file, page), 'secondary compare-open');
    button.setAttribute('aria-label', [label, pdfName(file.url), t('Page ', '页码 ') + page].join(' · '));
    return button;
  }

  $('#compare-close').addEventListener('click', () => comparison.close());
  comparison.addEventListener('close', () => {
    if (comparison.open) return;
    comparisonFile = undefined;
    exampleDocs = undefined;
    comparisonRows = [];
    compareRows.replaceChildren();
    $('#compare-copy').replaceChildren();
    comparePage.replaceChildren();
  });
  comparePage.addEventListener('change', showReadings);
  compareMore.addEventListener('click', addReadings);
  for (const [id, step] of [['#compare-prev', -1], ['#compare-next', 1]]) {
    $(id).addEventListener('click', () => {
      comparePage.selectedIndex += step;
      showReadings();
    });
  }

  function searchEdition(file, mode = '') {
    ocrScope.value = mode;
    scope.value = 'all';
    roundScope.value = changeScope.value = '';
    channelScope.value = 'pdf';
    refreshPdfFilters();
    pdfScope.value = file.id;
    pdfPage.value = '';
    refreshIndex();
    $('[data-view="ask"]').click();
    $('#query').focus();
    $('#pdf-controls').scrollIntoView({ block: 'center' });
  }

  function renderPdfOverview(keepPage) {
    $('#pdf-overview').hidden = !editions.length;
    const list = $('#pdf-editions');
    const initial = keepPage ? Math.max(9, list.querySelectorAll('article').length) : 9;
    list.replaceChildren();
    let shown = 0;
    function more(count = 9) {
      for (const file of editions.slice(shown, shown + count)) {
        const card = element('article', undefined, 'round-card');
        const title = element('h3', pdfName(file.url));
        title.title = file.url;
        const labels = file.methods.map(pdfMethod).join(' / ');
        card.append(title, element('p', new URL(file.url).host + ' · ' + labels, 'small'));
        const version = element('code', 'SHA-256 · ' + file.sha256.slice(0, 12));
        version.title = file.sha256;
        card.append(version);
        const pageCount = file.pages.length;
        const pageList = file.pages.slice(0, 10).join(', ') + (pageCount > 10 ? ' …' : '');
        card.append(element('p', t('Pages with excerpts · ', '有摘录的页码 · ') + pageList, 'small'));
        const scan = file.recognition;
        if (scan) {
          card.append(element('p', t(
            scan.records + ' OCR excerpts across ' + scan.pages.length + ' pages',
            scan.pages.length + ' 页中有 ' + scan.records + ' 条 OCR 摘录',
          ), 'small'));
          if (scan.numbers.length) {
            const numbers = scan.numbers.slice(0, 10).join(', ') + (scan.numbers.length > 10 ? ' …' : '');
            card.append(element('p', t('Number differences on pages ', '数字有差异的页码 · ') + numbers, 'ocr-note digits'));
          }
        }
        const search = action(t('Search these records', '在这些摘录中搜索'), () => searchEdition(file));
        const browse = action(t('View records · ', '查看记录 · ') + file.records, () => openLibrary(file.id));
        const controls = [search, browse];
        if (scan?.numbers.length) controls.push(action(
          t('Check differing numbers', '复核数字差异'), () => searchEdition(file, 'numbers'),
        ));
        for (const control of controls) {
          control.setAttribute('aria-label', control.textContent + ' · ' + title.textContent +
            ' · ' + file.sha256.slice(0, 12));
          card.append(control);
        }
        if (scan && comparison.showModal)
          card.append(compareAction(file, scan.numbers[0] || scan.pages[0]));
        if (file.methods.some((method) => method !== 'local_text')) card.append(copyControls(file.sha256));
        list.append(card);
        shown++;
      }
      if (shown < editions.length) {
        const add = action(t('More editions', '更多版本'), () => {
          add.remove();
          const before = shown;
          more();
          list.children[before]?.querySelector('button')?.focus();
        }, 'secondary');
        list.append(add);
      }
    }
    more(initial);
  }

  function renderOverview(keepPage = false) {
    if (comparison.open) comparison.close();
    editions = core.pdfCatalog(state.docs);
    recognizedEditions.clear();
    for (const file of editions) if (file.recognition) recognizedEditions.set(file.id, file);
    if (copyState && !editions.some((file) =>
      file.sha256 === copyState.hash && file.methods.some((method) => method !== 'local_text'))) resetCopy();
    renderPdfOverview(keepPage);
    const totals = core.sourceOverview(state.docs);
    const kinds = $('#source-totals');
    kinds.replaceChildren();
    for (const [kind, value] of Object.entries(totals.kinds)) {
      const card = element('div', undefined, 'score');
      card.append(element('span', kind === 'local' ? t('Local documents', '本地文档') : labels[kind]));
      card.append(element('strong', value));
      kinds.append(card);
    }
    const rounds = $('#source-rounds');
    rounds.replaceChildren();
    if (!totals.rounds.length) {
      rounds.append(element('p', t(
        'Import hits.jsonl from a combined search to review each round.',
        '导入合并搜索的 hits.jsonl 后，可在这里核对每一轮记录。',
      ), 'small'));
      return;
    }
    for (const row of totals.rounds) {
      const card = element('article', undefined, 'round-card');
      const name = reportNames.get(row.collection) + ' · ' + row.batch;
      const title = element('h3', name);
      title.title = row.collection;
      card.append(title);
      card.append(element('p', t(
        row.urls + ' unique URLs · ' + row.observations + ' observations',
        row.urls + ' 个网址 · ' + row.observations + ' 条记录',
      ), 'small'));
      for (const key of ['new_url', 'new_evidence', 'repeat']) {
        const open = action(changes[key] + ' · ' + row[key], () => {
          scope.value = 'all';
          channelScope.value = ocrScope.value = '';
          roundScope.value = row.collection + '/' + row.batch;
          changeScope.value = key;
          refreshIndex();
          $('[data-view="ask"]').click();
          $('#query').focus();
          $('#origin-controls').scrollIntoView({ block: 'center' });
        });
        open.setAttribute('aria-label', name + ' · ' + open.textContent);
        open.disabled = !row[key];
        card.append(open);
      }
      rounds.append(card);
    }
  }

  function currentScope() {
    const [collection = '', batch = ''] = roundScope.value.split('/');
    return {
      kind: scope.value, collection, batch, change: changeScope.value, channel: channelScope.value,
      edition: pdfScope.value, page: Number(pdfPage.value), ocr: ocrScope.value,
    };
  }

  function selectionCount(records, distinct) {
    if (records === undefined) {
      const groups = core.selectEvidence(state.docs, currentScope());
      records = groups.reduce((n, group) => n + group.references.length, 0);
      distinct = groups.length;
    }
    const count = (n) => n + (n === 1 ? ' record' : ' records');
    $('#origin-count').textContent = t(
      count(records) + ' selected · ' + count(distinct) + ' used for ranking',
      '选中 ' + records + ' 条记录 · 去重后 ' + distinct + ' 条参与排序',
    );
  }

  function refreshIndex() {
    const webAvailable = state.docs.some((doc) => doc.web);
    $('#scope-label').hidden = !webAvailable;
    if (!webAvailable) scope.value = 'all';
    const hide = !reportNames.size || scope.value === 'local';
    const channels = new Set(state.docs.map((doc) => core.sourceChannel(doc.web)));
    if (channelScope.value === 'pdf') channels.add('pdf');
    const showChannels = scope.value !== 'local' && (channels.has('feed') || channels.has('window') || channels.has('pdf'));
    $('#channel-field').hidden = !showChannels;
    for (const option of channelScope.options)
      option.disabled = !!option.value && !channels.has(option.value);
    if (!showChannels || !channels.has(channelScope.value)) channelScope.value = '';
    refreshPdfFilters();
    const showOCR = editions.some((file) => file.recognition) || !!ocrScope.value;
    $('#ocr-field').hidden = !showOCR;
    $('#origin-count').hidden = hide && !showChannels && !showOCR;
    $('#origin-controls').hidden = hide;
    if (hide) roundScope.value = changeScope.value = '';
    const groups = core.selectEvidence(state.docs, currentScope());
    const selected = [];
    let records = 0;
    for (const { doc, references } of groups) {
      records += references.length;
      for (const chunk of index.get(doc.id)) selected.push({ ...chunk, references });
    }
    library = core.retrievalIndex(selected);
    selectionCount(records, groups.length);
    $('#chunk-count').textContent = selected.length;
    refreshResults();
  }

  function rebuild(save = true) {
    $('#view-ask').classList.toggle('has-sources', state.docs.length > 0);
    index.clear();
    const { chunkSize, overlap } = state.settings;
    for (const doc of state.docs) {
      const chunks = core.splitPassages(doc.text, chunkSize, overlap).map((chunk) => ({
        ...chunk,
        documentId: doc.id,
        name: doc.name,
        web: doc.web,
      }));
      index.set(doc.id, chunks);
    }
    refreshOrigins();
    renderReview(review.start, true);
    renderOverview();
    renderDocs();
    refreshIndex();
    if (save) store.save();
  }

  function makeDoc(name, text) {
    core.checkSource(text);
    return { id: uuid(), name, text, createdAt: new Date().toISOString() };
  }

  function sourceError(message) {
    if (!chinese) return message;
    if (message === 'This document is empty.') return '文档内容为空。';
    if (message.startsWith('Split this document')) return '请将文档拆分为不超过 500,000 个字符的文件。';
    return '无法读取这个文件，请检查格式和访问权限。';
  }

  function addDoc(name, text) {
    try {
      state.docs.unshift(makeDoc(name, text));
      rebuild();
      notice(t('Indexed ', '已加入索引 · ') + name);
      return true;
    } catch (error) {
      notice(sourceError(error.message));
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
        errors.push(file.name + ' · ' + sourceError(error.message));
      }
    }
    if (incoming.length) {
      state.docs.unshift(...incoming);
      rebuild();
    }
    if (errors.length) notice(t('Skipped ' + errors.length + '. ', '跳过 ' + errors.length + ' 个文件。') + errors[0]);
    else if (incoming.length) notice(t('Indexed ' + incoming.length + ' file(s).', '已为 ' + incoming.length + ' 个文件建立索引。'));
  }

  const pasteKind = $('#paste-kind');
  const drafts = { web: $('#web-text'), workspace: $('#workspace-text'), review: $('#review-text') };
  function selectDraft() {
    for (const [key, area] of Object.entries(drafts)) area.hidden = pasteKind.value !== key;
  }

  // Some engines reject even local File reads in offline mode. Keep each
  // paste draft in its own control. Never discard a draft on a failed import.
  function offerPaste(kind) {
    if (!$('#view-ask').classList.contains('active')) $('[data-view="ask"]').click();
    pasteKind.value = kind;
    selectDraft();
    $('#paste-web').open = true;
    const file = { web: 'hits.jsonl / results.jsonl', review: 'local-rag-review.json',
      workspace: 'local-rag-workspace.json' }[kind];
    webStatus(
      'The browser could not read this file. Paste its contents below. Expected ' + file,
      '浏览器无法读取文件。请在下方粘贴文件内容，格式应与 ' + file + ' 一致。',
    );
    drafts[kind].focus();
    $('#paste-web').scrollIntoView({ block: 'center' });
  }

  async function importWeb(input) {
    webStatus('Reading search records…', '正在读取检索记录…');
    let completed = false;
    $('#import-web').disabled = true;
    $('#add-web-text').disabled = true;
    $('#review-add').disabled = true;
    try {
      const pasted = typeof input === 'string';
      const batch = globalThis.parseWebSources(pasted ? input : await input.text(), core);
      const before = state.docs.length;
      const imported = core.mergeWorkspace(state.docs, batch, uuid);
      const nextReview = batch.review.length ? core.mergeReview(review.rows, batch.review) : null;
      const count = imported.docs.length - before;
      const keepPDF = channelScope.value === 'pdf';
      const added = imported.docs.slice(0, count);
      const quotes = added.filter((doc) => doc.web.kind !== 'snippet').length;
      if (count) {
        state.docs = imported.docs;
        if (!keepPDF) {
          scope.value = 'all';
          roundScope.value = changeScope.value = channelScope.value = '';
        }
        rebuild();
      }
      if (nextReview) setReview(nextReview);
      const duplicates = batch.docs.length - count;
      const summaries = batch.review.filter((row) => row.source.pdfSummary).length;
      const recognized = added.filter((doc) => doc.web.pdf?.ocr).length;
      webStatus(
        batch.lines + ' rows · ' + count + ' added (' + quotes + ' excerpts, ' +
          (count - quotes) + ' snippets) · ' + duplicates + ' duplicates · ' +
          batch.skipped + ' rows without usable text in Link review.' +
          (summaries ? ' ' + summaries + ' PDF summaries for review. Import hits.jsonl for page excerpts.' : '') +
          (recognized ? ' Added ' + recognized + ' OCR excerpts. Compare the original images.' : '') +
          (keepPDF ? ' PDF filters kept.' : '') +
          (batch.legacy ? ' Report ID missing. Round counts exclude these records.' : ''),
        '共 ' + batch.lines + ' 行，新增 ' + count + ' 份资料（' + quotes + ' 条摘录、' +
          (count - quotes) + ' 条摘要），跳过 ' + duplicates + ' 份重复资料。' +
          batch.skipped + ' 行无可用正文，可在线索复核中查看。' +
          (summaries ? '其中有 ' + summaries + ' 条 PDF 汇总。导入 hits.jsonl 可查看分页摘录。' : '') +
          (recognized ? '新增 ' + recognized + ' 条 OCR 摘录，请对照原图。' : '') +
          (keepPDF ? '已保留 PDF 筛选。' : '') +
          (batch.legacy ? '缺少报告编号，轮次统计不包含这些记录。' : ''),
      );
      if (pasted) $('#web-text').value = '';
      completed = true;
      if ($('#view-review').classList.contains('active')) {
        reviewMessage(
          batch.lines + ' rows · ' + count + ' indexed · ' + batch.skipped + ' for review.',
          '共 ' + batch.lines + ' 行，新增 ' + count + ' 份资料，' + batch.skipped + ' 行可复核。',
        );
        if (batch.legacy) review.status = webMessage;
        $('#review-message').textContent = review.status();
      } else {
        notice(t('Added ' + count + ' sources · ' + batch.skipped + ' rows for review.',
          '新增 ' + count + ' 份资料，' + batch.skipped + ' 行可复核。'));
      }
    } catch (error) {
      if (error.name === 'NotReadableError') {
        offerPaste('web');
      } else {
        const line = error.message?.match(/Cannot import line (\d+)/);
        const detail = line
          ? '第 ' + line[1] + ' 行无法导入。请选择 Wide Web Search 的 hits.jsonl 或 results.jsonl。'
          : error.message === 'The search file is empty.' ? '检索文件为空。' : '无法读取检索记录。';
        webStatus(error.message || 'Cannot read search records.', detail);
      }
    } finally {
      $('#import-web').disabled = false;
      $('#add-web-text').disabled = false;
      $('#review-add').disabled = false;
      if (!completed && $('#view-review').classList.contains('active')) {
        review.status = webMessage;
        $('#review-message').textContent = webMessage();
      }
    }
  }

  function positionLabel(origin) {
    return origin.batch + ' #' + origin.originalHit;
  }

  function originLine(origin) {
    const values = [
      origin.collection
        ? reportNames.get(origin.collection) || t('Report ', '报告 ') + origin.collection.slice(0, 8)
        : t('Report ID unavailable', '报告编号未知'),
      positionLabel(origin),
      changes[origin.change],
      t('Combined #', '合并后 #') + origin.hit,
      origin.fetchedAt ? t('Fetched ', '收集于 ') + origin.fetchedAt : '',
      origin.timeMatch && origin.timeMatch !== 'any' ? t(
        'Original date range · ' + origin.timeMatch,
        '原日期范围 · ' + ({
          inside: '范围内', outside: '范围外', unknown: '日期不明',
          uncertain: '日期不精确', conflict: '日期冲突',
        })[origin.timeMatch],
      ) : '',
    ];
    const line = element('div', values.filter(Boolean).join(' · '), 'origin-line');
    if (origin.collection) line.title = origin.collection;
    return line;
  }

  const dateLabels = new Map([
    ['updated', '更新'], ['published', '发布'], ['first_published', '首次出版'],
    ['asked', '提问'], ['indexed', '收录'], ['submitted', '提交'], ['catalog_date', '登记'],
  ]);

  function recordLabel(web) {
    const item = web?.feed || web?.headline || web?.sitemap;
    if (item) return item.ref + '#' + item.entry;
    if (web?.pdf) return web.pdf.ref + '#' + web.pdf.page;
    return web?.window?.id || '';
  }

  const mapFields = {
    news_title: ['News title', '新闻标题'],
    news_keywords: ['News keywords', '新闻关键词'],
    image_title: ['Image title', '图片标题'],
    image_caption: ['Image caption', '图片说明'],
    video_title: ['Video title', '视频标题'],
    path: ['URL path', '网址路径'],
    slug: ['URL words', '网址中的词'],
    slug_code: ['URL code', '网址中的编号'],
  };

  function appendPublisherTime(parent, label, stamp) {
    if (!stamp) return;
    const line = element('div', label + ' ', 'publisher-time');
    const time = element('time', stamp);
    time.dateTime = stamp.replace(' ', 'T');
    line.append(time);
    if (stamp.length > 10 && !/(?:Z|[+-]\d\d:\d\d)$/u.test(stamp))
      line.append(t(' (time zone unspecified)', '（时区未注明）'));
    parent.append(line);
  }

  function discoveryLine(web) {
    const ref = recordLabel(web);
    const feed = web.feed;
    if (web.pdf) {
      const pdf = web.pdf;
      const page = t('Physical page ' + pdf.page, '物理页码 ' + pdf.page);
      const scan = pdf.ocr;
      const image = scan ? 'OCR · ' + scan.languages + ' · ' + scan.edge + ' px' : '';
      return [ref, page, image, t('Hit #', '命中 #') + pdf.hit, pdf.sha256.slice(0, 12)].filter(Boolean).join(' · ');
    }
    if (feed) {
      const warning = feed.unread === 'external'
        ? t('External content unread', '未读取外部正文')
        : feed.unread ? t('Unsupported content', '正文格式暂不支持') : '';
      const range = '[' + feed.start + ', ' + (feed.start + feed.length) + ')';
      return [
        t('Feed ', '订阅源 ') + ref, feed.field,
        t('Code points ', '码点范围 ') + range,
        changes[feed.change], feed.partial ? t('Partial text', '部分文字') : '', warning,
      ].filter(Boolean).join(' · ');
    }
    if (web.headline || web.sitemap) {
      const item = web.headline || web.sitemap;
      const status = reviewStates.get(item.status).textContent;
      return [
        (web.sitemap ? t('Sitemap ', '站点地图 ') : t('Publisher list ', '发布方列表 ')) + ref,
        web.sitemap ? t(...mapFields[item.field]) : item.field, status,
        item.change === 'known' ? t('Known URL', '已有网址') : t('Additional URL', '新增网址'),
      ].join(' · ');
    }
    if (web.window) {
      const w = web.window;
      const match = {
        inside: t('Inside', '范围内'), outside: t('Outside', '范围外'),
        uncertain: t('Imprecise date', '日期不精确'), unknown: t('Unknown date', '日期不明'),
      }[w.match];
      return [
        t('Date window', '检索时段') + (ref ? ' ' + ref : ''),
        (w.since || '…') + ' – ' + (w.until || '…'),
        w.field + ' (' + t(w.dateKind, dateLabels.get(w.dateKind) || w.dateKind) + ')',
        match, changes[w.change],
      ].filter(Boolean).join(' · ');
    }
    return '';
  }

  function appendAddress(node, web, open = false) {
    if (web.origin || web.unidentified) node.append(originLine(web.origin || web.unidentified));
    const text = discoveryLine(web);
    if (text) {
      const line = element('div', text, 'origin-line discovery');
      const item = web.feed || web.headline || web.sitemap;
      if (item) line.title = 'SHA-256 · ' + item.sha256;
      if (web.sitemap) {
        appendPublisherTime(line, t('News published', '新闻发布于'), item.newsPublished);
        appendPublisherTime(line, t('Last modified', '最后修改于'), item.lastmod);
      }
      node.append(line);
    }
    if (web.pdf) {
      const pdf = web.pdf;
      const detail = element('details', undefined, 'pdf-origin');
      detail.open = open;
      detail.append(element('summary', t('PDF position and input version', 'PDF 位置与输入版本')));
      const hashLabel = pdf.method === 'local_text' ? t('Transcript SHA-256', '分页文字 SHA-256')
        : t('File SHA-256', '文件 SHA-256');
      detail.append(element('p', hashLabel), element('code', pdf.sha256));
      const scan = pdf.ocr;
      if (scan) {
        const method = scan.full_page ? t('Full page', '整页识别') : t('No text layer found', '无可读文字层');
        const counter = scan.low_confidence + ' / ' + scan.words;
        const note = t('Page words below 60 confidence · ', '全页置信度低于 60 的词数 · ') + counter;
        detail.append(
          element('p', ['Tesseract', scan.languages, method, scan.edge + ' px'].join(' · ')),
          element('p', note),
          element('p', t('Recognized page text SHA-256', '本次识别的页内文字 SHA-256')),
          element('code', scan.text_sha256),
        );
      }
      const range = (span) => span[0] === span[1] ? String(span[0]) : span.join('–');
      for (const term of pdf.terms) {
        let note = term.name;
        if (term.ordinals) {
          note += t(' · occurrence #', ' · 页内第 ') + range(term.ordinals) + t('', ' 处');
          if (!term.context || range(term.ordinals) !== range(term.context))
            note += t(' · Check nearby text on the original page', ' · 部分命中靠近摘录边缘，请核对原页');
        }
        detail.append(element('p', note));
      }
      detail.append(element('p', t(
        'Page numbers follow file order. Compare the original, especially for scans and revised files.',
        '页码按文件顺序计算。扫描件或修订版本请对照原页。',
      ), 'small'));
      if (pdf.method !== 'local_text') detail.append(copyControls(pdf.sha256, pdf.page));
      node.append(detail);
    }
  }

  function sourceLink(url, label) {
    const link = element('a', label + new URL(url).host, 'source-link');
    link.href = url;
    link.target = '_blank';
    link.title = url;
    link.rel = 'noopener noreferrer nofollow';
    link.referrerPolicy = 'no-referrer';
    return link;
  }

  function locationLabel(range, pdf) {
    const source = t('Source UTF-16 ', '原文 UTF-16 ') + '[' + range.start + ', ' + range.end + ')';
    if (!pdf) return source;
    const page = t('PDF page ' + pdf.page + ' · extracted characters ', 'PDF 第 ' + pdf.page + ' 页 · 提取文字第 ');
    return page + (pdf.start + 1) + '–' + pdf.end + t('', ' 个字符') + ' · ' + source;
  }

  function searchLabels(name, web) {
    if (!web) return name.normalize('NFKC').toLowerCase();
    const origin = web.origin || web.unidentified;
    return [
      name, web.resultId, web.provider, web.publisher, web.origin?.collection,
      origin && positionLabel(origin), origin && changes[origin.change],
      new URL(web.url).host, discoveryLine(web), web.date, web.locator,
      web.feed?.sha256, web.headline?.sha256, web.sitemap?.sha256, web.sitemap?.field,
      web.sitemap?.lastmod, web.sitemap?.newsPublished,
      web.pdf?.sha256, web.pdf?.method, web.pdf && pdfMethod(web.pdf.method),
      web.pdf?.terms.map((term) => term.name).join(' '), web.pdf?.ocr?.text_sha256,
    ].join(' ').normalize('NFKC').toLowerCase();
  }

  function sourceExpansion(article) {
    const pdfs = [...article.querySelectorAll('.origin-list .pdf-origin')];
    return {
      file: Boolean(article.querySelector('.web-info > .pdf-origin[open]')),
      list: Boolean(article.querySelector('.origin-list[open]')),
      records: pdfs.map((pdf) => pdf.open),
    };
  }

  function sourceInfo(web, references = [], expanded = {}) {
    const info = element('div', undefined, 'web-info');
    const link = sourceLink(core.originalLink(web), web.pdf
      ? t('Open page ' + web.pdf.page + ' · ', '打开第 ' + web.pdf.page + ' 页 · ')
      : t('Open source · ', '查看原文 · '));
    const kind = t(web.dateKind || 'date', dateLabels.get(web.dateKind) || web.dateKind || '日期');
    const date = web.date ? kind + ' ' + web.date : '';
    const locator = web.pdf && chinese
      ? 'PDF 第 ' + web.pdf.page + ' 页 · 提取文字第 ' + (web.pdf.offset + 1) + '–' +
        (web.pdf.offset + web.pdf.length) + ' 个字符'
      : web.locator;
    const parts = [web.provider, web.publisher, date, web.resultId, locator].filter(Boolean);
    info.append(element('strong', evidenceLabel(web), 'source-kind'), link, parts.join(' · '));
    const warning = core.recognitionSummary({ web, references });
    if (warning) info.append(recognitionNote(warning));
    if (web.pdf && comparison.showModal) {
      const file = recognizedEditions.get(core.editionId(web));
      if (file) info.append(compareAction(file, web.pdf.page));
    }
    appendAddress(info, web, expanded.file);
    if (references.length > 1) {
      const details = element('details', undefined, 'origin-list');
      details.append(element('summary', references.length + t(' matching records for this passage', ' 条记录包含此片段')));
      const list = element('ul');
      function populate() {
        if (list.childElementCount) return;
        for (const [i, ref] of references.entries()) {
          const item = element('li');
          appendAddress(item, ref.web, expanded.records?.[i]);
          if (!item.childElementCount) item.textContent = t('Source without a search round', '未注明检索轮次的来源');
          list.append(item);
        }
      }
      details.addEventListener('toggle', () => { if (details.open) populate(); });
      if (expanded.list) {
        details.open = true;
        populate();
      }
      details.append(list);
      info.append(details);
    }
    return info;
  }

  function openLibrary(term = '') {
    const filter = $('#filter-docs');
    filter.value = term;
    filterDocs();
    $('[data-view="library"]').click();
    filter.focus();
    filter.scrollIntoView({ block: 'center' });
  }

  function filterDocs(start = 0) {
    const term = $('#filter-docs').value.trim().normalize('NFKC').toLowerCase();
    const address = core.exactAddress(term);
    // Look through every record, even if its card isn't on the current page.
    // A title containing R2 #10 must never pass the exact R2 #1 filter.
    shelf.selected = term ? state.docs.filter((doc) => address
      ? core.referenceKeys(doc.web).includes(address)
      : indexedLabel(doc).includes(term)) : state.docs;
    const visible = shelf.selected.length;
    const total = state.docs.length;
    $('#library-reset').hidden = !term;
    $('#library-count').textContent = t(
      visible + ' of ' + total + (total === 1 ? ' source' : ' sources'),
      '显示 ' + visible + ' 份，共 ' + total + ' 份资料',
    );
    const select = $('#library-page');
    const pages = [];
    for (let i = 0; i < visible; i += shelf.size)
      pages.push(new Option((i + 1) + '–' + Math.min(i + shelf.size, visible), String(i)));
    select.replaceChildren(...pages);
    renderLibrary(start);
  }

  function renderLibrary(start) {
    const { selected, size } = shelf;
    const last = Math.max(0, Math.ceil(selected.length / size) - 1) * size;
    shelf.start = Math.min(last, Math.max(0, start));
    $('#library-pages').hidden = selected.length <= size;
    $('#library-page').value = String(shelf.start);
    $('#library-back').disabled = !shelf.start;
    $('#library-next').disabled = shelf.start === last;
    $('#library-continue').hidden = shelf.start === last;
    const page = selected.slice(shelf.start, shelf.start + size);
    // A narrower filter often keeps the same first page. Keep its controls,
    // selection and open passages in place when the cards haven't changed.
    if (page.length && page.length === shelf.shown.length && page.every((doc, i) => doc === shelf.shown[i])) return;
    for (const [id, viewer] of inspections) {
      if (viewer.pdf?.open) shelf.pdfs.add(id);
      else shelf.pdfs.delete(id);
      const range = viewer.current();
      if (range) shelf.ranges.set(id, range);
      else shelf.ranges.delete(id);
    }
    inspections.clear();
    shelf.shown = page;
    const box = $('#library-docs');
    box.replaceChildren(...page.map((doc) => documentCard(doc, true)));
    if (!selected.length) box.append(element('p', state.docs.length
      ? t('No sources match this filter.', '没有符合条件的资料。')
      : t('No documents indexed yet.', '还没有已索引的文档。'), 'empty'));
  }

  function inspectSource(hit) {
    const i = state.docs.findIndex((doc) => doc.id === hit.documentId);
    if (i === -1) return;
    $('#filter-docs').value = '';
    filterDocs(Math.floor(i / shelf.size) * shelf.size);
    $('[data-view="library"]').click();
    inspections.get(hit.documentId)?.inspect(hit.position, hit.endPosition);
  }

  // This list lives only in this tab and in explicit review downloads. It
  // never becomes a document or enters the workspace autosave channel.
  const review = { rows: [], selected: [], start: 0, pageSize: 16, status: () => '' };
  const reviewStates = new Map($$('#review-reading option').map((option) => [option.value, option]));
  // Both sources and review rows get a new object when their metadata
  // changes. Only a review checkbox can change in place.
  let labelCache = new WeakMap();
  function indexedLabel(row) {
    let text = labelCache.get(row);
    if (text === undefined) {
      text = searchLabels(row.name, row.source || row.web);
      labelCache.set(row, text);
    }
    return text;
  }

  const reviewFilters = ['#review-search', '#review-kind', '#review-reading', '#review-evidence', '#review-progress'];

  function reviewMessage(en, zh) {
    review.status = () => t(en, zh);
    $('#review-message').textContent = review.status();
  }

  function reviewChannel(row) {
    const { source } = row;
    if (source.sitemap) return 'sitemap';
    if (source.headline) return 'headline';
    if (source.feed || source.window) return core.sourceChannel(source);
    return row.reason;
  }

  function reviewCount() {
    const total = review.rows.length;
    const checked = review.rows.reduce((n, row) => n + Number(row.checked), 0);
    const n = review.selected.length;
    const until = Math.min(review.start + review.pageSize, n);
    const range = n ? review.start + 1 + '–' + until : '0';
    $('#review-count').textContent = t(
      range + ' of ' + n + ' filtered · ' + checked + ' of ' + total + ' checked',
      '筛选后第 ' + range + ' 条，共 ' + n + ' 条 · 已复核 ' + checked + ' / ' + total,
    );
    $('#show-review').hidden = total === 0;
    $('#show-review').textContent = t('Review links', '复核线索') + ' · ' + (total - checked) + ' / ' + total;
    const active = reviewFilters.slice(1).filter((key) => $(key).value).length;
    $('#review-options').textContent = t('Filters', '筛选') + (active ? ' · ' + active : '');
    $('#review-back').hidden = $('#review-next').hidden = n <= review.pageSize;
    $('#review-back').disabled = !review.start;
    $('#review-next').disabled = until >= n;
    $('#review-download').disabled = !n;
    $('#review-clear').disabled = !total;
  }

  function reviewCard(row) {
    const { source, name } = row;
    const card = element('article');
    const body = element('div');
    const reason = source.pdfSummary
      ? t('PDF summary. Import hits.jsonl to see page excerpts.', 'PDF 汇总。导入 hits.jsonl 可查看分页摘录。')
      : {
      metadata: t('Title or metadata only', '仅标题或元数据'),
      directory: t('Directory entry', '目录条目'),
      link: t('Link only', '仅链接'),
    }[row.reason];
    body.append(
      element('div', t('Line ', '原始行 ') + row.line + ' · ' + reason, 'small'),
      element('h3', name),
      sourceLink(source.url, t('Open link · ', '打开链接 · ')),
    );
    const sourceData = [source.provider, source.publisher, !source.sitemap && source.date, source.resultId];
    body.append(element('div', sourceData.filter(Boolean).join(' · '), 'small'));
    appendAddress(body, source);
    const from = source.feed?.url || source.headline?.url || source.sitemap?.url;
    if (from) body.append(sourceLink(from, source.sitemap
      ? t('Open sitemap · ', '打开站点地图 · ') : t('Open original list · ', '打开原始列表 · ')));
    const local = byResult.get(source.resultId);
    const available = local ? labels[local.kind] : t('No text', '暂无文字');
    body.append(element('div', t('In this library · ', '本地文档库 · ') + available, 'small availability'));
    if (local) {
      body.append(action(t('Compare indexed text', '对照已收录的文字'),
        () => openLibrary(source.resultId), 'compare'));
    }
    const label = element('label', undefined, 'review-toggle');
    const check = element('input');
    check.type = 'checkbox';
    check.checked = row.checked;
    check.setAttribute('aria-label', t('Reviewed · ', '已复核 · ') + name);
    check.addEventListener('change', () => {
      row.checked = check.checked;
      if (!$('#review-progress').value) return reviewCount();
      const index = [...$('#review-list').children].indexOf(card);
      const scroll = $('#review-list').scrollTop;
      renderReview(review.start);
      const toggles = $$('#review-list input');
      const target = toggles[Math.min(index, toggles.length - 1)] || $('#review-progress');
      $('#review-list').scrollTop = scroll;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest' });
    });
    label.append(check, t('Reviewed', '已复核'));
    card.append(body, label);
    return card;
  }

  function renderReview(start = 0, keepScroll = false) {
    const term = $('#review-search').value.trim().normalize('NFKC').toLowerCase();
    const address = core.exactAddress(term);
    const kind = $('#review-kind').value;
    const progress = $('#review-progress').value;
    const evidence = $('#review-evidence').value;
    const hasStatus = review.rows.some(({ source }) =>
      ((!kind || kind === 'headline') && source.headline) ||
      ((!kind || kind === 'sitemap') && source.sitemap));
    $('#read-field').hidden = !hasStatus;
    if (!hasStatus) $('#review-reading').value = '';
    const reading = $('#review-reading').value;
    review.selected = review.rows.filter((row) => {
      if (kind && reviewChannel(row) !== kind) return false;
      if (reading && (row.source.headline || row.source.sitemap)?.status !== reading) return false;
      if (progress && row.checked !== (progress === 'checked')) return false;
      if (evidence && (byResult.get(row.source.resultId)?.kind || 'none') !== evidence) return false;
      if (address) return core.referenceKeys(row.source).includes(address);
      return !term || indexedLabel(row).includes(term);
    });
    const size = review.pageSize;
    const last = Math.max(0, Math.ceil(review.selected.length / size) - 1) * size;
    review.start = Math.min(last, Math.max(0, start));
    const list = $('#review-list');
    const scroll = list.scrollTop;
    const visible = review.selected.slice(review.start, review.start + size);
    list.replaceChildren(...visible.map(reviewCard));
    if (!visible.length) list.append(element('p', review.rows.length
      ? t('No links match these filters.', '当前筛选条件下没有线索。')
      : t('Import hits.jsonl or load a saved list to begin.', '导入 hits.jsonl 或载入已保存的清单后即可开始。'),
    'small'));
    list.scrollTop = keepScroll ? scroll : 0;
    $('#review-message').textContent = review.status();
    reviewCount();
  }

  function resetReview() {
    for (const key of reviewFilters) $(key).value = '';
    renderReview();
  }

  function showReviewStart() {
    $('#review-heading').focus({ preventScroll: true });
    $('#view-review').scrollIntoView({ block: 'start' });
  }

  function openReview() {
    $('#toast').classList.remove('show');
    $('[data-view="review"]').click();
    if (window.matchMedia('(max-width: 620px)').matches) return showReviewStart();
    $('#review-search').focus();
    $('#review-search').scrollIntoView({ block: 'center' });
  }

  function setReview(rows, fromPaste = false) {
    const added = rows.length - review.rows.length;
    const empty = !review.rows.length;
    review.rows = rows;
    const compact = rows.length && window.matchMedia('(max-width: 620px)').matches;
    const active = $('#view-review').classList.contains('active');
    if (compact && (empty || active)) $('#review-tools').open = false;
    if (added) resetReview();
    else renderReview(review.start, true);
    const message = [added + (added === 1 ? ' new row' : ' new rows') + ' in the review list.',
      '复核清单新增 ' + added + ' 条记录。'];
    reviewMessage(...message);
    if (fromPaste) webStatus(...message);
    if (compact && active) showReviewStart();
  }

  $('#show-review').addEventListener('click', openReview);
  $('#review-options').addEventListener('click', () => {
    const expanded = $('#review-filters').classList.toggle('expanded');
    $('#review-options').setAttribute('aria-expanded', String(expanded));
  });
  $('#review-reset').addEventListener('click', resetReview);
  for (const key of reviewFilters)
    $(key).addEventListener(key === '#review-search' ? 'input' : 'change', () => renderReview());
  $('#review-back').addEventListener('click', () => {
    renderReview(review.start - review.pageSize);
    if ($('#review-back').disabled) $('#review-next').focus();
  });
  $('#review-next').addEventListener('click', () => {
    renderReview(review.start + review.pageSize);
    if ($('#review-next').disabled) $('#review-back').focus();
  });
  $('#review-download').addEventListener('click', () => {
    downloadJSON(core.exportReview(review.selected), 'local-rag-review.json');
  });
  $('#review-clear').addEventListener('click', () => {
    if (!confirm(t('Clear this tab’s review list? Indexed documents will stay.',
      '清空当前标签页的复核清单？已收录的文档会保留。'))) return;
    review.rows = [];
    $('#review-tools').open = true;
    reviewMessage('Review list cleared.', '复核清单已清空。');
    resetReview();
  });
  $('#review-import').addEventListener('click', () => $('#review-file').click());
  $('#review-file').addEventListener('change', (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) importSaved(file, 'review');
  });
  $('#review-add').addEventListener('click', () => $('#web-file').click());

  function chunkLabel(start, end = start) {
    return String(start + 1) + (end === start ? '' : '–' + (end + 1));
  }

  function chunkViewer(id, chunks, openedAt) {
    const details = element('details');
    const summary = element('summary', t('Inspect chunks', '查看片段'));
    const content = element('p', '', 'chunk-view');
    const counter = element('span');
    const controls = element('div', undefined, 'chunk-pages');
    let page = 0;
    let through = 0;
    const previous = action(t('Previous', '上一段'), () => show(page - 1));
    const next = action(t('Next', '下一段'), () => show(through + 1));
    function show(i, end = i) {
      page = i;
      through = end;
      counter.textContent = chunkLabel(page, through) + t(' of ', ' / ') + chunks.length;
      previous.disabled = page === 0;
      next.disabled = through === chunks.length - 1;
      content.textContent = core.passageText(chunks[page], through);
    }
    details.addEventListener('toggle', () => {
      if (details.open) show(page, through);
      else content.textContent = '';
    });
    function inspect(position, endPosition) {
      details.open = true;
      show(position, endPosition);
      summary.focus();
      summary.scrollIntoView({ block: 'center' });
    }
    inspections.set(id, { inspect, current: () => details.open ? [page, through] : undefined });
    if (openedAt !== undefined) {
      details.open = true;
      show(...openedAt);
    }
    details.append(summary, content);
    if (chunks.length > 1) {
      controls.append(previous, counter, next);
      details.append(controls);
    }
    return details;
  }

  function documentCard(doc, full) {
    const chunks = index.get(doc.id);
    const row = element('div', undefined, 'doc');
    const info = element('div');
    info.append(
      element('strong', sourceTitle(doc)),
      element(
        'span',
        chunks.length +
          t(chunks.length === 1 ? ' chunk · ' : ' chunks · ', ' 个片段 · ') +
          doc.text.length.toLocaleString() +
          t(' chars', ' 个字符'),
      ),
    );
    if (full) {
      if (doc.web) {
        info.append(sourceInfo(doc.web, [], { file: shelf.pdfs.has(doc.id) }));
        if (doc.web.origin || doc.web.pdf) {
          const preview = !doc.web.pdf && doc.text.length > 300 ? doc.text.slice(0, 300) + '…' : doc.text;
          info.append(element('p', preview, 'web-preview'));
        }
      }
      if (chunks.length) {
        info.append(chunkViewer(doc.id, chunks, shelf.ranges.get(doc.id)));
        if (doc.web?.pdf) inspections.get(doc.id).pdf = info.querySelector('.pdf-origin');
      }
    } else if (doc.web) {
      const hint = doc.web.origin ? ' · ' + positionLabel(doc.web.origin) : '';
      info.append(element('span', evidenceLabel(doc.web) + hint + (doc.web.pdf ? ' · ' + recordLabel(doc.web) : '') + ' · ' + new URL(doc.web.url).host));
    }
    const remove = action(t('Remove', '移除'), () => {
      const list = full ? '#library-docs' : '#docs';
      const i = [...$(list).children].indexOf(row);
      state.docs = state.docs.filter((item) => item.id !== doc.id);
      rebuild();
      const buttons = $$(list + ' .icon');
      const fallback = full ? $('#filter-docs') : $('#file-input');
      (buttons[Math.min(i, buttons.length - 1)] || fallback).focus();
      notice(t('Removed ', '已移除 · ') + doc.name);
    }, 'icon');
    remove.setAttribute('aria-label', t('Remove ', '移除 ') + doc.name);
    row.append(info, remove);
    return row;
  }

  function renderDocs(keepOpen = false) {
    shelf.shown = [];
    if (!keepOpen) {
      // Chunks may move after an edit or a change in retrieval settings.
      shelf.ranges.clear();
      shelf.pdfs.clear();
      inspections.clear();
    }
    const box = $('#docs');
    box.replaceChildren();
    if (!state.docs.length) box.append(element('p', t('No documents indexed yet.', '还没有已索引的文档。'), 'empty'));
    const all = $('#browse-library');
    all.hidden = state.docs.length <= shelf.size;
    all.textContent = t(
      'First ' + shelf.size + ' below · Browse all ' + state.docs.length,
      '下方显示前 ' + shelf.size + ' 份 · 查看全部 ' + state.docs.length + ' 份',
    );
    for (const doc of state.docs.slice(0, shelf.size)) box.append(documentCard(doc, false));
    filterDocs(shelf.start);
  }

  function evidenceText(hit, excerpts) {
    const { text } = hit;
    const p = element('p');
    let cursor = 0;
    const quotes = excerpts
      .map(({ sentence, sourceRange, pdfRange }) => ({
        sentence, pdfRange,
        start: sourceRange && hit.sourceRange
          ? sourceRange.start - hit.sourceRange.start : text.indexOf(sentence),
      }))
      .sort((a, b) => a.start - b.start);
    for (const { sentence, start, pdfRange } of quotes) {
      if (start < cursor) continue;
      const mark = element('mark', sentence);
      if (hit.sourceRange) {
        const offset = hit.sourceRange.start + start;
        mark.title = locationLabel({ start: offset, end: offset + sentence.length }, pdfRange);
      }
      p.append(text.slice(cursor, start), mark);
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
    function show(start, expanded = []) {
      offset = start;
      const hits = results.page(start, size);
      previous.disabled = start === 0;
      next.disabled = start + hits.length >= results.total;
      $('#evidence-pages').hidden = results.total <= size;
      const range = start + 1 + '–' + (start + hits.length);
      const unit = results.hasRanges ? 'passage' : 'chunk';
      $('#match-count').textContent = results.total
        ? t(
          range + ' of ' + results.total + ' matching ' + unit + (results.total === 1 ? '' : 's'),
          '第 ' + range + (results.hasRanges ? ' 条结果，共匹配 ' : ' 个片段，共匹配 ') +
            results.total + (results.hasRanges ? ' 条' : ' 个'),
        )
        : t('0 matching chunks', '没有匹配的片段');
      box.replaceChildren();
      if (!hits.length)
        box.append(element('p', t('No matching evidence. Try a broader question.', '未找到匹配的证据。请试试范围更广的问题。'), 'empty'));
      hits.forEach((hit, index) => {
        const rank = start + index;
        const article = element('article', undefined, 'hit');
        article.id = 'evidence-' + rank;
        article.tabIndex = -1;
        const header = element('header');
        header.append(
          element('strong', '[' + (rank + 1) + '] ' + sourceTitle(hit) + t(' · chunk ', ' · 片段 ') + chunkLabel(hit.position, hit.endPosition)),
          element('span', t('Score ', '得分 ') + hit.score.toFixed(3)),
        );
        const scores = element(
          'div',
          t('Term coverage ', '词项覆盖率 ') +
            Math.round(hit.lexical * 100) +
            t('% · TF-IDF cosine ', '% · TF-IDF 余弦相似度 ') +
            hit.similarity.toFixed(3) +
            (hit.sourceRange ? ' · ' + locationLabel(hit.sourceRange, hit.pdfRange) : ''),
          'small',
        );
        const context = action(
          t('Inspect in library', '在文档库查看'),
          () => inspectSource(hit),
          'context',
        );
        article.append(
          header,
          scores,
          evidenceText(
            hit,
            excerpts.filter((e) => e.rank === rank),
          ),
          context,
        );
        if (hit.web) {
          article.append(sourceInfo(hit.web, hit.references, expanded[index]));
          const count = byResult.get(hit.web.resultId)?.count;
          if (count > 1) {
            article.append(action(
              t(
                'Compare all ' + count + ' records for this URL in the library',
                '在文档库对照此网址的全部 ' + count + ' 条记录',
              ),
              () => openLibrary(hit.web.resultId),
              'compare',
            ));
          }
        }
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
    function highlight(article, sentence) {
      $$('#hits mark[aria-current]').forEach((node) => node.removeAttribute('aria-current'));
      const selected = [...article.querySelectorAll('mark')].find(
        (mark) => mark.textContent === sentence,
      );
      selected?.setAttribute('aria-current', 'true');
      return selected || article;
    }
    return {
      focus(rank, sentence) {
        if (offset !== 0) show(0);
        const article = $('#evidence-' + rank);
        const target = highlight(article, sentence);
        article.focus();
        target.scrollIntoView({ block: 'center' });
      },
      relabel() {
        const current = box.querySelector('mark[aria-current]');
        const article = current?.closest('article').id;
        const expanded = $$('#hits article').map(sourceExpansion);
        const scrollTop = box.scrollTop;
        show(offset, expanded);
        if (article) highlight($('#' + article), current.textContent);
        box.scrollTop = scrollTop;
      },
    };
  }

  let relabelResults;

  function answer(query) {
    const start = performance.now();
    state.lastQuery = query;
    $('#match-query').textContent = query;
    const results = library.search(query, state.settings.lexicalWeight);
    const hits = results.page(0, state.settings.topK);
    const excerpts = core.excerpts(query, hits);
    const view = renderHits(results, excerpts);
    const download = $('#export-matches');
    download.disabled = results.total === 0;
    const settings = { ...state.settings };
    const filters = currentScope();
    download.onclick = () => {
      try {
        const output = core.exportMatches(query, results, settings, filters);
        downloadJSON(output, 'local-rag-matches.json');
      } catch {
        notice(t('Could not export matches. Try a smaller source selection.', '无法导出匹配结果，请缩小检索范围。'));
      }
    };
    renderAnswer(hits, excerpts, view.focus);
    const elapsed = Math.round(performance.now() - start);
    const latency = () => {
      $('#latency').textContent = elapsed + t(' ms', ' 毫秒');
    };
    latency();
    relabelResults = () => {
      view.relabel();
      renderAnswer(hits, excerpts, view.focus);
      latency();
    };
  }

  function renderAnswer(hits, excerpts, focus) {
    const body = $('#answer');
    body.classList.toggle('empty', !excerpts.length);
    body.replaceChildren();
    if (!excerpts.length) {
      body.textContent = hits.length
        ? t('No passage matched closely enough to quote. Review the ranked evidence below.', '没有匹配程度足够高的句子，请查看相关证据。')
        : t('No evidence matched this question yet.', '当前范围内还没有匹配该问题的证据。');
    }
    for (const { sentence, rank, sourceRange, pdfRange, context = [] } of excerpts) {
      const source = hits[rank];
      const p = element('p');
      if (source.web) {
        const address = [source.web.origin && positionLabel(source.web.origin), recordLabel(source.web),
          source.web.pdf?.sha256.slice(0, 12)]
          .filter(Boolean).join(' · ');
        const origin = address ? ' · ' + address : '';
        p.append(element('span', evidenceLabel(source.web) + origin + ' · ', 'source-kind'));
      }
      function showContext(side) {
        const line = context.find((part) => part.side === side);
        if (!line) return;
        const label = side === 'before' ? t('Previous text', '上文') : t('Following text', '下文');
        const edge = line.extendsChunk ? t(' (across chunks)', '（跨片段）') : '';
        const note = element('span', label + edge + ' · ' + line.text, 'pdf-context');
        note.title = locationLabel(line.sourceRange, line.pdfRange);
        p.append(note);
      }
      p.append(sentence + ' ');
      const where = source.web?.pdf
        ? t(' · p. ' + source.web.pdf.page + ' · chunk ', ' · 第 ' + source.web.pdf.page + ' 页 · 片段 ')
        : '#';
      const label = '[' + (rank + 1) + '] ' + sourceTitle(source) + where +
        chunkLabel(source.position, source.endPosition);
      const citation = action(label, () => focus(rank, sentence), 'citation');
      if (sourceRange) citation.title = locationLabel(sourceRange, pdfRange);
      citation.setAttribute('aria-label', label + ' · ' + sentence.slice(0, 80));
      p.append(citation);
      if (source.recognition) p.append(recognitionNote(source.recognition));
      showContext('before');
      showContext('after');
      body.append(p);
    }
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
        element('p', query + ' · ' + (rank >= 0 ? t('hit at rank ', '命中排名 ') + (rank + 1) : t('miss', '未命中')), 'small'),
      );
    }
    $('#hit-rate').textContent = Math.round((found / cases.length) * 100) + '%';
    $('#mrr').textContent = (reciprocal / cases.length).toFixed(2);
    $('#eval-count').textContent = cases.length;
  }

  function downloadJSON(data, filename) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = element('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportWorkspace() {
    const data = { ...workspace(), exportedAt: new Date().toISOString() };
    downloadJSON(data, 'local-rag-workspace.json');
  }

  async function importSaved(input, kind) {
    const pasted = typeof input === 'string';
    const report = (en, zh) => {
      if (pasted) webStatus(en, zh);
      else if (kind === 'review') reviewMessage(en, zh);
      else notice(t(en, zh));
    };
    try {
      const text = pasted ? input : await input.text();
      const data = JSON.parse(text.replace(/^\uFEFF/u, ''));
      if (kind === 'review') {
        setReview(core.importReview(review.rows, data), pasted);
      } else {
        const before = state.docs.length;
        const imported = core.mergeWorkspace(state.docs, data, uuid);
        if (!before) state.settings = imported.settings;
        state.docs = imported.docs;
        syncControls();
        rebuild();
        const count = state.docs.length - before;
        report(
          'Imported ' + count + (count === 1 ? ' source. ' : ' sources. ') +
            (before ? 'Current settings retained.' : 'Workspace settings restored.'),
          '已导入 ' + (state.docs.length - before) + ' 份资料。' +
            (before ? '保留当前设置。' : '已恢复工作区设置。'),
        );
      }
      if (pasted) drafts[kind].value = '';
    } catch (error) {
      if (!pasted && error.name === 'NotReadableError') offerPaste(kind);
      else if (kind === 'review') report('Could not load this review list. Choose local-rag-review.json.',
        '无法载入此清单，请选择 local-rag-review.json。');
      else report('Cannot read this workspace. Check the JSON format and the 500,000 character limit per source.',
        '无法读取工作区。请核对 JSON 格式，每份资料最多 500,000 个字符。');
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
  pdfScope.addEventListener('change', () => {
    pdfPage.value = '';
    refreshIndex();
  });
  for (const selector of [scope, roundScope, changeScope, channelScope, pdfPage, ocrScope])
    selector.addEventListener('change', refreshIndex);
  $('#filter-docs').addEventListener('input', () => filterDocs());
  $('#browse-library').addEventListener('click', () => openLibrary());
  $('#library-reset').addEventListener('click', () => openLibrary());
  $('#library-page').addEventListener('change', (event) => renderLibrary(Number(event.target.value)));
  $('#library-back').addEventListener('click', () => {
    renderLibrary(shelf.start - shelf.size);
    if ($('#library-back').disabled) $('#library-next').focus();
  });
  $('#library-next').addEventListener('click', () => {
    renderLibrary(shelf.start + shelf.size);
    if ($('#library-next').disabled) $('#library-back').focus();
  });
  $('#library-continue').addEventListener('click', () => {
    renderLibrary(shelf.start + shelf.size);
    $('#library-page').focus();
    $('#library-pages').scrollIntoView({ block: 'start' });
  });
  $('#import-web').addEventListener('click', () => $('#web-file').click());
  selectDraft();
  pasteKind.addEventListener('change', selectDraft);
  $('#add-web-text').addEventListener('click', () => {
    const kind = pasteKind.value;
    if (kind === 'web') importWeb(drafts.web.value);
    else importSaved(drafts[kind].value, kind);
  });
  $('#web-file').addEventListener('change', (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) importWeb(file);
  });
  $('#import-workspace').addEventListener('click', () => $('#workspace-file').click());
  $('#workspace-file').addEventListener('change', (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) importSaved(file, 'workspace');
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
    if (!text) return notice(t('Paste a note first', '请先粘贴笔记内容。'));
    const title = $('#note-title').value.trim() || 'pasted-note.md';
    if (addDoc(title, text)) {
      $('#paste').value = '';
      $('#note-title').value = '';
    }
  });
  $('#ask').addEventListener('click', () => {
    const query = $('#query').value.trim();
    if (query) answer(query);
    else notice(t('Ask a question first', '请先输入问题。'));
  });
  $('#query').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) $('#ask').click();
  });
  $('#run-eval').addEventListener('click', runEval);
  $$('.tab').forEach((tab) =>
    tab.addEventListener('click', () => {
      $('#toast').classList.remove('show');
      $$('.tab').forEach((item) => {
        item.classList.toggle('active', item === tab);
        item.setAttribute('aria-pressed', String(item === tab));
      });
      $$('.view').forEach((view) =>
        view.classList.toggle('active', view.id === 'view-' + tab.dataset.view),
      );
    }),
  );
  for (const button of $$('[data-jump]')) {
    button.addEventListener('click', () => {
      const target = document.getElementById(button.dataset.jump);
      target.focus();
      target.scrollIntoView({ block: 'center' });
    });
  }
  $('#overview-save').addEventListener('click', exportWorkspace);
  $('.search-settings').open = window.matchMedia('(min-width: 981px)').matches;
  $('#language').addEventListener('click', () => {
    chinese = !chinese;
    try {
      localStorage.setItem(localeKey, t('en', 'zh'));
    } catch {
      // A language preference is optional.
    }
    $('#toast').classList.remove('show');
    languageLabels();
    labelCache = new WeakMap();
    refreshOrigins();
    renderReview(review.start, true);
    renderOverview(true);
    refreshPdfFilters();
    renderDocs(true);
    relabelResults?.();
    if (state.hasEvaluated) runEval();
    selectionCount();
  });
  languageLabels();
  syncControls();
  rebuild(false);
  store.load();
})();
