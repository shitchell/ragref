// src/core/search/__tests__/version.test.ts
import { describe, it, expect } from 'vitest';
import {
  listStrategies,
  getStrategy,
  registerStrategy,
  classifyVersionRelation,
  computeVersionMultiplier,
  type VersionStrategy,
  type StoredVersion,
} from '../version.js';
import { DEFAULT_CONFIG } from '../../../config/defaults.js';

const searchConfig = DEFAULT_CONFIG.search;

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

describe('version strategy registry', () => {
  it('lists built-in strategies', () => {
    const names = listStrategies();
    expect(names).toContain('semver');
    expect(names).toContain('string');
    expect(names).toContain('prefix');
  });

  it('retrieves a strategy by name', () => {
    const s = getStrategy('semver');
    expect(s.name).toBe('semver');
  });

  it('throws for unknown strategy', () => {
    expect(() => getStrategy('nonexistent')).toThrow(/Unknown version strategy/);
  });

  it('allows registering a custom strategy', () => {
    const custom: VersionStrategy = {
      name: '__test_custom__',
      compare() {
        return 'exact';
      },
    };
    registerStrategy(custom);
    expect(getStrategy('__test_custom__')).toBe(custom);
    expect(listStrategies()).toContain('__test_custom__');
  });
});

// ---------------------------------------------------------------------------
// Semver strategy
// ---------------------------------------------------------------------------

describe('semver strategy', () => {
  const strategy = getStrategy('semver');

  it('exact match', () => {
    expect(strategy.compare('9.6.4', '9.6.4')).toBe('exact');
  });

  it('loose match — 9.6 coerces to 9.6.0', () => {
    expect(strategy.compare('9.6', '9.6.0')).toBe('exact');
  });

  it('superset — higher patch', () => {
    expect(strategy.compare('9.6.5', '9.6.4')).toBe('superset');
  });

  it('subset — lower patch', () => {
    expect(strategy.compare('9.6.3', '9.6.4')).toBe('subset');
  });

  it('partial — same major, different minor', () => {
    expect(strategy.compare('9.7.0', '9.6.4')).toBe('partial');
  });

  it('partial — same major, lower minor', () => {
    expect(strategy.compare('9.5.0', '9.6.4')).toBe('partial');
  });

  it('disjoint — different major', () => {
    expect(strategy.compare('8.0.0', '9.6.4')).toBe('disjoint');
  });

  it('disjoint — completely different majors', () => {
    expect(strategy.compare('1.0.0', '10.0.0')).toBe('disjoint');
  });

  it('prerelease query is subset of release', () => {
    expect(strategy.compare('9.6.4-beta.1', '9.6.4')).toBe('subset');
  });

  it('release query is superset of prerelease stored', () => {
    expect(strategy.compare('9.6.4', '9.6.4-beta.1')).toBe('superset');
  });

  it('different prerelease tags are partial', () => {
    expect(strategy.compare('9.6.4-alpha.1', '9.6.4-beta.1')).toBe('partial');
  });

  it('falls back to string equality for non-parseable versions', () => {
    expect(strategy.compare('foo', 'foo')).toBe('exact');
    expect(strategy.compare('foo', 'bar')).toBe('disjoint');
  });

  it('disjoint when only one is parseable', () => {
    expect(strategy.compare('9.6.4', 'foo')).toBe('disjoint');
    expect(strategy.compare('foo', '9.6.4')).toBe('disjoint');
  });
});

// ---------------------------------------------------------------------------
// String strategy
// ---------------------------------------------------------------------------

describe('string strategy', () => {
  const strategy = getStrategy('string');

  it('exact match', () => {
    expect(strategy.compare('v2.0', 'v2.0')).toBe('exact');
  });

  it('disjoint for any difference', () => {
    expect(strategy.compare('v2.0', 'v2.0.0')).toBe('disjoint');
    expect(strategy.compare('a', 'b')).toBe('disjoint');
  });
});

// ---------------------------------------------------------------------------
// Prefix strategy
// ---------------------------------------------------------------------------

describe('prefix strategy', () => {
  const strategy = getStrategy('prefix');

  it('exact match', () => {
    expect(strategy.compare('9.6.4', '9.6.4')).toBe('exact');
  });

  it('query is prefix of stored → partial', () => {
    expect(strategy.compare('9.6', '9.6.4')).toBe('partial');
  });

  it('stored is prefix of query → partial', () => {
    expect(strategy.compare('9.6.4', '9.6')).toBe('partial');
  });

  it('disjoint when no prefix relation', () => {
    expect(strategy.compare('8.0', '9.6.4')).toBe('disjoint');
  });
});

