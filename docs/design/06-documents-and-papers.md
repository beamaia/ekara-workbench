# 06 · Documents & papers

Requirements: DOC-01–07. Feeds TR-14 (spec-to-code) and ML-07 (paper-to-code).

## Ingestion pipeline (DOC-01)

```
file / arXiv id / DOI
  → fetch (DOC-03, v1: arXiv API, Crossref for DOI → open-access PDF only)
  → parse
      PDF      → Docling (MIT): layout blocks with page + bbox, tables, figures, equations (LaTeX)
      paper    → GROBID (Apache-2.0, optional local container): header, sections, references
      MD/HTML  → markdown-it / readability → blocks with char offsets
      DOCX     → Docling
  → .ekara/papers/<doc_id>/{source.*, blocks.jsonl, meta.json}
  → chunk + embed → local vector index
```

**Blocks.** Each block has `{block_id, page, bbox, kind: text|table|figure|equation|heading, text, latex?}`. A block is the smallest unit a citation can point at.

**Local embedding.** A small local embedding model, either `sentence-transformers` or Ollama's `nomic-embed-text`. Embeddings never leave the machine (NF-02). The index is `sqlite-vec` (MIT/Apache), one file per project.

**Doc ids.** A `doc_id` is the sha256 of the source bytes, so re-adding the same PDF is a no-op.

## Span citations (DOC-02)

**Tool calls.** The agent reaches documents through two tools:
- `docs.search(query)` returns block ids.
- `docs.read_span(doc_id, block_ids)` returns the text.

**Citation markers.** Answers carry `⟦doc:<doc_id>#<block_id>[:<char_start>-<char_end>]⟧`. With Anthropic models, the native citations feature returns `page_location` and `char_location`, and those are mapped to blocks.

**Verifying citations (same rule as TR-01).**
- The quoted text must occur in the cited block, after normalizing whitespace.
- If it doesn't, the chip turns amber: "quote not found in source".

**Viewer.** pdf.js opens at the cited page and draws the block's bbox as a highlight. For HTML and MD sources, the char range is highlighted.

## Library (DOC-04, DOC-05 v1)

- **Collections:** a document can carry topic tags such as "time series" or "LLM eval". A collection can be pinned to a project, which puts its documents in that project's search scope.
- **Zotero import:** reads Zotero's local SQLite (read-only) or a Better BibTeX export. **BibTeX export:** writes the bibliography of cited documents.
- **Search (DOC-06):** arXiv, Semantic Scholar and OpenReview APIs, called only when the user asks. The results list is shown first, and downloading is a separate step.

## Comparison tables (DOC-07, v2)

Rows are papers. Columns come from the user, for example "dataset", "metric" or "reported score". Each cell is extracted by the model with a span citation, and an uncited cell stays empty with "not found". The table is stored as a dataframe, so it gets the grid, charts and citations like any other data.

## Open questions

- Is GROBID worth the Docker dependency, or is Docling's own section and reference parsing enough? Start Docling-only and add GROBID as an optional plugin.
- Equations: Docling's LaTeX extraction quality varies, so equation blocks need a "view as image" fallback.
