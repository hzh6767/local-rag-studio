# Local RAG Studio

[中文使用说明](docs/zh.md) · [Download 1.2.0](https://raw.githubusercontent.com/hzh6767/local-rag-studio/refs/heads/releases/v1.2.0/dist/Local-RAG-Studio-1.2.0.zip) · [Checksums](https://raw.githubusercontent.com/hzh6767/local-rag-studio/refs/heads/releases/v1.2.0/dist/SHA256SUMS.txt) · [Release notes](docs/releases/v1.2.0.md) · [Retrieval benchmark](docs/retrieval.md)

Search documents and compare evidence from several web searches in your browser. Each cited passage links to its exact chunk. The app uses a local text index and quotes matching sentences. It needs no account, API key, remote model or server.

## Try it offline

1. Download the [standalone ZIP](https://raw.githubusercontent.com/hzh6767/local-rag-studio/refs/heads/releases/v1.2.0/dist/Local-RAG-Studio-1.2.0.zip), extract it and open `Local-RAG-Studio.html`. The interface follows your browser language. Select **中文** or **English** to change it.
2. Choose **Import web evidence** and select [examples/hits.jsonl](examples/hits.jsonl). The fictional station in this file appears in two search rounds. You should see nine sources and eight distinct entries used for ranking in an empty library.
3. In **Source overview**, select **Additional evidence** under R2. Search for `"7.2 m/s"`. Select the citation to see the sentence highlighted in the original record `R2 #1`.
4. Choose **Compare all 3 records for this URL in the library** to see the earlier `6.5 m/s` reading and the revised text. In a real search the same page may return different snippets for different queries. Check the publisher before concluding the page changed.

You can also open `index.html` with the four source scripts beside it. For a local HTTP server, run `python -m http.server 8080 --bind 127.0.0.1` in this directory and visit `http://127.0.0.1:8080/`.

## Review a web search

[Wide Web Search 1.4](https://github.com/hzh6767/ai-trend-portfolio/releases/tag/wide-web-search-v1.4.0) writes `hits.jsonl` for each search and can combine saved reports. Here is how to recreate the sample with its standalone Python program. The demo and combine commands make no network requests.

~~~sh
python wide-web-search.pyz demo --discovery --out research/first
python wide-web-search.pyz demo --update --out research/second
python wide-web-search.pyz combine research/first research/second --out research/both
python wide-web-search.pyz verify research/both --json
~~~

Use **Import web evidence** with `research/both/hits.jsonl`. If the browser cannot read the file, expand **Paste search records** and paste one complete JSON object per line. A malformed record stops the import and identifies the line. Reimporting an identical file skips existing records.

- **Source overview** shows imported material across the entire library. A record with both an excerpt and a different snippet counts as two sources but one observation. Only observations with usable text appear here. The original `report.html` lists URL-only leads, unsuccessful searches and remaining work.
- **Search and evaluate in** separates search snippets, page excerpts, supplied excerpts and local documents. `results.jsonl` contains summaries and cannot identify the original passage or round. Prefer `hits.jsonl`.
- **Report and search round** selects a combined collection or one of its inputs. R1 and R2 follow input order. **Compared with earlier rounds** can select new URLs, new evidence at known URLs or repeats. Each selected record must meet all active filters. The importer groups web passages with identical text, title and source metadata for ranking and keeps each matching observation for citation.
- **Document Library** accepts a title, host, full result ID, report identifier, round or exact address such as `R2 #1`. Round numbers can recur across reports. Check the report ID in each entry. **Open source** visits the recorded URL in a new tab. Source labels and dates come from the import file.
- **Export matches** saves `local-rag-matches.json`. It includes the submitted question, settings, filters, all ranked chunks, first-page passages and matching source metadata. Each `passages[].rank` maps to a one-based `matches[].rank`. Each `matches[].sourceIds` entry links to a record in `sources`. An edited question takes effect after you search again. Choose **Export JSON** for a file you can restore.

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

## Tests and packaging

Run `npm test` with Node.js 18 or newer. The tests have no npm dependencies. Set `CHROME_BIN` to your Chrome or Chromium executable to include browser interactions with the portable file at 320, 768 and 1,280 pixels. Linux GitHub Actions runs those checks automatically.

Run `npm run package` for `dist/Local-RAG-Studio.html`. It embeds the four scripts and license. For the complete release ZIP and SHA-256 checksums, run `python scripts/release.py` with Python 3.10+ and Node.js 18+. The release script uses a fixed list of application and documentation files, normalizes line endings and fixes archive metadata. Local documents and browser storage stay out of the build.

Imported text is displayed through text nodes. Treat content from external sources as untrusted, particularly when forwarding retrieved passages to an AI.

## License

MIT © 2026 无聊玩玩 (hzh6767).
