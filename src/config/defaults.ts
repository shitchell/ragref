// src/config/defaults.ts
import type { RagrefConfig } from './schema.js';

export const DEFAULT_CONFIG: RagrefConfig = {
  profiles: {},
  collections: {},
  search: {
    sigmoid_steepness: 6.0,
    sigmoid_center: 1.15,
    keyword_title_weight: 3.0,
    keyword_tag_weight: 2.5,
    keyword_content_weight: 1.0,
    keyword_boost_cap: 0.15,
    keyword_boost_scale: 0.025,
    hybrid_semantic_weight: 0.85,
    hybrid_keyword_weight: 0.15,
    chunk_specificity_boost: 1.03,
    link_boost_factor: 0.25,
    link_boost_min_score: 0.65,
    version_exact: 1.0,
    version_superset: 0.95,
    version_subset: 0.85,
    version_partial: 0.75,
    version_unversioned: 0.70,
    version_disjoint: 0.0,
    entity_weight_doc: 1.0,
    entity_weight_chunk: 1.0,
    entity_weight_ref: 1.15,
    entity_weight_example: 1.0,
    overfetch_multiplier: 3,
    default_limit: 10,
  },
  display: {
    preview_length: 150,
    grouped_max_chunks: 5,
  },
  summaries: {
    lazy_on_search: false,
  },
  tag_aliases: {},
  api_keys: {},
  database: {
    path: '~/.config/ragref/ragref.db',
  },
  mcp: {
    port: 3100,
    host: '127.0.0.1',
  },
  remote: {
    enabled: false,
    url: '',
    token: '',
    timeout_ms: 15000,
  },
};
