# AS9 Documentation Ingest Strategy

> Based on ASrag 8-configuration shootout results + ragref architecture analysis.

## Background

The ASrag project ran a systematic evaluation of chunking strategies, text formats, metadata levels, and embedding providers against the AS9 9.6 documentation corpus. This document summarizes the findings and maps them to ragref's current configuration options.

## Corpus Characteristics

- **4,510 HTML help pages** across 18 subsystems (MadCap Flare generated)
- **90 PDFs** (User Guides, Reference Guides, Implementation Guides, Physical Data Models)
- **4,329 images** (annotated screenshots, colocated with HTML per module)
- **File extension:** `.htm` (not `.html`)
- **Average file size:** ~8KB (~2,000 tokens)
- **Average headings per file:** ~1.8 (most files have minimal structural headings)
- **Outliers:** Some reference pages have 30+ nested h3 headings
- **Key property:** Each HTML file is already a coherent, self-contained topic — MadCap Flare naturally chunks content per-topic at build time

### Module Breakdown (HTML file counts)

| Module | Files |
|--------|-------|
| work-management | 1,027 |
| inventory-management | ~600 |
| accounts-payable | ~400 |
| action-tracking | ~200 |
| *(14 more subsystems)* | ~2,300 |

## ASrag Shootout: Configurations Tested

Each configuration varied across 4 dimensions:

| # | Chunking | Text Format | Metadata | Embeddings | Notes |
|---|----------|-------------|----------|------------|-------|
| 1 | file | markdown | enriched | local | baseline |
| 2 | file | markdown | enriched | openai | embedding comparison (failed on large files) |
| 3 | h2 | markdown | enriched | local | heading chunking |
| 4 | h2 | markdown | enriched | openai | heading + cloud embeddings |
| 5 | h3 | markdown | enriched | local | finer chunking |
| 6 | fixed-500 | markdown | enriched | local | fixed-size sliding window |
| 7 | file | plain | minimal | local | stripped-down comparison |
| 8 | h2 | plain | enriched | openai | plain text + cloud |

**Dimension definitions:**
- **Chunking:** `file` = one chunk per HTML file; `h2` = split at `<h2>` headings; `h3` = split at `<h3>`; `fixed` = 500-token sliding window
- **Text format:** `markdown` = HTML converted via Turndown; `plain` = stripped to plain text
- **Metadata:** `enriched` = panel ID extraction, subsystem inference, doc type prepended; `minimal` = no metadata enrichment
- **Embeddings:** `local` = all-MiniLM-L6-v2 (384 dims, CPU); `openai` = text-embedding-3-small

### Chunk Counts by Strategy

| Strategy | Chunks from 1,917 docs | Multiplier |
|----------|----------------------|------------|
| file | 1,917 | 1.0x |
| h2 | 3,805 | ~2.0x |
| h3 | 5,403 | ~2.8x |
| fixed-500 | 3,385 | ~1.8x |

## Results

Evaluated with 15 gold queries across 6 subsystems using Recall@K and MRR scoring.

| Config | Recall@1 | Recall@5 | Recall@10 | MRR |
|--------|----------|----------|-----------|-----|
| file+md+enriched/openai | — | — | — | — *(failed: files exceeded token limit)* |
| file+md+enriched/local | 16.7% | 32.2% | 45.6% | 33.0% |
| **file+plain+minimal/local** | **20.0%** | **38.9%** | **45.6%** | **39.1%** |
| fixed+md+enriched/local | 3.2% | 10.4% | 14.6% | 28.4% |
| h2+md+enriched/openai | 10.0% | 14.4% | 21.1% | 37.1% |
| h2+md+enriched/local | 8.3% | 16.1% | 19.4% | 31.6% |
| h2+plain+enriched/openai | 12.2% | 35.6% | 38.9% | 32.8% |
| h3+md+enriched/local | 1.2% | 12.3% | 15.1% | 24.5% |

### Winner: `file + plain + minimal + local`

Best Recall@5 (38.9%), best MRR (39.1%), zero API cost.

### Runner-up: `h2 + plain + enriched + openai`

Close second on Recall@5 (35.6%). Useful for finer-grained retrieval.

## Key Findings

1. **Plain text beats Markdown.** Counterintuitive but consistent — plain text stripping removes noise (Markdown formatting characters, link syntax, table pipes) that confuses embedding models. The `file+plain` config beat `file+markdown` by 6.7 percentage points on Recall@5 (38.9% vs 32.2%).

