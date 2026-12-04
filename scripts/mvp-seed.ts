import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFreebaseServer } from '../packages/server/src/app.js';
import { signAccessToken } from '../packages/server/src/system-access/jwt.js';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');

const SAFE_LOCAL_DB_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'postgres']);

function loadDotEnvFile(): Record<string, string> {
  const envPath = path.join(repoRoot, '.env');
  const parsed: Record<string, string> = {};
  if (!fs.existsSync(envPath)) {
    return parsed;
  }
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    const val = trimmed
      .slice(eqIndex + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '');
    parsed[key] = val;
  }
  return parsed;
}

function assertSafeLocalDatabaseTarget(
  databaseUrl: string | undefined,
  nodeEnv: string | undefined,
  allowRemote: boolean,
): void {
  if (nodeEnv === 'production') {
    throw new Error(
      'Refusing to run mvp-seed when NODE_ENV=production. Use a local dev database.',
    );
  }
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set.');
  }
  if (allowRemote) {
    return;
  }
  let hostname: string;
  try {
    hostname = new URL(databaseUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    throw new Error('Invalid DATABASE_URL format.');
  }
  if (!SAFE_LOCAL_DB_HOSTS.has(hostname)) {
    throw new Error(
      `Refusing to run mvp-seed against non-local host "${hostname}". Pass --allow-remote-dev-seed only if intentional.`,
    );
  }
}

interface SeedSpec {
  admin: { email: string; password: string };
  users: Array<{
    email: string;
    password?: string;
    kind: 'human' | 'ai';
    is_admin: boolean;
    roles: string[];
    mintTokenName?: string;
  }>;
  roles: Array<{ name: string; description: string }>;
  policies: Array<{
    name: string;
    description: string;
    attachToRole: string;
    rules: Array<Record<string, unknown>>;
  }>;
  tables: Array<Record<string, unknown> & { name: string }>;
  relationships: Array<
    Record<string, unknown> & {
      kind: string;
      name?: string;
      sourceTable?: string;
      sourceColumn?: string;
      junctionTable?: string;
    }
  >;
  seedData: {
    workspaces: Array<{ name: string; slug: string; status: string }>;
    tags: Array<{ label: string }>;
    tasks: Array<{
      title: string;
      status: string;
      priority: number;
      workspaceSlug: string;
      assigneeEmail: string;
      tagLabels?: string[];
      notes: string | null;
    }>;
    activityNotes?: Array<{
      body: string;
      authorEmail: string;
      subjectKind: 'workspace' | 'task';
      workspaceSlug?: string;
      taskTitle?: string;
      attachmentFilename?: string;
    }>;
  };
  files: Array<{
    filename: string;
    mimeType: string;
    title: string;
    encoding: 'utf8' | 'base64';
    content: string;
  }>;
}

async function apiJson<T>(
  baseUrl: string,
  routePath: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${routePath}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(
      `${options.method ?? 'GET'} ${routePath} failed (${res.status}): ${text}`,
    );
  }
  return (await res.json()) as T;
}

