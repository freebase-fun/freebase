import { parseFilterInput } from '@freebase-fun/filters';
import { describe, expect, it } from 'vitest';
import { mergePolicyRules } from '../access/access-gate.js';
import type { RequestActor } from '../auth/request-actor.js';
import type { ColumnSchema, TableSchema } from '../schema/schema-types.js';
import {
  canEvaluateSubscriptionInMemory,
  evaluateRowForSubscriptionInMemory,
} from './in-memory-filter.js';

function makeCol(
  name: string,
  udtName: string,
  jsonType: ColumnSchema['jsonType'],
  overrides: Partial<ColumnSchema> = {},
): ColumnSchema {
  return {
    name,
    dataType: udtName,
    udtName,
    jsonType,
    isNullable: true,
    hasDefault: false,
    isPrimaryKey: name === 'id',
    isEnum: false,
    isLargeInteger: udtName === 'int8',
    ...overrides,
  };
}

function createTestTable(): TableSchema {
  const cols = new Map<string, ColumnSchema>([
    ['id', makeCol('id', 'int8', 'string', { isNullable: false })],
    ['owner_id', makeCol('owner_id', 'uuid', 'string')],
    ['title', makeCol('title', 'text', 'string', { isNullable: false })],
    ['amount', makeCol('amount', 'numeric', 'number')],
    ['views', makeCol('views', 'int4', 'integer', { isNullable: false })],
    ['is_public', makeCol('is_public', 'bool', 'boolean', { isNullable: false })],
    ['internal_notes', makeCol('internal_notes', 'text', 'string')],
    ['published_at', makeCol('published_at', 'timestamptz', 'string')],
    ['project', makeCol('project_id', 'int8', 'string')],
  ]);
  cols.delete('project');
  cols.set('project_id', makeCol('project_id', 'int8', 'string'));

  return {
    name: 'articles',
    schemaName: 'public',
    routePath: '/articles',
    routeSlug: 'articles',
    isSystem: false,
    isView: false,
    isInternal: false,
    websocketsEnabled: true,
    primaryKey: ['id'],
    columns: cols,
    foreignKeys: [],
    relations: new Map([
      [
        'project',
        {
          kind: 'many-to-one',
          name: 'project',
          sourceTable: 'articles',
          sourceColumn: 'project_id',
          targetTable: 'projects',
          targetColumn: 'id',
        },
      ],
    ]),
  };
}

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const BOB_ID = '22222222-2222-4222-8222-222222222222';

const aliceActor: RequestActor = {
  userId: ALICE_ID,
  isAdmin: false,
  roleIds: [],
  userKind: 'human',
};

const anonActor: RequestActor = {
  userId: null,
  isAdmin: false,
  roleIds: [],
  userKind: null,
};

