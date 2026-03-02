# Version System Redesign — Phase 4 Tasks 1-2 Replacement

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the hardcoded semver-only version scoring with a pluggable version comparison system that supports multiple built-in strategies (`semver`, `string`, `prefix`), stores the comparison scheme in the DB for portability, supports multiple `--version` flags per ingest, and provides admin commands for managing versions on all entity types (documents, refs, examples) after creation. Design around a future regex-based custom scheme definition (documented flex point, not implemented now).

**Architecture:** A `VersionStrategy` interface in `src/core/search/version.ts` with a registry pattern (like LLM providers). Built-in strategies are registered at import time. The `document_versions` table gains a `version_scheme` column (schema v2 migration), and new `ref_versions` and `example_versions` tables are added (matching the `*_tags` pattern). `--version` becomes a repeatable CLI flag on `ingest`, `ref add`, and `example add`. Admin subcommands (`ragref admin version add/remove/set-scheme`) work on any entity type (auto-detected from ID prefix). The classification scheme (`exact`/`superset`/`subset`/`partial`/`unversioned`/`disjoint`) is preserved — only the comparison logic becomes pluggable.

**Tech Stack:** Same as Phase 1-3. New dep: `semver` for the semver strategy. No other new deps.

**Design doc:** `docs/plans/2026-03-01-ragref-design.md`

**Replaces:** Phase 4 Tasks 1-2 from `docs/plans/2026-03-01-ragref-phase4-impl.md`. All other Phase 4 tasks (3-10) remain unchanged.

---

## Flex Point: Regex-Based Custom Schemes (Future)

**Not implemented now**, but the design must accommodate this:

```yaml
# Future config — user-defined version scheme
version_schemes:
  my-app-versioning:
    pattern: '(?P<major>\d+)\.(?P<minor>\d+)\.(?P<patch>\d+)(-(?P<prerelease>[a-zA-Z0-9._-]+))?'
    ordering: [major, minor, patch]  # numeric comparison in this order
    prerelease_order: [alpha, beta, rc, '']  # empty = release
```

**Design constraints this imposes:**
- `VersionStrategy` interface must be generic — no semver-specific types in the interface
- `version_scheme` column stores a string identifier, not the strategy implementation
- Strategy registry is a `Map<string, VersionStrategy>` — user schemes get registered at config load time
- `classifyVersionRelation()` accepts a strategy, not hardcoded logic
- Arbitrary named groups in regex patterns (not just major/minor/patch)

**What we build now:**
- The interface and registry
- Three built-in strategies: `semver`, `string`, `prefix`
- Schema with `version_scheme` column
- All wiring to make adding a regex strategy later a single new file + registration

---

## Tasks

- Task 1: Schema migration — add `version_scheme` column, add `ref_versions` and `example_versions` tables
- Task 2: Version strategy interface, registry, and built-in strategies
- Task 3: Wire version scoring into hybrid search
- Task 4: Multi-version ingest + ref/example versioning (`--version` repeatable flag + `--version-scheme`)
- Task 5: Admin version management commands
- Task 6: Wire `--version` through search CLI + E2E test

---

## Task 1: Schema Migration — `version_scheme` Column + `ref_versions` / `example_versions`

**Files:**
- Modify: `ragref/src/core/db/schema.ts` (add column, add new tables, bump SCHEMA_VERSION)
- Modify: `ragref/src/core/db/migrate.ts` (add v1→v2 migration)
- Modify: `ragref/src/core/db/connection.ts` (call runMigrations)
- Test: `ragref/src/core/db/__tests__/migration.test.ts` (new test file)

**Step 1: Write the failing tests**

Create `ragref/src/core/db/__tests__/migration.test.ts`:

