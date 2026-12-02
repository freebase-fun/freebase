import * as dagre from '@dagrejs/dagre';
import { Button } from '@ds/components/primitives/Button';
import { Dialog } from '@ds/components/primitives/Dialog';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Input } from '@ds/components/primitives/Input';
import { Notice } from '@ds/components/primitives/Notice';
import { Spinner } from '@ds/components/primitives/Spinner';
import { ErdTableWidget, type ErdColumnDef } from '@ds/components/widgets/ErdTableWidget';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { refreshSchema, renameTable } from '../../api/schema';
import type { ManagedColumnMetadata, ManagedTableMetadata } from '../../api/types';
import { useUiStore, type NodePosition } from '../../state/ui-store';
import styles from './SchemaCanvasWidget.module.css';

const EXTENSIBLE_SYSTEM_TABLES = new Set([
  'system_users',
  'system_files',
  'system_roles',
]);

const NODE_WIDTH = 486;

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

type ErdTableNodeData = {
  table: ManagedTableMetadata;
  erdColumns: ErdColumnDef[];
  isSelected: boolean;
  onOpenTableData: (tableName: string) => void;
  onOpenAddColumn: (table: ManagedTableMetadata) => void;
  onOpenRenameTable: (table: ManagedTableMetadata) => void;
};

type ErdTableFlowNode = Node<ErdTableNodeData, 'erdTable'>;

