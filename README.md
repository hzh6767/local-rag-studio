# Local RAG Studio

[中文使用说明](docs/zh.md) · [Download 1.7.0](https://raw.githubusercontent.com/hzh6767/local-rag-studio/refs/heads/releases/v1.7.0/dist/Local-RAG-Studio-1.7.0.zip) · [Checksums](https://raw.githubusercontent.com/hzh6767/local-rag-studio/refs/heads/releases/v1.7.0/dist/SHA256SUMS.txt) · [Release notes](docs/releases/v1.7.0.md) · [Retrieval benchmark](docs/retrieval.md)

Search documents and compare evidence from several web searches in your browser. Each citation links to the original text and its chunk numbers. The app uses a local text index and quotes matching sentences. It needs no account, API key, remote model or server.

## Try it offline

1. Download the [standalone ZIP](https://raw.githubusercontent.com/hzh6767/local-rag-studio/refs/heads/releases/v1.7.0/dist/Local-RAG-Studio-1.7.0.zip), extract it and open `Local-RAG-Studio.html`. The interface follows your browser language. Select **中文** or **English** to change it.
2. Choose **Import web evidence** and select [examples/hits.jsonl](examples/hits.jsonl). The fictional station in this file appears in two search rounds. You should see nine sources and eight distinct entries used for ranking in an empty library.
3. In **Source overview**, select **Additional evidence** under R2. Search for `"7.2 m/s"`. Select the citation to see the sentence highlighted in the original record `R2 #1`.
4. Choose **Compare all 3 records for this URL in the library** to see the earlier `6.5 m/s` reading and the revised text. In a real search the same page may return different snippets for different queries. Check the publisher before concluding the page changed.

You can also open `index.html` with the four source scripts beside it. For a local HTTP server, run `python -m http.server 8080 --bind 127.0.0.1` in this directory and visit `http://127.0.0.1:8080/`.

## Check a missing decimal point

Open `Local-RAG-Studio.html` and choose **Try a sample · The missing decimal point**. A detail from the original scan shows 12.70 mm. One OCR pass returned 1270. The demonstration stays outside your library. The standalone build includes the original PDF and its two saved readings. For the source checkout, run `node scripts/package.cjs` and open the HTML under `dist` to use the built-in sample.

1. Choose **Download readings**, close the sample and select **Import web evidence**. Pick `decimal-passages.jsonl`, also available in [examples](examples/decimal-passages.jsonl). Both records come from the same physical page. Their search terms include a known transcription error selected to demonstrate disagreement.
2. Under **Image text (OCR)** select **Numbers differ**. Search for `"1270"`. Select **Compare saved page excerpts** on the matching evidence card. The comparison includes **all imported records for this edition and page**, even when a search filter or query omitted the other reading. Gold highlights number strings absent from at least one saved reading. Excerpt boundaries can also differ.
3. Choose **Compare local PDF** and select [OCR-Decimal.pdf](examples/OCR-Decimal.pdf). A matching file unlocks a local link with the physical page number. Reader support for page links varies. **Forget local copy** clears the link.
4. For a separate correction on a later page, import [ocr-passages.jsonl](examples/ocr-passages.jsonl) and compare pages 2 and 3 of [OCR-Observations.pdf](examples/OCR-Observations.pdf). The first reading is 21.75 mm. The correction is 19.50 mm. Both examples are fictional. The `example.org` addresses are placeholders.

### What an OCR warning means

- **OCR excerpts only** and **Exclude tagged OCR** apply before identical passages are grouped. Only saved evidence with an OCR tag is subject to these filters. Older imports can lack tags. Use the original `hits.jsonl` in a fresh workspace if a previous version stripped them.
- **Any disagreement** includes differences in text, numbers or availability of a reading. **Low confidence on page** means some word on that page scored below 60. Neither a high score nor agreement between two renderings establishes correctness.
- Excerpts at the same position sharing the same input, provenance type and text can share a rank. An available untagged copy leads that group. Repeated OCR readings of one file are dependent observations. Exported passages and matches carry `recognition` summaries. Each tagged observation retains `sources[].web.pdf.ocr`, including the recognized page text hash and rendering size.
- The optional local comparison uses Web Crypto to check the selected file's SHA-256 against the recorded edition. It accepts PDFs up to 12 MiB starting with `%PDF-`, keeps one matching copy in memory and drops it on replacement or reload. The file contents stay out of exports and browser storage. A matching hash alone says nothing about the document's origin, safety or interpretation. Open trusted files with an up-to-date reader.
- This app reads saved search evidence. Run OCR in [Wide Web Search](https://github.com/hzh6767/ai-trend-portfolio/blob/wide-web-search-v1.11.0/skills/wide-web-search/references/ocr.md). Detailed PDF summaries in `results.jsonl` go to **Link review** because they lack the individual citation positions. Use `hits.jsonl` for retrieval.

If a browser cannot read the PDF or Web Crypto is unavailable, the message includes the complete recorded SHA-256. For the sample, run `Get-FileHash -Algorithm SHA256 ./OCR-Decimal.pdf` in PowerShell, `shasum -a 256 OCR-Decimal.pdf` on macOS or `sha256sum OCR-Decimal.pdf` on Linux from the folder containing the PDF. Compare all 64 hex digits, ignoring letter case. A mismatch leaves the local link disabled.

## Review a web search

[Wide Web Search 1.11](https://github.com/hzh6767/ai-trend-portfolio/releases/tag/wide-web-search-v1.11.0) writes `hits.jsonl` for each search and can combine saved reports. Here is how to recreate the sample with its standalone Python program. The demo and combine commands make no network requests.

~~~sh
python wide-web-search.pyz demo --discovery --out research/first
python wide-web-search.pyz demo --update --out research/second
python wide-web-search.pyz combine research/first research/second --out research/both
python wide-web-search.pyz verify research/both --json
~~~

Use **Import web evidence** with `research/both/hits.jsonl`. If the browser cannot read the file, expand **Paste records or a saved file**, choose **Search records · JSONL** and paste one complete JSON object per line. A malformed record stops the import and identifies the line. Reimporting an identical file skips existing records.

- **Source overview** shows imported material across the entire library. A record with both an excerpt and a different snippet counts as two sources but one observation. Only observations with usable text appear here. The original `report.html` lists URL-only leads, unsuccessful searches and remaining work.
- **Search and evaluate in** separates search snippets, page excerpts, supplied excerpts and local documents. `results.jsonl` contains summaries and cannot identify the original passage or round. Prefer `hits.jsonl`.
- **Report and search round** selects a combined collection or one of its inputs. R1 and R2 follow input order. **Compared with earlier rounds** can select new URLs, new evidence at known URLs or repeats. Each selected record must meet all active filters. The importer groups web passages with identical text, title and source metadata for ranking and keeps each matching observation for citation.
- **Document Library** accepts a title, host, full result ID, report identifier, round or exact address such as `R2 #1`. Round numbers can recur across reports. Check the report ID in each entry. **Open source** visits the recorded URL in a new tab. Source labels and dates come from the import file.
- **Export matches** saves `local-rag-matches.json`. It includes the submitted question, settings, filters, all ranked chunks, first-page passages and matching source metadata. Each `passages[].rank` maps to a one-based `matches[].rank`. Each `matches[].sourceIds` entry links to a record in `sources`. An edited question takes effect after you search again. Choose **Export JSON** for a file you can restore.

### Check a number against two versions of the same PDF

1. Import [examples/pdf-passages.jsonl](examples/pdf-passages.jsonl) with **Import web evidence** in an empty library. These five fictional search records include one repeated check. Four passages enter the index.
2. Open **Source overview → PDF files and editions**. Both entries refer to `harbour.pdf`. Use **Search these records** for the input beginning `28a9e54e8476`, select **Page 3** and search for `"wind speed"`. The matching sentence names a correction. **Following text** gives the revised `7.2 m/s`. The input beginning `7dc7ce8b5c37` reports `6.5 m/s`.
3. Select the citation to highlight the direct match. Expand **PDF position and input version** to inspect the full SHA-256, page and recorded term occurrences. Expand **2 matching records for this passage** to see `P2#3` and `P3#3`. Enter either exact address in **Document Library**. Combined searches can use addresses like `R2/P1#3`.
4. Use **Export matches** to save every result within the selected scope. The optional `passages[].context` keeps nearby text separate from the matched sentence. A `before` or `after` entry stays within the imported excerpt, on the same line and side of a tab. `extendsChunk` marks text outside the ranked chunk. Inspect the original before interpreting a number.

Use `hits.jsonl` from a Wide Web Search PDF check. The studio reads saved excerpts offline. It cannot open a PDF binary as a text source. **Publisher PDF** belongs to Page excerpts. Local PDFs and supplied transcripts belong to Supplied excerpts. The checksum identifies the input file or transcript recorded by the search tool. A change of digest alone cannot tell you which version is newer or whether the contents are authentic. **Open page** requests the physical file page using `#page=`. A PDF viewer may ignore the fragment, and the live file can differ from the imported version. The example uses a fictional URL.

Only pages with imported excerpts appear. A blank page, an unread page and a page without a retained match can all be missing. Inspect the original search report, including `pdf-items RUN --needs-context`. The studio keeps a selected PDF filter on later evidence imports. Removing its last matching page or edition leaves that selection empty until you change it or restore matching records.

### Follow a correction and review links

1. In an empty workspace, import [examples/discovery.jsonl](examples/discovery.jsonl). The 12 fictional records supply five searchable snippets and seven rows for **Link review**. You can recreate the file with `python wide-web-search.pyz demo --headlines --out research/publisher`.
2. Set **Discovery channel** to **Feeds**. Search for `"7.2 m/s"`. The citation points to `F1#2`. Enter `F1#1` in the library to find the earlier reading. A feed snippet can be a short preview. A saved passage does not establish what appears on an article page.
3. Open **Link review** and enter `H1#2`. **Compare indexed text** opens the three existing records with that result ID in the library. Use the page status filter to distinguish a saved excerpt from an unread link or another anchor on a shared page. A checked box is your personal progress marker.
4. **Save all filtered rows** writes all matching pages to `local-rag-review.json`. Reset the filters first for the whole list. Choose **Import and manage links → Load review list** to resume. Identical positions keep their checkmarks. These records stay out of search, citations, automatic storage and workspace exports. Closing or reloading the tab discards unsaved progress.

A record from a combined report can use `R3/F1#2` or `R3/H1#2`. The complete address is matched exactly. **Date windows** such as `D6` name provider searches. A submission date can differ from a publication date. A window comparison and a search-round comparison can classify the same result differently. Older files without a report ID keep their original positions separately when all rows form a multi-round file. They do not affect report counts. Keep the search report to resolve these labels.

### Find links that still need a page excerpt

Import [examples/sitemaps.jsonl](examples/sitemaps.jsonl) into an empty library. You can generate an equivalent fictional file with `python wide-web-search.pyz demo --sitemaps --out research/maps`. Of the 19 records, five provide searchable text and 14 go to **Link review**.

1. In **Link review**, choose **Sitemaps**. All seven rows are **Pending** in the report. The page status records what the search tool did at collection time.
2. Select **Snippets only** under **Local text for this result ID**. Only `M1#3` remains. **Compare indexed text** shows three snippets already in your library. None is a page excerpt.
3. Choose **No text** for the six remaining links. **Save all filtered rows** saves that list for follow-up. A later import or removal changes local availability, while the original page status stays the same.
4. Search for `M1#1` to see the publisher's news date and separate last modification time. A clock without a time zone stays as written. `M1#10` is a different record. A combined search can label a row `R3/M1#1`.

Local availability groups text by result ID. It shows a page excerpt if one exists, otherwise a supplied excerpt, a search snippet or no text. These labels describe what is present. Open the source to check whether a passage supports a claim. The app never indexes a sitemap label as a passage.

### Browse a large library

The sidebar lists the first 32 sources. **Browse all** opens the full library. Search across all pages or jump to a range. **Inspect in library** clears the filter and opens the page with the cited passage. Library pages only affect browsing. **Export JSON** still includes all documents, and **Export matches** includes all matching chunks within the selected search scope.

## Restore or merge a workspace

Use **Export JSON** to save your documents and retrieval settings. Choose **Import workspace** to load that export. An empty library adopts the saved settings. A library with existing documents keeps its settings and merges the incoming sources. Identical documents with the same ID are skipped. A different document with a conflicting ID gets a fresh ID. Reimporting that file skips copies that have already been assigned a new ID. If any document is empty or exceeds the source limit, the import stops before making changes.

Use the drop area to index JSON as ordinary source text. Source files and pasted notes are limited to 500,000 characters each. Split a larger source into smaller files before adding it. The overlap control is limited to half the chunk size and at most 180 characters.

Give pasted notes a title to distinguish their citations. Expand **Retrieval settings** to adjust the chunk and search controls. Select **Document Library → Inspect chunks** to page through a source. In an answer, select any citation to focus the supporting evidence. Quoted passages are highlighted in their original chunks. **Inspect in library** jumps to that chunk so you can read the surrounding material.

A browser can block local file reads while offline. Open the file in a text editor, choose **Paste records or a saved file** and select **Workspace · JSON** or **Review list · JSON**. Paste the entire export and choose **Import pasted content**. Each format has a separate draft in this tab. A successful import clears that draft. Failed imports leave the text available for correction. Drafts do not enter autosave or exports and disappear on reload.

## Working in more than one tab

Tabs on the same origin share a saved library when the browser permits it. New notes, deletions and changes to different settings can be combined. A tab with no pending changes picks up saved changes automatically. Updates use Web Locks when available. Browsers without Web Locks and pages closing during a write use a synchronous comparison as a fallback. For simultaneous edits, prefer a local HTTP server and a browser with Web Locks.

If two edits conflict, a saved workspace disappears or a save cannot be parsed, automatic saving pauses. Export the current tab before choosing **Use saved copy** or **Save this tab instead**. Both actions require confirmation. A damaged copy remains untouched until an explicit replacement. Some browsers isolate or disable storage for files opened directly from disk.

## Find and check evidence

Search with a word, a question or a phrase like `"privacy notice"`. Quoted phrases can span chunk boundaries in one document, even with zero overlap. The search folds case, compatible Unicode forms and whitespace. Use a full ISO date such as `2024-06-25` or a number such as `1935.3` alone to match it as a whole. For example, a cut inside `1935.32` cannot turn it into a hit for `1935.3`.

- Search for `12.70` to include `−12.70%` or a reading printed next to a common unit such as `12.70mm`. A citation can cross a passage boundary to keep the sign and attached unit. Use `"12.70"` to exclude adjoining signs and percentages. To search for a unit as well, keep the spelling and spacing of the original, for example `"12.70mm"` or `"12.70 mm"`. Preserve the decimal separator and minus sign. The matcher does not convert units or infer a number's locale.
- A citation like `#2–3` spans chunks 2 and 3. **Inspect in library** shows one continuous passage without repeating the overlap. **Next** moves past the range. In exported matches, `chunk` is the first chunk and optional `endChunk` is the last, both numbered from one. Search retains the original internal whitespace. For example, an unquoted search finds `astronomy` across a cut and ignores a fragment such as `API` at a cut inside `APIary`.
- For both `passages` and `matches`, `sourceRange` points into the **saved source text**. Use `doc.text.slice(start, end)` in JavaScript. These zero-based UTF-16 offsets exclude the end and preserve CRLF. For a web snippet they refer to the imported snippet. For PDF passages, `pdfRange.page` numbers physical pages from one. Its `start` and `end` count Unicode code points in the cleaned page text, starting at zero and excluding the end. Use `Array.from(pageText).slice(start, end).join('')` in JavaScript. `sources[].web.pdf.offset` and `length` locate the full imported excerpt in the same units. A separate `web.feed.start` and `length` locate a preview in the publisher's parsed field and count Unicode code points. These positions can differ for emoji and supplementary characters.
- For several quoted phrases, one chunk can contain them all. A match that needs a range must fit within one chunk length of normalized text, extended if necessary to the length of the quoted terms with spaces. No range crosses a document or a missing chunk. An automatic excerpt must contain the phrases in one sentence. A single quoted phrase can itself cross a line or sentence break. Check the [worked example](docs/releases/v1.7.0.md) to try it.
- **Chunks per page** sets the number of top chunks used to extract up to four passages. All matching chunks remain accessible through **Next** and **Previous**. A citation always returns to its source on the first page.
- **Term coverage weight** balances coverage of the query terms against TF-IDF cosine similarity. Both scores use an inverted index. Rare terms carry more weight, and repeating a word does not increase coverage. Adjacent content words affect cosine similarity. A high score indicates text similarity. It cannot establish that the source is true.
- **Passages** require enough matching text in the sentence and its context. Partial matches can appear in the evidence list even if the answer panel stays empty. Short Chinese searches use individual characters. Longer ones prioritize adjacent pairs and ignore common question words.
- **Evaluation** runs three example queries. For a larger comparison, see the [paired retrieval benchmarks on 27,343 questions](docs/retrieval.md).

This engine runs without an embedding service or a language model. It can miss paraphrases and text that uses different vocabulary. The original 24-dimensional vector helpers remain available to library callers. The browser passes the result of `splitPassages(text, chunkSize, overlap)` to `retrievalIndex(chunks)` for interactive search and evaluation. Add metadata with object spread to keep the offsets. Plain `{ text }` records, including JSON copies, are searched independently. The older `splitText` function still returns strings.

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