// ---------------------------------------------------------------------------
// classifyVersionRelation
// ---------------------------------------------------------------------------

describe('classifyVersionRelation', () => {
  it('returns unversioned for empty array', () => {
    expect(classifyVersionRelation('9.6.4', [])).toBe('unversioned');
  });

  it('picks best match from multiple stored versions (semver)', () => {
    const stored: StoredVersion[] = [
      { version: '8.0.0', scheme: 'semver' },
      { version: '9.6.4', scheme: 'semver' },
      { version: '9.5.0', scheme: 'semver' },
    ];
    expect(classifyVersionRelation('9.6.4', stored)).toBe('exact');
  });

  it('picks best when no exact match exists', () => {
    const stored: StoredVersion[] = [
      { version: '8.0.0', scheme: 'semver' },
      { version: '9.5.0', scheme: 'semver' },
    ];
    // 9.6.4 vs 8.0.0 → disjoint; 9.6.4 vs 9.5.0 → partial (same major)
    expect(classifyVersionRelation('9.6.4', stored)).toBe('partial');
  });

  it('picks best across mixed schemes', () => {
    const stored: StoredVersion[] = [
      { version: '9.6', scheme: 'prefix' },    // query "9.6.4" starts with "9.6" → partial
      { version: '9.6.5', scheme: 'semver' },   // 9.6.4 vs 9.6.5 → subset
    ];
    // subset (rank 4) > partial (rank 3), so subset wins
    expect(classifyVersionRelation('9.6.4', stored)).toBe('subset');
  });

  it('short-circuits on exact', () => {
    const stored: StoredVersion[] = [
      { version: '9.6.4', scheme: 'string' },   // exact
      { version: '1.0.0', scheme: 'semver' },   // disjoint (never reached)
    ];
    expect(classifyVersionRelation('9.6.4', stored)).toBe('exact');
  });
});

// ---------------------------------------------------------------------------
// computeVersionMultiplier
// ---------------------------------------------------------------------------

describe('computeVersionMultiplier', () => {
  it('returns 1.0 when no query version is provided', () => {
    const stored: StoredVersion[] = [{ version: '9.6.4', scheme: 'semver' }];
    expect(computeVersionMultiplier(undefined, stored, searchConfig)).toBe(1.0);
  });

  it('returns 1.0 for empty query version string', () => {
    const stored: StoredVersion[] = [{ version: '9.6.4', scheme: 'semver' }];
    expect(computeVersionMultiplier('', stored, searchConfig)).toBe(1.0);
  });

  it('returns version_exact for exact match', () => {
    const stored: StoredVersion[] = [{ version: '9.6.4', scheme: 'semver' }];
    expect(computeVersionMultiplier('9.6.4', stored, searchConfig)).toBe(searchConfig.version_exact);
  });

  it('returns version_superset for superset match', () => {
    const stored: StoredVersion[] = [{ version: '9.6.3', scheme: 'semver' }];
    expect(computeVersionMultiplier('9.6.4', stored, searchConfig)).toBe(searchConfig.version_superset);
  });

  it('returns version_subset for subset match', () => {
    const stored: StoredVersion[] = [{ version: '9.6.5', scheme: 'semver' }];
    expect(computeVersionMultiplier('9.6.4', stored, searchConfig)).toBe(searchConfig.version_subset);
  });

  it('returns version_partial for partial match', () => {
    const stored: StoredVersion[] = [{ version: '9.7.0', scheme: 'semver' }];
    expect(computeVersionMultiplier('9.6.4', stored, searchConfig)).toBe(searchConfig.version_partial);
  });

  it('returns version_unversioned for empty stored versions', () => {
    expect(computeVersionMultiplier('9.6.4', [], searchConfig)).toBe(searchConfig.version_unversioned);
  });

  it('returns version_disjoint for disjoint match', () => {
    const stored: StoredVersion[] = [{ version: '8.0.0', scheme: 'semver' }];
    expect(computeVersionMultiplier('9.6.4', stored, searchConfig)).toBe(searchConfig.version_disjoint);
  });

  it('uses correct multiplier values from config', () => {
    // Verify the actual default values line up
    expect(searchConfig.version_exact).toBe(1.0);
    expect(searchConfig.version_superset).toBe(0.95);
    expect(searchConfig.version_subset).toBe(0.85);
    expect(searchConfig.version_partial).toBe(0.75);
    expect(searchConfig.version_unversioned).toBe(0.70);
    expect(searchConfig.version_disjoint).toBe(0.0);
  });
});
