import { z } from 'zod';

export const EntityTypeSchema = z.enum(['doc', 'chunk', 'ref', 'example']);
export type EntityType = z.infer<typeof EntityTypeSchema>;

export const FormatTypeSchema = z.enum(['html', 'pdf', 'markdown', 'text']);
export type FormatType = z.infer<typeof FormatTypeSchema>;

export const ConfidenceLevelSchema = z.enum([
  'very-low',
  'low',
  'medium',
  'high',
  'very-high',
]);
export type ConfidenceLevel = z.infer<typeof ConfidenceLevelSchema>;

export const SourceTypeSchema = z.enum([
  'tested',
  'documented',
  'observed',
  'inferred',
  'hearsay',
]);
export type SourceType = z.infer<typeof SourceTypeSchema>;

export const ChunkStrategySchema = z.enum([
  'auto',
  'headers',
  'delimiter',
  'fixed',
  'single',
]);
export type ChunkStrategy = z.infer<typeof ChunkStrategySchema>;

export const RelationTypeSchema = z.enum([
  'related_to',
  'derived_from',
  'contradicts',
  'supersedes',
  'documents',
  'references',
  'demonstrates',
]);
export type RelationType = z.infer<typeof RelationTypeSchema>;
