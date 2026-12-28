# Measuring paragraph retrieval and cited passages

## Method

The benchmark uses the public development sets of [CMRC 2018](https://github.com/ymcui/cmrc2018) and [SQuAD 1.1](https://rajpurkar.github.io/SQuAD-explorer/). Download the files from their maintainers. The repository contains the evaluation program and aggregate measurements only.

The two corpora are indexed separately. Each supplied context paragraph becomes one document. For each question we search all the paragraphs in that corpus. Context identifiers and answer strings are used for scoring only. The retrieval engine sees the question and document text. Every fifth article in the supplied order, starting at zero, was used for development. All remaining questions were held aside until the approach was selected. This is an internal split of public data.

| Collection | Paragraphs | Chunks | Development questions | Held questions |
| --- | ---: | ---: | ---: | ---: |
| CMRC 2018 | 848 | 1,309 | 649 | 2,570 |
| SQuAD 1.1 | 2,067 | 5,083 | 2,524 | 8,046 |

Settings use 480 UTF-16 code units per chunk, 80 overlap, six retrieved chunks and a term coverage weight of 0.62. Each method can select up to four passages from the first six chunks. The old engine is from [4543463](https://github.com/hzh6767/local-rag-studio/commit/454346320a75b297a2baf25fa3cd58dae0b28691). The new engine uses a sparse TF-IDF index, weighted query coverage and context-aware passage selection.

## Historical baseline through 1.3.0

The denominator of each count is the full question count for its language. MRR is mean reciprocal rank of the first chunk from the annotated paragraph, with zero for absence from the first six.

| Measure | Chinese before | Chinese after | English before | English after |
| --- | ---: | ---: | ---: | ---: |
| Correct paragraph first | 2,321 | 2,492 | 5,412 | 6,257 |
| Correct paragraph in first six | 2,504 | 2,557 | 6,760 | 7,385 |
| MRR at six | 0.9322 | 0.9810 | 0.7356 | 0.8331 |
| Cited the annotated paragraph | 2,487 | 2,534 | 6,531 | 6,965 |
| Reference string in a passage from that paragraph | 2,163 | 2,281 | 6,012 | 6,522 |
| Cited only other paragraphs | 83 | 28 | 1,512 | 888 |
| No passage selected | 0 | 8 | 3 | 193 |

The reference-string check ignores case, differences in whitespace and Unicode compatibility forms. It looks for any annotated answer as a substring in a cited sentence from the expected paragraph. A short string can appear by chance. The sentence may be incomplete, and another paragraph may be equally valid. Review passages in context before using them as evidence.

The new selection rule leaves more questions without automatic quotes. Users can still inspect all matching chunks. The datasets have answerable questions, so these results do not measure rejection of unanswerable requests or general web coverage.

Version 1.3.0 reproduced the 1.2.0 first-place, first-six and reference-string counts in both languages. A quoted string spanning two sentences yielded one more citation from the annotated English paragraph. The quote did not contain a reference answer. This accounts for the change from 6,964 to 6,965 citations of an expected paragraph and from 194 to 193 abstentions.

## Changes in 1.4.0

The index stores non-Han word pairs as additional cosine features. They describe consecutive content words after filtering. They add no term coverage. Only the exact phrase matcher can establish an uninterrupted quotation. Non-Han coverage uses IDF raised to 1.5. For these words, repeated occurrences contribute half the previous logarithmic increment. Han characters and Han pairs keep their earlier weighting. A word split by a chunk boundary can use a contiguous range, and a partial word cannot create a hit.

The development partitions above were used to compare ranking choices. We inspected earlier results on the held partitions, including candidate changes, so the following repeat measurements are regression checks. For a separate check after selecting the ranking rule, we used all questions in the Chinese and English same-language test files of [MLQA](https://github.com/facebookresearch/MLQA), using the same settings. MLQA is based on Wikipedia and is distributed under [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). No benchmark articles or questions ship with the app.

Each pair of counts runs from **1.3.0 to 1.4.0**. The queries and paragraph order are identical across versions within a row.

| Questions | First paragraph | In first six | Cited paragraph | Reference in citation | Only other paragraphs | No quote |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| CMRC, 2,570 | 2,492 → 2,493 | 2,557 → 2,557 | 2,534 → 2,533 | 2,281 → 2,283 | 28 → 28 | 8 → 9 |
| SQuAD, 8,046 | 6,257 → 6,319 | 7,385 → 7,388 | 6,965 → 6,985 | 6,522 → 6,546 | 888 → 864 | 193 → 197 |
| MLQA Chinese, 5,137 | 2,908 → 2,982 | 3,741 → 3,766 | 3,361 → 3,421 | 3,027 → 3,090 | 1,597 → 1,526 | 179 → 190 |
| MLQA English, 11,590 | 7,116 → 7,248 | 8,965 → 9,022 | 8,201 → 8,329 | 7,386 → 7,536 | 3,161 → 3,012 | 228 → 249 |

Individual queries can regress even as a total improves. These are counts of questions where just one version succeeded.

| Questions | First only in 1.3 | First only in 1.4 | Reference only in 1.3 | Reference only in 1.4 |
| --- | ---: | ---: | ---: | ---: |
| CMRC | 0 | 1 | 2 | 4 |
| SQuAD | 116 | 178 | 59 | 83 |
| MLQA Chinese | 5 | 79 | 10 | 73 |
| MLQA English | 198 | 330 | 99 | 249 |

MLQA Chinese indexed 4,546 paragraphs in 5,073 chunks. English indexed 9,916 paragraphs in 30,570 chunks. Longer English texts require extra indexing work for pairs. The app still returns all matches across pages if the passage selector abstains. Even the right paragraph may omit a detail, and an exact reference string by itself does not establish an answer.

## Exact phrases at chunk boundaries

This separate stress test places each example at every UTF-16 cut from the beginning to the end of the example. It covers 14 positive and 14 negative templates, including accented characters, Han text, emoji, astral letters, decimal numbers, dates, line breaks and multiple quoted phrases. Chunk sizes are 180, 480 and 900. Overlaps are 0, 1, 8, 80 and the maximum allowed for that size.

| Check | Cases | 1.2.0 | 1.3.0 | 1.4.0 |
| --- | ---: | ---: | ---: | ---: |
| Positive examples retrieved | 2,115 | 1,518 | 2,115 | 2,115 |
| Positive examples with a verbatim excerpt | 2,115 | 1,302 | 2,115 | 2,115 |
| Negative examples incorrectly retrieved | 1,770 | 285 | 0 | 0 |

An additional 11 positive and 12 negative templates use **unquoted words**. They test complete terms and misleading fragments, including `API` inside `APIary`.

| Check | Cases | 1.3.0 | 1.4.0 |
| --- | ---: | ---: | ---: |
| Complete words retrieved | 1,185 | 915 | 1,185 |
| Complete words with an excerpt | 1,185 | 915 | 1,185 |
| Incorrect partial matches | 1,440 | 180 | 0 |

Each case has one document. A retrieval counts if it yields any matching passage. The program also checks that each hit occurs verbatim in its input and that every excerpt occurs in the cited hit. For the current engine it checks the original UTF-16 offsets of each result and its quoted passages. The templates were written to reproduce known failures. Multiple placements of a template are correlated. These counts describe this fixture only and cannot predict the fraction of real-world queries that will be answered.

~~~sh
node scripts/measure-boundaries.cjs
git show v1.2.0:rag-core.js > /tmp/rag-120.cjs
node scripts/measure-boundaries.cjs /tmp/rag-120.cjs
git show v1.3.0:rag-core.js > /tmp/rag-130.cjs
node scripts/measure-boundaries.cjs /tmp/rag-130.cjs
~~~

## Check PDF quotations and nearby values in 1.6.0

Run `node scripts/measure-pdf.cjs` from the source tree. Two generated station records put a correction in one sentence and the reading in the next. Each test places a prefix of supplementary Han characters before the heading and uses a nonzero offset on page 3. It varies chunk size over 180, 221, 253, 300 and 480 UTF-16 code units with overlaps of 0, 40 and 80. Each case imports one record and searches for the quoted heading terms.

| Query | Placements | With a citation | Reading intact in a cited chunk | Reading intact in labeled context |
| --- | ---: | ---: | ---: | ---: |
| `"记录风速"` | 1,920 | 1,920 | 1,852 | 1,920 |
| `"wind speed"` | 1,650 | 1,650 | 1,581 | 1,650 |

The direct quotation stays inside its ranked chunk. Adjacent context can reach across a chunk cut within the same imported excerpt of up to 300 code points. The script reconstructs each match, citation and context from the original UTF-16 source range and the extracted page's code-point range. It checks `extendsChunk` separately. Context never raises a retrieval score. Numeric fragments at a chunk boundary can move into the labeled context. A retained tab separates PDF columns.

These are correlated placements of two synthetic readings. They test the imported positions and text boundaries. They cannot measure attachment discovery, OCR quality, whether a scanned table was parsed correctly or whether a statement is accurate.

## Compare OCR readings and numeric boundaries in 1.7.0

The [decimal example](../examples/decimal-passages.jsonl) uses two real Tesseract readings of one fictional scan. In the [Wide Web Search benchmark](https://github.com/hzh6767/ai-trend-portfolio/blob/wide-web-search-v1.11.0/skills/wide-web-search/scripts/benchmark_scans.py), this is `example(1, 2)`, rendered alone with the `scan` layout. The first reading lost the decimal point. Both the observed error and the correct value were supplied as search terms **after** viewing the output. This is a worked example for comparison, unsuitable for estimating recall.

The image shown by **Try a sample** is a detail of the original page. To render the same region from the source directory with Poppler, run the following command.

~~~sh
pdftoppm -png -scale-to 2700 -x 128 -y 444 -W 410 -H 334 -singlefile examples/OCR-Decimal.pdf detail
~~~

### Placement checks

`scripts/measure-readings.cjs` synthesizes individual records. For each of 21 positive and 26 negative query and text pairs it moves a reading through every UTF-16 cut, at three chunk sizes and four overlaps. Counts below are placements, so the trials are correlated. A partial result means at least one ranked passage or quotation omitted part of the expected reading. An incorrect position means slicing the source or the PDF page at the cited coordinates failed to recover the exact sentence.

| Measure | 1.6.0 | 1.7.0 |
| --- | ---: | ---: |
| Positive placements retrieved | 1,920 / 1,920 | 1,920 / 1,920 |
| Positive placements cited | 1,683 / 1,920 | 1,920 / 1,920 |
| Positive placements with a partial reading | 477 | 0 |
| Positive placements with incorrect citation positions | 0 | 0 |
| Negative placements retrieved | 1,824 / 2,352 | 0 / 2,352 |
| Negative placements cited | 1,548 / 2,352 | 0 / 2,352 |

`node scripts/measure-readings.cjs --extended` adds a separate sweep of 60,976 queries at 17,548 synthetic placements. It checks signs, suffixes, leading decimal points, three digit forms and 30 unit spellings, then tries similar codes such as `mm_X`. There were zero mismatches against those expectations in 1.7.0. Many placements share texts, queries or cuts with others. The unit list is finite, case folding can collapse distinct units, and this test does not evaluate OCR quality.

The negative set includes stricter rules introduced in this version. For instance, `"12.70"` excludes an adjacent negative sign or percent symbol. A query without quotes still finds those readings. The test covers attached signs and suffixes, decimal and grouping punctuation, scientific notation, full-width characters, Arabic-Indic digits and selected units. It does not estimate false-positive rates in general text. A space can separate a sign from its number. Ambiguous separators, spelling variants, dates and text recognized incorrectly remain reasons to inspect the original.

~~~sh
node scripts/measure-readings.cjs
git show v1.6.0:rag-core.js > /tmp/rag-160.cjs
node scripts/measure-readings.cjs /tmp/rag-160.cjs
~~~

The second run of the script exits nonzero when an older version fails a new expectation. Use the current importer for both runs. Comparing both versions on the paragraph benchmark below yielded identical per-question indicators for first place, top six, any citation of the target paragraph, reference answer present in a citation, abstention and citations exclusively from other paragraphs. This is a regression check on previously used corpora.

| Collection | Questions | Target in first six | Target cited | Reference text in citation |
| --- | ---: | ---: | ---: | ---: |
| CMRC 2018 held | 2,570 | 2,557 | 2,533 | 2,283 |
| SQuAD 1.1 held | 8,046 | 7,388 | 6,985 | 6,546 |
| MLQA Chinese test | 5,137 | 3,766 | 3,421 | 3,090 |
| MLQA English test | 11,590 | 9,022 | 8,329 | 7,536 |

To reproduce the paired comparison, use the four commands with `--compare` below, substituting `/tmp/rag-160.cjs` for the earlier baseline. Position accuracy, exact string matching, retrieval rank and factual accuracy answer different questions.

## Reproduce the paragraph benchmark

Use Node.js 18 or newer. The measurements above used Node.js 24.22.3. Download [cmrc2018_dev.json](https://raw.githubusercontent.com/ymcui/cmrc2018/master/squad-style-data/cmrc2018_dev.json) and [dev-v1.1.json](https://rajpurkar.github.io/SQuAD-explorer/dataset/dev-v1.1.json) locally. The tool accepts absolute paths and makes no requests.

~~~sh
node scripts/measure.cjs /path/to/cmrc2018_dev.json held
node scripts/measure.cjs /path/to/dev-v1.1.json held
git show 454346320a75b297a2baf25fa3cd58dae0b28691:rag-core.js > /tmp/previous-rag-core.cjs
node scripts/measure.cjs /path/to/cmrc2018_dev.json held /tmp/previous-rag-core.cjs
node scripts/measure.cjs /path/to/dev-v1.1.json held /tmp/previous-rag-core.cjs
~~~

For a paired report, also download [MLQA V1](https://dl.fbaipublicfiles.com/MLQA/MLQA_V1.zip) and unpack it. Each command runs both engines locally and returns only totals. The `changes` fields count questions with the measured event in both versions, the earlier version only, the current version only or neither. For `abstained`, the event is a query with no selected quotation.

~~~sh
git show v1.3.0:rag-core.js > /tmp/rag-130.cjs
node scripts/measure.cjs /path/to/cmrc2018_dev.json held --compare /tmp/rag-130.cjs
node scripts/measure.cjs /path/to/dev-v1.1.json held --compare /tmp/rag-130.cjs
node scripts/measure.cjs /path/to/MLQA_V1/test/test-context-zh-question-zh.json all --compare /tmp/rag-130.cjs
node scripts/measure.cjs /path/to/MLQA_V1/test/test-context-en-question-en.json all --compare /tmp/rag-130.cjs
~~~

The optional last argument loads executable JavaScript from that path. Only compare trusted local code. Replacing `held` with `explore` selects development questions. Use `all` for the whole collection. Runtime depends on the machine and current load.

| Input | SHA-256 |
| --- | --- |
| cmrc2018_dev.json | `e9ff74231f05c230c6fa88b84441ee334d97234cbb610991cd94b82db00c7f1f` |
| dev-v1.1.json | `95aa6a52d5d6a735563366753ca50492a658031da74f301ac5238b03966972c9` |
| test-context-zh-question-zh.json | `c65c9fd509d62273822244a28c9e487990aa08aa366e3dd6cb7dae2cc0d5072f` |
| test-context-en-question-en.json | `e12dc8d5d330f655a3335cec9165950bdd38a7168bb8c6d6d7e0da958cb69100` |
