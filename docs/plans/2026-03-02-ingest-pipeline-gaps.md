# Ingest Pipeline Gap Fixes

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Fix two gaps discovered during AS9 ingest readiness review: (1) wire `profile.conversion.output_format` through the ingest pipeline to the converter, and (2) add `.htm` to the default ingest glob so AS9's `.htm` files are picked up without requiring `--glob`.

**Architecture:** Gap 1 is a one-line fix in `pipeline.ts` — pass `{ outputFormat: profile.conversion.output_format }` to the converter. Gap 2 is a default-string change in both `pipeline.ts` and `cli/ingest.ts`. Both get regression tests.

**Tech Stack:** Same as existing — TypeScript strict, vitest, Zod config schemas.

**Design doc:** `docs/plans/2026-03-01-ragref-design.md`

**Phase context:** Gap 1 was a Phase 3 omission (converter supports `outputFormat`, config schema has `conversion.output_format`, but the pipeline never passes one to the other). Gap 2 is a default-value improvement (`.htm` is already in the format detection map at `converters/index.ts:12`).

---

## Tasks

- Task 1: Wire `outputFormat` from profile config through ingest pipeline to converter
- Task 2: Add `.htm` to default ingest glob

---

## Task 1: Wire `outputFormat` Through Ingest Pipeline

**Files:**
- Modify: `ragref/src/core/ingest/pipeline.ts:109` (pass outputFormat to converter)
- Test: `ragref/src/core/ingest/__tests__/pipeline-conversion.test.ts` (new test file)

**Step 1: Write the failing test**

Create `ragref/src/core/ingest/__tests__/pipeline-conversion.test.ts`:

```typescript
// src/core/ingest/__tests__/pipeline-conversion.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import { ingestFile } from '../pipeline.js';
import { ProfileSchema } from '../../../config/schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('ingest pipeline conversion options', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-conv-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });
  });

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('passes outputFormat from profile.conversion to converter', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    const filePath = path.join(docsDir, 'test.html');
    fs.writeFileSync(
      filePath,
      `<html><body><p>This is <strong>bold</strong> text.</p></body></html>`,
    );

    // Ingest with plain output format
    const plainProfile = ProfileSchema.parse({
      conversion: { output_format: 'plain' },
      chunking: { strategy: 'single' },
    });
    const result = await ingestFile({
      filePath,
      collectionName: 'test-conv',
      docsDir,
      profile: plainProfile,
    });

    const db = getDatabase();
    const chunk = db.prepare(
      'SELECT content FROM chunks WHERE doc_id = ?',
    ).get(result.documentId) as { content: string } | undefined;

    // Plain format should NOT contain markdown bold markers
    expect(chunk).toBeDefined();
    expect(chunk!.content).not.toContain('**');
    expect(chunk!.content).toContain('bold');
  }, 30_000);

  it('preserves markdown formatting when output_format is markdown', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    const filePath = path.join(docsDir, 'test.html');
    fs.writeFileSync(
      filePath,
      `<html><body><p>This is <strong>bold</strong> text.</p></body></html>`,
    );

    // Ingest with markdown output format
    const mdProfile = ProfileSchema.parse({
      conversion: { output_format: 'markdown' },
      chunking: { strategy: 'single' },
    });
    const result = await ingestFile({
      filePath,
      collectionName: 'test-conv-md',
      docsDir,
      profile: mdProfile,
    });

    const db = getDatabase();
    const chunk = db.prepare(
      'SELECT content FROM chunks WHERE doc_id = ?',
    ).get(result.documentId) as { content: string } | undefined;

    // Markdown format SHOULD contain markdown bold markers
    expect(chunk).toBeDefined();
    expect(chunk!.content).toContain('**bold**');
  }, 30_000);
});
```

**Step 2: Run test to verify it fails**

Run: `cd ragref && npx vitest run src/core/ingest/__tests__/pipeline-conversion.test.ts`
Expected: First test FAILS — `**` markers found in chunk content because `outputFormat` is not being passed to converter.

**Step 3: Implement the fix**

In `ragref/src/core/ingest/pipeline.ts`, change line 109 from:

```typescript
  const converted = await converter.convert(options.filePath);
```

to:

```typescript
  const converted = await converter.convert(options.filePath, {
    outputFormat: options.profile.conversion.output_format,
  });
```

**Step 4: Run test to verify it passes**

Run: `cd ragref && npx vitest run src/core/ingest/__tests__/pipeline-conversion.test.ts`
Expected: PASS — both tests green.

**Step 5: Run full test suite**

Run: `cd ragref && npx vitest run`
Expected: All 208+ tests pass (206 existing + 2 new).

**Step 6: Commit**

```bash
git add src/core/ingest/__tests__/pipeline-conversion.test.ts src/core/ingest/pipeline.ts
git commit -m "fix: wire profile.conversion.output_format through ingest pipeline to converter

Phase 3 built both ends (converter supports outputFormat, config schema has
conversion.output_format) but never connected them in the pipeline."
```

---

## Task 2: Add `.htm` to Default Ingest Glob

**Files:**
- Modify: `ragref/src/core/ingest/pipeline.ts:235` (default glob pattern)
- Modify: `ragref/src/cli/ingest.ts:14` (CLI default glob)
- Test: `ragref/src/providers/converters/__tests__/converters.test.ts` (add `.htm` detection test)

**Step 1: Write the failing test**

Add to `ragref/src/providers/converters/__tests__/converters.test.ts`:

```typescript
  it('detects .htm as html', () => {
    expect(detectFormat('page.htm')).toBe('html');
  });
```

Note: This test will actually PASS already since `.htm` is in the FORMAT_MAP. This step confirms the format detection works; the real change is the default glob.

**Step 2: Update default glob in pipeline.ts**

In `ragref/src/core/ingest/pipeline.ts`, change line 235 from:

```typescript
  const pattern = options.glob ?? '**/*.{md,txt,html,pdf}';
```

to:

```typescript
  const pattern = options.glob ?? '**/*.{md,txt,html,htm,pdf}';
```

**Step 3: Update default glob in CLI**

In `ragref/src/cli/ingest.ts`, change line 14 from:

```typescript
  .option('--glob <pattern>', 'File glob filter', '**/*.{md,txt,html,pdf}')
```

to:

```typescript
  .option('--glob <pattern>', 'File glob filter', '**/*.{md,txt,html,htm,pdf}')
```

**Step 4: Run full test suite**

Run: `cd ragref && npx vitest run`
Expected: All tests pass including the new `.htm` detection test.

**Step 5: Commit**

```bash
git add src/core/ingest/pipeline.ts src/cli/ingest.ts src/providers/converters/__tests__/converters.test.ts
git commit -m "fix: add .htm to default ingest glob pattern

AS9 documentation uses .htm extension. Format detection already mapped .htm
to html, but the default glob pattern excluded it."
```

---

## Dependency Graph

```
Task 1 (outputFormat wiring)  ─┐
                                ├─► Both independent, no deps
Task 2 (.htm default glob)    ─┘
```

## Verification

After both tasks, run:
```bash
cd ragref && npx vitest run && npx tsc --noEmit
```
Expected: All tests pass, no type errors.
