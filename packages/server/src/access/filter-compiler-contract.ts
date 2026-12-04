import type { FilterNode } from '@freebase-fun/filters';
import type { Expression, SqlBool } from 'kysely';
import type { AccessGate } from './access-gate.js';
import type { RequestActor } from '../auth/request-actor.js';
import type { KyselyExecutor } from '../db/database-types.js';
import type { SchemaRegistry, TableSchema } from '../schema/schema-types.js';

export interface CompileFilterContext {
  schemaRegistry: SchemaRegistry;
  accessGate: AccessGate;
  actor: RequestActor;
  alias: string;
  executor?: KyselyExecutor;
  depth?: number;
  maxDepth?: number;
}

export type FilterSqlCompiler = (
  filter: FilterNode,
  table: TableSchema,
  context: CompileFilterContext,
) => Promise<Expression<SqlBool>>;
