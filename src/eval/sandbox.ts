// src/eval/sandbox.ts

import {
  createDatabase,
  closeDatabase,
} from '../core/db/connection.js';
import * as fs from 'node:fs';
import * as path from 'node:path';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SandboxInfo {
  profileHash: string;
  dbPath: string;
  exists: boolean;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_SANDBOX_DIR = '.eval/sandboxes';

// ---------------------------------------------------------------------------
// getSandboxPath
// ---------------------------------------------------------------------------

/**
 * Get the sandbox directory path for a profile hash.
 */
export function getSandboxPath(
  profileHash: string,
  sandboxDir?: string,
): string {
  return path.join(sandboxDir ?? DEFAULT_SANDBOX_DIR, profileHash);
}

// ---------------------------------------------------------------------------
// sandboxExists
// ---------------------------------------------------------------------------

/**
 * Check if a sandbox DB exists for a given profile hash.
 */
export function sandboxExists(
  profileHash: string,
  sandboxDir?: string,
): boolean {
  const dir = getSandboxPath(profileHash, sandboxDir);
  return fs.existsSync(path.join(dir, 'ragref.db'));
}

// ---------------------------------------------------------------------------
// createSandbox
// ---------------------------------------------------------------------------

/**
 * Create a sandbox directory for a profile hash. Returns the DB path.
 * Does NOT initialize or ingest — caller must do that (via createDatabase
 * or swapToSandbox).
 */
export function createSandbox(
  profileHash: string,
  sandboxDir?: string,
): string {
  const dir = getSandboxPath(profileHash, sandboxDir);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'ragref.db');
}

// ---------------------------------------------------------------------------
// swapToSandbox
// ---------------------------------------------------------------------------

/**
 * Swap the active DB connection to a sandbox DB.
 * Closes the current connection, opens a new ragref database at the sandbox
 * path, and returns a restore function that swaps back to the original DB.
 */
export function swapToSandbox(
  sandboxDbPath: string,
  dimensions: number,
): { restore: (originalDbPath: string, dims: number) => void } {
  closeDatabase();
  createDatabase(sandboxDbPath, { dimensions });
  return {
    restore: (originalDbPath: string, dims: number) => {
      closeDatabase();
      createDatabase(originalDbPath, { dimensions: dims });
    },
  };
}