```typescript
// src/core/db/__tests__/migration.test.ts
import { describe, it, expect, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { runMigrations } from '../migrate.js';
import { getSchemaStatements, SCHEMA_VERSION } from '../schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('schema migrations', () => {
  let tmpDir: string;

  afterEach(() => {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('SCHEMA_VERSION is 2', () => {
    expect(SCHEMA_VERSION).toBe(2);
  });

  it('fresh schema includes version_scheme column on document_versions', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-mig-'));
    const db = new Database(path.join(tmpDir, 'test.db'));
    sqliteVec.load(db);
    db.pragma('foreign_keys = ON');

    for (const sql of getSchemaStatements(384)) {
      db.exec(sql);
    }

    const cols = db.prepare("PRAGMA table_info('document_versions')").all() as Array<{ name: string }>;
    expect(cols.map((c) => c.name)).toContain('version_scheme');
    db.close();
  });

  it('fresh schema includes ref_versions table', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-mig-'));
    const db = new Database(path.join(tmpDir, 'test.db'));
    sqliteVec.load(db);
    db.pragma('foreign_keys = ON');

    for (const sql of getSchemaStatements(384)) {
      db.exec(sql);
    }

    const cols = db.prepare("PRAGMA table_info('ref_versions')").all() as Array<{ name: string }>;
    const colNames = cols.map((c) => c.name);
    expect(colNames).toContain('ref_id');
    expect(colNames).toContain('version');
    expect(colNames).toContain('version_scheme');
    db.close();
  });

  it('fresh schema includes example_versions table', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-mig-'));
    const db = new Database(path.join(tmpDir, 'test.db'));
    sqliteVec.load(db);
    db.pragma('foreign_keys = ON');

    for (const sql of getSchemaStatements(384)) {
      db.exec(sql);
    }

    const cols = db.prepare("PRAGMA table_info('example_versions')").all() as Array<{ name: string }>;
    const colNames = cols.map((c) => c.name);
    expect(colNames).toContain('example_id');
    expect(colNames).toContain('version');
    expect(colNames).toContain('version_scheme');
    db.close();
  });

  it('migrates v1 schema to v2', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-mig-'));
    const db = new Database(path.join(tmpDir, 'test.db'));
    sqliteVec.load(db);
    db.pragma('foreign_keys = ON');

    // Create v1 schema (without version_scheme, without ref/example versions tables)
    db.exec(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    db.exec(`CREATE TABLE collections (name TEXT PRIMARY KEY, description TEXT, profile_name TEXT, profile_hash TEXT, created_at TEXT)`);
    db.exec(`CREATE TABLE documents (id TEXT PRIMARY KEY, collection_name TEXT NOT NULL, title TEXT NOT NULL, source_path TEXT NOT NULL, content TEXT NOT NULL, content_hash TEXT NOT NULL, format TEXT NOT NULL, metadata TEXT DEFAULT '{}', created_at TEXT, updated_at TEXT)`);
    db.exec(`CREATE TABLE document_tags (document_id TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (document_id, tag))`);
    db.exec(`CREATE TABLE document_versions (document_id TEXT NOT NULL, version TEXT NOT NULL, PRIMARY KEY (document_id, version))`);
    db.exec(`CREATE TABLE refs (id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL, confidence TEXT NOT NULL DEFAULT 'medium', source TEXT NOT NULL DEFAULT 'inferred', created_at TEXT, updated_at TEXT)`);
    db.exec(`CREATE TABLE ref_tags (ref_id TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (ref_id, tag))`);
    db.exec(`CREATE TABLE examples (id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL, language TEXT NOT NULL DEFAULT 'typescript', context TEXT, created_at TEXT, updated_at TEXT)`);
    db.exec(`CREATE TABLE example_tags (example_id TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (example_id, tag))`);
    db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '1')").run();

    // Insert a v1 version row
    db.exec(`INSERT INTO collections (name) VALUES ('test')`);
    db.exec(`INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format) VALUES ('DOC_001', 'test', 'Test', 'test.md', 'content', 'abc123', 'markdown')`);
    db.exec(`INSERT INTO document_versions (document_id, version) VALUES ('DOC_001', '9.6.0')`);

    // Run migration
    runMigrations(db);

    // version_scheme column should exist with default 'semver'
    const row = db.prepare('SELECT version_scheme FROM document_versions WHERE document_id = ?').get('DOC_001') as { version_scheme: string };
    expect(row.version_scheme).toBe('semver');

    // ref_versions and example_versions tables should exist
    const refCols = db.prepare("PRAGMA table_info('ref_versions')").all() as Array<{ name: string }>;
    expect(refCols.map((c) => c.name)).toContain('version_scheme');

    const expCols = db.prepare("PRAGMA table_info('example_versions')").all() as Array<{ name: string }>;
    expect(expCols.map((c) => c.name)).toContain('version_scheme');

    // Schema version should be updated
    const meta = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string };
    expect(meta.value).toBe(String(SCHEMA_VERSION));

    db.close();
  });
});
```

**Step 2: Run tests to verify they fail**

Run: `cd ragref && npx vitest run src/core/db/__tests__/migration.test.ts`
Expected: FAIL — SCHEMA_VERSION is still 1, version_scheme column doesn't exist, new tables don't exist.

**Step 3: Implement the changes**

In `ragref/src/core/db/schema.ts`:
- Change `SCHEMA_VERSION` from `1` to `2`
- Add `version_scheme TEXT NOT NULL DEFAULT 'semver'` to `document_versions` table DDL
- Add new tables after `document_versions`:

```typescript
    `CREATE TABLE IF NOT EXISTS ref_versions (
      ref_id TEXT NOT NULL REFERENCES refs(id) ON DELETE CASCADE,
      version TEXT NOT NULL,
      version_scheme TEXT NOT NULL DEFAULT 'semver',
      PRIMARY KEY (ref_id, version)
    )`,

    `CREATE TABLE IF NOT EXISTS example_versions (
      example_id TEXT NOT NULL REFERENCES examples(id) ON DELETE CASCADE,
      version TEXT NOT NULL,
      version_scheme TEXT NOT NULL DEFAULT 'semver',
      PRIMARY KEY (example_id, version)
    )`,
```

