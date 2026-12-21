import { DataTable, type DataColumn } from '@ds/components/displays/DataTable';
import {
  CollectionControls,
  type CollectionSortField,
  type CollectionSortRule,
} from '@ds/components/inputs/CollectionControls';
import {
  matchesCollectionFilter,
  sortCollection,
} from '@ds/components/inputs/collectionQuery';
import type {
  FilterFieldDefinition,
  FilterGroupValue,
} from '@ds/components/inputs/FilterBuilder';
import { Button } from '@ds/components/primitives/Button';
import { Chip } from '@ds/components/primitives/Chip';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Notice } from '@ds/components/primitives/Notice';
import { Text } from '@ds/components/primitives/Text';
import { Tooltip } from '@ds/components/primitives/Tooltip';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { queryKeys } from '../../api/query-keys';
import { deleteJob, listJobs, retryJob } from '../../api/triggers';
import type { SystemJobRecord } from '../../api/types';
import { useNotificationsStore } from '../../state/notifications-store';
import { formatTriggerDateTime, getJobStatusTone } from '../../utils/webhook-formatters';
import styles from './WebhookDeliveriesCard.module.css';

const JOBS_PAGE_LIMIT = 25;

const JOB_FILTER_FIELDS: readonly FilterFieldDefinition[] = [
  {
    id: 'status',
    label: 'Status',
    type: 'enum',
    operators: ['_eq', '_neq'],
    choices: [
      { label: 'Pending', value: 'pending' },
      { label: 'Running', value: 'running' },
      { label: 'Completed', value: 'completed' },
      { label: 'Failed', value: 'failed' },
    ],
  },
  {
    id: 'event_type',
    label: 'Event',
    type: 'text',
    operators: ['_icontains', '_eq'],
  },
  {
    id: 'last_error',
    label: 'Error',
    type: 'text',
    operators: ['_icontains', '_nempty', '_empty'],
  },
];

const JOB_SORT_FIELDS: readonly CollectionSortField[] = [
  { id: 'created_at', label: 'Created', kind: 'date' },
  { id: 'status', label: 'Status', kind: 'alpha' },
  { id: 'attempts', label: 'Attempts', kind: 'numeric' },
];

export interface WebhookDeliveriesCardProps {
  triggerId: string;
  selectedJobId?: string;
  onSelectJob: (job: SystemJobRecord) => void;
  onJobUpdated?: (job: SystemJobRecord) => void;
  onJobDeleted?: (deletedJobId: string) => void;
}