async function notifyRunningDevServer(token: string, port: string): Promise<void> {
  try {
    await fetch(`http://localhost:${port}/system/schema/refresh`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Dev server is not running — safe to ignore
  }
}

export async function runMvpSeedCommand(
  command: 'seed' | 'wipe',
  options: { env?: NodeJS.ProcessEnv; allowRemote?: boolean } = {},
): Promise<void> {
  const specPath = path.join(scriptDir, 'mvp-seed.json');
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8')) as SeedSpec;
  const fileEnv = options.env ? {} : loadDotEnvFile();
  const inputEnv = options.env ?? process.env;

  const effectiveDbUrl = inputEnv.DATABASE_URL ?? fileEnv.DATABASE_URL;
  const effectiveNodeEnv = inputEnv.NODE_ENV ?? fileEnv.NODE_ENV;
  assertSafeLocalDatabaseTarget(
    effectiveDbUrl,
    effectiveNodeEnv,
    options.allowRemote ?? false,
  );

  const trimmedStorage =
    (inputEnv.STORAGE_LOCAL_DIR ?? fileEnv.STORAGE_LOCAL_DIR)?.trim() ?? '';
  const rawStorageDir = trimmedStorage.length > 0 ? trimmedStorage : './storage';
  const resolvedStorageDir = path.isAbsolute(rawStorageDir)
    ? rawStorageDir
    : path.resolve(repoRoot, rawStorageDir);

  const mergedEnv: NodeJS.ProcessEnv = {
    ...fileEnv,
    ...inputEnv,
    STORAGE_LOCAL_DIR: resolvedStorageDir,
    BOOTSTRAP_OPEN_ACCESS: 'false',
    TRIGGERS_WORKER_ENABLED: 'false',
    LOG_REQUESTS: 'false',
  };

  const server = await createFreebaseServer({
    env: mergedEnv,
    authResolver: {
      resolveActor: () => ({
        userId: null,
        isAdmin: true,
        roleIds: [],
        userKind: 'human',
      }),
    },
  });

  try {
    const port = await server.start(0);
    const baseUrl = `http://127.0.0.1:${port}`;
    const devPort = inputEnv.PORT ?? fileEnv.PORT ?? '3000';

    const usersCheck = await apiJson<{
      data: Array<{ id: string; email: string | null }>;
    }>(baseUrl, '/system/users?limit=100');
    let adminUserId = usersCheck.data.find(
      (u) => u.email?.toLowerCase() === spec.admin.email.toLowerCase(),
    )?.id;
    let createdNewAdmin = false;

    if (!adminUserId) {
      const createdAdmin = await apiJson<{ data: { id: string } }>(
        baseUrl,
        '/system/users',
        {
          method: 'POST',
          body: {
            email: spec.admin.email.toLowerCase(),
            password: spec.admin.password,
            kind: 'human',
            is_admin: true,
            status: 'active',
          },
        },
      );
      adminUserId = createdAdmin.data.id;
      createdNewAdmin = true;
    }

    const refreshTokenJwt = signAccessToken(adminUserId, server.config.jwtSecret, 60);

    if (command === 'wipe') {
      const schemaRes = await apiJson<{
        data: { tables: Array<{ name: string }> };
      }>(baseUrl, '/system/schema');
      const existingTables = new Set(schemaRes.data.tables.map((t) => t.name));

      const dropOrder = [
        ...spec.relationships
          .map((r) => r.junctionTable)
          .filter((n): n is string => Boolean(n)),
        ...[...spec.tables].reverse().map((t) => t.name),
      ];

      for (const tableName of dropOrder) {
        if (existingTables.has(tableName)) {
          await apiJson(
            baseUrl,
            `/system/schema/tables/${encodeURIComponent(tableName)}?confirmDelete=true&cascade=true`,
            { method: 'DELETE' },
          );
        }
      }

      const filesList = await apiJson<{
        data: Array<{ id: string; original_filename: string }>;
      }>(baseUrl, '/system/files?limit=100');
      const seedFilenames = new Set(spec.files.map((f) => f.filename));
      for (const fileRow of filesList.data) {
        if (seedFilenames.has(fileRow.original_filename)) {
          await apiJson(baseUrl, `/system/files/${fileRow.id}`, {
            method: 'DELETE',
          });
        }
      }

      const policiesList = await apiJson<{
        data: Array<{ id: string; name: string }>;
      }>(baseUrl, '/system/policies?limit=100');
      const seedPolicyNames = new Set(spec.policies.map((p) => p.name));
      for (const pol of policiesList.data) {
        if (seedPolicyNames.has(pol.name)) {
          await apiJson(baseUrl, `/system/policies/${pol.id}`, {
            method: 'DELETE',
          });
        }
      }

      const remainingRolePolicies = await apiJson<{
        data: Array<{ role_id: string }>;
      }>(baseUrl, '/system/role_policies?limit=100');
      const rolesWithPolicies = new Set(
        remainingRolePolicies.data.map((rp) => rp.role_id),
      );

      const rolesList = await apiJson<{
        data: Array<{ id: string; name: string }>;
      }>(baseUrl, '/system/roles?limit=100');
      const seedRoleNames = new Set(
        spec.roles.map((r) => r.name).filter((n) => n !== 'public'),
      );
      for (const role of rolesList.data) {
        if (seedRoleNames.has(role.name) && !rolesWithPolicies.has(role.id)) {
          await apiJson(baseUrl, `/system/roles/${role.id}`, {
            method: 'DELETE',
          });
        }
      }

      const usersList = await apiJson<{
        data: Array<{ id: string; email: string | null }>;
      }>(baseUrl, '/system/users?limit=100');
      const seedUserEmails = new Set(spec.users.map((u) => u.email.toLowerCase()));
      for (const usr of usersList.data) {
        if (usr.email && seedUserEmails.has(usr.email.toLowerCase())) {
          await apiJson(baseUrl, `/system/users/${usr.id}`, {
            method: 'DELETE',
          });
        }
      }

      await notifyRunningDevServer(refreshTokenJwt, devPort);
      process.stdout.write(
        '[mvp-seed] Wiped MVP seed tables, files, policies, roles, and seed users.\n',
      );
      return;
    }

    // 1. Ensure roles
    const existingRolesRes = await apiJson<{
      data: Array<{ id: string; name: string }>;
    }>(baseUrl, '/system/roles?limit=100');
    const roleMap = new Map(existingRolesRes.data.map((r) => [r.name, r.id]));

    for (const roleSpec of spec.roles) {
      if (!roleMap.has(roleSpec.name)) {
        const created = await apiJson<{ data: { id: string; name: string } }>(
          baseUrl,
          '/system/roles',
          { method: 'POST', body: roleSpec },
        );
        roleMap.set(created.data.name, created.data.id);
      }
    }

    // 2. Ensure users & role assignments
    const existingUsersRes = await apiJson<{
      data: Array<{ id: string; email: string | null }>;
    }>(baseUrl, '/system/users?limit=100');
    const userMap = new Map(
      existingUsersRes.data
        .filter((u): u is { id: string; email: string } => Boolean(u.email))
        .map((u) => [u.email.toLowerCase(), u.id]),
    );

    const existingUserRoles = await apiJson<{
      data: Array<{ user_id: string; role_id: string }>;
    }>(baseUrl, '/system/user_roles?limit=100');

    for (const userSpec of spec.users) {
      let userId = userMap.get(userSpec.email.toLowerCase());
      if (!userId) {
        const created = await apiJson<{ data: { id: string } }>(
          baseUrl,
          '/system/users',
          {
            method: 'POST',
            body: {
              email: userSpec.email,
              ...(userSpec.password ? { password: userSpec.password } : {}),
              kind: userSpec.kind,
              is_admin: userSpec.is_admin,
            },
          },
        );
        userId = created.data.id;
        userMap.set(userSpec.email.toLowerCase(), userId);
      }

      for (const roleName of userSpec.roles) {
        const roleId = roleMap.get(roleName);
        if (!roleId) {
          continue;
        }
        const alreadyAssigned = existingUserRoles.data.some(
          (ur) => ur.user_id === userId && ur.role_id === roleId,
        );
        if (!alreadyAssigned) {
          await apiJson(baseUrl, '/system/user_roles', {
            method: 'POST',
            body: { user_id: userId, role_id: roleId },
          });
        }
      }

      if (userSpec.mintTokenName) {
        const existingTokens = await apiJson<{
          data: Array<{ name: string; user_id: string }>;
        }>(baseUrl, '/system/api_tokens?limit=100');
        const hasToken = existingTokens.data.some(
          (t) => t.user_id === userId && t.name === userSpec.mintTokenName,
        );
        if (!hasToken) {
          await apiJson(baseUrl, '/system/api_tokens', {
            method: 'POST',
            body: { user_id: userId, name: userSpec.mintTokenName },
          });
        }
      }
    }

    // 3. Ensure tables & relationships
    const schemaSnap = await apiJson<{
      data: {
        tables: Array<{
          name: string;
          columns: Array<{ name: string }>;
        }>;
      };
    }>(baseUrl, '/system/schema');
    const tableByName = new Map(schemaSnap.data.tables.map((t) => [t.name, t]));

    for (const tableSpec of spec.tables) {
      if (!tableByName.has(tableSpec.name)) {
        await apiJson(baseUrl, '/system/schema/tables', {
          method: 'POST',
          body: tableSpec,
        });
      }
    }

    const refreshedSnap = await apiJson<{
      data: {
        tables: Array<{
          name: string;
          columns: Array<{ name: string }>;
          relations: Array<{ name: string; kind: string }>;
        }>;
      };
    }>(baseUrl, '/system/schema');
    const refreshedTables = new Map(refreshedSnap.data.tables.map((t) => [t.name, t]));

    for (const rel of spec.relationships) {
      if (rel.kind === 'many-to-many' && rel.junctionTable) {
        if (!refreshedTables.has(rel.junctionTable)) {
          await apiJson(baseUrl, '/system/schema/relationships', {
            method: 'POST',
            body: rel,
          });
        }
      } else if (rel.kind === 'many-to-one') {
        const srcTable = rel.sourceTable
          ? refreshedTables.get(rel.sourceTable)
          : undefined;
        const colExists = srcTable?.columns.some((c) => c.name === rel.sourceColumn);
        if (!colExists) {
          await apiJson(baseUrl, '/system/schema/relationships', {
            method: 'POST',
            body: rel,
          });
        }
      } else if (rel.kind === 'polymorphic') {
        const srcTable = rel.sourceTable
          ? refreshedTables.get(rel.sourceTable)
          : undefined;
        const relExists = srcTable?.relations.some(
          (r) => r.kind === 'polymorphic' && r.name === rel.name,
        );
        if (!relExists) {
          await apiJson(baseUrl, '/system/schema/relationships', {
            method: 'POST',
            body: rel,
          });
        }
      }
    }

    // 4. Ensure policies & role_policies
    const existingPolicies = await apiJson<{
      data: Array<{ id: string; name: string }>;
    }>(baseUrl, '/system/policies?limit=100');
    const policyMap = new Map(existingPolicies.data.map((p) => [p.name, p.id]));

    const existingRolePolicies = await apiJson<{
      data: Array<{ role_id: string; policy_id: string }>;
    }>(baseUrl, '/system/role_policies?limit=100');

    for (const polSpec of spec.policies) {
      let policyId = policyMap.get(polSpec.name);
      if (!policyId) {
        const created = await apiJson<{ data: { id: string } }>(
          baseUrl,
          '/system/policies',
          {
            method: 'POST',
            body: {
              name: polSpec.name,
              description: polSpec.description,
              rules: polSpec.rules,
            },
          },
        );
        policyId = created.data.id;
      }

      const roleId = roleMap.get(polSpec.attachToRole);
      if (roleId) {
        const linked = existingRolePolicies.data.some(
          (rp) => rp.role_id === roleId && rp.policy_id === policyId,
        );
        if (!linked) {
          await apiJson(baseUrl, '/system/role_policies', {
            method: 'POST',
            body: { role_id: roleId, policy_id: policyId },
          });
        }
      }
    }

    // 5. Seed local dev files in ./storage first so relational attachments can link to them
    const existingFiles = await apiJson<{
      data: Array<{ id: string; original_filename: string }>;
    }>(baseUrl, '/system/files?limit=100');
    const fileIdByFilename = new Map(
      existingFiles.data.map((f) => [f.original_filename, f.id]),
    );

    for (const fileSpec of spec.files) {
      if (fileIdByFilename.has(fileSpec.filename)) {
        continue;
      }
      const bytes =
        fileSpec.encoding === 'base64'
          ? Buffer.from(fileSpec.content, 'base64')
          : Buffer.from(fileSpec.content, 'utf8');
      const form = new FormData();
      form.append(
        'file',
        new Blob([bytes], { type: fileSpec.mimeType }),
        fileSpec.filename,
      );
      form.append('title', fileSpec.title);

      const uploadRes = await fetch(`${baseUrl}/system/files/upload`, {
        method: 'POST',
        body: form,
      });
      if (!uploadRes.ok) {
        const errText = await uploadRes.text();
        throw new Error(`File seed upload failed (${uploadRes.status}): ${errText}`);
      }
      const uploadedJson = (await uploadRes.json()) as { data: { id: string } };
      fileIdByFilename.set(fileSpec.filename, uploadedJson.data.id);
    }

    // 6. Seed minimal relational rows if empty
    const existingWorkspaces = await apiJson<{
      data: Array<{ id: string; slug: string }>;
    }>(baseUrl, '/workspaces?limit=100');
    const workspaceIdBySlug = new Map(existingWorkspaces.data.map((w) => [w.slug, w.id]));

    for (const ws of spec.seedData.workspaces) {
      if (!workspaceIdBySlug.has(ws.slug)) {
        const created = await apiJson<{ data: { id: string; slug: string } }>(
          baseUrl,
          '/workspaces',
          { method: 'POST', body: ws },
        );
        workspaceIdBySlug.set(created.data.slug, created.data.id);
      }
    }

    const existingTags = await apiJson<{
      data: Array<{ id: string; label: string }>;
    }>(baseUrl, '/tags?limit=100');
    const tagIdByLabel = new Map(existingTags.data.map((t) => [t.label, t.id]));

    for (const tag of spec.seedData.tags) {
      if (!tagIdByLabel.has(tag.label)) {
        const created = await apiJson<{ data: { id: string; label: string } }>(
          baseUrl,
          '/tags',
          { method: 'POST', body: tag },
        );
        tagIdByLabel.set(created.data.label, created.data.id);
      }
    }

    const existingTasks = await apiJson<{
      data: Array<{ id: string; title: string }>;
    }>(baseUrl, '/tasks?limit=100');
    const taskIdByTitle = new Map(existingTasks.data.map((t) => [t.title, t.id]));

    if (existingTasks.data.length === 0) {
      const fallbackTagId = [...tagIdByLabel.values()][0];
      for (const task of spec.seedData.tasks) {
        const workspaceId = workspaceIdBySlug.get(task.workspaceSlug);
        const assigneeId = userMap.get(task.assigneeEmail.toLowerCase()) ?? null;
        if (!workspaceId) {
          continue;
        }
        const createdTask = await apiJson<{ data: { id: string; title: string } }>(
          baseUrl,
          '/tasks',
          {
            method: 'POST',
            body: {
              title: task.title,
              status: task.status,
              priority: task.priority,
              workspace_id: workspaceId,
              assignee_id: assigneeId,
              notes: task.notes,
            },
          },
        );
        taskIdByTitle.set(createdTask.data.title, createdTask.data.id);

        const resolvedTagIds =
          task.tagLabels && task.tagLabels.length > 0
            ? task.tagLabels
                .map((lbl) => tagIdByLabel.get(lbl))
                .filter((id): id is string => Boolean(id))
            : fallbackTagId
              ? [fallbackTagId]
              : [];

        for (const tagId of resolvedTagIds) {
          await apiJson(baseUrl, '/task_tags', {
            method: 'POST',
            body: { task_id: createdTask.data.id, tag_id: tagId },
          });
        }
      }
    } else {
      // Backfill richer task_tags links on already-seeded tasks if missing
      const existingTaskTags = await apiJson<{
        data: Array<{ task_id: string; tag_id: string }>;
      }>(baseUrl, '/task_tags?limit=100');
      const existingPairs = new Set(
        existingTaskTags.data.map((tt) => `${tt.task_id}:${tt.tag_id}`),
      );

      for (const task of spec.seedData.tasks) {
        const taskId = taskIdByTitle.get(task.title);
        if (!taskId || !task.tagLabels) {
          continue;
        }
        for (const lbl of task.tagLabels) {
          const tagId = tagIdByLabel.get(lbl);
          if (tagId && !existingPairs.has(`${taskId}:${tagId}`)) {
            await apiJson(baseUrl, '/task_tags', {
              method: 'POST',
              body: { task_id: taskId, tag_id: tagId },
            });
            existingPairs.add(`${taskId}:${tagId}`);
          }
        }
      }
    }

    if (spec.seedData.activityNotes && spec.seedData.activityNotes.length > 0) {
      const existingNotes = await apiJson<{ data: Array<{ id: string }> }>(
        baseUrl,
        '/activity_notes?limit=10',
      );
      if (existingNotes.data.length === 0) {
        for (const note of spec.seedData.activityNotes) {
          const authorId = userMap.get(note.authorEmail.toLowerCase()) ?? null;
          const attachmentId = note.attachmentFilename
            ? (fileIdByFilename.get(note.attachmentFilename) ?? null)
            : null;
          const subjectType = note.subjectKind === 'workspace' ? 'workspaces' : 'tasks';
          const subjectId =
            note.subjectKind === 'workspace' && note.workspaceSlug
              ? workspaceIdBySlug.get(note.workspaceSlug)
              : note.subjectKind === 'task' && note.taskTitle
                ? taskIdByTitle.get(note.taskTitle)
                : undefined;

          if (!subjectId) {
            continue;
          }

          await apiJson(baseUrl, '/activity_notes', {
            method: 'POST',
            body: {
              body: note.body,
              author_id: authorId,
              attachment_id: attachmentId,
              subject_type: subjectType,
              subject_id: subjectId,
            },
          });
        }
      }
    }

    await notifyRunningDevServer(refreshTokenJwt, devPort);
    const adminHint = createdNewAdmin
      ? `Created bootstrap admin ${spec.admin.email} (see scripts/mvp-seed.json).`
      : `Existing admin ${spec.admin.email} preserved.`;
    process.stdout.write(
      `[mvp-seed] Seeded Postgres + ./storage cleanly. ${adminHint}\n`,
    );
  } finally {
    await server.stop();
  }
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const command = process.argv[2] ?? 'seed';
  const allowRemote = process.argv.includes('--allow-remote-dev-seed');
  if (command !== 'seed' && command !== 'wipe') {
    process.stderr.write('Usage: tsx scripts/mvp-seed.ts <seed|wipe>\n');
    process.exit(1);
  }
  runMvpSeedCommand(command, { allowRemote }).catch((err: unknown) => {
    process.stderr.write(
      `[mvp-seed] Failed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  });
}