In `ragref/src/core/db/migrate.ts`:
- Add v1→v2 migration:
  ```typescript
  if (currentVersion < 2) {
    db.exec(`ALTER TABLE document_versions ADD COLUMN version_scheme TEXT NOT NULL DEFAULT 'semver'`);
    db.exec(`CREATE TABLE IF NOT EXISTS ref_versions (
      ref_id TEXT NOT NULL REFERENCES refs(id) ON DELETE CASCADE,
      version TEXT NOT NULL,
      version_scheme TEXT NOT NULL DEFAULT 'semver',
      PRIMARY KEY (ref_id, version)
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS example_versions (
      example_id TEXT NOT NULL REFERENCES examples(id) ON DELETE CASCADE,
      version TEXT NOT NULL,
      version_scheme TEXT NOT NULL DEFAULT 'semver',
      PRIMARY KEY (example_id, version)
    )`);
  }
  ```

In `ragref/src/core/db/connection.ts`:
- Import and call `runMigrations(db)` after schema creation, before storing `_db`

**Step 4: Run tests to verify they pass**

Run: `cd ragref && npx vitest run src/core/db/__tests__/migration.test.ts`
Expected: PASS.

**Step 5: Run full suite**

Run: `cd ragref && npx vitest run`
Expected: All tests pass (existing tests create fresh DBs, so they get the new schema automatically).

**Step 6: Commit**

```bash
git add src/core/db/
git commit -m "feat: schema v2 — version_scheme column + ref_versions/example_versions tables

Adds version_scheme column (default 'semver') to document_versions for
portable version comparison. Adds ref_versions and example_versions tables
(matching *_tags pattern). Includes v1→v2 migration for existing databases."
```

---

## Task 2: Version Strategy Interface, Registry, and Built-in Strategies

**Files:**
- Create: `ragref/src/core/search/version.ts` (interface + registry + built-ins)
- Test: `ragref/src/core/search/__tests__/version.test.ts`

**Step 1: Install semver dependency**

```bash
cd ragref && npm install semver && npm install -D @types/semver
```

**Step 2: Write the failing tests**

Create `ragref/src/core/search/__tests__/version.test.ts`:

```typescript
// src/core/search/__tests__/version.test.ts
import { describe, it, expect } from 'vitest';
import {
  classifyVersionRelation,
  computeVersionMultiplier,
  getStrategy,
  listStrategies,
  type VersionRelation,
} from '../version.js';
import { DEFAULT_CONFIG } from '../../../config/defaults.js';

const searchConfig = DEFAULT_CONFIG.search;

describe('strategy registry', () => {
  it('lists built-in strategies', () => {
    const strategies = listStrategies();
    expect(strategies).toContain('semver');
    expect(strategies).toContain('string');
    expect(strategies).toContain('prefix');
  });

  it('returns a strategy by name', () => {
    const strategy = getStrategy('semver');
    expect(strategy).toBeDefined();
    expect(strategy.name).toBe('semver');
  });

  it('throws for unknown strategy', () => {
    expect(() => getStrategy('nonexistent')).toThrow(/Unknown version strategy/);
  });
});

describe('semver strategy — classifyVersionRelation', () => {
  it('returns "exact" when query matches a stored version', () => {
    expect(classifyVersionRelation('9.6.4', [{ version: '9.6.4', scheme: 'semver' }])).toBe('exact');
  });

  it('returns "exact" for loose match (9.6 matches 9.6.0)', () => {
    expect(classifyVersionRelation('9.6', [{ version: '9.6.0', scheme: 'semver' }])).toBe('exact');
  });

  it('returns "superset" when stored version is a higher patch', () => {
    expect(classifyVersionRelation('9.6.4', [{ version: '9.6.5', scheme: 'semver' }])).toBe('superset');
  });

  it('returns "subset" when stored version is a lower patch', () => {
    expect(classifyVersionRelation('9.6.4', [{ version: '9.6.3', scheme: 'semver' }])).toBe('subset');
  });

  it('returns "partial" when major matches but minor differs', () => {
    expect(classifyVersionRelation('9.6.4', [{ version: '9.7.0', scheme: 'semver' }])).toBe('partial');
  });

  it('returns "disjoint" when no version relationship', () => {
    expect(classifyVersionRelation('9.6.4', [{ version: '8.5.0', scheme: 'semver' }])).toBe('disjoint');
  });

  it('returns "unversioned" when stored versions is empty', () => {
    expect(classifyVersionRelation('9.6.4', [])).toBe('unversioned');
  });

  it('handles prerelease versions', () => {
    // 9.6.4-alpha < 9.6.4 — stored is older/subset
    expect(classifyVersionRelation('9.6.4', [{ version: '9.6.4-alpha', scheme: 'semver' }])).toBe('subset');
  });

  it('picks best match when multiple stored versions', () => {
    expect(classifyVersionRelation('9.6.4', [
      { version: '9.6.3', scheme: 'semver' },
      { version: '9.6.4', scheme: 'semver' },
    ])).toBe('exact');
  });
});

describe('string strategy', () => {
  it('returns "exact" for identical strings', () => {
    expect(classifyVersionRelation('v2-release', [{ version: 'v2-release', scheme: 'string' }])).toBe('exact');
  });

  it('returns "disjoint" for different strings', () => {
    expect(classifyVersionRelation('v2-release', [{ version: 'v3-release', scheme: 'string' }])).toBe('disjoint');
  });
});

describe('prefix strategy', () => {
  it('returns "exact" for identical strings', () => {
    expect(classifyVersionRelation('9.6.4', [{ version: '9.6.4', scheme: 'prefix' }])).toBe('exact');
  });

  it('returns "partial" when query is prefix of stored', () => {
    expect(classifyVersionRelation('9.6', [{ version: '9.6.4', scheme: 'prefix' }])).toBe('partial');
  });

  it('returns "partial" when stored is prefix of query', () => {
    expect(classifyVersionRelation('9.6.4', [{ version: '9.6', scheme: 'prefix' }])).toBe('partial');
  });

  it('returns "disjoint" when no prefix relationship', () => {
    expect(classifyVersionRelation('9.6', [{ version: '8.5', scheme: 'prefix' }])).toBe('disjoint');
  });
});

describe('mixed schemes across stored versions', () => {
  it('uses per-version scheme for comparison', () => {
    // One semver, one string — picks best match
    const result = classifyVersionRelation('9.6.4', [
      { version: '9.6.4', scheme: 'semver' },
      { version: 'legacy-docs', scheme: 'string' },
    ]);
    expect(result).toBe('exact');
  });
});

describe('computeVersionMultiplier', () => {
  it('returns 1.0 when no query version', () => {
    expect(computeVersionMultiplier(undefined, [], searchConfig)).toBe(1.0);
  });

  it('returns version_exact for exact match', () => {
    expect(computeVersionMultiplier('9.6.4', [{ version: '9.6.4', scheme: 'semver' }], searchConfig)).toBe(searchConfig.version_exact);
  });

  it('returns version_unversioned for empty stored versions', () => {
    expect(computeVersionMultiplier('9.6.4', [], searchConfig)).toBe(searchConfig.version_unversioned);
  });

  it('returns version_disjoint for no relationship', () => {
    expect(computeVersionMultiplier('9.6.4', [{ version: '8.5.0', scheme: 'semver' }], searchConfig)).toBe(searchConfig.version_disjoint);
  });
});
```

**Step 3: Run tests to verify they fail**

Run: `cd ragref && npx vitest run src/core/search/__tests__/version.test.ts`
Expected: FAIL — module not found.

**Step 4: Implement version strategies**

Create `ragref/src/core/search/version.ts`:

```typescript
// src/core/search/version.ts
import type { SearchConfig } from '../../config/schema.js';

// ─── Types ───────────────────────────────────────────────────────────

export type VersionRelation =
  | 'exact'
  | 'superset'
  | 'subset'
  | 'partial'
  | 'unversioned'
  | 'disjoint';

export interface StoredVersion {
  version: string;
  scheme: string;
}

/**
 * A pluggable version comparison strategy.
 *
 * Each strategy knows how to compare a query version string against a
 * stored version string and classify their relationship.
 *
 * ## Flex point: regex-based custom schemes
 *
 * A future `regex` strategy will accept a pattern like:
 *   `(?P<major>\d+)\.(?P<minor>\d+)\.(?P<patch>\d+)(-(?P<prerelease>[a-zA-Z0-9._-]+))?`
 *
 * Named groups define the version components. The `ordering` config
 * specifies which groups to compare numerically and in what order.
 * Arbitrary group names are supported (not just major/minor/patch).
 *
 * To add a custom strategy:
 * 1. Implement the `VersionStrategy` interface
 * 2. Call `registerStrategy(strategy)` at startup
 * 3. Set `version_scheme: 'your-name'` on versions or in config
 */
export interface VersionStrategy {
  /** Unique name for this strategy (stored in DB `version_scheme` column). */
  readonly name: string;
  /** Compare a query version against a single stored version. */
  compare(queryVersion: string, storedVersion: string): VersionRelation;
}

// ─── Registry ────────────────────────────────────────────────────────

const strategies = new Map<string, VersionStrategy>();

export function registerStrategy(strategy: VersionStrategy): void {
  strategies.set(strategy.name, strategy);
}

export function getStrategy(name: string): VersionStrategy {
  const strategy = strategies.get(name);
  if (strategy === undefined) {
    throw new Error(
      `Unknown version strategy: "${name}". Available: ${[...strategies.keys()].join(', ')}`,
    );
  }
  return strategy;
}

export function listStrategies(): string[] {
  return [...strategies.keys()];
}

// ─── Built-in strategies ─────────────────────────────────────────────

// --- semver ---

const semverStrategy: VersionStrategy = {
  name: 'semver',
  compare(queryVersion: string, storedVersion: string): VersionRelation {
    // Lazy import to avoid loading semver if not used
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const semver = require('semver') as typeof import('semver');

    const queryCoerced = semver.coerce(queryVersion);
    const storedCoerced = semver.coerce(storedVersion);

    if (queryCoerced === null || storedCoerced === null) {
      // Can't parse — fall back to string equality
      return queryVersion === storedVersion ? 'exact' : 'disjoint';
    }

    if (semver.eq(queryCoerced, storedCoerced)) return 'exact';

    if (
      queryCoerced.major === storedCoerced.major &&
      queryCoerced.minor === storedCoerced.minor
    ) {
      // Same major.minor — check prerelease
      const queryFull = semver.parse(queryVersion);
      const storedFull = semver.parse(storedVersion) ?? storedCoerced;
      if (queryFull !== null && storedFull !== null) {
        // Prerelease < release for same version
        if (storedFull.prerelease.length > 0 && queryFull.prerelease.length === 0) {
          return 'subset'; // stored is prerelease, query is release — stored is older
        }
      }
      return semver.gt(storedCoerced, queryCoerced) ? 'superset' : 'subset';
    }

    if (queryCoerced.major === storedCoerced.major) return 'partial';

    return 'disjoint';
  },
};

// --- string (exact match only) ---

const stringStrategy: VersionStrategy = {
  name: 'string',
  compare(queryVersion: string, storedVersion: string): VersionRelation {
    return queryVersion === storedVersion ? 'exact' : 'disjoint';
  },
};

// --- prefix (prefix matching) ---

const prefixStrategy: VersionStrategy = {
  name: 'prefix',
  compare(queryVersion: string, storedVersion: string): VersionRelation {
    if (queryVersion === storedVersion) return 'exact';
    if (storedVersion.startsWith(queryVersion) || queryVersion.startsWith(storedVersion)) {
      return 'partial';
    }
    return 'disjoint';
  },
};

// Register built-ins
registerStrategy(semverStrategy);
registerStrategy(stringStrategy);
registerStrategy(prefixStrategy);

// ─── Relation ranking ────────────────────────────────────────────────

const RELATION_RANK: Record<VersionRelation, number> = {
  exact: 6,
  superset: 5,
  subset: 4,
  partial: 3,
  unversioned: 2,
  disjoint: 1,
};

function betterRelation(a: VersionRelation, b: VersionRelation): VersionRelation {
  return RELATION_RANK[a] >= RELATION_RANK[b] ? a : b;
}

// ─── Public API ──────────────────────────────────────────────────────

/**
 * Classify the relationship between a query version and a set of stored versions.
 *
 * Each stored version carries its own scheme, so different comparison strategies
 * may be used within the same document. The best (most favorable) relation wins.
 */
export function classifyVersionRelation(
  queryVersion: string,
  storedVersions: StoredVersion[],
): VersionRelation {
  if (storedVersions.length === 0) return 'unversioned';

  let best: VersionRelation = 'disjoint';

  for (const stored of storedVersions) {
    const strategy = getStrategy(stored.scheme);
    const relation = strategy.compare(queryVersion, stored.version);
    best = betterRelation(best, relation);
    if (best === 'exact') return 'exact'; // Can't do better
  }

  return best;
}

/**
 * Compute the version scoring multiplier for a search result.
 * Returns 1.0 (no effect) when no query version is specified.
 */
export function computeVersionMultiplier(
  queryVersion: string | undefined,
  storedVersions: StoredVersion[],
  searchConfig: SearchConfig,
): number {
  if (queryVersion === undefined) return 1.0;

  const relation = classifyVersionRelation(queryVersion, storedVersions);

  const multiplierMap: Record<VersionRelation, number> = {
    exact: searchConfig.version_exact,
    superset: searchConfig.version_superset,
    subset: searchConfig.version_subset,
    partial: searchConfig.version_partial,
    unversioned: searchConfig.version_unversioned,
    disjoint: searchConfig.version_disjoint,
  };

  return multiplierMap[relation];
}
```

**Important note on `require('semver')`:** The `semver` import uses `require()` to keep it synchronous and avoid top-level await. This matches the pattern of the strategy being a sync `compare()` function. If the project prefers, we can `import * as semver from 'semver'` at module top-level instead — the lazy loading was the original plan's approach but top-level import is simpler and more idiomatic. The implementer should check how other providers handle imports in this codebase and match the pattern.

**Step 5: Run tests**

Run: `cd ragref && npx vitest run src/core/search/__tests__/version.test.ts`
Expected: All PASS.

**Step 6: Run full suite + typecheck**

Run: `cd ragref && npx vitest run && npx tsc --noEmit`

**Step 7: Commit**

```bash
git add src/core/search/version.ts src/core/search/__tests__/version.test.ts package.json package-lock.json
git commit -m "feat: pluggable version comparison — strategy interface, registry, and built-in strategies

Three built-in strategies: semver, string, prefix. Each stored version
carries its own scheme. Strategy registry supports user-defined strategies.
Flex point: regex-based custom schemes with named capture groups (documented)."
```

---

## Task 3: Wire Version Scoring into Hybrid Search

**Files:**
- Modify: `ragref/src/core/search/hybrid.ts` (add queryVersion, compute multipliers)
- Test: `ragref/src/core/search/__tests__/version-scoring.test.ts` (new)

**Step 1: Write the failing tests**

Create `ragref/src/core/search/__tests__/version-scoring.test.ts`:

```typescript
// src/core/search/__tests__/version-scoring.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { hybridSearch } from '../hybrid.js';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import { ingestFile } from '../../ingest/pipeline.js';
import { DEFAULT_CONFIG } from '../../../config/defaults.js';
import { ProfileSchema } from '../../../config/schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('version scoring in hybrid search', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-vscore-'));
    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });

    // Doc A: version 9.6.4
    fs.writeFileSync(path.join(docsDir, 'guide-a.md'), '# Work Order Guide\n\nHow to create and manage work orders in Asset Suite.');
    await ingestFile({ filePath: path.join(docsDir, 'guide-a.md'), collectionName: 'test', docsDir, profile, version: '9.6.4' });

    // Doc B: version 8.0.0 (disjoint)
    fs.writeFileSync(path.join(docsDir, 'guide-b.md'), '# Work Order Guide\n\nHow to create and manage work orders in the legacy system.');
    await ingestFile({ filePath: path.join(docsDir, 'guide-b.md'), collectionName: 'test', docsDir, profile, version: '8.0.0' });
  }, 60_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('boosts exact-version matches above disjoint versions', async () => {
    const results = await hybridSearch({
      query: 'work order creation',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      queryVersion: '9.6.4',
    });

    expect(results.length).toBe(2);
    // The 9.6.4 doc should rank higher than the 8.0.0 doc
    const titles = results.map((r) => r.title);
    expect(titles[0]).toBe('guide-a');
  }, 60_000);

  it('does not apply version scoring when queryVersion is absent', async () => {
    const results = await hybridSearch({
      query: 'work order creation',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    expect(results.length).toBeGreaterThan(0);
    // All scores should be based purely on semantic + keyword
  }, 60_000);
});
```

**Step 2: Run tests to verify they fail**

Run: `cd ragref && npx vitest run src/core/search/__tests__/version-scoring.test.ts`
Expected: FAIL — `queryVersion` not in `HybridSearchOptions`.

**Step 3: Implement**

In `ragref/src/core/search/hybrid.ts`:

1. Import: `import { computeVersionMultiplier, type StoredVersion } from './version.js';`
2. Add `queryVersion?: string` to `HybridSearchOptions`
3. Create a helper to fetch stored versions for a document:
   ```typescript
   function getDocVersions(db: Database.Database, documentId: string): StoredVersion[] {
     return (
       db.prepare('SELECT version, version_scheme as scheme FROM document_versions WHERE document_id = ?')
         .all(documentId) as StoredVersion[]
     );
   }
   ```
4. Create helpers to fetch stored versions for each entity type:
   ```typescript
   function getEntityVersions(db: Database.Database, entityId: string, entityType: string): StoredVersion[] {
     const tableMap: Record<string, { table: string; idCol: string }> = {
       doc: { table: 'document_versions', idCol: 'document_id' },
       chunk: { table: 'document_versions', idCol: 'document_id' }, // chunks inherit doc versions
       ref: { table: 'ref_versions', idCol: 'ref_id' },
       example: { table: 'example_versions', idCol: 'example_id' },
     };
     const mapping = tableMap[entityType];
     if (mapping === undefined) return [];
     return (
       db.prepare(`SELECT version, version_scheme as scheme FROM ${mapping.table} WHERE ${mapping.idCol} = ?`)
         .all(entityId) as StoredVersion[]
     );
   }
   ```
5. In each result processing path, compute the version multiplier:
   - For docs: `getEntityVersions(db, doc.id, 'doc')`
   - For chunks: `getEntityVersions(db, chunk.document_id, 'chunk')` (inherits parent doc versions)
   - For refs: `getEntityVersions(db, ref.id, 'ref')`
   - For examples: `getEntityVersions(db, example.id, 'example')`
6. Pass `versionMultiplier` to `computeScore()`

**Step 4: Run tests**

Run: `cd ragref && npx vitest run src/core/search/__tests__/version-scoring.test.ts`
Expected: PASS.

**Step 5: Run full suite**

Run: `cd ragref && npx vitest run && npx tsc --noEmit`

**Step 6: Commit**

```bash
git add src/core/search/hybrid.ts src/core/search/__tests__/version-scoring.test.ts
git commit -m "feat: wire version scoring into hybrid search

Documents with matching versions rank higher. Per-version scheme is
read from DB and dispatched to the appropriate strategy."
```

---

## Task 4: Multi-Version Ingest + Ref/Example Versioning

**Files:**
- Modify: `ragref/src/core/ingest/pipeline.ts` (accept `string[]` for version)
- Modify: `ragref/src/cli/ingest.ts` (`--version` repeatable, `--version-scheme`)
- Modify: `ragref/src/core/entities/refs.ts` (add version/versionScheme to CreateRefOptions, insert into ref_versions)
- Modify: `ragref/src/core/entities/examples.ts` (add version/versionScheme to CreateExampleOptions, insert into example_versions)
- Modify: `ragref/src/cli/ref.ts` (add `--version` repeatable, `--version-scheme` to `ref add`)
- Modify: `ragref/src/cli/example.ts` (add `--version` repeatable, `--version-scheme` to `example add`)
- Test: `ragref/src/core/ingest/__tests__/pipeline-conversion.test.ts` (add multi-version test)
- Test: `ragref/src/core/entities/__tests__/refs.test.ts` (add versioned ref test)
- Test: `ragref/src/core/entities/__tests__/examples.test.ts` (add versioned example test)

**Step 1: Write the failing test**

Add to `ragref/src/core/ingest/__tests__/pipeline-conversion.test.ts`:

```typescript
  it('stores multiple versions when version is an array', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    const filePath = path.join(docsDir, 'multi.md');
    fs.writeFileSync(filePath, '# Multi-version doc\n\nApplies to 9.6.0 and 9.6.2.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    const result = await ingestFile({
      filePath,
      collectionName: 'test-multi-v',
      docsDir,
      profile,
      version: ['9.6.0', '9.6.2'],
    });

    const db = getDatabase();
    const versions = db.prepare(
      'SELECT version, version_scheme FROM document_versions WHERE document_id = ?',
    ).all(result.documentId) as Array<{ version: string; version_scheme: string }>;

    expect(versions).toHaveLength(2);
    expect(versions.map((v) => v.version).sort()).toEqual(['9.6.0', '9.6.2']);
    expect(versions[0]!.version_scheme).toBe('semver');
  }, 30_000);

  it('stores version with custom scheme', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    const filePath = path.join(docsDir, 'custom.md');
    fs.writeFileSync(filePath, '# Custom version\n\nUses string versioning.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    const result = await ingestFile({
      filePath,
      collectionName: 'test-custom-v',
      docsDir,
      profile,
      version: ['release-2024-Q1'],
      versionScheme: 'string',
    });

    const db = getDatabase();
    const versions = db.prepare(
      'SELECT version, version_scheme FROM document_versions WHERE document_id = ?',
    ).all(result.documentId) as Array<{ version: string; version_scheme: string }>;

    expect(versions).toHaveLength(1);
    expect(versions[0]!.version_scheme).toBe('string');
  }, 30_000);
```

**Step 2: Run tests to verify they fail**

Expected: FAIL — `version` type is `string`, not `string | string[]`.

**Step 3: Implement**

In `ragref/src/core/ingest/pipeline.ts`:
1. Change `version?: string` to `version?: string | string[]` in both option interfaces
2. Add `versionScheme?: string` to both option interfaces (defaults to `'semver'`)
3. Update the version insertion logic:
   ```typescript
   // Insert versions
   const versions = options.version !== undefined
     ? (Array.isArray(options.version) ? options.version : [options.version])
     : [];
   const scheme = options.versionScheme ?? 'semver';
   const insertVersion = db.prepare(
     'INSERT OR IGNORE INTO document_versions (document_id, version, version_scheme) VALUES (?, ?, ?)',
   );
   for (const v of versions) {
     insertVersion.run(docId, v, scheme);
   }
   ```

In `ragref/src/cli/ingest.ts`:
1. Change `--version` to a repeatable flag:
   ```typescript
   .option('--version <ver>', 'Tag docs with version (repeatable)', (val: string, prev: string[]) => [...prev, val], [] as string[])
   ```
2. Add `--version-scheme`:
   ```typescript
   .option('--version-scheme <scheme>', 'Version comparison scheme (semver, string, prefix)', 'semver')
   ```
3. Pass both to `ingestDirectory`:
   ```typescript
   version: opts.version.length > 0 ? opts.version : undefined,
   versionScheme: opts.versionScheme,
   ```

**Step 4: Add versioning to ref and example entities**

In `ragref/src/core/entities/refs.ts`:
1. Add `version?: string | string[]` and `versionScheme?: string` to `CreateRefOptions`
2. After inserting the ref and its tags, insert versions into `ref_versions`:
   ```typescript
   const versions = options.version !== undefined
     ? (Array.isArray(options.version) ? options.version : [options.version])
     : [];
   const scheme = options.versionScheme ?? 'semver';
   const insertVersion = db.prepare(
     'INSERT OR IGNORE INTO ref_versions (ref_id, version, version_scheme) VALUES (?, ?, ?)',
   );
   for (const v of versions) {
     insertVersion.run(refId, v, scheme);
   }
   ```

In `ragref/src/core/entities/examples.ts`:
1. Same pattern — add `version?: string | string[]` and `versionScheme?: string` to `CreateExampleOptions`
2. Insert into `example_versions` after creating the example

**Step 5: Add `--version` to ref and example CLI commands**

In `ragref/src/cli/ref.ts`, add to the `ref add` command:
```typescript
.option('--version <ver>', 'Tag ref with version (repeatable)', (val: string, prev: string[]) => [...prev, val], [] as string[])
.option('--version-scheme <scheme>', 'Version comparison scheme', 'semver')
```
Pass to `createRef()`: `version: opts.version.length > 0 ? opts.version : undefined, versionScheme: opts.versionScheme`

In `ragref/src/cli/example.ts`, add the same flags to `example add` and pass to `createExample()`.

**Step 6: Write tests for versioned refs and examples**

Add to `ragref/src/core/entities/__tests__/refs.test.ts`:
```typescript
it('creates a ref with versions', async () => {
  const ref = await createRef({
    title: 'AS9 API endpoint',
    content: 'Use /services/pageflow/converse/IFA_APPLY',
    version: ['9.6.0', '9.6.2'],
  });
  const db = getDatabase();
  const versions = db.prepare('SELECT version, version_scheme FROM ref_versions WHERE ref_id = ?')
    .all(ref.id) as Array<{ version: string; version_scheme: string }>;
  expect(versions).toHaveLength(2);
  expect(versions.map((v) => v.version).sort()).toEqual(['9.6.0', '9.6.2']);
  expect(versions[0]!.version_scheme).toBe('semver');
});
```

Add similar test to `ragref/src/core/entities/__tests__/examples.test.ts`.

**Step 7: Run full test suite**

Run: `cd ragref && npx vitest run`
Expected: All pass.

**Step 8: Commit**

```bash
git add src/core/ingest/pipeline.ts src/cli/ingest.ts src/core/ingest/__tests__/pipeline-conversion.test.ts \
  src/core/entities/refs.ts src/core/entities/examples.ts \
  src/cli/ref.ts src/cli/example.ts \
  src/core/entities/__tests__/refs.test.ts src/core/entities/__tests__/examples.test.ts
git commit -m "feat: multi-version support for documents, refs, and examples

--version is now a repeatable flag on ingest, ref add, and example add.
Each version row stores its comparison scheme (default: semver).
All three entity types support version tagging at creation time."
```

---

## Task 5: Admin Version Management Commands

**Files:**
- Create: `ragref/src/core/admin/versions.ts` (CRUD operations)
- Test: `ragref/src/core/admin/__tests__/versions.test.ts`
- Modify: `ragref/src/cli/admin.ts` (add version subcommands)

**Step 1: Write the failing tests**

Create `ragref/src/core/admin/__tests__/versions.test.ts`:

```typescript
// src/core/admin/__tests__/versions.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import { ingestFile } from '../../ingest/pipeline.js';
import { addVersion, removeVersion, listVersions, setVersionScheme } from '../versions.js';
import { ProfileSchema } from '../../../config/schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('admin version management', () => {
  let tmpDir: string;
  let docId: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-admin-v-'));
    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'test.md'), '# Test\n\nContent.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    const result = await ingestFile({
      filePath: path.join(docsDir, 'test.md'),
      collectionName: 'test',
      docsDir,
      profile,
      version: '9.6.0',
    });
    docId = result.documentId;
  }, 30_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('lists versions for a document', () => {
    const versions = listVersions(docId);
    expect(versions).toHaveLength(1);
    expect(versions[0]!.version).toBe('9.6.0');
    expect(versions[0]!.version_scheme).toBe('semver');
  });

  it('adds a version to a document', () => {
    addVersion(docId, '9.6.2', 'semver');
    const versions = listVersions(docId);
    expect(versions).toHaveLength(2);
    expect(versions.map((v) => v.version).sort()).toEqual(['9.6.0', '9.6.2']);
  });

  it('removes a version from a document', () => {
    addVersion(docId, '9.6.2', 'semver');
    removeVersion(docId, '9.6.0');
    const versions = listVersions(docId);
    expect(versions).toHaveLength(1);
    expect(versions[0]!.version).toBe('9.6.2');
  });

  it('updates version scheme for all versions in a collection', () => {
    const result = setVersionScheme('test', 'prefix');
    expect(result.updated).toBe(1);

    const versions = listVersions(docId);
    expect(versions[0]!.version_scheme).toBe('prefix');
  });

  it('adds another version to a document', () => {
    addVersion(docId, '9.6.4', 'semver');
    const versions = listVersions(docId);
    expect(versions).toHaveLength(2);
  });

  it('ignores duplicate version add (INSERT OR IGNORE)', () => {
    addVersion(docId, '9.6.0', 'semver');
    const versions = listVersions(docId);
    expect(versions).toHaveLength(1);
  });

  it('works with ref entities (auto-detects from REF_ prefix)', async () => {
    const { createRef } = await import('../../entities/refs.js');
    const ref = await createRef({ title: 'Test ref', content: 'Content' });
    addVersion(ref.id, '2.0.0', 'semver');
    const versions = listVersions(ref.id);
    expect(versions).toHaveLength(1);
    expect(versions[0]!.version).toBe('2.0.0');
  });

  it('works with example entities (auto-detects from EXP_ prefix)', async () => {
    const { createExample } = await import('../../entities/examples.js');
    const example = await createExample({ title: 'Test example', content: 'console.log("hi")' });
    addVersion(example.id, '1.0.0', 'semver');
    const versions = listVersions(example.id);
    expect(versions).toHaveLength(1);
    expect(versions[0]!.version).toBe('1.0.0');
  });
});
```

**Step 2: Run tests to verify they fail**

Expected: FAIL — module not found.

**Step 3: Implement**

Create `ragref/src/core/admin/versions.ts`:

```typescript
// src/core/admin/versions.ts
import { getDatabase } from '../db/connection.js';
import { detectEntityType } from '../../types/ids.js';

export interface VersionRow {
  version: string;
  version_scheme: string;
}

/**
 * Resolve the versions table and ID column for a given entity ID.
 * Uses the ID prefix (DOC_, REF_, EXP_) to auto-detect entity type.
 */
function resolveVersionTable(entityId: string): { table: string; idCol: string } {
  const entityType = detectEntityType(entityId);
  switch (entityType) {
    case 'doc': return { table: 'document_versions', idCol: 'document_id' };
    case 'ref': return { table: 'ref_versions', idCol: 'ref_id' };
    case 'example': return { table: 'example_versions', idCol: 'example_id' };
    default:
      throw new Error(`Cannot manage versions for entity type "${entityType}" (ID: ${entityId})`);
  }
}

export function listVersions(entityId: string): VersionRow[] {
  const db = getDatabase();
  const { table, idCol } = resolveVersionTable(entityId);
  return db.prepare(
    `SELECT version, version_scheme FROM ${table} WHERE ${idCol} = ? ORDER BY version`,
  ).all(entityId) as VersionRow[];
}

export function addVersion(entityId: string, version: string, scheme: string = 'semver'): void {
  const db = getDatabase();
  const { table, idCol } = resolveVersionTable(entityId);
  db.prepare(
    `INSERT OR IGNORE INTO ${table} (${idCol}, version, version_scheme) VALUES (?, ?, ?)`,
  ).run(entityId, version, scheme);
}

export function removeVersion(entityId: string, version: string): void {
  const db = getDatabase();
  const { table, idCol } = resolveVersionTable(entityId);
  db.prepare(
    `DELETE FROM ${table} WHERE ${idCol} = ? AND version = ?`,
  ).run(entityId, version);
}

export interface SetSchemeResult {
  updated: number;
}

/**
 * Bulk-update version_scheme for all document versions in a collection.
 * For refs/examples, use the entity-level add/remove/list commands instead.
 */
export function setVersionScheme(collectionName: string, scheme: string): SetSchemeResult {
  const db = getDatabase();
  const result = db.prepare(`
    UPDATE document_versions SET version_scheme = ?
    WHERE document_id IN (
      SELECT id FROM documents WHERE collection_name = ?
    )
  `).run(scheme, collectionName);
  return { updated: result.changes };
}
```

**Step 4: Add CLI subcommands**

In `ragref/src/cli/admin.ts`, add a `version` subcommand group:

```typescript
const versionCommand = adminCommand
  .command('version')
  .description('Manage entity versions (works with DOC_, REF_, EXP_ IDs)');

versionCommand
  .command('list')
  .argument('<entity-id>', 'Entity ID (DOC_*, REF_*, EXP_*)')
  .action(/* list versions for entity */);

versionCommand
  .command('add')
  .argument('<entity-id>', 'Entity ID (DOC_*, REF_*, EXP_*)')
  .argument('<version>', 'Version string')
  .option('--scheme <scheme>', 'Version scheme', 'semver')
  .action(/* add version */);

versionCommand
  .command('remove')
  .argument('<entity-id>', 'Entity ID (DOC_*, REF_*, EXP_*)')
  .argument('<version>', 'Version to remove')
  .action(/* remove version */);

versionCommand
  .command('set-scheme')
  .argument('<collection>', 'Collection name')
  .argument('<scheme>', 'New version scheme')
  .action(/* bulk update scheme for all docs in collection */);
```

**Step 5: Run tests + full suite**

Run: `cd ragref && npx vitest run && npx tsc --noEmit`

**Step 6: Commit**

```bash
git add src/core/admin/ src/cli/admin.ts
git commit -m "feat: admin version management — add, remove, list, set-scheme

CRUD for versions on any entity type (DOC_, REF_, EXP_). Entity type is
auto-detected from ID prefix. set-scheme bulk-updates all document versions
in a collection. Supports post-creation version correction without re-ingesting."
```

---

## Task 6: Wire `--version` Through Search CLI + E2E Test

**Files:**
- Modify: `ragref/src/cli/search.ts` (pass `queryVersion` to hybridSearch)
- Test: `ragref/src/__tests__/e2e-phase4-versions.test.ts` (new E2E test)
- Modify: `ragref/src/index.ts` (export version types and admin functions)

**Step 1: Wire CLI**

In `ragref/src/cli/search.ts`, the `--version` option already exists (line 16). Pass it through:

```typescript
const results = await hybridSearch({
  query,
  limit,
  searchConfig: config.search,
  displayConfig: config.display,
  collectionFilter: opts.collection,
  typeFilter,
  tagFilter: opts.tags,
  summariesConfig: config.summaries,
  summaryProfile,
  queryVersion: opts.version,
});
```

**Step 2: Write E2E test**

Create `ragref/src/__tests__/e2e-phase4-versions.test.ts`:

```typescript
// src/__tests__/e2e-phase4-versions.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase, getDatabase } from '../core/db/connection.js';
import { ingestFile } from '../core/ingest/pipeline.js';
import { hybridSearch } from '../core/search/hybrid.js';
import { addVersion, listVersions, setVersionScheme } from '../core/admin/versions.js';
import { ProfileSchema } from '../config/schema.js';
import { DEFAULT_CONFIG } from '../config/defaults.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Phase 4 E2E: version scoring', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-e2e-p4-'));
    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });
  });

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('full version workflow: ingest, search with version, admin update', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'guide.md'), '# Maintenance Guide\n\nPreventive maintenance scheduling and work order management.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });

    // Ingest with multiple versions
    const result = await ingestFile({
      filePath: path.join(docsDir, 'guide.md'),
      collectionName: 'as9',
      docsDir,
      profile,
      version: ['9.6.0', '9.6.2'],
    });

    // Verify versions stored
    const versions = listVersions(result.documentId);
    expect(versions).toHaveLength(2);

    // Search with version scoring
    const results = await hybridSearch({
      query: 'maintenance scheduling',
      limit: 5,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      queryVersion: '9.6.0',
    });
    expect(results.length).toBeGreaterThan(0);

    // Admin: add a version
    addVersion(result.documentId, '9.6.4', 'semver');
    expect(listVersions(result.documentId)).toHaveLength(3);

    // Admin: change scheme
    setVersionScheme('as9', 'prefix');
    const updated = listVersions(result.documentId);
    expect(updated.every((v) => v.version_scheme === 'prefix')).toBe(true);
  }, 60_000);
});
```

**Step 3: Update public API exports**

In `ragref/src/index.ts`, add:

```typescript
// Version scoring (Phase 4)
export { classifyVersionRelation, computeVersionMultiplier, getStrategy, registerStrategy, listStrategies } from './core/search/version.js';
export type { VersionStrategy, VersionRelation, StoredVersion } from './core/search/version.js';

// Admin (Phase 4)
export { addVersion, removeVersion, listVersions, setVersionScheme } from './core/admin/versions.js';
export type { VersionRow, SetSchemeResult } from './core/admin/versions.js';
```

**Step 4: Run full suite + typecheck**

Run: `cd ragref && npx vitest run && npx tsc --noEmit`
Expected: All tests pass.

**Step 5: Commit**

```bash
git add src/cli/search.ts src/__tests__/e2e-phase4-versions.test.ts src/index.ts
git commit -m "feat: wire --version through search CLI + E2E test

Search CLI passes queryVersion to hybrid search for version-scored results.
E2E test covers full workflow: multi-version ingest, version-scored search,
admin version add, admin set-scheme."
```

---

## Dependency Graph

```
Task 1 (schema migration)
  ↓
Task 2 (strategy interface + built-ins)
  ↓
Task 3 (wire into hybrid search) ←── Task 4 (multi-version ingest)
  ↓                                      ↓
Task 5 (admin version commands) ─────────┘
  ↓
Task 6 (search CLI + E2E)
```

Tasks 2 and 4 are independent of each other but both depend on Task 1.
Task 3 depends on Task 2.
Task 5 depends on Task 1 (schema).
Task 6 depends on Tasks 3, 4, and 5.

## Verification

After all tasks, run:
```bash
cd ragref && npx vitest run && npx tsc --noEmit
```
Expected: All tests pass, no type errors.
