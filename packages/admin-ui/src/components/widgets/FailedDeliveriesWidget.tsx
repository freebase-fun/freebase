import { DataTable, type DataColumn } from '@ds/components/displays/DataTable';
import { Button } from '@ds/components/primitives/Button';
import { Chip } from '@ds/components/primitives/Chip';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Notice } from '@ds/components/primitives/Notice';
import { Text } from '@ds/components/primitives/Text';
import { Tooltip } from '@ds/components/primitives/Tooltip';
import { ModuleWorkspace } from '@ds/components/widgets/ModuleWorkspace';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { queryKeys } from '../../api/query-keys';
import {
  deleteJob,
  deleteJobs,
  listJobs,
  retryJob,
  retryJobsByIds,
} from '../../api/triggers';
import type { SystemJobRecord, SystemTriggerRecord } from '../../api/types';
import { useNotificationsStore } from '../../state/notifications-store';
import { formatTriggerDateTime } from './WebhooksWorkspaceWidget';
import styles from './FailedDeliveriesWidget.module.css';

const PAGE_LIMIT = 25;

export interface FailedDeliveriesWidgetProps {
  triggers: readonly SystemTriggerRecord[];
  activeJobId?: string;
  onSelectJob: (job: SystemJobRecord) => void;
  onJobUpdated?: (job: SystemJobRecord) => void;
  onJobDeleted?: (deletedJobId: string) => void;
}

