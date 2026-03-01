// src/cli/graph.ts
import { Command } from 'commander';
import { globals } from './globals.js';
import { createDatabase } from '../core/db/connection.js';
import { resolvePath } from '../config/loader.js';
import { createEdge, deleteEdge, getRelated } from '../core/graph/edges.js';
import { detectEntityType } from '../types/ids.js';
import type { EntityType, RelationType } from '../types/enums.js';

function ensureDb(): void {
  const config = globals.config;
  if (config === null) throw new Error('Config not loaded');
  const dbPath = resolvePath(config.database.path);
  createDatabase(dbPath, { dimensions: 384 });
}

export const graphCommand = new Command('graph')
  .description('Manage knowledge graph edges');

graphCommand
  .command('link <from-id> <to-id>')
  .description('Create an edge between two entities')
  .requiredOption('--relation <type>', 'Relation type (related_to|documents|references|demonstrates|derived_from)')
  .action((fromId: string, toId: string, opts: { relation: string }) => {
    ensureDb();
    const fromType = detectEntityType(fromId);
    const toType = detectEntityType(toId);
    if (fromType === null) {
      console.error(`Cannot detect entity type for: ${fromId}`);
      process.exit(1);
    }
    if (toType === null) {
      console.error(`Cannot detect entity type for: ${toId}`);
      process.exit(1);
    }
    const edge = createEdge({
      fromId,
      fromType: fromType as EntityType,
      toId,
      toType: toType as EntityType,
      relation: opts.relation as RelationType,
    });
    if (globals.jsonOutput) {
      console.log(JSON.stringify(edge, null, 2));
    } else {
      console.log(`Edge created: ${edge.id}`);
      console.log(`  ${fromId} \u2014[${edge.relation}]\u2192 ${toId}`);
    }
  });

graphCommand
  .command('unlink <from-id> <to-id>')
  .description('Remove all edges between two entities')
  .action((fromId: string, toId: string) => {
    ensureDb();
    const deleted = deleteEdge({ fromId, toId });
    if (!deleted) {
      console.error(`No edges found between ${fromId} and ${toId}`);
      process.exit(1);
    }
    if (!globals.quiet) {
      console.log(`Edges removed between ${fromId} and ${toId}`);
    }
  });

graphCommand
  .command('show <id>')
  .description('Show all edges for an entity')
  .option('--relation <type>', 'Filter by relation type')
  .action((id: string, opts: { relation?: string }) => {
    ensureDb();
    const type = detectEntityType(id);
    if (type === null) {
      console.error(`Cannot detect entity type for: ${id}`);
      process.exit(1);
    }
    const related = getRelated(id, type as EntityType, {
      relation: opts.relation as RelationType | undefined,
    });
    if (globals.jsonOutput) {
      console.log(JSON.stringify(related, null, 2));
    } else {
      if (related.length === 0) {
        console.log(`No edges for: ${id}`);
        return;
      }
      console.log(`Edges for ${id}:`);
      for (const r of related) {
        const arrow = r.direction === 'outgoing' ? '\u2192' : '\u2190';
        console.log(`  ${arrow} [${r.relation}] ${r.entityType}:${r.entityId}`);
      }
      console.log(`\n${related.length} edge(s)`);
    }
  });
