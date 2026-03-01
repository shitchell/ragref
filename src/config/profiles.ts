// src/config/profiles.ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { ProfileSchema, type Profile, type RagrefConfig } from './schema.js';
import { getConfigDir } from './loader.js';

/**
 * Recursively sort object keys for deterministic serialization.
 */
function sortKeys(_key: string, value: unknown): unknown {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[k] = (value as Record<string, unknown>)[k];
    }
    return sorted;
  }
  return value;
}

/**
 * Compute SHA-256 hash of a profile's config.
 */
export function hashProfile(profile: Profile): string {
  const json = JSON.stringify(profile, sortKeys);
  return crypto.createHash('sha256').update(json).digest('hex');
}

/**
 * Cache a profile snapshot to the profile-cache directory.
 */
export function cacheProfileSnapshot(profile: Profile, hash: string): void {
  const cacheDir = path.join(getConfigDir(), 'profile-cache');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(
    path.join(cacheDir, `${hash}.json`),
    JSON.stringify(profile, null, 2),
  );
}

/**
 * Load a cached profile snapshot by hash.
 */
export function loadProfileSnapshot(hash: string): Profile | null {
  const cachePath = path.join(getConfigDir(), 'profile-cache', `${hash}.json`);
  if (!fs.existsSync(cachePath)) return null;

  const raw = fs.readFileSync(cachePath, 'utf-8');
  return ProfileSchema.parse(JSON.parse(raw));
}

/**
 * Resolve which profile to use for an ingest operation.
 *
 * Resolution order:
 * 1. Explicit --profile flag
 * 2. Collection's assigned profile in config
 * 3. Default profile (all defaults)
 */
export function resolveProfile(
  config: RagrefConfig,
  options: { profileName?: string; collectionName: string },
): { profile: Profile; profileName: string | null; profileHash: string } {
  let profile: Profile;
  let profileName: string | null = null;

  if (options.profileName !== undefined) {
    // Explicit --profile flag
    const profileConfig = config.profiles[options.profileName];
    if (profileConfig === undefined) {
      throw new Error(
        `Profile "${options.profileName}" not found in config. ` +
          `Available profiles: ${Object.keys(config.profiles).join(', ') || '(none)'}`,
      );
    }
    profile = profileConfig;
    profileName = options.profileName;
  } else {
    // Check collection's assigned profile
    const collectionConfig = config.collections[options.collectionName];
    const assignedProfile = collectionConfig?.profile;
    if (assignedProfile !== undefined) {
      const profileConfig = config.profiles[assignedProfile];
      if (profileConfig === undefined) {
        throw new Error(
          `Collection "${options.collectionName}" references profile "${assignedProfile}" which doesn't exist in config.`,
        );
      }
      profile = profileConfig;
      profileName = assignedProfile;
    } else {
      // Use defaults
      profile = ProfileSchema.parse({});
    }
  }

  const profileHash = hashProfile(profile);
  return { profile, profileName, profileHash };
}