describe('WebSockets in-memory filter & per-rule masking evaluator', () => {
  const table = createTestTable();
  const allCols = Array.from(table.columns.values());
  const fixedNow = new Date('2026-11-30T12:00:00.000Z');

  it('evaluates scalar operators, 64-bit bigints, arbitrary-precision decimals, UUIDs, timestamps, and NULL semantics accurately', () => {
    const decision = mergePolicyRules([
      { table: 'articles', action: 'read', columns: '*' },
    ]);

    const row = {
      id: '9007199254740993',
      owner_id: ALICE_ID.toUpperCase(),
      title: 'Postgres Realtime Deep Dive',
      amount: '199.95',
      views: 42,
      is_public: true,
      internal_notes: null,
      published_at: '2026-11-30T11:30:00.000Z',
      project_id: '10',
    };

    const matchingFilter = parseFilterInput({
      _and: [
        { id: { _greaterThan: '9007199254740992' } },
        { owner_id: { _equals: '$USER_ID' } },
        { amount: { _equals: '199.950' } },
        { views: { _in: [10, 42, 99] } },
        { title: { _containsInsensitive: 'realtime' } },
        { title: { _startsWith: 'Postgres' } },
        { title: { _endsWith: 'Dive' } },
        { title: { _notContains: 'Redis' } },
        { internal_notes: { _isNull: true } },
        { internal_notes: { _notEquals: 'archived' } },
        { internal_notes: { _notIn: ['secret', 'draft'] } },
        { published_at: { _lessThanOrEquals: '$NOW' } },
      ],
    });

    const result = evaluateRowForSubscriptionInMemory({
      table,
      record: row,
      action: 'create',
      actor: aliceActor,
      accessDecision: decision,
      selectedColumns: allCols,
      subFilter: matchingFilter,
      now: fixedNow,
    });

    expect(result).toEqual(row);

    // Future published_at fails <= $NOW
    const futureFilter = parseFilterInput({
      published_at: { _greaterThan: '$NOW' },
    });
    expect(
      evaluateRowForSubscriptionInMemory({
        table,
        record: row,
        action: 'create',
        actor: aliceActor,
        accessDecision: decision,
        selectedColumns: allCols,
        subFilter: futureFilter,
        now: fixedNow,
      }),
    ).toBeNull();
  });

  it('prevents anonymous $USER_ID filters from matching NULL owner_id rows', () => {
    const decision = mergePolicyRules([
      {
        table: 'articles',
        action: 'read',
        columns: '*',
        rowFilter: { owner_id: { _equals: '$USER_ID' } },
      },
    ]);

    const nullOwnerRow = {
      id: '1',
      owner_id: null,
      title: 'Orphan row',
      amount: '0',
      views: 0,
      is_public: true,
      internal_notes: null,
      published_at: null,
      project_id: null,
    };

    expect(
      evaluateRowForSubscriptionInMemory({
        table,
        record: nullOwnerRow,
        action: 'create',
        actor: anonActor,
        accessDecision: decision,
        selectedColumns: allCols,
        subFilter: null,
        now: fixedNow,
      }),
    ).toBeNull();
  });

  it('applies per-rule column masking and prevents probing masked columns via subscription filter', () => {
    const decision = mergePolicyRules([
      {
        table: 'articles',
        action: 'read',
        columns: ['id', 'owner_id', 'title', 'is_public', 'internal_notes'],
        rowFilter: { owner_id: { _equals: '$USER_ID' } },
      },
      {
        table: 'articles',
        action: 'read',
        columns: ['id', 'owner_id', 'title', 'is_public'],
        rowFilter: { is_public: { _equals: true } },
      },
    ]);

    const idCol = table.columns.get('id');
    const titleCol = table.columns.get('title');
    const notesCol = table.columns.get('internal_notes');
    if (!idCol || !titleCol || !notesCol) {
      throw new Error('Expected test columns');
    }
    const selected = [idCol, titleCol, notesCol];

    const bobsPublicRow = {
      id: '2',
      owner_id: BOB_ID,
      title: 'Public Announcement',
      amount: '10.00',
      views: 5,
      is_public: true,
      internal_notes: 'Confidential margin notes',
      published_at: null,
      project_id: null,
    };

    // Without subFilter, Alice sees Bob's public row with internal_notes masked to null
    const deliveredToAlice = evaluateRowForSubscriptionInMemory({
      table,
      record: bobsPublicRow,
      action: 'update',
      actor: aliceActor,
      accessDecision: decision,
      selectedColumns: selected,
      subFilter: null,
      now: fixedNow,
    });

    expect(deliveredToAlice).toEqual({
      id: '2',
      title: 'Public Announcement',
      internal_notes: null,
    });

    // Probing internal_notes via subFilter does NOT match Bob's masked row!
    const probeFilter = parseFilterInput({
      internal_notes: { _containsInsensitive: 'Confidential' },
    });
    expect(
      evaluateRowForSubscriptionInMemory({
        table,
        record: bobsPublicRow,
        action: 'update',
        actor: aliceActor,
        accessDecision: decision,
        selectedColumns: selected,
        subFilter: probeFilter,
        now: fixedNow,
      }),
    ).toBeNull();

    // On Alice's own row, internal_notes is unmasked and matches probeFilter
    const alicesOwnRow = {
      ...bobsPublicRow,
      id: '3',
      owner_id: ALICE_ID,
      is_public: false,
    };
    expect(
      evaluateRowForSubscriptionInMemory({
        table,
        record: alicesOwnRow,
        action: 'create',
        actor: aliceActor,
        accessDecision: decision,
        selectedColumns: selected,
        subFilter: probeFilter,
        now: fixedNow,
      }),
    ).toEqual({
      id: '3',
      title: 'Public Announcement',
      internal_notes: 'Confidential margin notes',
    });

    // Delete events emit only primary key columns when visible, and null when hidden
    expect(
      evaluateRowForSubscriptionInMemory({
        table,
        record: bobsPublicRow,
        action: 'delete',
        actor: aliceActor,
        accessDecision: decision,
        selectedColumns: selected,
        subFilter: null,
        now: fixedNow,
      }),
    ).toEqual({ id: '2' });

    const bobsPrivateRow = { ...bobsPublicRow, is_public: false };
    expect(
      evaluateRowForSubscriptionInMemory({
        table,
        record: bobsPrivateRow,
        action: 'delete',
        actor: aliceActor,
        accessDecision: decision,
        selectedColumns: selected,
        subFilter: null,
        now: fixedNow,
      }),
    ).toBeNull();
  });

  it('detects when relation filters require SQL fallback', () => {
    const scalarDecision = mergePolicyRules([
      {
        table: 'articles',
        action: 'read',
        columns: '*',
        rowFilter: { owner_id: { _equals: '$USER_ID' } },
      },
    ]);
    expect(canEvaluateSubscriptionInMemory(table, scalarDecision, null)).toBe(true);

    const relFilter = parseFilterInput({
      project: { owner_id: { _equals: '$USER_ID' } },
    });
    expect(canEvaluateSubscriptionInMemory(table, scalarDecision, relFilter)).toBe(false);

    const relPolicyDecision = mergePolicyRules([
      {
        table: 'articles',
        action: 'read',
        columns: '*',
        rowFilter: { project: { owner_id: { _equals: '$USER_ID' } } },
      },
    ]);
    expect(canEvaluateSubscriptionInMemory(table, relPolicyDecision, null)).toBe(false);
  });
});
