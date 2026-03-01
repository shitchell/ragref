// src/config/__tests__/profiles.test.ts
import { describe, it, expect } from 'vitest';
import { hashProfile, resolveProfile } from '../profiles.js';
import { ProfileSchema, type RagrefConfig } from '../schema.js';
import { DEFAULT_CONFIG } from '../defaults.js';

describe('hashProfile', () => {
  it('produces consistent hashes for same config', () => {
    const profile = ProfileSchema.parse({});
    const hash1 = hashProfile(profile);
    const hash2 = hashProfile(profile);
    expect(hash1).toBe(hash2);
  });

  it('produces different hashes for different configs', () => {
    const profile1 = ProfileSchema.parse({});
    const profile2 = ProfileSchema.parse({
      chunking: { strategy: 'headers' },
    });
    expect(hashProfile(profile1)).not.toBe(hashProfile(profile2));
  });
});

describe('resolveProfile', () => {
  const config: RagrefConfig = {
    ...DEFAULT_CONFIG,
    profiles: {
      'test-profile': ProfileSchema.parse({
        chunking: { strategy: 'headers', header_split_levels: [2] },
      }),
    },
    collections: {
      'my-docs': { profile: 'test-profile' },
    },
  };

  it('uses explicit profile name when provided', () => {
    const result = resolveProfile(config, {
      profileName: 'test-profile',
      collectionName: 'my-docs',
    });
    expect(result.profileName).toBe('test-profile');
    expect(result.profile.chunking.strategy).toBe('headers');
  });

  it('falls back to collection profile', () => {
    const result = resolveProfile(config, {
      collectionName: 'my-docs',
    });
    expect(result.profileName).toBe('test-profile');
    expect(result.profile.chunking.strategy).toBe('headers');
  });

  it('falls back to defaults when no profile assigned', () => {
    const result = resolveProfile(config, {
      collectionName: 'unknown-collection',
    });
    expect(result.profileName).toBeNull();
    expect(result.profile.chunking.strategy).toBe('auto');
  });

  it('throws for nonexistent explicit profile', () => {
    expect(() =>
      resolveProfile(config, {
        profileName: 'nonexistent',
        collectionName: 'my-docs',
      }),
    ).toThrow('not found');
  });
});
