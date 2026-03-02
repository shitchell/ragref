// src/core/search/version.ts
import * as semver from 'semver';
import type { SearchConfig } from '../../config/schema.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Classification of how a query version relates to a stored version. */
export type VersionRelation =
  | 'exact'
  | 'superset'
  | 'subset'
  | 'partial'
  | 'unversioned'
  | 'disjoint';

/** A version string paired with the scheme used to compare it. */
export interface StoredVersion {
  readonly version: string;
  readonly scheme: string;
}

/**
 * Strategy for comparing two version strings and classifying their relation.
 *
 * Built-in strategies: `semver`, `string`, `prefix`.
 *
 * A future `regex` strategy will accept a pattern like:
 *   `(?P<major>\d+)\.(?P<minor>\d+)\.(?P<patch>\d+)(-(?P<prerelease>[a-zA-Z0-9._-]+))?`
 * Named groups define version components. Arbitrary group names supported.
 * To add a custom strategy: implement this interface, call `registerStrategy()`,
 * then set `version_scheme` on refs/examples to the strategy name.
 */
export interface VersionStrategy {
  readonly name: string;
  compare(queryVersion: string, storedVersion: string): VersionRelation;
}

// ---------------------------------------------------------------------------
// Relation ranking
// ---------------------------------------------------------------------------

const RELATION_RANK: Readonly<Record<VersionRelation, number>> = {
  exact: 6,
  superset: 5,
  subset: 4,
  partial: 3,
  unversioned: 2,
  disjoint: 1,
};

/** Return the "better" of two relations (higher rank wins). */
function betterRelation(a: VersionRelation, b: VersionRelation): VersionRelation {
  return RELATION_RANK[a] >= RELATION_RANK[b] ? a : b;
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

const strategies = new Map<string, VersionStrategy>();

/** Register a version strategy. Overwrites any existing strategy with the same name. */
export function registerStrategy(strategy: VersionStrategy): void {
  strategies.set(strategy.name, strategy);
}

/** Get a registered strategy by name, or throw if not found. */
export function getStrategy(name: string): VersionStrategy {
  const strategy = strategies.get(name);
  if (!strategy) {
    throw new Error(`Unknown version strategy: '${name}'. Registered: ${[...strategies.keys()].join(', ')}`);
  }
  return strategy;
}

/** List the names of all registered strategies. */
export function listStrategies(): readonly string[] {
  return [...strategies.keys()];
}

// ---------------------------------------------------------------------------
// Built-in strategies
// ---------------------------------------------------------------------------

/**
 * Semver strategy: uses the `semver` npm package.
 *
 * - Coerces both versions (e.g. "9.6" → "9.6.0").
 * - Same version → exact.
 * - Same major.minor, query patch > stored patch → superset.
 * - Same major.minor, query patch < stored patch → subset.
 * - Same major, different minor → partial.
 * - Different major → disjoint.
 * - Prerelease versions are treated as subset of their release counterpart.
 * - Falls back to string equality if neither version is parseable.
 */
const semverStrategy: VersionStrategy = {
  name: 'semver',
  compare(queryVersion: string, storedVersion: string): VersionRelation {
    const q = semver.coerce(queryVersion);
    const s = semver.coerce(storedVersion);

    // If neither can be parsed, fall back to exact string comparison
    if (!q && !s) {
      return queryVersion === storedVersion ? 'exact' : 'disjoint';
    }
    // If only one can be parsed, they're disjoint
    if (!q || !s) {
      return 'disjoint';
    }

    // Check prerelease on original inputs (coerce strips prerelease)
    const qParsed = semver.parse(queryVersion);
    const sParsed = semver.parse(storedVersion);
    const qPre = qParsed?.prerelease?.length ?? 0;
    const sPre = sParsed?.prerelease?.length ?? 0;

    // Exact coerced match
    if (semver.eq(q, s)) {
      // If coerced versions match, check prerelease differences
      if (qPre > 0 && sPre === 0) {
        // query is prerelease of the same version → subset (prerelease < release)
        return 'subset';
      }
      if (qPre === 0 && sPre > 0) {
        // query is release, stored is prerelease → superset
        return 'superset';
      }
      // Both prerelease or both release — compare originals for exact string match
      if (queryVersion === storedVersion) {
        return 'exact';
      }
      // Same coerced version but different prerelease tags
      if (qPre > 0 && sPre > 0) {
        return 'partial';
      }
      return 'exact';
    }

    // Same major.minor — superset/subset based on patch
    if (q.major === s.major && q.minor === s.minor) {
      return q.patch > s.patch ? 'superset' : 'subset';
    }

    // Same major — partial
    if (q.major === s.major) {
      return 'partial';
    }

    // Different major — disjoint
    return 'disjoint';
  },
};

/**
 * String strategy: exact string match or disjoint.
 */
const stringStrategy: VersionStrategy = {
  name: 'string',
  compare(queryVersion: string, storedVersion: string): VersionRelation {
    return queryVersion === storedVersion ? 'exact' : 'disjoint';
  },
};

/**
 * Prefix strategy: checks if one version string is a prefix of the other.
 *
 * - Exact match → exact.
 * - One is a prefix of the other → partial.
 * - Otherwise → disjoint.
 */
const prefixStrategy: VersionStrategy = {
  name: 'prefix',
  compare(queryVersion: string, storedVersion: string): VersionRelation {
    if (queryVersion === storedVersion) {
      return 'exact';
    }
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

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Classify the best version relation between a query version and a set of
 * stored versions. Each stored version carries its own scheme, so different
 * strategies may be used within the same call.
 *
 * Returns `'unversioned'` when storedVersions is empty.
 */
export function classifyVersionRelation(
  queryVersion: string,
  storedVersions: readonly StoredVersion[],
): VersionRelation {
  if (storedVersions.length === 0) {
    return 'unversioned';
  }

  let best: VersionRelation = 'disjoint';
  for (const sv of storedVersions) {
    const strategy = getStrategy(sv.scheme);
    const relation = strategy.compare(queryVersion, sv.version);
    best = betterRelation(best, relation);
    // Short-circuit: can't do better than exact
    if (best === 'exact') {
      return best;
    }
  }
  return best;
}

/**
 * Compute the version multiplier for search scoring.
 *
 * - Returns `1.0` if no query version is provided (version-unaware search).
 * - Otherwise classifies the relation and maps it to the configured multiplier.
 */
export function computeVersionMultiplier(
  queryVersion: string | undefined,
  storedVersions: readonly StoredVersion[],
  searchConfig: SearchConfig,
): number {
  if (queryVersion === undefined || queryVersion === '') {
    return 1.0;
  }

  const relation = classifyVersionRelation(queryVersion, storedVersions);

  const multiplierMap: Readonly<Record<VersionRelation, number>> = {
    exact: searchConfig.version_exact,
    superset: searchConfig.version_superset,
    subset: searchConfig.version_subset,
    partial: searchConfig.version_partial,
    unversioned: searchConfig.version_unversioned,
    disjoint: searchConfig.version_disjoint,
  };

  return multiplierMap[relation];
}
