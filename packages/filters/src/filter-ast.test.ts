import { describe, expect, it } from 'vitest';
import {
  FilterParseError,
  combineFiltersWithAnd,
  parseFilterInput,
  resolveFilterValue,
} from './filter-ast.js';

describe('parseFilterInput', () => {
  it('parses comparisons, logical operators, and nested relation filters', () => {
    const ast = parseFilterInput({
      _and: [
        { status: { _equals: 'published' } },
        { author: { name: { _containsInsensitive: 'ada' } } },
        {
          _or: [{ views: { _greaterThanOrEquals: 100 } }, { pinned: { _equals: true } }],
        },
      ],
    });

    expect(ast).toEqual({
      kind: 'logical',
      operator: '_and',
      children: [
        {
          kind: 'comparison',
          field: 'status',
          operator: '_equals',
          value: 'published',
        },
        {
          kind: 'relation',
          relation: 'author',
          filter: {
            kind: 'comparison',
            field: 'name',
            operator: '_containsInsensitive',
            value: 'ada',
          },
        },
        {
          kind: 'logical',
          operator: '_or',
          children: [
            {
              kind: 'comparison',
              field: 'views',
              operator: '_greaterThanOrEquals',
              value: 100,
            },
            { kind: 'comparison', field: 'pinned', operator: '_equals', value: true },
          ],
        },
      ],
    });
  });

  it('rejects unknown operators, old abbreviated operators, snake_case operators, and excessive nesting depth', () => {
    expect(() => parseFilterInput({ title: { _bogus: 'x' } })).toThrow(FilterParseError);
    for (const legacyOp of [
      '_eq',
      '_neq',
      '_lt',
      '_lte',
      '_gt',
      '_gte',
      '_nin',
      '_null',
      '_nnull',
      '_ncontains',
      '_icontains',
      '_not_equals',
      '_less_than',
      '_less_than_or_equals',
      '_greater_than',
      '_greater_than_or_equals',
      '_not_in',
      '_is_null',
      '_is_not_null',
      '_not_contains',
      '_contains_insensitive',
      '_starts_with',
      '_ends_with',
    ]) {
      expect(() => parseFilterInput({ title: { [legacyOp]: 'x' } })).toThrow(
        FilterParseError,
      );
    }
    expect(() =>
      parseFilterInput({ a: { b: { c: { name: { _equals: 'x' } } } } }, { maxDepth: 2 }),
    ).toThrow(/maximum depth/);
  });

  it('resolves $ACTOR_ID and $NOW safely as parameter values', () => {
    const now = new Date('2026-11-25T12:00:00.000Z');
    expect(resolveFilterValue('$ACTOR_ID', { currentUserId: 'user-42', now })).toBe(
      'user-42',
    );
    expect(resolveFilterValue('$NOW', { currentUserId: null, now })).toBe(
      '2026-11-25T12:00:00.000Z',
    );
  });

  it('combines multiple filters cleanly', () => {
    const first = parseFilterInput({ published: { _equals: true } });
    const second = parseFilterInput({ owner_id: { _equals: '$ACTOR_ID' } });
    const combined = combineFiltersWithAnd([first, null, second]);
    expect(combined).toEqual({
      kind: 'logical',
      operator: '_and',
      children: [first, second],
    });
  });

  it('caps logical/_not AST depth at 32 to prevent stack-overflow DoS', () => {
    const buildNestedNot = (depth: number): Record<string, unknown> => {
      let current: Record<string, unknown> = { status: { _equals: 'active' } };
      for (let i = 0; i < depth; i += 1) {
        current = { _not: current };
      }
      return current;
    };

    expect(parseFilterInput(buildNestedNot(32))).not.toBeNull();
    expect(() => parseFilterInput(buildNestedNot(33))).toThrow(
      'Filter expression exceeds maximum logical depth of 32',
    );

    const buildNestedAnd = (depth: number): Record<string, unknown> => {
      let current: Record<string, unknown> = { status: { _equals: 'active' } };
      for (let i = 0; i < depth; i += 1) {
        current = { _and: [current] };
      }
      return current;
    };

    expect(() => parseFilterInput(buildNestedAnd(33))).toThrow(
      'Filter expression exceeds maximum logical depth of 32',
    );
  });

  it('caps _in and _notIn operand arrays at 5000 items', () => {
    const allowedList = Array.from({ length: 5000 }, (_, i) => i);
    expect(parseFilterInput({ id: { _in: allowedList } })).not.toBeNull();

    const oversizedList = Array.from({ length: 5001 }, (_, i) => i);
    expect(() => parseFilterInput({ id: { _in: oversizedList } })).toThrow(
      '_in/_notIn array exceeds maximum length of 5000',
    );
    expect(() => parseFilterInput({ id: { _notIn: oversizedList } })).toThrow(
      '_in/_notIn array exceeds maximum length of 5000',
    );
  });

  it('parses polymorphic _table pseudo-field comparisons inside relation filters', () => {
    const ast = parseFilterInput({
      subject: {
        _table: { _equals: 'posts' },
        title: { _containsInsensitive: 'launch' },
      },
    });
    expect(ast).toEqual({
      kind: 'relation',
      relation: 'subject',
      filter: {
        kind: 'logical',
        operator: '_and',
        children: [
          { kind: 'comparison', field: '_table', operator: '_equals', value: 'posts' },
          {
            kind: 'comparison',
            field: 'title',
            operator: '_containsInsensitive',
            value: 'launch',
          },
        ],
      },
    });

    // Also supports standalone `_table` comparison (e.g. inside `include.subject.filter` or real `_table` column)
    expect(parseFilterInput({ _table: { _in: ['posts', 'projects'] } })).toEqual({
      kind: 'comparison',
      field: '_table',
      operator: '_in',
      value: ['posts', 'projects'],
    });

    // Rejects invalid `_table` shapes and `_table` used as a comparison operator
    expect(() => parseFilterInput({ _table: 'posts' })).toThrow(FilterParseError);
    expect(() => parseFilterInput({ _table: { foo: { _equals: 'bar' } } })).toThrow(
      FilterParseError,
    );
    expect(() => parseFilterInput({ _table: { _and: [{ _equals: 'posts' }] } })).toThrow(
      FilterParseError,
    );
    expect(() => parseFilterInput({ title: { _table: 'posts' } })).toThrow(
      FilterParseError,
    );
    expect(() =>
      parseFilterInput({ title: { _equals: 'hi', _table: { _equals: 'posts' } } }),
    ).toThrow(FilterParseError);
    expect(() => parseFilterInput({ _unknownRootOp: { _equals: 'x' } })).toThrow(
      FilterParseError,
    );
  });
});
