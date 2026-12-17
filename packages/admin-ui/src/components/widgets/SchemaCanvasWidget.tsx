import * as dagre from '@dagrejs/dagre';
import { Button } from '@ds/components/primitives/Button';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Spinner } from '@ds/components/primitives/Spinner';
import { Tooltip } from '@ds/components/primitives/Tooltip';
import {
  ErdTableWidget,
  type ErdColumnDef,
  type ErdForeignKeyTargetOption,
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
import { deleteTable, refreshSchema } from '../../api/schema';
import type { ManagedColumnMetadata, ManagedTableMetadata } from '../../api/types';
import { useNotificationsStore } from '../../state/notifications-store';
import { useUiStore, type NodePosition } from '../../state/ui-store';
import {
  buildErdColumns,
  canTableModifyColumns,
  commitErdTableChanges,
  getEligibleFkTargetOptions,
} from '../../utils/erd-schema';
import styles from './SchemaCanvasWidget.module.css';

export { buildErdColumns };

const NODE_WIDTH = 580;
const NODE_COLLISION_MARGIN = 28;

function estimateNodeHeight(table: ManagedTableMetadata): number {
  const headerHeight = 52;
  const rowsHeight = Math.max(1, table.columns.length) * 44;
  const indexesBarHeight = 44;
  return headerHeight + rowsHeight + indexesBarHeight;
}

interface CollisionBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

function getNodeBox(node: ErdTableFlowNode): CollisionBox {
  const width = node.measured?.width ?? node.width ?? NODE_WIDTH;
  const height =
    node.measured?.height ?? node.height ?? estimateNodeHeight(node.data.table);
  return {
    id: node.id,
    x: node.position.x,
    y: node.position.y,
    width,
    height,
  };
}

function resolveNodeCollisions(
  nodes: ErdTableFlowNode[],
  options: {
    margin?: number;
    maxIterations?: number;
    pinnedNodeId?: string;
  } = {},
): ErdTableFlowNode[] {
  if (nodes.length < 2) {
    return nodes;
  }

  const margin = options.margin ?? NODE_COLLISION_MARGIN;
  const maxIterations = options.maxIterations ?? 40;
  const pinnedNodeId = options.pinnedNodeId;

  const boxes = nodes.map(getNodeBox);
  let anyMoved = false;

  for (let iter = 0; iter < maxIterations; iter++) {
    let movedThisPass = false;

    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];

        const aCx = a.x + a.width / 2;
        const aCy = a.y + a.height / 2;
        const bCx = b.x + b.width / 2;
        const bCy = b.y + b.height / 2;

        const dx = bCx - aCx;
        const dy = bCy - aCy;

        const minDistX = (a.width + b.width) / 2 + margin;
        const minDistY = (a.height + b.height) / 2 + margin;

        const overlapX = minDistX - Math.abs(dx);
        const overlapY = minDistY - Math.abs(dy);

        if (overlapX <= 0 || overlapY <= 0) {
          continue;
        }

        movedThisPass = true;
        anyMoved = true;

        const aPinned = a.id === pinnedNodeId;
        const bPinned = b.id === pinnedNodeId;

        if (overlapX < overlapY) {
          const dir = dx >= 0 ? 1 : -1;
          if (aPinned && !bPinned) {
            b.x += dir * overlapX;
          } else if (bPinned && !aPinned) {
            a.x -= dir * overlapX;
          } else {
            const half = overlapX / 2;
            a.x -= dir * half;
            b.x += dir * half;
          }
        } else {
          const dir = dy >= 0 ? 1 : -1;
          if (aPinned && !bPinned) {
            b.y += dir * overlapY;
          } else if (bPinned && !aPinned) {
            a.y -= dir * overlapY;
          } else {
            const half = overlapY / 2;
            a.y -= dir * half;
            b.y += dir * half;
          }
        }
      }
    }

    if (!movedThisPass) {
      break;
    }
  }

  if (!anyMoved) {
    return nodes;
  }

  return nodes.map((node, index) => {
    const box = boxes[index];
    if (box.x === node.position.x && box.y === node.position.y) {
      return node;
    }
    return {
      ...node,
      position: { x: box.x, y: box.y },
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
  fkTargetOptions: ErdForeignKeyTargetOption[];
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
        disableNameEdit={data.table.isSystem || data.table.isView}
        fkTargetOptions={data.fkTargetOptions}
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
  onOpenRelationshipModal: (
    sourceTable?: string,
    targetTable?: string,
    sourceColumn?: string,
  ) => void;
  onSchemaChanged: () => Promise<void>;
  onTableDeleted?: (tableName: string) => void;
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
  onOpenRelationshipModal,
  onSchemaChanged,
  onTableDeleted,
}: SchemaCanvasWidgetProps) {
  const reactFlow = useReactFlow();
  const erdPositions = useUiStore((s) => s.erdPositions);
  const setErdPositions = useUiStore((s) => s.setErdPositions);
  const renameErdPosition = useUiStore((s) => s.renameErdPosition);
  const removeErdPosition = useUiStore((s) => s.removeErdPosition);

  const [refreshing, setRefreshing] = useState(false);
  const [pendingDeleteTable, setPendingDeleteTable] =
    useState<ManagedTableMetadata | null>(null);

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
      try {
        const finalTableName = await commitErdTableChanges({
          table,
          initialColumns,
          nextName: payload.nextName,
          nextColumns: payload.nextColumns,
          nextIndexes: payload.nextIndexes,
        });

        if (finalTableName !== table.name) {
          renameErdPosition(table.name, finalTableName);
          if (selectedTable === table.name) {
            onSelectTable(finalTableName);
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

  const fkTargetOptions = useMemo(
    () => getEligibleFkTargetOptions(visibleTables),
    [visibleTables],
  );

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
          fkTargetOptions,
          isSelected: selectedTable === table.name,
          onOpenTableData,
          onCommitTableChanges: handleCommitTableChanges,
        },
      };
    });
  }, [
    filteredTables,
    fkTargetOptions,
    resolvedPositions,
    selectedTable,
    onOpenTableData,
    handleCommitTableChanges,
  ]);

  const [nodes, setNodes, onNodesChange] = useNodesState<ErdTableFlowNode>(computedNodes);

  const handleNodesChange: typeof onNodesChange = useCallback(
    (changes) => {
      onNodesChange(changes);
      const resized = changes.find(
        (c) => c.type === 'dimensions' && c.dimensions != null,
      );
      if (resized && resized.type === 'dimensions') {
        const resizedId = resized.id;
        setNodes((current) =>
          resolveNodeCollisions(current, { pinnedNodeId: resizedId }),
        );
      }
    },
    [onNodesChange, setNodes],
  );

  const handleNodeDrag = useCallback(
    (_event: unknown, draggedNode: ErdTableFlowNode) => {
      setNodes((current) =>
        resolveNodeCollisions(
          current.map((n) =>
            n.id === draggedNode.id ? { ...n, position: draggedNode.position } : n,
          ),
          { pinnedNodeId: draggedNode.id },
        ),
      );
    },
    [setNodes],
  );

  const handleNodeDragStop = useCallback(
    (_event: unknown, draggedNode: ErdTableFlowNode) => {
      const current = reactFlow.getNodes() as ErdTableFlowNode[];
      const resolved = resolveNodeCollisions(
        current.map((n) =>
          n.id === draggedNode.id ? { ...n, position: draggedNode.position } : n,
        ),
        { pinnedNodeId: draggedNode.id },
      );
      const rounded = resolved.map((n) => ({
        ...n,
        position: {
          x: Math.round(n.position.x),
          y: Math.round(n.position.y),
        },
      }));
      const nextPositions: Record<string, NodePosition> = { ...erdPositions };
      for (const n of rounded) {
        nextPositions[n.id] = n.position;
      }
      setNodes(rounded);
      setErdPositions(nextPositions);
    },
    [erdPositions, reactFlow, setErdPositions, setNodes],
  );

  useEffect(() => {
    setNodes((prevNodes) => {
      const prevById = new Map(prevNodes.map((n) => [n.id, n]));
      const merged = computedNodes.map((next) => {
        const existing = prevById.get(next.id);
        return existing?.width != null || existing?.style?.width != null
          ? {
              ...next,
              width: existing.width,
              style: existing.style,
              measured: existing.measured,
            }
          : existing?.measured
            ? {
                ...next,
                measured: existing.measured,
              }
            : next;
      });
      return resolveNodeCollisions(merged);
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

  const handleBeforeDelete = useCallback(
    ({ nodes: nodesToDelete }: { nodes: ErdTableFlowNode[]; edges: Edge[] }) => {
      if (nodesToDelete.length > 0) {
        const targetTable = visibleTables.find((t) => t.name === nodesToDelete[0].id);
        if (targetTable && !targetTable.isSystem && !targetTable.isView) {
          setPendingDeleteTable(targetTable);
        }
      }
      // Always return false so ReactFlow never fake-removes nodes locally;
      // real removal happens after user confirms and Postgres drops the table.
      return Promise.resolve(false);
    },
    [visibleTables],
  );

  const handleConfirmDeleteTable = async () => {
    if (!pendingDeleteTable) {
      return;
    }
    const droppedName = pendingDeleteTable.name;
    clearSchemaError();
    try {
      await deleteTable(droppedName, { confirmDelete: true, cascade: true });
      removeErdPosition(droppedName);
      setPendingDeleteTable(null);
      await onSchemaChanged();
      onTableDeleted?.(droppedName);
    } catch (err) {
      setPendingDeleteTable(null);
      reportSchemaError(
        err instanceof Error ? err.message : `Failed to drop table "${droppedName}".`,
      );
    }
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
          <Tooltip side="bottom" content="Auto-layout">
            <IconButton
              icon="layout-dashboard"
              size="sm"
              variant="ghost"
              label="Auto-layout"
              disabled={filteredTables.length === 0}
              onClick={handleAutoLayout}
            />
          </Tooltip>

          <Tooltip
            side="bottom"
            content={refreshing ? 'Refreshing schema…' : 'Refresh schema'}
          >
            <IconButton
              icon="rotate-cw"
              size="sm"
              variant="ghost"
              label="Refresh schema"
              disabled={refreshing}
              onClick={() => void handleRefreshSchema()}
            />
          </Tooltip>

          <Tooltip side="bottom" content="Link tables">
            <IconButton
              icon="link-2"
              size="sm"
              variant="ghost"
              label="Link tables"
              onClick={() => onOpenRelationshipModal(selectedTable)}
            />
          </Tooltip>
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
                Use + in the sidebar to create your first table, or select a system table
                from the sidebar to inspect it here.
              </p>
            </div>
          </div>
        ) : null}

        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodesChange={handleNodesChange}
          onBeforeDelete={handleBeforeDelete}
          onNodeClick={(_event, node) => {
            onSelectTable(node.id);
          }}
          onPaneClick={() => {
            onSelectTable(undefined);
          }}
          onNodeDrag={handleNodeDrag}
          onNodeDragStop={handleNodeDragStop}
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

      <ConfirmDialog
        open={Boolean(pendingDeleteTable)}
        onOpenChange={(open) => {
          if (!open) {
            setPendingDeleteTable(null);
          }
        }}
        title={
          pendingDeleteTable ? `Drop table "${pendingDeleteTable.name}"?` : 'Drop table?'
        }
        description={
          pendingDeleteTable
            ? `This permanently deletes "${pendingDeleteTable.name}", all of its rows, and any foreign keys referencing it. This cannot be undone.`
            : undefined
        }
        confirmLabel="Drop table"
        variant="destructive"
        onConfirm={handleConfirmDeleteTable}
      />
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
