// src/config/schema.ts
import { z } from 'zod';
import { ChunkStrategySchema } from '../types/enums.js';

/**
 * Zod v4 workaround: `.default({})` on a nested object schema provides the raw `{}`
 * without applying inner field defaults. Using `.pipe()` forces the inner schema's
 * parse to run on the default value, applying all nested defaults.
 */
function withDefaults<T extends z.ZodObject<z.ZodRawShape>>(schema: T) {
  return z.any().default({}).pipe(schema);
}

export const ChunkingConfigSchema = z.object({
  strategy: ChunkStrategySchema.default('auto'),
  header_split_levels: z.array(z.number()).default([2, 3]),
  delimiter_pattern: z.string().default('^---+$'),
  min_chunk_tokens: z.number().default(100),
  max_chunk_tokens: z.number().default(800),
  fixed_chunk_tokens: z.number().default(500),
  fixed_overlap_tokens: z.number().default(50),
  max_chunking_depth: z.number().default(3),
  token_estimation: z.string().default('chars_div_4'),
});
export type ChunkingConfig = z.infer<typeof ChunkingConfigSchema>;

export const EmbeddingConfigSchema = z.object({
  provider: z.string().default('local'),
  model: z.string().default('all-MiniLM-L6-v2'),
});
export type EmbeddingConfig = z.infer<typeof EmbeddingConfigSchema>;

export const ConversionConfigSchema = z.object({
  output_format: z.enum(['plain', 'markdown']).default('plain'),
  strip_boilerplate: z.boolean().default(false),
});
export type ConversionConfig = z.infer<typeof ConversionConfigSchema>;

export const SummaryProfileConfigSchema = z.object({
  enabled: z.boolean().default(false),
  provider: z.string().default('anthropic'),
  model: z.string().default('claude-haiku-4-5-20251001'),
  prompt_template: z.string().default(
    'Summarize this documentation section in 1-2 sentences.\nFocus on what it covers and key details an engineer would need.\nSection: {content}',
  ),
});
export type SummaryProfileConfig = z.infer<typeof SummaryProfileConfigSchema>;

export const ProfileSchema = z.object({
  chunking: withDefaults(ChunkingConfigSchema),
  embedding: withDefaults(EmbeddingConfigSchema),
  conversion: withDefaults(ConversionConfigSchema),
  summaries: withDefaults(SummaryProfileConfigSchema),
});
export type Profile = z.infer<typeof ProfileSchema>;

export const CollectionConfigSchema = z.object({
  root_path: z.string().optional(),
  profile: z.string().optional(),
});
export type CollectionConfig = z.infer<typeof CollectionConfigSchema>;

export const SearchConfigSchema = z.object({
  sigmoid_steepness: z.number().default(6.0),
  sigmoid_center: z.number().default(1.15),
  keyword_title_weight: z.number().default(3.0),
  keyword_tag_weight: z.number().default(2.5),
  keyword_content_weight: z.number().default(1.0),
  keyword_boost_cap: z.number().default(0.15),
  keyword_boost_scale: z.number().default(0.025),
  hybrid_semantic_weight: z.number().default(0.85),
  hybrid_keyword_weight: z.number().default(0.15),
  chunk_specificity_boost: z.number().default(1.03),
  link_boost_factor: z.number().default(0.25),
  link_boost_min_score: z.number().default(0.65),
  version_exact: z.number().default(1.0),
  version_superset: z.number().default(0.95),
  version_subset: z.number().default(0.85),
  version_partial: z.number().default(0.75),
  version_unversioned: z.number().default(0.70),
  version_disjoint: z.number().default(0.0),
  entity_weight_doc: z.number().default(1.0),
  entity_weight_chunk: z.number().default(1.0),
  entity_weight_ref: z.number().default(1.15),
  entity_weight_example: z.number().default(1.0),
  overfetch_multiplier: z.number().default(3),
  default_limit: z.number().default(10),
});
export type SearchConfig = z.infer<typeof SearchConfigSchema>;

export const DisplayConfigSchema = z.object({
  preview_length: z.number().default(150),
  grouped_max_chunks: z.number().default(5),
});
export type DisplayConfig = z.infer<typeof DisplayConfigSchema>;

export const SummariesRuntimeConfigSchema = z.object({
  lazy_on_search: z.boolean().default(false),
});

export const DatabaseConfigSchema = z.object({
  path: z.string().default('~/.config/ragref/ragref.db'),
});

export const McpConfigSchema = z.object({
  port: z.number().default(3100),
  host: z.string().default('127.0.0.1'),
});
export type McpConfig = z.infer<typeof McpConfigSchema>;

export const RemoteConfigSchema = z.object({
  enabled: z.boolean().default(false),
  url: z.string().default(''),
  token: z.string().default(''),
  timeout_ms: z.number().default(15000),
});
export type RemoteConfig = z.infer<typeof RemoteConfigSchema>;

export const RagrefConfigSchema = z.object({
  profiles: z.record(z.string(), ProfileSchema).default({}),
  collections: z.record(z.string(), CollectionConfigSchema).default({}),
  search: withDefaults(SearchConfigSchema),
  display: withDefaults(DisplayConfigSchema),
  summaries: withDefaults(SummariesRuntimeConfigSchema),
  tag_aliases: z.record(z.string(), z.string()).default({}),
  api_keys: z.record(z.string(), z.string()).default({}),
  database: withDefaults(DatabaseConfigSchema),
  mcp: withDefaults(McpConfigSchema),
  remote: withDefaults(RemoteConfigSchema),
});
export type RagrefConfig = z.infer<typeof RagrefConfigSchema>;
