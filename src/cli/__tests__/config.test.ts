// src/cli/__tests__/config.test.ts
import { describe, it, expect } from 'vitest';
import { DEFAULT_CONFIG } from '../../config/defaults.js';
import { getConfigValue, formatConfigValue } from '../config.js';

describe('getConfigValue', () => {
  it('gets a top-level key (search)', () => {
    const result = getConfigValue(DEFAULT_CONFIG, 'search');
    expect(result).toEqual(DEFAULT_CONFIG.search);
  });

  it('gets a nested key with dot notation (search.sigmoid_steepness = 6.0)', () => {
    const result = getConfigValue(DEFAULT_CONFIG, 'search.sigmoid_steepness');
    expect(result).toBe(6.0);
  });

  it('gets database.path', () => {
    const result = getConfigValue(DEFAULT_CONFIG, 'database.path');
    expect(result).toBe('~/.config/ragref/ragref.db');
  });

  it('returns undefined for nonexistent path', () => {
    const result = getConfigValue(DEFAULT_CONFIG, 'no.such.key');
    expect(result).toBeUndefined();
  });
});

describe('formatConfigValue', () => {
  it('formats number values', () => {
    expect(formatConfigValue(6.0)).toBe('6');
    expect(formatConfigValue(3.14)).toBe('3.14');
    expect(formatConfigValue(0)).toBe('0');
  });

  it('formats string values', () => {
    expect(formatConfigValue('hello')).toBe('hello');
    expect(formatConfigValue('')).toBe('');
  });

  it('formats boolean values', () => {
    expect(formatConfigValue(true)).toBe('true');
    expect(formatConfigValue(false)).toBe('false');
  });

  it('formats objects as JSON', () => {
    const obj = { a: 1, b: 'two' };
    expect(formatConfigValue(obj)).toBe(JSON.stringify(obj, null, 2));

    const arr = [1, 2, 3];
    expect(formatConfigValue(arr)).toBe(JSON.stringify(arr, null, 2));
  });
});