export function WebhookDeliveriesCard({
  triggerId,
  selectedJobId,
  onSelectJob,
  onJobUpdated,
  onJobDeleted,
}: WebhookDeliveriesCardProps) {
  const queryClient = useQueryClient();

  const [jobSearch, setJobSearch] = useState('');
  const [jobFilters, setJobFilters] = useState<FilterGroupValue | null>(null);
  const [jobSort, setJobSort] = useState<CollectionSortRule | null>({
    fieldId: 'created_at',
    direction: 'desc',
  });
  const [jobCursorStack, setJobCursorStack] = useState<Array<string | null>>([null]);
  const [jobPageIndex, setJobPageIndex] = useState(0);
  const [selectedJobIds, setSelectedJobIds] = useState<Set<string>>(new Set());
  const [jobsActionBusy, setJobsActionBusy] = useState(false);
  const [jobActionError, setJobActionError] = useState<string | null>(null);

  useEffect(() => {
    setJobSearch('');
    setJobFilters(null);
    setJobCursorStack([null]);
    setJobPageIndex(0);
    setSelectedJobIds(new Set());
    setJobActionError(null);
  }, [triggerId]);

  const currentJobCursor = jobCursorStack[jobPageIndex] ?? null;

  const jobsQuery = useQuery({
    queryKey: queryKeys.jobsPage(triggerId, {
      cursor: currentJobCursor ?? 'first',
      limit: JOBS_PAGE_LIMIT,
    }),
    queryFn: () =>
      listJobs({
        triggerId,
        limit: JOBS_PAGE_LIMIT,
        cursor: currentJobCursor,
        count: true,
      }),
  });

  const allJobs = useMemo(() => jobsQuery.data?.data ?? [], [jobsQuery.data]);
  const nextJobCursor = jobsQuery.data?.nextCursor ?? null;
  const totalJobsCount = jobsQuery.data?.total;

  const filteredJobs = useMemo(() => {
    const q = jobSearch.trim().toLowerCase();
    const matched = allJobs.filter((job) => {
      if (!matchesCollectionFilter(job, jobFilters)) {
        return false;
      }
      if (q.length === 0) {
        return true;
      }
      const inEvent = job.event_type.toLowerCase().includes(q);
      const inError = (job.last_error ?? '').toLowerCase().includes(q);
      const inId = job.id.toLowerCase().includes(q);
      const inStatus =
        job.last_status_code !== null && String(job.last_status_code).includes(q);
      return inEvent || inError || inId || inStatus;
    });
    return sortCollection(matched, jobSort, (job, fieldId) => {
      if (fieldId === 'created_at') return new Date(job.created_at).getTime();
      return (job as unknown as Record<string, unknown>)[fieldId];
    });
  }, [allJobs, jobSearch, jobFilters, jobSort]);

  const selectedJobs = useMemo(
    () => filteredJobs.filter((j) => selectedJobIds.has(j.id)),
    [filteredJobs, selectedJobIds],
  );
  const retryableSelectedJobs = useMemo(
    () => selectedJobs.filter((j) => j.status === 'failed' || j.status === 'completed'),
    [selectedJobs],
  );
  const deletableSelectedJobs = useMemo(
    () => selectedJobs.filter((j) => j.status !== 'running'),
    [selectedJobs],
  );

  const syncRelatedQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.jobs(triggerId) }),
      queryClient.invalidateQueries({ queryKey: ['system-jobs-failed'] }),
      queryClient.invalidateQueries({ queryKey: ['system-triggers-stats'] }),
      queryClient.invalidateQueries({
        queryKey: ['system-trigger-stat', triggerId],
      }),
    ]);
  };

  const handleRefresh = async () => {
    await Promise.all([
      jobsQuery.refetch(),
      queryClient.invalidateQueries({ queryKey: ['system-jobs-failed'] }),
      queryClient.invalidateQueries({
        queryKey: ['system-trigger-stat', triggerId],
      }),
    ]);
  };

  const handlePrevJobsPage = () => {
    if (jobPageIndex === 0) return;
    setJobPageIndex((prev) => prev - 1);
    setSelectedJobIds(new Set());
  };

  const handleNextJobsPage = () => {
    if (!nextJobCursor) return;
    setJobCursorStack((prev) => {
      const next = prev.slice(0, jobPageIndex + 1);
      next.push(nextJobCursor);
      return next;
    });
    setJobPageIndex((prev) => prev + 1);
    setSelectedJobIds(new Set());
  };

  const handleRetrySelectedJobs = async () => {
    if (jobsActionBusy || retryableSelectedJobs.length === 0) {
      return;
    }
    const allCompleted = retryableSelectedJobs.every((j) => j.status === 'completed');
    const allFailed = retryableSelectedJobs.every((j) => j.status === 'failed');
    setJobsActionBusy(true);
    setJobActionError(null);
    try {
      const updatedJobs = await Promise.all(
        retryableSelectedJobs.map((job) => retryJob(job.id)),
      );
      await syncRelatedQueries();
      for (const updated of updatedJobs) {
        onJobUpdated?.(updated);
      }
      setSelectedJobIds(new Set());
      const actionNoun = allCompleted ? 'replay' : allFailed ? 'retry' : 'retry/replay';
      useNotificationsStore.getState().pushNotification({
        id: 'job-retry',
        variant: 'info',
        message:
          updatedJobs.length === 1
            ? `Queued ${actionNoun} for job ${updatedJobs[0].id.slice(0, 8)}.`
            : `Queued ${actionNoun} for ${updatedJobs.length} jobs.`,
      });
    } catch (err) {
      setJobActionError(err instanceof Error ? err.message : 'Failed to retry job.');
    } finally {
      setJobsActionBusy(false);
    }
  };

  const handleDeleteSelectedJobs = async () => {
    if (jobsActionBusy || deletableSelectedJobs.length === 0) {
      return;
    }
    setJobsActionBusy(true);
    setJobActionError(null);
    try {
      await Promise.all(deletableSelectedJobs.map((job) => deleteJob(job.id)));
      await syncRelatedQueries();
      for (const job of deletableSelectedJobs) {
        onJobDeleted?.(job.id);
      }
      setSelectedJobIds(new Set());
      useNotificationsStore.getState().pushNotification({
        id: 'job-delete',
        variant: 'info',
        message:
          deletableSelectedJobs.length === 1
            ? `Deleted job ${deletableSelectedJobs[0].id.slice(0, 8)}.`
            : `Deleted ${deletableSelectedJobs.length} jobs.`,
      });
    } catch (err) {
      setJobActionError(err instanceof Error ? err.message : 'Failed to delete job.');
    } finally {
      setJobsActionBusy(false);
    }
  };

  const jobColumns = useMemo<DataColumn<SystemJobRecord>[]>(
    () => [
      {
        key: 'status',
        label: 'Status',
        width: '104px',
        render: (job) => (
          <Chip label={job.status} tone={getJobStatusTone(job.status)} small outlined />
        ),
      },
      {
        key: 'event_type',
        label: 'Event',
        render: (job) => <span className={styles.monoCell}>{job.event_type}</span>,
      },
      {
        key: 'attempts',
        label: 'Attempts',
        width: '84px',
        render: (job) => (
          <span className={styles.monoCell}>
            {job.attempts} / {job.max_attempts}
          </span>
        ),
      },
      {
        key: 'last_status_code',
        label: 'HTTP',
        width: '68px',
        render: (job) => (
          <span className={styles.monoCell}>{job.last_status_code ?? '—'}</span>
        ),
      },
      {
        key: 'last_error',
        label: 'Error',
        render: (job) => (
          <span className={styles.errorCell} title={job.last_error ?? undefined}>
            {job.last_error ?? '—'}
          </span>
        ),
      },
      {
        key: 'created_at',
        label: 'Created',
        width: '148px',
        render: (job) => (
          <span className={styles.mutedCell}>
            {formatTriggerDateTime(job.created_at)}
          </span>
        ),
      },
    ],
    [],
  );

  const allCompleted =
    retryableSelectedJobs.length > 0 &&
    retryableSelectedJobs.every((j) => j.status === 'completed');
  const allFailed =
    retryableSelectedJobs.length > 0 &&
    retryableSelectedJobs.every((j) => j.status === 'failed');
  const retryLabel =
    retryableSelectedJobs.length > 0
      ? allCompleted
        ? `Replay ${retryableSelectedJobs.length} completed ${retryableSelectedJobs.length === 1 ? 'job' : 'jobs'}`
        : allFailed
          ? `Retry ${retryableSelectedJobs.length} failed ${retryableSelectedJobs.length === 1 ? 'job' : 'jobs'}`
          : `Retry / replay ${retryableSelectedJobs.length} selected ${retryableSelectedJobs.length === 1 ? 'job' : 'jobs'}`
      : 'Select failed or completed jobs to retry or replay';

  const deleteLabel =
    deletableSelectedJobs.length > 0
      ? `Delete ${deletableSelectedJobs.length} selected ${deletableSelectedJobs.length === 1 ? 'job' : 'jobs'}`
      : 'Select non-running jobs to delete';

  return (
    <div className={styles.root}>
      {jobsQuery.isError ? (
        <Notice type="danger" title="Failed to load delivery jobs">
          <div className={styles.noticeRow}>
            <p className={styles.noticeText}>
              {jobsQuery.error instanceof Error
                ? jobsQuery.error.message
                : 'Unknown error.'}
            </p>
            <Button
              type="button"
              kind="primary"
              small
              onClick={() => void handleRefresh()}
            >
              Retry
            </Button>
          </div>
        </Notice>
      ) : null}

      {jobActionError ? (
        <Notice type="danger" title="Job action failed">
          <p className={styles.noticeText}>{jobActionError}</p>
        </Notice>
      ) : null}

      <div className={styles.toolbarRow}>
        <div className={styles.toolbarControls}>
          <CollectionControls
            search={{
              value: jobSearch,
              onChange: setJobSearch,
              placeholder: 'Search jobs by event or error…',
              label: 'Search delivery jobs',
            }}
            filter={{
              value: jobFilters,
              fields: JOB_FILTER_FIELDS,
              onChange: setJobFilters,
            }}
            sort={{
              value: jobSort,
              fields: JOB_SORT_FIELDS,
              onChange: setJobSort,
              label: 'Sort jobs',
            }}
          />
        </div>
        <div className={styles.toolbarActions}>
          <Tooltip content="Refresh delivery jobs" side="bottom">
            <IconButton
              icon={jobsQuery.isFetching ? 'loader' : 'refresh-cw'}
              size="sm"
              variant="ghost"
              disabled={jobsQuery.isFetching}
              label="Refresh delivery jobs"
              onClick={() => void handleRefresh()}
            />
          </Tooltip>
          <Tooltip content={retryLabel} side="bottom">
            <IconButton
              icon={jobsActionBusy ? 'loader' : 'rotate-cw'}
              size="sm"
              variant="ghost"
              disabled={retryableSelectedJobs.length === 0 || jobsActionBusy}
              label={retryLabel}
              onClick={() => void handleRetrySelectedJobs()}
            />
          </Tooltip>
          <Tooltip content={deleteLabel} side="bottom">
            <IconButton
              icon="trash-2"
              size="sm"
              variant="ghost"
              disabled={deletableSelectedJobs.length === 0 || jobsActionBusy}
              label={deleteLabel}
              onClick={() => void handleDeleteSelectedJobs()}
            />
          </Tooltip>
        </div>
      </div>

      {jobsQuery.isPending ? (
        <div className={styles.loadingState}>
          <Icon name="loader" size={18} color="var(--fg-muted)" />
          <Text preset="body-sm" color="muted">
            Loading delivery jobs…
          </Text>
        </div>
      ) : (
        <>
          <DataTable<SystemJobRecord>
            selectable
            selectedKeys={selectedJobIds}
            onSelectChange={setSelectedJobIds}
            columns={jobColumns}
            rows={filteredJobs}
            rowKey={(job) => job.id}
            activeRowKey={selectedJobId}
            onRowClick={onSelectJob}
            emptyState={
              <div className={styles.emptyBody}>
                <Text preset="label-base">
                  {allJobs.length === 0
                    ? 'No deliveries yet'
                    : 'No deliveries match the current filter'}
                </Text>
                <Text preset="body-sm" color="muted">
                  {allJobs.length === 0
                    ? 'When this trigger fires, delivery attempts and responses will appear here.'
                    : 'Try clearing the search query or selecting a different status.'}
                </Text>
              </div>
            }
          />
          {allJobs.length > 0 || jobPageIndex > 0 ? (
            <div className={styles.paginationBar}>
              <span className={styles.paginationMeta}>
                Page {jobPageIndex + 1}
                {totalJobsCount !== undefined ? ` · ${totalJobsCount} total` : ''}
              </span>
              <div className={styles.paginationButtons}>
                <Button
                  type="button"
                  kind="info"
                  outlined
                  small
                  disabled={jobPageIndex === 0 || jobsQuery.isFetching}
                  onClick={handlePrevJobsPage}
                >
                  Previous
                </Button>
                <Button
                  type="button"
                  kind="info"
                  outlined
                  small
                  disabled={!nextJobCursor || jobsQuery.isFetching}
                  onClick={handleNextJobsPage}
                >
                  Next
                </Button>
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