function ErdTableNode({ data, selected }: NodeProps<ErdTableFlowNode>) {
  const isHighlighted = selected || data.isSelected;
  const canEditColumns = canTableModifyColumns(data.table);
  const canRename = !data.table.isSystem && !data.table.isView;

  return (
    <div className={styles.nodeShell}>
      <ErdTableWidget
        name={data.table.name}
        initialColumns={data.erdColumns}
        readOnly
        selected={isHighlighted}
        headerActions={
          <div className={styles.headerActionsGroup} onClick={(e) => e.stopPropagation()}>
            {canEditColumns ? (
              <IconButton
                icon="plus"
                size="sm"
                variant="ghost"
                label={`Add column to ${data.table.name}`}
                onClick={() => data.onOpenAddColumn(data.table)}
              />
            ) : null}
            {canRename ? (
              <IconButton
                icon="edit-2"
                size="sm"
                variant="ghost"
                label={`Rename ${data.table.name}`}
                onClick={() => data.onOpenRenameTable(data.table)}
              />
            ) : null}
            <IconButton
              icon="external-link"
              size="sm"
              variant="ghost"
              label={`View data for ${data.table.name}`}
              onClick={() => data.onOpenTableData(data.table.name)}
            />
          </div>
        }
        renderRowHandles={(col) => (
          <>
            <Handle
              type="target"
              position={Position.Left}
              id={col.name}
              className={styles.rowHandle}
            />
            <Handle
              type="source"
              position={Position.Right}
              id={col.name}
              className={styles.rowHandle}
            />
          </>
        )}
      />
    </div>
  );
}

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
  onOpenAddColumnModal: (table: ManagedTableMetadata) => void;
  onOpenRelationshipModal: (sourceTable?: string, targetTable?: string) => void;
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
  onOpenAddColumnModal,
  onOpenRelationshipModal,
  onSchemaChanged,
}: SchemaCanvasWidgetProps) {
  const reactFlow = useReactFlow();
  const erdPositions = useUiStore((s) => s.erdPositions);
  const setErdPosition = useUiStore((s) => s.setErdPosition);
  const setErdPositions = useUiStore((s) => s.setErdPositions);
  const renameErdPosition = useUiStore((s) => s.renameErdPosition);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const [canvasSearch, setCanvasSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const [renamingTable, setRenamingTable] = useState<ManagedTableMetadata | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  // Press `?` anywhere outside dialogs, popovers, or editable fields to focus canvas search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }
      if (
        document.querySelector('[role="dialog"]') ||
        document.querySelector('[data-ds-popover-panel="true"]')
      ) {
        return;
      }
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement ||
        (active instanceof HTMLElement &&
          (active.isContentEditable || active.getAttribute('contenteditable') === 'true'))
      ) {
        return;
      }
      e.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const filteredTables = useMemo(() => {
    const q = canvasSearch.trim().toLowerCase();
    if (!q) {
      return visibleTables;
    }
    return visibleTables.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.columns.some((c) => c.name.toLowerCase().includes(q)),
    );
  }, [visibleTables, canvasSearch]);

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
        const strokeColor = highlighted ? 'var(--semantic-primary)' : 'var(--fg-subdued)';

        result.push({
          id: `fk-${table.name}-${fk.constraintName}`,
          type: 'smoothstep',
          source: table.name,
          ...(sourceCol && sourceCols.has(sourceCol) ? { sourceHandle: sourceCol } : {}),
          target: targetTable.name,
          ...(targetCol && targetCols.has(targetCol) ? { targetHandle: targetCol } : {}),
          zIndex: highlighted ? 10 : 1,
          style: {
            stroke: strokeColor,
            strokeWidth: highlighted ? 2.2 : 1.5,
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
            const strokeColor = highlighted
              ? 'var(--semantic-primary)'
              : 'var(--fg-subdued)';

            result.push({
              id: `poly-${table.name}-${rel.name}-${targetTable.name}`,
              type: 'smoothstep',
              source: table.name,
              ...(sourceCols.has(rel.keyColumn) ? { sourceHandle: rel.keyColumn } : {}),
              target: targetTable.name,
              ...(targetPk && targetCols.has(targetPk) ? { targetHandle: targetPk } : {}),
              label: rel.name,
              zIndex: highlighted ? 10 : 1,
              style: {
                stroke: strokeColor,
                strokeWidth: highlighted ? 2 : 1.4,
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

  const handleOpenRenameModal = useCallback((table: ManagedTableMetadata) => {
    setRenamingTable(table);
    setRenameDraft(table.name);
    setRenameError(null);
    setRenameBusy(false);
  }, []);

  const handleSubmitRename = async () => {
    if (!renamingTable || renameBusy) {
      return;
    }
    const oldName = renamingTable.name;
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      return;
    }
    if (trimmed === oldName) {
      setRenamingTable(null);
      return;
    }

    setRenameBusy(true);
    setRenameError(null);
    try {
      const updated = await renameTable(oldName, trimmed);
      renameErdPosition(oldName, updated.name);
      await onSchemaChanged();
      if (selectedTable === oldName) {
        onSelectTable(updated.name);
      }
      setRenamingTable(null);
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : 'Failed to rename table.');
    } finally {
      setRenameBusy(false);
    }
  };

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
        : { x: (index % 3) * 560, y: Math.floor(index / 3) * 380 };
      return {
        id: table.name,
        type: 'erdTable',
        position: pos,
        selected: selectedTable === table.name,
        data: {
          table,
          erdColumns: buildErdColumns(table),
          isSelected: selectedTable === table.name,
          onOpenTableData,
          onOpenAddColumn: onOpenAddColumnModal,
          onOpenRenameTable: handleOpenRenameModal,
        },
      };
    });
  }, [
    filteredTables,
    resolvedPositions,
    selectedTable,
    onOpenTableData,
    onOpenAddColumnModal,
    handleOpenRenameModal,
  ]);

  const [nodes, setNodes, onNodesChange] = useNodesState<ErdTableFlowNode>(computedNodes);

  useEffect(() => {
    setNodes(computedNodes);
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
    setBannerError(null);
    try {
      await refreshSchema();
      await onSchemaChanged();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to refresh schema.');
    } finally {
      setRefreshing(false);
    }
  };

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (connection.source && connection.target) {
        onOpenRelationshipModal(connection.source, connection.target);
      }
    },
    [onOpenRelationshipModal],
  );

  return (
    <div className={styles.root}>
      {/* Top Toolbar */}
      <div className={styles.toolbar}>
        <div className={styles.searchWrap}>
          <Input
            ref={searchInputRef}
            small
            value={canvasSearch}
            placeholder="? to search"
            aria-label="Filter schema tables"
            prefix={<Icon name="search" size={14} />}
            suffix={
              canvasSearch ? (
                <button
                  type="button"
                  className={styles.clearSearchBtn}
                  aria-label="Clear search"
                  onClick={() => setCanvasSearch('')}
                >
                  <Icon name="x" size={12} />
                </button>
              ) : undefined
            }
            onChange={(e) => setCanvasSearch(e.target.value)}
          />
        </div>

        <div className={styles.toolbarActions}>
          <Button
            kind="info"
            outlined
            small
            disabled={filteredTables.length === 0}
            onClick={handleAutoLayout}
          >
            <span className={styles.btnInline}>
              <Icon name="layout-dashboard" size={13} />
              <span>Auto-layout</span>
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
              <span>+ Link Tables</span>
            </span>
          </Button>

          <Button kind="primary" small onClick={onOpenCreateTableModal}>
            <span className={styles.btnInline}>
              <Icon name="plus" size={13} />
              <span>+ New Table</span>
            </span>
          </Button>
        </div>
      </div>

      {/* Schema Load Error Banner (when cached tables exist) */}
      {loadError && filteredTables.length > 0 ? (
        <div className={styles.bannerArea}>
          <Notice type="danger" title="Failed to load schema">
            <div className={styles.bannerRow}>
              <p className={styles.bannerText}>{loadError}</p>
              {onRetry ? (
                <Button kind="primary" small onClick={onRetry}>
                  Retry
                </Button>
              ) : null}
            </div>
          </Notice>
        </div>
      ) : null}

      {/* Dismissible Server Error Banner */}
      {bannerError ? (
        <div className={styles.bannerArea}>
          <Notice type="danger" title="Schema update failed">
            <div className={styles.bannerRow}>
              <p className={styles.bannerText}>{bannerError}</p>
              <IconButton
                icon="x"
                size="sm"
                variant="ghost"
                label="Dismiss schema error"
                onClick={() => setBannerError(null)}
              />
            </div>
          </Notice>
        </div>
      ) : null}

      {/* React Flow Canvas */}
      <div className={styles.canvasArea}>
        {isLoading ? (
          <div className={styles.emptyOverlay}>
            <Spinner size={28} label="Loading schema" />
          </div>
        ) : loadError && filteredTables.length === 0 ? (
          <div className={styles.emptyOverlay}>
            <div className={styles.emptyCard}>
              <Notice type="danger" title="Failed to load schema">
                <p className={styles.bannerText}>{loadError}</p>
              </Notice>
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
              <p className={styles.emptyTitle}>
                {canvasSearch.trim() ? 'No matching tables' : 'No user tables yet'}
              </p>
              <p className={styles.emptyDesc}>
                {canvasSearch.trim()
                  ? `No tables or columns matched "${canvasSearch}".`
                  : 'Create your first table or switch to "All (+ System)" in the sidebar to inspect built-in tables.'}
              </p>
              {!canvasSearch.trim() ? (
                <Button kind="primary" small onClick={onOpenCreateTableModal}>
                  <span className={styles.btnInline}>
                    <Icon name="plus" size={13} />
                    <span>+ New Table</span>
                  </span>
                </Button>
              ) : null}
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

      {/* Clean Rename Table Modal */}
      <Dialog
        open={renamingTable !== null}
        portal
        maxWidth="420px"
        preventClose={renameBusy}
        onOpenChange={
          renameBusy
            ? undefined
            : (open) => {
                if (!open) {
                  setRenamingTable(null);
                }
              }
        }
        title={renamingTable ? `Rename table "${renamingTable.name}"` : 'Rename table'}
        actions={
          <>
            <Button
              kind="info"
              outlined
              small
              disabled={renameBusy}
              onClick={() => setRenamingTable(null)}
            >
              Cancel
            </Button>
            <Button
              kind="primary"
              small
              disabled={renameBusy || renameDraft.trim().length === 0}
              onClick={() => void handleSubmitRename()}
            >
              {renameBusy ? 'Renaming…' : 'Rename table'}
            </Button>
          </>
        }
      >
        <div className={styles.dialogBody}>
          {renameError ? (
            <Notice type="danger" title="Could not rename table">
              <p className={styles.bannerText}>{renameError}</p>
            </Notice>
          ) : null}
          <div className={styles.fieldGroup}>
            <span className={styles.fieldLabel}>New table name</span>
            <Input
              value={renameDraft}
              placeholder="e.g. customer_orders"
              aria-label="New table name"
              disabled={renameBusy}
              autoFocus
              onChange={(e) => setRenameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSubmitRename();
                }
              }}
            />
          </div>
        </div>
      </Dialog>
    </div>
  );
}

export function SchemaCanvasWidget(props: SchemaCanvasWidgetProps) {
  return (
    <ReactFlowProvider>
      <SchemaCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
