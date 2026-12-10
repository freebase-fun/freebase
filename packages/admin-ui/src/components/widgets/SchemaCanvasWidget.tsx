import * as dagre from '@dagrejs/dagre';
import { Button } from '@ds/components/primitives/Button';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Spinner } from '@ds/components/primitives/Spinner';
import { parseIndexFields } from '@ds/components/displays/ErdIndexRow';
import {
  ErdTableWidget,
  type ErdColumnDef,
  type ErdIndexDef,
} from '@ds/components/widgets/ErdTableWidget';
import { ModuleWorkspace } from '@ds/components/widgets/ModuleWorkspace';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  NodeResizer,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  useUpdateNodeInternals,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createField,
  deleteField,
  refreshSchema,
  renameTable,
  updateField,
} from '../../api/schema';
import type {
  ManagedColumnMetadata,
  ManagedFieldType,
  ManagedTableMetadata,
  UpdateFieldRequest,
} from '../../api/types';
import { useNotificationsStore } from '../../state/notifications-store';
import { useUiStore, type NodePosition } from '../../state/ui-store';
import styles from './SchemaCanvasWidget.module.css';

const EXTENSIBLE_SYSTEM_TABLES = new Set([
  'system_users',
  'system_files',
  'system_roles',
]);

const NODE_WIDTH = 540;

function estimateNodeHeight(table: ManagedTableMetadata): number {
  const headerHeight = 52;
  const rowsHeight = Math.max(1, table.columns.length) * 44;
  const indexesBarHeight = 44;
  return headerHeight + rowsHeight + indexesBarHeight;
}

function canTableModifyColumns(table: ManagedTableMetadata): boolean {
  if (table.isView) {
    return false;
  }
  if (table.isSystem) {
    return EXTENSIBLE_SYSTEM_TABLES.has(table.name);
  }
  return true;
}

function pgColumnToErdType(col: ManagedColumnMetadata): string {
  if (col.isEnum) {
    return 'enum';
  }
  if (col.udtName === 'uuid' || col.type === 'uuid') {
    return 'uuid';
  }
  if (col.isPrimaryKey && (col.udtName === 'int8' || col.udtName === 'int4')) {
    return 'id';
  }
  if (col.udtName === 'bool' || col.jsonType === 'boolean') {
    return 'boolean';
  }
  if (
    col.udtName === 'timestamptz' ||
    col.udtName === 'timestamp' ||
    col.udtName === 'date' ||
    col.type.includes('timestamp') ||
    col.type === 'date'
  ) {
    return 'timestamp';
  }
  if (col.udtName === 'jsonb' || col.udtName === 'json') {
    return 'json';
  }
  if (col.jsonType === 'array') {
    return 'array';
  }
  if (
    col.jsonType === 'number' ||
    col.jsonType === 'integer' ||
    col.udtName === 'numeric' ||
    col.udtName === 'int8' ||
    col.udtName === 'int4'
  ) {
    return 'number';
  }
  return 'string';
}

export function buildErdColumns(table: ManagedTableMetadata): ErdColumnDef[] {
  const fkTargetByColumn = new Map<string, string>();
  for (const fk of table.foreignKeys) {
    const firstCol = fk.columns[0];
    if (firstCol) {
      fkTargetByColumn.set(firstCol, fk.referencedTable);
    }
  }

  return table.columns.map((col) => {
    const fkTarget = fkTargetByColumn.get(col.name);
    const keyKind: ErdColumnDef['keyKind'] = col.isPrimaryKey
      ? 'pk'
      : fkTarget
        ? 'fk'
        : 'none';
    return {
      id: `col-${col.name}`,
      name: col.name,
      type: pgColumnToErdType(col),
      keyKind,
      ...(fkTarget ? { fkTarget } : {}),
      optional: col.nullable,
      indexed: col.indexed || col.isPrimaryKey,
    };
  });
}

