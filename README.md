# Local RAG Studio

A local-first retrieval-augmented generation workspace that runs entirely in the browser. Import text or Markdown documents, split them into overlapping chunks, build a searchable index, ask questions, inspect ranked evidence, and export the whole workspace as JSON.

## Why this project exists

Many RAG demos hide the important parts behind a hosted API. Local RAG Studio makes the pipeline visible: document ingestion, chunking, indexing, retrieval scoring, citation assembly, answer synthesis, and evaluation are all inspectable from one screen.

## Features

- Drag-and-drop or paste TXT, Markdown, CSV, JSON, and source files
- Configurable chunk size and overlap
- Hybrid retrieval using lexical-overlap scoring plus deterministic hashed semantic vectors
- Source citations with document name, chunk number, and relevance score
- Local extractive answer synthesis without an API key
- Provider adapter settings placeholder (not functional in this static build)
- Retrieval playground with top-k and lexical/semantic weighting controls
- Built-in evaluation set with hit-rate and mean reciprocal rank
- Indexed-document explorer with document deletion
- Workspace persistence in localStorage
- JSON workspace export and import with document merging
- Responsive keyboard-friendly interface

## Run

Open `index.html` in a modern browser. No build step, server, account, dependency, telemetry, or API key is required.

For a local HTTP server you can use any static server, for example:

```bash
python -m http.server 8080
```

Then open `http://localhost:8080`.

## Restore or merge a workspace

Use **Export JSON** to save your documents and retrieval settings. Choose **Import workspace** to load that export. An empty library adopts the saved settings. A library with existing documents keeps its settings and merges the incoming sources. Identical documents with the same ID are skipped. A different document with a conflicting ID gets a fresh ID. Reimporting that file skips copies that have already been assigned a new ID. If any document is empty or exceeds the source limit, the import stops before making changes.

Use the drop area to index JSON as ordinary source text. Source files and pasted notes are limited to 500,000 characters each. Split a larger source into smaller files before adding it. The overlap control is limited to half the chunk size and at most 180 characters.

Give pasted notes a title to distinguish their citations. Expand **Retrieval settings** to adjust the chunk and search controls. Select **Document Library → Inspect chunks** to page through a source. In an answer, select any citation to focus the supporting evidence. If the vector search finds candidates without matching words, the app shows the evidence separately and leaves the answer empty.

## Working in more than one tab

Tabs on the same origin share a saved library when the browser permits it. New notes, deletions and changes to different settings can be combined. A tab with no pending changes picks up saved changes automatically. Updates use Web Locks when available. Browsers without Web Locks and pages closing during a write use a synchronous comparison as a fallback. For simultaneous edits, prefer a local HTTP server and a browser with Web Locks.

If two edits conflict, a saved workspace disappears or a save cannot be parsed, automatic saving pauses. Export the current tab before choosing **Use saved copy** or **Save this tab instead**. Both actions require confirmation. A damaged copy remains untouched until an explicit replacement. Some browsers isolate or disable storage for files opened directly from disk.

## Retrieval pipeline

1. Files are decoded in the browser and normalized.
2. Text is split into overlapping chunks on paragraph and sentence boundaries.
3. Each chunk receives Unicode search terms and a deterministic hashed vector. Chinese text is indexed by character and by adjacent pairs so short queries work inside longer sentences.
4. Queries are scored with a weighted combination of lexical overlap and cosine similarity.
5. The answer panel extracts the strongest supporting sentences and emits numbered citations.

The local vectorizer is intentionally deterministic and dependency-free. It is useful for prototyping and offline search, but it is not a replacement for a production embedding model. The provider settings panel describes how an OpenAI-compatible adapter can be connected in a server-backed deployment without exposing credentials in the browser.

## Privacy

Documents and settings remain in the browser. Network access is not used by the default local engine. Clearing site storage removes the saved workspace.

If the browser cannot save a change, the workspace stays available in the current tab. Use **Export JSON** before closing or reloading it. A later successful save clears the storage warning.

## Project structure

- `index.html` — page structure and styling
- `app.js` — document ingestion, indexing, evidence, evaluation and local persistence
- `rag-core.js` — shared retrieval, sentence selection, workspace validation and merging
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
