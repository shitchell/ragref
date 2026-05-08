// src/cli/globals.ts
import type { RagrefConfig } from '../config/schema.js';

/**
 * Mutable global state for the CLI. Set by the top-level program
 * before subcommands execute.
 */
export const globals: {
  config: RagrefConfig | null;
  verbose: boolean;
  jsonOutput: boolean;
  quiet: boolean;
  /** --remote <url>: per-invocation override of config.remote.url. */
  remoteOverride: string | undefined;
  /** --token <t>: per-invocation override of config.remote.token. */
  tokenOverride: string | undefined;
  /** --local: force local execution even when config.remote.enabled. */
  forceLocal: boolean;
} = {
  config: null,
  verbose: false,
  jsonOutput: false,
  quiet: false,
  remoteOverride: undefined,
  tokenOverride: undefined,
  forceLocal: false,
};
