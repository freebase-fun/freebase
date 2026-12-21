export const queryKeys = {
  schema: ['schema'] as const,
  tableRows: (tablePath: string, params: Record<string, unknown>) =>
    ['table-rows', tablePath, params] as const,
  files: (params?: Record<string, unknown>) => ['system-files', params ?? {}] as const,
  fileContent: (fileId: string) => ['system-file-content', fileId] as const,
  users: (params?: Record<string, unknown>) => ['system-users', params ?? {}] as const,
  roles: ['system-roles'] as const,
  policies: ['system-policies'] as const,
  rolePolicies: ['system-role-policies'] as const,
  userRoles: (userId?: string) => ['system-user-roles', userId ?? 'all'] as const,
  userPolicies: (userId?: string) => ['system-user-policies', userId ?? 'all'] as const,
  apiTokens: (userId?: string) => ['system-api-tokens', userId ?? 'all'] as const,
  settings: ['system-settings'] as const,
  tableSwitches: ['system-tables'] as const,
  health: ['system-health'] as const,
  authConfig: ['system-auth-config'] as const,
  triggers: ['system-triggers'] as const,
  triggerPresets: ['system-trigger-presets'] as const,
  triggerStats: (window: string = '24h') => ['system-triggers-stats', window] as const,
  triggerStat: (triggerId: string, window: string = '24h') =>
    ['system-trigger-stat', triggerId, window] as const,
  jobs: (triggerId?: string) => ['system-jobs', triggerId ?? 'all'] as const,
  jobsPage: (triggerId: string, params?: Record<string, unknown>) =>
    ['system-jobs', triggerId, params ?? {}] as const,
  failedJobs: (params?: Record<string, unknown>) =>
    ['system-jobs-failed', params ?? {}] as const,
  jobAttempts: (jobId: string) => ['system-job-attempts', jobId] as const,
};