export function FailedDeliveriesWidget({
  triggers,
  activeJobId,
  onSelectJob,
  onJobUpdated,
  onJobDeleted,
}: FailedDeliveriesWidgetProps) {
  const queryClient = useQueryClient();

  const [cursorStack, setCursorStack] = useState<Array<string | null>>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);

  const currentCursor = cursorStack[pageIndex] ?? null;

  const failedJobsQuery = useQuery({
    queryKey: queryKeys.failedJobs({
      cursor: currentCursor ?? 'first',
      limit: PAGE_LIMIT,
    }),
    queryFn: () =>
      listJobs({
        status: 'failed',
        limit: PAGE_LIMIT,
        cursor: currentCursor,
        count: true,
      }),
  });

  const triggerNameMap = useMemo(
    () => new Map(triggers.map((t) => [t.id, t.name])),
    [triggers],
  );

  const rows = useMemo(() => failedJobsQuery.data?.data ?? [], [failedJobsQuery.data]);
  const nextCursor = failedJobsQuery.data?.nextCursor ?? null;
  const totalCount = failedJobsQuery.data?.total;

  const invalidateAfterMutation = async (triggerIds: Iterable<string>) => {
    await queryClient.invalidateQueries({ queryKey: ['system-jobs-failed'] });
    await queryClient.invalidateQueries({ queryKey: ['system-triggers-stats'] });
    for (const tid of new Set(triggerIds)) {
      await queryClient.invalidateQueries({ queryKey: queryKeys.jobs(tid) });
      await queryClient.invalidateQueries({ queryKey: ['system-trigger-stat', tid] });
    }
  };

  const handleRetrySingle = async (job: SystemJobRecord) => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const updated = await retryJob(job.id);
      await invalidateAfterMutation([job.trigger_id]);
      onJobUpdated?.(updated);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(job.id);
        return next;
      });
      useNotificationsStore.getState().pushNotification({
        id: 'failed-job-retry',
        variant: 'info',
        message: `Queued retry for job ${job.id.slice(0, 8)}.`,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to retry job.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSingle = async (job: SystemJobRecord) => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await deleteJob(job.id);
      await invalidateAfterMutation([job.trigger_id]);
      onJobDeleted?.(job.id);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(job.id);
        return next;
      });
      useNotificationsStore.getState().pushNotification({
        id: 'failed-job-delete',
        variant: 'info',
        message: `Deleted job ${job.id.slice(0, 8)}.`,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete job.');
    } finally {
      setBusy(false);
    }
  };

  const selectedJobs = useMemo(
    () => rows.filter((j) => selectedIds.has(j.id)),
    [rows, selectedIds],
  );

  const handleBulkRetry = async () => {
    if (busy || selectedJobs.length === 0) return;
    setBusy(true);
    setActionError(null);
    try {
      const updatedJobs = await retryJobsByIds(selectedJobs.map((j) => j.id));
      await invalidateAfterMutation(selectedJobs.map((j) => j.trigger_id));
      for (const updated of updatedJobs) {
        onJobUpdated?.(updated);
      }
      setSelectedIds(new Set());
      useNotificationsStore.getState().pushNotification({
        id: 'failed-jobs-bulk-retry',
        variant: 'info',
        message:
          updatedJobs.length === 1
            ? `Queued retry for job ${updatedJobs[0].id.slice(0, 8)}.`
            : `Queued retries for ${updatedJobs.length} failed jobs.`,
      });
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to retry selected jobs.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleBulkDelete = async () => {
    if (busy || selectedJobs.length === 0) return;
    setBusy(true);
    setActionError(null);
    try {
      await deleteJobs(selectedJobs.map((j) => j.id));
      await invalidateAfterMutation(selectedJobs.map((j) => j.trigger_id));
      for (const job of selectedJobs) {
        onJobDeleted?.(job.id);
      }
      setSelectedIds(new Set());
      useNotificationsStore.getState().pushNotification({
        id: 'failed-jobs-bulk-delete',
        variant: 'info',
        message:
          selectedJobs.length === 1
            ? `Deleted job ${selectedJobs[0].id.slice(0, 8)}.`
            : `Deleted ${selectedJobs.length} failed jobs.`,
      });
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to delete selected jobs.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handlePrevPage = () => {
    if (pageIndex === 0) return;
    setPageIndex((prev) => prev - 1);
    setSelectedIds(new Set());
  };

  const handleNextPage = () => {
    if (!nextCursor) return;
    setCursorStack((prev) => {
      const next = prev.slice(0, pageIndex + 1);
      next.push(nextCursor);
      return next;
    });
    setPageIndex((prev) => prev + 1);
    setSelectedIds(new Set());
  };

  const columns = useMemo<DataColumn<SystemJobRecord>[]>(
    () => [
      {
        key: 'trigger_id',
        label: 'Trigger',
        render: (job) => {
          const name = triggerNameMap.get(job.trigger_id);
          return (
            <span className={styles.triggerName} title={name ?? job.trigger_id}>
              {name ?? job.trigger_id.slice(0, 8)}
            </span>
          );
        },
      },
      {
        key: 'event_type',
        label: 'Event',
        render: (job) => <span className={styles.monoCell}>{job.event_type}</span>,
      },
      {
        key: 'attempts',
        label: 'Attempts',
        width: '96px',
        render: (job) => (
          <span className={styles.monoCell}>
            {job.attempts} / {job.max_attempts}
          </span>
        ),
      },
      {
        key: 'last_error',
        label: 'Last Status / Error',
        render: (job) => (
          <div className={styles.statusErrorCell}>
            {job.last_status_code !== null ? (
              <Chip label={String(job.last_status_code)} tone="danger" small outlined />
            ) : null}
            <span className={styles.errorText} title={job.last_error ?? undefined}>
              {job.last_error ?? '—'}
            </span>
          </div>
        ),
      },
      {
        key: 'created_at',
        label: 'Created',
        width: '160px',
        render: (job) => (
          <span className={styles.mutedCell}>
            {formatTriggerDateTime(job.created_at)}
          </span>
        ),
      },
      {
        key: 'actions',
        label: 'Actions',
        width: '96px',
        render: (job) => (
          <div className={styles.rowActions} onClick={(e) => e.stopPropagation()}>
            <Tooltip content="Retry job" side="bottom">
              <IconButton
                icon="rotate-cw"
                size="sm"
                variant="ghost"
                disabled={busy}
                label={`Retry job ${job.id.slice(0, 8)}`}
                onClick={() => void handleRetrySingle(job)}
              />
            </Tooltip>
            <Tooltip content="Delete job" side="bottom">
              <IconButton
                icon="trash-2"
                size="sm"
                variant="ghost"
                disabled={busy}
                label={`Delete job ${job.id.slice(0, 8)}`}
                onClick={() => void handleDeleteSingle(job)}
              />
            </Tooltip>
          </div>
        ),
      },
    ],
    [triggerNameMap, busy],
  );

  const countLabel =
    totalCount !== undefined
      ? `${totalCount} failed ${totalCount === 1 ? 'delivery' : 'deliveries'}`
      : `${rows.length} shown`;

  const headerActions = (
    <>
      <Button
        type="button"
        kind="info"
        outlined
        small
        disabled={selectedJobs.length === 0 || busy}
        onClick={() => void handleBulkRetry()}
      >
        Retry Selected{selectedJobs.length > 0 ? ` (${selectedJobs.length})` : ''}
      </Button>
      <Button
        type="button"
        kind="danger"
        outlined
        small
        disabled={selectedJobs.length === 0 || busy}
        onClick={() => setBulkDeleteOpen(true)}
      >
        Delete Selected{selectedJobs.length > 0 ? ` (${selectedJobs.length})` : ''}
      </Button>
      <Tooltip content="Refresh failed deliveries" side="bottom">
        <IconButton
          icon={failedJobsQuery.isFetching ? 'loader' : 'rotate-cw'}
          size="sm"
          variant="ghost"
          disabled={failedJobsQuery.isFetching}
          label="Refresh failed deliveries"
          onClick={() => {
            void Promise.all([
              failedJobsQuery.refetch(),
              queryClient.invalidateQueries({ queryKey: ['system-jobs-failed'] }),
            ]);
          }}
        />
      </Tooltip>
    </>
  );

  const isBleedTable = !failedJobsQuery.isPending && rows.length > 0;

  return (
    <div className={styles.workspace}>
      <ModuleWorkspace
        layout={isBleedTable ? 'bleed' : 'padded'}
        title="Failed Deliveries"
        count={countLabel}
        actions={headerActions}
      >
        {failedJobsQuery.isError ? (
          <div className={styles.noticeWrap}>
            <Notice type="danger" title="Failed to load failed deliveries">
              <Text preset="body-sm">
                {failedJobsQuery.error instanceof Error
                  ? failedJobsQuery.error.message
                  : 'Unknown error.'}
              </Text>
            </Notice>
          </div>
        ) : null}

        {actionError ? (
          <div className={styles.noticeWrap}>
            <Notice type="danger" title="Action failed">
              <Text preset="body-sm">{actionError}</Text>
            </Notice>
          </div>
        ) : null}

        {failedJobsQuery.isPending ? (
          <div className={styles.emptyState}>
            <Icon name="loader" size={22} color="var(--fg-muted)" />
            <Text preset="body-sm" color="muted">
              Loading failed deliveries…
            </Text>
          </div>
        ) : rows.length === 0 ? (
          <div className={styles.emptyState}>
            <span className={styles.emptyIconCircle} aria-hidden>
              <Icon name="check" size={22} color="var(--fg-muted)" />
            </span>
            <Text preset="label-base">No failed deliveries</Text>
            <Text preset="body-sm" color="muted">
              All webhook deliveries across your triggers are healthy.
            </Text>
          </div>
        ) : (
          <>
            <DataTable<SystemJobRecord>
              selectable
              selectedKeys={selectedIds}
              onSelectChange={setSelectedIds}
              columns={columns}
              rows={rows}
              rowKey={(job) => job.id}
              activeRowKey={activeJobId}
              onRowClick={onSelectJob}
            />
            <div className={styles.paginationBar}>
              <span className={styles.paginationMeta}>
                Page {pageIndex + 1}
                {totalCount !== undefined ? ` · ${totalCount} total` : ''}
              </span>
              <div className={styles.paginationButtons}>
                <Button
                  type="button"
                  kind="info"
                  outlined
                  small
                  disabled={pageIndex === 0 || failedJobsQuery.isFetching}
                  onClick={handlePrevPage}
                >
                  Previous
                </Button>
                <Button
                  type="button"
                  kind="info"
                  outlined
                  small
                  disabled={!nextCursor || failedJobsQuery.isFetching}
                  onClick={handleNextPage}
                >
                  Next
                </Button>
              </div>
            </div>
          </>
        )}
      </ModuleWorkspace>

      <ConfirmDialog
        open={bulkDeleteOpen}
        onOpenChange={setBulkDeleteOpen}
        title={`Delete ${selectedJobs.length} failed ${selectedJobs.length === 1 ? 'delivery' : 'deliveries'}?`}
        description="Permanently delete the selected failed delivery jobs and their attempt logs? This cannot be undone."
        confirmLabel={`Delete ${selectedJobs.length} ${selectedJobs.length === 1 ? 'job' : 'jobs'}`}
        variant="destructive"
        onConfirm={handleBulkDelete}
      />
    </div>
  );
}
