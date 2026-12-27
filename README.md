# Local RAG Studio

[中文使用说明](docs/zh.md) · [Download](https://raw.githubusercontent.com/hzh6767/local-rag-studio/34137d1f3597d9be071e0abbcef2ce34ff0893aa/dist/Local-RAG-Studio-1.1.0.zip) · [Release notes](docs/releases/v1.1.0.md) · [Retrieval benchmark](docs/retrieval.md)

A local-first retrieval-augmented generation workspace that runs entirely in the browser. Import text or Markdown documents, split them into overlapping chunks, build a searchable index, ask questions, inspect ranked evidence, and export the whole workspace as JSON.

## Why this project exists

Many RAG demos hide the important parts behind a hosted API. Local RAG Studio makes the pipeline visible: document ingestion, chunking, indexing, retrieval scoring, citation assembly, answer synthesis, and evaluation are all inspectable from one screen.

## Features

- Drag-and-drop or paste TXT, Markdown, CSV, JSON, and source files
- Configurable chunk size and overlap
- Sparse TF-IDF search with term coverage, quoted phrases and exact ISO dates
- Source citations with document name, chunk number, and relevance score
- Local extractive answer synthesis without an API key
- Provider adapter settings placeholder (not functional in this static build)
- Page through every matching chunk and adjust the evidence depth and ranking weights
- Built-in evaluation set with hit-rate and mean reciprocal rank
- Indexed-document explorer with document deletion
- Workspace persistence in localStorage
- JSON workspace export and import with document merging
- Import Wide Web Search JSONL with links, passage locations and a source-type filter
- Responsive keyboard-friendly interface

## Run

Download [Local RAG Studio 1.1.0](https://raw.githubusercontent.com/hzh6767/local-rag-studio/34137d1f3597d9be071e0abbcef2ce34ff0893aa/dist/Local-RAG-Studio-1.1.0.zip) and open the standalone HTML file. Alternatively, open `index.html` from the source directory with its four scripts beside it. No build step, server, account, dependency, telemetry, or API key is required.

For a local HTTP server you can use any static server, for example:

```bash
python -m http.server 8080
```

Then open `http://localhost:8080`.

To build a portable copy from this repository, run `npm run package` with Node.js 18 or newer. It embeds the four application scripts and license in `dist/Local-RAG-Studio.html`. It never reads your saved workspace or includes documents in the build.

## Review a web search offline

1. Run [Wide Web Search](https://github.com/hzh6767/ai-trend-portfolio/tree/master/skills/wide-web-search) on a public topic, or run its offline demo.
2. Select **Import web evidence** and choose `hits.jsonl` from the run directory. If file access is unavailable, expand **Paste search records** and paste one complete JSON object per line. The app displays counts of added excerpts, snippets, duplicates and rows without usable text. A malformed text record stops the entire batch and reports its line number.
3. Select **Page excerpts** to restrict retrieval to passages marked as read by the search tool. **Supplied excerpts** came from an import. **Search snippets** are summaries. The selector also affects the built-in evaluation.
4. Select a citation to inspect its highlighted sentence and source. The document library filter accepts a title, host or result ID. To check a passage against its origin, use **Open source**. That action opens the publisher in a new tab.

The importer keeps distinct text and provenance, including the recorded URL, provider, result ID, date type and passage location when present. It ignores titles without text and unvisited directory links. A merged `results.jsonl` only exposes summaries. The original `hits.jsonl` is preferable when you need to distinguish multiple passages from the same page. Imported labels are claims made by the file. Check the URL, date and wording independently. Query logs, rank history, URL-only leads and coverage gaps remain in the search tool's own report.

## Restore or merge a workspace

Use **Export JSON** to save your documents and retrieval settings. Choose **Import workspace** to load that export. An empty library adopts the saved settings. A library with existing documents keeps its settings and merges the incoming sources. Identical documents with the same ID are skipped. A different document with a conflicting ID gets a fresh ID. Reimporting that file skips copies that have already been assigned a new ID. If any document is empty or exceeds the source limit, the import stops before making changes.

Use the drop area to index JSON as ordinary source text. Source files and pasted notes are limited to 500,000 characters each. Split a larger source into smaller files before adding it. The overlap control is limited to half the chunk size and at most 180 characters.

Give pasted notes a title to distinguish their citations. Expand **Retrieval settings** to adjust the chunk and search controls. Select **Document Library → Inspect chunks** to page through a source. In an answer, select any citation to focus the supporting evidence. Quoted passages are highlighted in their original chunks. **Inspect in library** jumps to that chunk so you can read the surrounding material.

## Working in more than one tab

Tabs on the same origin share a saved library when the browser permits it. New notes, deletions and changes to different settings can be combined. A tab with no pending changes picks up saved changes automatically. Updates use Web Locks when available. Browsers without Web Locks and pages closing during a write use a synchronous comparison as a fallback. For simultaneous edits, prefer a local HTTP server and a browser with Web Locks.

If two edits conflict, a saved workspace disappears or a save cannot be parsed, automatic saving pauses. Export the current tab before choosing **Use saved copy** or **Save this tab instead**. Both actions require confirmation. A damaged copy remains untouched until an explicit replacement. Some browsers isolate or disable storage for files opened directly from disk.

## Find and check evidence

Search with a word, a question or a phrase like `"privacy notice"`. Each double-quoted phrase must occur inside the same chunk. Matching folds case, compatible Unicode forms and whitespace. With a full ISO date such as `2024-06-25` as the entire query, only chunks that mention that date are returned. A phrase split across chunk boundaries can still be missed. Try more overlap or shorter phrases.

- **Chunks per page** sets the number of top chunks used to extract up to four passages. All matching chunks remain accessible through **Next** and **Previous**. A citation always returns to its source on the first page.
- **Term coverage weight** balances coverage of the query terms against TF-IDF cosine similarity. Both scores use an inverted index. Rare terms carry more weight, and repeating a word does not increase coverage. The score indicates text similarity. It cannot establish that the source is true.
- **Passages** require enough matching text in the sentence and its context. Partial matches can appear in the evidence list even if the answer panel stays empty. Short Chinese searches use individual characters. Longer ones prioritize adjacent pairs and ignore common question words.
- **Evaluation** runs three example queries. For a larger comparison, see the [10,616-question retrieval benchmark](docs/retrieval.md).

This engine runs without an embedding service or a language model. It can miss paraphrases and text that uses different vocabulary. The original 24-dimensional vector helpers remain available to library callers. The browser uses `retrievalIndex(chunks)` for both interactive search and evaluation.

## Privacy

Documents and settings remain in the browser. Indexing, imports and search do not use the network. Opening an external source link contacts the publisher. Exported JSON includes your source text and any imported URLs, so review it before sharing. Clearing site storage removes the saved workspace.

If the browser cannot save a change, the workspace stays available in the current tab. Use **Export JSON** before closing or reloading it. A later successful save clears the storage warning.

## Project structure

- `index.html` — page structure and styling
- `app.js` — document ingestion, indexing, evidence, evaluation and local persistence
- `rag-core.js` — shared retrieval, sentence selection, workspace validation and merging
- `web-sources.js` — read search observations and preserve provenance
- `workspace-store.js` — storage coordination, conflict handling and pending writes
- `tests/` — dependency-free tests for retrieval, merging and persistence
- `.github/workflows/ci.yml` — CI that runs `npm test` on Node.js 18, 22 and 24
- `README.md` — architecture and usage guide
- `LICENSE` — MIT license

## Tests

The retrieval core has no dependencies; run its tests with Node.js 18 or newer:

```bash
npm test
```

## Security notes

Imported content is rendered through text nodes rather than HTML. API secrets are not stored or required.

## License

MIT © 2026 无聊玩玩 (hzh6767).