function computeDagrePositions(
  tables: ManagedTableMetadata[],
  edges: Edge[],
): Record<string, NodePosition> {
  const graph = new dagre.graphlib.Graph();
  graph.setDefaultEdgeLabel(() => ({}));
  graph.setGraph({
    rankdir: 'LR',
    nodesep: 56,
    ranksep: 130,
    marginx: 40,
    marginy: 40,
  });

  const visibleNames = new Set(tables.map((t) => t.name));
  for (const table of tables) {
    const height = estimateNodeHeight(table);
    graph.setNode(table.name, { width: NODE_WIDTH, height });
  }

  for (const edge of edges) {
    if (
      visibleNames.has(edge.source) &&
      visibleNames.has(edge.target) &&
      edge.source !== edge.target
    ) {
      graph.setEdge(edge.source, edge.target);
    }
  }

  dagre.layout(graph);

  const positions: Record<string, NodePosition> = {};
  for (const table of tables) {
    const nodePos = graph.node(table.name);
    const height = estimateNodeHeight(table);
    positions[table.name] = {
      x: Math.round(nodePos.x - NODE_WIDTH / 2),
      y: Math.round(nodePos.y - height / 2),
    };
  }

  return positions;
}

function erdTypeToManagedFieldType(erdType: string): ManagedFieldType {
  switch (erdType.toLowerCase()) {
    case 'uuid':
      return 'uuid';
    case 'id':
      return 'uuid';
    case 'integer':
    case 'int':
      return 'integer';
    case 'bigint':
      return 'bigint';
    case 'number':
    case 'numeric':
    case 'float':
      return 'numeric';
    case 'boolean':
    case 'bool':
      return 'boolean';
    case 'timestamp':
    case 'timestamptz':
      return 'timestamptz';
    case 'date':
      return 'date';
    case 'json':
    case 'jsonb':
    case 'array':
      return 'jsonb';
    default:
      return 'text';
  }
}

function isLinkableSourceColumn(
  pgCol: ManagedColumnMetadata | undefined,
  col: ErdColumnDef,
): boolean {
  if (col.keyKind === 'fk' || col.keyKind === 'pk') {
    return true;
  }
  if (!pgCol) {
    return false;
  }
  const udt = pgCol.udtName.toLowerCase();
  return udt === 'uuid' || udt === 'int8' || udt === 'int4';
}

function isLinkableTargetColumn(
  pgCol: ManagedColumnMetadata | undefined,
  col: ErdColumnDef,
): boolean {
  if (col.keyKind === 'pk') {
    return true;
  }
  return Boolean(pgCol && (pgCol.isPrimaryKey || pgCol.unique));
}

interface TableCommitPayload {
  nextName?: string;
  nextColumns?: ErdColumnDef[];
  nextIndexes?: ErdIndexDef[];
}

type ErdTableNodeData = {
  table: ManagedTableMetadata;
  erdColumns: ErdColumnDef[];
  isSelected: boolean;
  onOpenTableData: (tableName: string) => void;
  onCommitTableChanges: (
    table: ManagedTableMetadata,
    initialColumns: ErdColumnDef[],
    payload: TableCommitPayload,
  ) => Promise<void>;
};

type ErdTableFlowNode = Node<ErdTableNodeData, 'erdTable'>;