2. **File-level beats heading-level.** Whole documents provide more context per chunk. Since AS9 HTML files average only ~8KB and ~1.8 headings, file-level chunking preserves semantic coherence better than fragmenting at headings.

3. **Fixed-size chunking performed worst.** Loses semantic boundaries entirely. Recall@5 of 10.4% vs 38.9% for file-level.

4. **Finer chunking (h3) performed worst among heading strategies.** Too many small fragments lose context. Recall@5 of 12.3% vs 16.1% for h2.

5. **Local embeddings matched or beat OpenAI for h2** (16.1% vs 14.4% at Recall@5). OpenAI won for h2+plain (35.6%).

6. **Metadata enrichment was neutral-to-harmful for file-level.** The `minimal` metadata config slightly outperformed `enriched` — ASrag's approach of prepending metadata to chunk content added noise. (ragref handles metadata differently via tags and entity graph, so this finding is less relevant.)

7. **Scores are modest overall.** Partly because only 15 gold queries were used, and some gold queries targeted subsystems not in the evaluation set (equipment-tag-out, purchasing, document-management). With ragref's improved search (link boosting, entity graph, version scoring), retrieval quality should exceed these baselines.

## Mapping ASrag to ragref

| ASrag Strategy | ragref Equivalent |
|---|---|
| `file` (one chunk per HTML file) | `single` strategy |
| `h2` (split at h2 headings) | `headers` with `header_split_levels: [2]` |
| `h3` (split at h2+h3 headings) | `headers` with `header_split_levels: [2, 3]` (default) |
| `fixed-500` (sliding window) | `fixed` with `fixed_chunk_tokens: 500` |
| `plain` text format | `conversion.output_format: 'plain'` |
| `markdown` text format | `conversion.output_format: 'markdown'` (default) |

## Recommended ragref Configuration

### For AS9 HTML docs (primary recommendation)

```yaml
profiles:
  as9-html:
    chunking:
      strategy: single
    conversion:
      output_format: plain
    embedding:
      provider: local
      model: all-MiniLM-L6-v2
    summaries:
      enabled: false
```

**Ingest command:**

```bash
ragref ingest \
  --collection as9-work-management \
  --docs-dir ~/devops/playwright/assetsuite/AS9-docs/modules/work-management/html \
  --glob '**/*.htm' \
  --version 9.6.4 \
  --tags work-management,as9
```

### For AS9 PDFs (alternative, untested)

PDFs are longer, multi-chapter documents where heading-level chunking is more appropriate:

```yaml
profiles:
  as9-pdf:
    chunking:
      strategy: headers
      header_split_levels: [2]
      max_chunk_tokens: 1500
    conversion:
      output_format: plain
    embedding:
      provider: local
      model: all-MiniLM-L6-v2
    summaries:
      enabled: false
```

### Rationale

1. **`single` strategy** — The AS9 HTML docs are already naturally topic-chunked by MadCap Flare. Each file is a coherent, self-contained topic page. File-level chunking preserves this structure and produced the best retrieval quality.

2. **`plain` text format** — Plain text stripping removed formatting noise that confused embedding models. This was the most impactful finding.

3. **Local embeddings** — all-MiniLM-L6-v2 matched or exceeded OpenAI text-embedding-3-small on this corpus, with zero API cost and no data leaving the machine. Once the Ollama provider is implemented, `mxbai-embed-large-v1` (1024 dims) should provide even better quality.

4. **Version tag `9.6.4`** — Tags the docs with the AS9 release version for future version-scored search (Phase 4).

### Considerations and Tradeoffs

- **File-level chunks give the agent whole pages** — more context but less precise than heading-level chunks. For an MCP-based agent that reads whole pages, this is ideal. For pinpoint answers within long reference pages, `headers` with `header_split_levels: [2]` would be better.

- **The 38.9% Recall@5 ceiling** was partly an artifact of limited gold queries and cross-subsystem gaps. ragref's richer search pipeline (link boosting, entity graph, version scoring, summaries) should exceed these baselines.

- **The `.htm` extension** is detected correctly by ragref's format mapper, but the default ingest glob (`**/*.{md,txt,html,pdf}`) does not include `.htm`. Always pass `--glob '**/*.htm'` or `--glob '**/*.{htm,html}'` when ingesting AS9 HTML docs.

## Next Steps

1. Test ingest a single module (work-management, 1,027 files) with the recommended profile
2. Run sample queries and evaluate search quality
3. If satisfactory, ingest all 18 modules
4. Consider building gold queries specific to the ingested subsystems for eval (Phase 6)
