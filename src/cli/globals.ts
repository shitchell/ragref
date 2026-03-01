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
} = {
  config: null,
  verbose: false,
  jsonOutput: false,
  quiet: false,
};