const ErdTableNode = memo(function ErdTableNode({
  id,
  data,
  selected,
}: NodeProps<ErdTableFlowNode>) {
  const updateNodeInternals = useUpdateNodeInternals();
  const isHighlighted = selected || data.isSelected;
  const canEditColumns = canTableModifyColumns(data.table);
  const pendingCommitRef = useRef<TableCommitPayload | null>(null);
  const flushScheduledRef = useRef(false);

  useEffect(() => {
    updateNodeInternals(id);
  }, [id, data.erdColumns, updateNodeInternals]);

  const queueCommitPatch = useCallback(
    (patch: TableCommitPayload) => {
      pendingCommitRef.current = {
        ...pendingCommitRef.current,
        ...patch,
      };
      if (flushScheduledRef.current) {
        return;
      }
      flushScheduledRef.current = true;
      queueMicrotask(() => {
        flushScheduledRef.current = false;
        const payload = pendingCommitRef.current;
        pendingCommitRef.current = null;
        if (payload) {
          void data.onCommitTableChanges(data.table, data.erdColumns, payload);
        }
      });
    },
    [data],
  );

  return (
    <div className={styles.nodeShell}>
      <NodeResizer
        isVisible={isHighlighted}
        minWidth={520}
        color="var(--semantic-primary)"
      />
      <ErdTableWidget
        name={data.table.name}
        initialColumns={data.erdColumns}
        readOnly={!canEditColumns}
        selected={isHighlighted}
        headerActions={
          <div className={styles.headerActionsGroup} onClick={(e) => e.stopPropagation()}>
            <IconButton
              icon="table"
              size="sm"
              variant="ghost"
              label={`View data for ${data.table.name}`}
              onClick={() => data.onOpenTableData(data.table.name)}
            />
          </div>
        }
        onNameChange={(nextName) => queueCommitPatch({ nextName })}
        onColumnsChange={(nextColumns) => {
          queueCommitPatch({ nextColumns });
          requestAnimationFrame(() => updateNodeInternals(id));
        }}
        onIndexesChange={(nextIndexes) => {
          queueCommitPatch({ nextIndexes });
          requestAnimationFrame(() => updateNodeInternals(id));
        }}
        renderRowHandles={(col) => {
          const pgCol = data.table.columns.find((c) => c.name === col.name);
          const showTarget = isLinkableTargetColumn(pgCol, col);
          const showSource = isLinkableSourceColumn(pgCol, col);
          if (!showTarget && !showSource) {
            return null;
          }
          return (
            <>
              {showTarget ? (
                <Handle
                  type="target"
                  position={Position.Left}
                  id={col.name}
                  className={styles.rowHandle}
                  style={{
                    left: -6,
                    top: '50%',
                    transform: 'translateY(-50%)',
                  }}
                />
              ) : null}
              {showSource ? (
                <Handle
                  type="source"
                  position={Position.Right}
                  id={col.name}
                  className={styles.rowHandle}
                  style={{
                    right: -6,
                    top: '50%',
                    transform: 'translateY(-50%)',
                  }}
                />
              ) : null}
            </>
          );
        }}
      />
    </div>
  );
});

const NODE_TYPES = {
  erdTable: ErdTableNode,
};

export interface SchemaCanvasWidgetProps {
  visibleTables: ManagedTableMetadata[];
  isLoading: boolean;
  loadError?: string | null;
  onRetry?: () => void;
  selectedTable?: string;
  focusRequestCounter: number;
  onSelectTable: (tableName: string | undefined) => void;
  onOpenTableData: (tableName: string) => void;
  onOpenCreateTableModal: () => void;
  onOpenRelationshipModal: (
    sourceTable?: string,
    targetTable?: string,
    sourceColumn?: string,
  ) => void;
  onSchemaChanged: () => Promise<void>;
}

function SchemaCanvasInner({
  visibleTables,
  isLoading,
  loadError,
  onRetry,
  selectedTable,
  focusRequestCounter,
  onSelectTable,
  onOpenTableData,
  onOpenCreateTableModal,
  onOpenRelationshipModal,
  onSchemaChanged,
}: SchemaCanvasWidgetProps) {
  const reactFlow = useReactFlow();
  const erdPositions = useUiStore((s) => s.erdPositions);
  const setErdPosition = useUiStore((s) => s.setErdPosition);
  const setErdPositions = useUiStore((s) => s.setErdPositions);
  const renameErdPosition = useUiStore((s) => s.renameErdPosition);

  const [refreshing, setRefreshing] = useState(false);

  const reportSchemaError = useCallback((message: string) => {
    useNotificationsStore.getState().pushNotification({
      id: 'schema-update-error',
      variant: 'warning',
      message,
    });
  }, []);

  const clearSchemaError = useCallback(() => {
    useNotificationsStore.getState().dismissNotification('schema-update-error');
  }, []);

  const filteredTables = visibleTables;

  const edges = useMemo<Edge[]>(() => {
    const tableByName = new Map(filteredTables.map((t) => [t.name, t]));
    const result: Edge[] = [];

    for (const table of filteredTables) {
      const sourceCols = new Set(table.columns.map((c) => c.name));

      // 1. Standard Foreign Key edges
      for (const fk of table.foreignKeys) {
        const targetTable = tableByName.get(fk.referencedTable);
        if (!targetTable) {
          continue;
        }
        const sourceCol = fk.columns[0];
        const targetCol = fk.referencedColumns[0];
        const targetCols = new Set(targetTable.columns.map((c) => c.name));
        const highlighted =
          selectedTable === table.name || selectedTable === targetTable.name;
        const strokeColor = highlighted ? 'var(--fg-accent)' : 'var(--fg-muted)';

        result.push({
          id: `fk-${table.name}-${fk.constraintName}`,
          type: 'smoothstep',
          source: table.name,
          ...(sourceCol && sourceCols.has(sourceCol) ? { sourceHandle: sourceCol } : {}),
          target: targetTable.name,
          ...(targetCol && targetCols.has(targetCol) ? { targetHandle: targetCol } : {}),
          zIndex: highlighted ? -1 : -2,
          style: {
            stroke: strokeColor,
            strokeWidth: highlighted ? 2.5 : 1.75,
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: strokeColor,
          },
        });
      }

      // 2. Polymorphic relation dashed edges
      for (const rel of table.relations) {
        if (rel.kind === 'polymorphic') {
          for (const allowedTargetName of rel.allowedTables) {
            const targetTable = tableByName.get(allowedTargetName);
            if (!targetTable) {
              continue;
            }
            const targetPk = targetTable.primaryKey[0] ?? targetTable.columns[0]?.name;
            const targetCols = new Set(targetTable.columns.map((c) => c.name));
            const highlighted =
              selectedTable === table.name || selectedTable === targetTable.name;
            const strokeColor = highlighted ? 'var(--fg-accent)' : 'var(--fg-muted)';

            result.push({
              id: `poly-${table.name}-${rel.name}-${targetTable.name}`,
              type: 'smoothstep',
              source: table.name,
              ...(sourceCols.has(rel.keyColumn) ? { sourceHandle: rel.keyColumn } : {}),
              target: targetTable.name,
              ...(targetPk && targetCols.has(targetPk) ? { targetHandle: targetPk } : {}),
              label: rel.name,
              zIndex: highlighted ? -1 : -2,
              style: {
                stroke: strokeColor,
                strokeWidth: highlighted ? 2.25 : 1.6,
                strokeDasharray: '6 4',
              },
              labelStyle: {
                fill: 'var(--fg-muted)',
                fontFamily: 'var(--font-mono)',
                fontSize: 11,
              },
              labelBgStyle: {
                fill: 'var(--bg-page)',
                stroke: 'var(--border-default)',
              },
              markerEnd: {
                type: MarkerType.ArrowClosed,
                color: strokeColor,
              },
            });
          }
        } else if (rel.kind === 'many-to-many' && !tableByName.has(rel.junctionTable)) {
          // Fallback M2M edge if the junction table is filtered out of view
          const targetTable = tableByName.get(rel.targetTable);
          if (targetTable && table.name <= targetTable.name) {
            const targetCols = new Set(targetTable.columns.map((c) => c.name));
            const highlighted =
              selectedTable === table.name || selectedTable === targetTable.name;
            const strokeColor = highlighted
              ? 'var(--semantic-primary)'
              : 'var(--fg-subdued)';
            result.push({
              id: `m2m-${table.name}-${rel.junctionTable}-${targetTable.name}`,
              type: 'smoothstep',
              source: table.name,
              ...(sourceCols.has(rel.sourceColumn)
                ? { sourceHandle: rel.sourceColumn }
                : {}),
              target: targetTable.name,
              ...(targetCols.has(rel.targetColumn)
                ? { targetHandle: rel.targetColumn }
                : {}),
              label: rel.junctionTable,
              style: {
                stroke: strokeColor,
                strokeWidth: highlighted ? 2 : 1.4,
                strokeDasharray: '3 3',
              },
              markerEnd: {
                type: MarkerType.ArrowClosed,
                color: strokeColor,
              },
            });
          }
        }
      }
    }

    return result;
  }, [filteredTables, selectedTable]);

  const handleCommitTableChanges = useCallback(
    async (
      table: ManagedTableMetadata,
      initialColumns: ErdColumnDef[],
      payload: TableCommitPayload,
    ) => {
      clearSchemaError();
      let currentTableName = table.name;
      const canRename = !table.isSystem && !table.isView;

      try {
        // 1. Table rename
        const trimmedNextName = payload.nextName?.trim();
        if (trimmedNextName && trimmedNextName !== table.name) {
          if (!canRename) {
            throw new Error(`Cannot rename system table "${table.name}".`);
          }
          const updated = await renameTable(table.name, trimmedNextName);
          renameErdPosition(table.name, updated.name);
          currentTableName = updated.name;
          if (selectedTable === table.name) {
            onSelectTable(updated.name);
          }
        }

        // 2. Column diffs (add, update, delete) + index flags
        if (payload.nextColumns) {
          const indexedNames = new Set<string>();
          if (payload.nextIndexes) {
            for (const idx of payload.nextIndexes) {
              for (const fieldName of parseIndexFields(idx.fields)) {
                indexedNames.add(fieldName);
              }
            }
          }

          const initialById = new Map(initialColumns.map((col) => [col.id, col]));
          const nextById = new Map(payload.nextColumns.map((col) => [col.id, col]));

          // Delete removed columns (never delete PK)
          for (const orig of initialColumns) {
            if (orig.keyKind === 'pk') {
              continue;
            }
            if (!nextById.has(orig.id)) {
              await deleteField(currentTableName, orig.name, { confirmDelete: true });
            }
          }

          // Add or update columns
          for (const nextCol of payload.nextColumns) {
            const nextColName = nextCol.name.trim();
            if (!nextColName) {
              continue;
            }
            const nextIndexed =
              nextCol.keyKind === 'pk' ||
              (payload.nextIndexes ? indexedNames.has(nextColName) : nextCol.indexed);
            const orig = initialById.get(nextCol.id);

            if (!orig) {
              await createField(currentTableName, {
                name: nextColName,
                type: erdTypeToManagedFieldType(nextCol.type),
                nullable: nextCol.optional,
                indexed: nextIndexed,
              });
              continue;
            }

            if (orig.keyKind === 'pk') {
              continue;
            }

            const patch: UpdateFieldRequest = {};
            if (nextColName !== orig.name) {
              patch.newName = nextColName;
            }
            if (nextCol.type !== orig.type) {
              patch.type = erdTypeToManagedFieldType(nextCol.type);
            }
            if (nextCol.optional !== orig.optional) {
              patch.nullable = nextCol.optional;
            }
            if (nextIndexed !== orig.indexed) {
              patch.indexed = nextIndexed;
            }

            if (Object.keys(patch).length > 0) {
              await updateField(currentTableName, orig.name, patch);
            }
          }
        }

        await onSchemaChanged();
      } catch (err) {
        reportSchemaError(
          err instanceof Error ? err.message : 'Failed to save table changes.',
        );
        await onSchemaChanged();
      }
    },
    [onSchemaChanged, onSelectTable, renameErdPosition, selectedTable],
  );

  // Compute missing initial positions via Dagre and persist once
  const resolvedPositions = useMemo(() => {
    const missingAny = filteredTables.some((t) => !Object.hasOwn(erdPositions, t.name));
    if (!missingAny) {
      return erdPositions;
    }
    const computed = computeDagrePositions(filteredTables, edges);
    const merged: Record<string, NodePosition> = { ...erdPositions };
    for (const table of filteredTables) {
      if (!Object.hasOwn(merged, table.name) && Object.hasOwn(computed, table.name)) {
        merged[table.name] = computed[table.name];
      }
    }
    return merged;
  }, [filteredTables, edges, erdPositions]);

  useEffect(() => {
    const hasUnpersisted = filteredTables.some(
      (t) =>
        !Object.hasOwn(erdPositions, t.name) && Object.hasOwn(resolvedPositions, t.name),
    );
    if (hasUnpersisted) {
      setErdPositions(resolvedPositions);
    }
  }, [filteredTables, erdPositions, resolvedPositions, setErdPositions]);

  const computedNodes = useMemo<ErdTableFlowNode[]>(() => {
    return filteredTables.map((table, index) => {
      const pos = Object.hasOwn(resolvedPositions, table.name)
        ? resolvedPositions[table.name]
        : { x: (index % 3) * 620, y: Math.floor(index / 3) * 400 };
      return {
        id: table.name,
        type: 'erdTable',
        position: pos,
        style: { width: NODE_WIDTH },
        selected: selectedTable === table.name,
        data: {
          table,
          erdColumns: buildErdColumns(table),
          isSelected: selectedTable === table.name,
          onOpenTableData,
          onCommitTableChanges: handleCommitTableChanges,
        },
      };
    });
  }, [
    filteredTables,
    resolvedPositions,
    selectedTable,
    onOpenTableData,
    handleCommitTableChanges,
  ]);

  const [nodes, setNodes, onNodesChange] = useNodesState<ErdTableFlowNode>(computedNodes);

  useEffect(() => {
    setNodes((prevNodes) => {
      const prevById = new Map(prevNodes.map((n) => [n.id, n]));
      return computedNodes.map((next) => {
        const existing = prevById.get(next.id);
        return existing?.width != null || existing?.style?.width != null
          ? {
              ...next,
              width: existing.width,
              style: existing.style,
            }
          : next;
      });
    });
  }, [computedNodes, setNodes]);

  // Focus node on canvas when user clicks a table in the sidebar
  useEffect(() => {
    if (focusRequestCounter === 0 || !selectedTable) {
      return;
    }
    const timer = window.setTimeout(() => {
      void reactFlow.fitView({
        nodes: [{ id: selectedTable }],
        duration: 240,
        padding: 0.45,
        maxZoom: 1,
      });
    }, 40);
    return () => window.clearTimeout(timer);
  }, [focusRequestCounter, selectedTable, reactFlow]);

  const handleAutoLayout = () => {
    if (filteredTables.length === 0) {
      return;
    }
    const freshPositions = computeDagrePositions(filteredTables, edges);
    const merged = { ...erdPositions, ...freshPositions };
    setErdPositions(merged);
    window.requestAnimationFrame(() => {
      void reactFlow.fitView({ padding: 0.16, duration: 240 });
    });
  };

  const handleRefreshSchema = async () => {
    if (refreshing) {
      return;
    }
    setRefreshing(true);
    clearSchemaError();
    try {
      await refreshSchema();
      await onSchemaChanged();
    } catch (err) {
      reportSchemaError(err instanceof Error ? err.message : 'Failed to refresh schema.');
    } finally {
      setRefreshing(false);
    }
  };

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (connection.source && connection.target) {
        const srcTable = filteredTables.find((t) => t.name === connection.source);
        const srcHandle = connection.sourceHandle ?? undefined;
        const isSrcPk = Boolean(srcHandle && srcTable?.primaryKey.includes(srcHandle));
        onOpenRelationshipModal(
          connection.source,
          connection.target,
          isSrcPk ? undefined : srcHandle,
        );
      }
    },
    [filteredTables, onOpenRelationshipModal],
  );

  return (
    <ModuleWorkspace
      layout="bleed"
      className={styles.workspace}
      title="Schema"
      count={`${filteredTables.length} ${filteredTables.length === 1 ? 'table' : 'tables'}`}
      actions={
        <>
          <Button
            kind="info"
            outlined
            small
            disabled={filteredTables.length === 0}
            onClick={handleAutoLayout}
          >
            <span className={styles.btnInline}>
              <Icon name="layout-dashboard" size={13} />
              <span>Auto-Arrange</span>
            </span>
          </Button>

          <Button
            kind="info"
            outlined
            small
            disabled={refreshing}
            onClick={() => void handleRefreshSchema()}
          >
            <span className={styles.btnInline}>
              <Icon name="rotate-cw" size={13} />
              <span>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
            </span>
          </Button>

          <Button
            kind="info"
            outlined
            small
            onClick={() => onOpenRelationshipModal(selectedTable)}
          >
            <span className={styles.btnInline}>
              <Icon name="link-2" size={13} />
              <span>Link Tables</span>
            </span>
          </Button>
        </>
      }
    >
      {/* React Flow Canvas */}
      <div className={styles.canvasArea}>
        {isLoading ? (
          <div className={styles.emptyOverlay}>
            <Spinner size={28} label="Loading schema" />
          </div>
        ) : loadError && filteredTables.length === 0 ? (
          <div className={styles.emptyOverlay}>
            <div className={styles.emptyCard}>
              <Icon name="warning" size={24} color="var(--fg-subdued)" />
              <p className={styles.emptyTitle}>Failed to load schema</p>
              <p className={styles.emptyDesc}>{loadError}</p>
              {onRetry ? (
                <Button kind="primary" small onClick={onRetry}>
                  Retry
                </Button>
              ) : null}
            </div>
          </div>
        ) : filteredTables.length === 0 ? (
          <div className={styles.emptyOverlay}>
            <div className={styles.emptyCard}>
              <Icon name="network" size={24} color="var(--fg-subdued)" />
              <p className={styles.emptyTitle}>No user tables yet</p>
              <p className={styles.emptyDesc}>
                Create your first table or switch to &quot;All (+ System)&quot; in the
                sidebar to inspect built-in tables.
              </p>
              <Button kind="primary" small onClick={onOpenCreateTableModal}>
                <span className={styles.btnInline}>
                  <Icon name="plus" size={13} />
                  <span>New Table</span>
                </span>
              </Button>
            </div>
          </div>
        ) : null}

        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodesChange={onNodesChange}
          onNodeClick={(_event, node) => {
            onSelectTable(node.id);
          }}
          onPaneClick={() => {
            onSelectTable(undefined);
          }}
          onNodeDragStop={(_event, node) => {
            setErdPosition(node.id, {
              x: Math.round(node.position.x),
              y: Math.round(node.position.y),
            });
          }}
          onConnect={handleConnect}
          elevateEdgesOnSelect={false}
          fitView
          fitViewOptions={{ padding: 0.16, maxZoom: 1 }}
          minZoom={0.1}
          maxZoom={1.75}
          proOptions={{ hideAttribution: true }}
        >
          <Background
            variant={BackgroundVariant.Dots}
            gap={20}
            size={1.2}
            color="var(--border-muted)"
          />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </ModuleWorkspace>
  );
}

export function SchemaCanvasWidget(props: SchemaCanvasWidgetProps) {
  return (
    <ReactFlowProvider>
      <SchemaCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
