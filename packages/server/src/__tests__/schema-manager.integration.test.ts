import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestPostgres, type TestPostgresInstance } from '@freebase-fun/test-harness';
import {
  createFreebaseServer,
  type FreebaseServerInstance,
  type CreateRelationshipResult,
  type DeleteFieldResult,
  type DeleteRelationshipResult,
  type DeleteTableResult,
  type ManagedColumnMetadata,
  type ManagedSchemaSnapshot,
  type ManagedTableMetadata,
  type UpdateRelationshipResult,
} from '../index.js';

interface ApiItemResponse<T = Record<string, unknown>> {
  data: T;
}

interface ApiListResponse<T = Record<string, unknown>> {
  data: T[];
  meta?: Record<string, unknown>;
}

interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

interface LoginPayload {
  access_token: string;
  refresh_token: string;
  user: {
    id: string;
    email: string;
    kind: string;
    is_admin: boolean;
  };
}

interface OpenApiSchemaProperty {
  type?: string | string[];
  enum?: unknown[];
  format?: string;
}

interface OpenApiSchemaObject {
  properties?: Record<string, OpenApiSchemaProperty>;
  required?: string[];
}

interface OpenApiDocument {
  openapi: string;
  paths: Record<string, Record<string, unknown>>;
  components?: {
    schemas?: Record<string, OpenApiSchemaObject>;
  };
}

interface CustomerRow {
  id: string;
  name: string;
  tier: string;
  email: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

interface InvoiceRow {
  id: string;
  amount?: number | string;
  vendor_note?: string | null;
  retry_count?: number | null;
  attempt_count?: number | string | null;
  invoice_code?: string | null;
  customer_id?: string | null;
  customer?: {
    name: string;
    tier: string;
  } | null;
  labels?: Array<{
    name: string;
  }>;
}

interface LabelRow {
  id: string;
  name: string;
}

interface IdRecord {
  id: string;
}

interface EditorialPostRow {
  id: string;
  title: string;
  stage: string | null;
  summary: string | null;
}

interface PolicyDocRow {
  id: string;
  title: string;
  visibility: string;
  secret_flag?: string | null;
}

interface ConcurrentMetricRow {
  id: string;
  label: string;
  metric_count: number | null;
  metric_code: string | null;
  is_verified: boolean | null;
  severity: string | null;
  tags_payload: Record<string, unknown> | null;
  owner_id?: string | null;
  reviewer_id?: string | null;
  owner?: {
    email: string;
  } | null;
}

interface ExtendedUserRow {
  id: string;
  email: string | null;
  bio?: string | null;
  plan_tier?: string;
  primary_role_id?: string | null;
  password_id?: string | null;
  primary_role?: {
    name: string;
    badge_color: string | null;
  } | null;
}

interface ExtendedFileRow {
  id: string;
  original_filename: string;
  alt_text?: string | null;
  folder?: string;
  attached_to_table?: string | null;
  attached_to_id?: string | null;
}

interface ExtendedRoleRow {
  id: string;
  name: string;
  description: string | null;
  badge_color?: string | null;
}

interface RelAuthorRow {
  id: string;
  name: string;
}

interface RelBookRow {
  id: string;
  title: string;
  author_id?: string | null;
}

interface RelAuditRow {
  id: string;
  action: string;
  item_table: string | null;
  item_id: string | null;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readBody<T>(res: { body: T }): T {
  return res.body;
}

describe('Schema Builder API (/system/schema/*) Real-Postgres Integration', () => {
  let pg: TestPostgresInstance;
  let server: FreebaseServerInstance;
  let storageDir = '';

  let adminToken = '';
  let adminUserId = '';
  let memberToken = '';
  let memberUserId = '';

  let customerId = '';
  let primaryInvoiceId = '';
  let customerFkConstraintName = '';

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'freebase-schema-storage-'));
    pg = await startTestPostgres();

    server = await createFreebaseServer({
      config: {
        databaseUrl: pg.connectionString,
        enableSystemTables: true,
        bootstrapOpenAccess: false,
        adminEmail: 'schema-admin@example.com',
        adminPassword: 'admin-strong-password-123',
        emailTransport: 'log',
        storageLocalDir: storageDir,
        logRequests: false,
      },
    });

    const adminLoginRes = await request(server.app).post('/system/login').send({
      email: 'schema-admin@example.com',
      password: 'admin-strong-password-123',
    });
    expect(adminLoginRes.status).toBe(200);
    const adminLoginData = readBody<ApiItemResponse<LoginPayload>>(adminLoginRes).data;
    adminToken = adminLoginData.access_token;
    adminUserId = adminLoginData.user.id;

    const createMemberRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'member@example.com',
        password: 'member-strong-password-123',
        is_admin: false,
      });
    expect(createMemberRes.status).toBe(201);

    const memberLoginRes = await request(server.app).post('/system/login').send({
      email: 'member@example.com',
      password: 'member-strong-password-123',
    });
    expect(memberLoginRes.status).toBe(200);
    const memberLoginData = readBody<ApiItemResponse<LoginPayload>>(memberLoginRes).data;
    memberToken = memberLoginData.access_token;
    memberUserId = memberLoginData.user.id;
  });

  afterAll(async () => {
    try {
      await (server as FreebaseServerInstance | undefined)?.stop();
    } finally {
      try {
        await (pg as TestPostgresInstance | undefined)?.stop();
      } finally {
        if (storageDir.length > 0) {
          await rm(storageDir, { recursive: true, force: true });
        }
      }
    }
  });

  describe('1. Access Control & Concealment', () => {
    it('returns 404 NOT_FOUND to anonymous and non-admin authenticated callers across all /system/schema/* routes', async () => {
      const authHeaders: Array<Record<string, string>> = [
        {},
        { Authorization: `Bearer ${memberToken}` },
      ];

      for (const headers of authHeaders) {
        const responses = await Promise.all([
          request(server.app).get('/system/schema').set(headers),
          request(server.app)
            .get('/system/schema/tables/unauthorized_table')
            .set(headers),
          request(server.app)
            .post('/system/schema/tables')
            .set(headers)
            .send({ name: 'unauthorized_table' }),
          request(server.app)
            .patch('/system/schema/tables/unauthorized_table')
            .set(headers)
            .send({ newName: 'renamed_table' }),
          request(server.app)
            .delete('/system/schema/tables/unauthorized_table')
            .set(headers),
          request(server.app)
            .post('/system/schema/tables/unauthorized_table/columns')
            .set(headers)
            .send({ name: 'title', type: 'text' }),
          request(server.app)
            .patch('/system/schema/tables/unauthorized_table/columns/title')
            .set(headers)
            .send({ nullable: false }),
          request(server.app)
            .delete('/system/schema/tables/unauthorized_table/columns/title')
            .set(headers),
          request(server.app).post('/system/schema/relationships').set(headers).send({
            kind: 'many-to-one',
            sourceTable: 'a',
            sourceColumn: 'b_id',
            targetTable: 'b',
          }),
          request(server.app)
            .patch('/system/schema/relationships/a/a_b_id_fkey')
            .set(headers)
            .send({ onDelete: 'cascade' }),
          request(server.app)
            .delete('/system/schema/relationships/a/a_b_id_fkey')
            .set(headers),
        ]);

        for (const res of responses) {
          expect(res.status).toBe(404);
          expect(readBody<ApiErrorResponse>(res).error.code).toBe('NOT_FOUND');
        }
      }
    });

    it('returns 200 on admin GET /system/schema while concealing internal system_* tables and password_hash', async () => {
      const res = await request(server.app)
        .get('/system/schema')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      const snapshot = readBody<ApiItemResponse<ManagedSchemaSnapshot>>(res).data;
      expect(snapshot.schemaName).toBe('public');

      const tableNames = snapshot.tables.map((t) => t.name);
      expect(tableNames).not.toContain('system_sessions');
      expect(tableNames).not.toContain('system_password_resets');
      expect(tableNames).not.toContain('system_relations');

      const systemUsers = snapshot.tables.find((t) => t.name === 'system_users');
      expect(systemUsers).toBeDefined();
      const columnNames = (systemUsers?.columns ?? []).map((c) => c.name);
      expect(columnNames).toContain('id');
      expect(columnNames).toContain('email');
      expect(columnNames).not.toContain('password_hash');

      const systemTriggers = snapshot.tables.find((t) => t.name === 'system_triggers');
      expect(systemTriggers).toBeDefined();
      const triggerColumnNames = (systemTriggers?.columns ?? []).map((c) => c.name);
      expect(triggerColumnNames).toContain('id');
      expect(triggerColumnNames).toContain('target_url');
      expect(triggerColumnNames).not.toContain('signing_secret');
      expect(triggerColumnNames).not.toContain('webhook_secret_hash');
    });

    it('enforces 403 RESERVED_TABLE on non-extensible system_* tables and table DDL, and 403 RESERVED_COLUMN on built-in/virtual columns and built-in relationships', async () => {
      // 1. 403 RESERVED_TABLE: creating system_audit_trail, renaming system_users, deleting system_users
      const createSysRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'system_audit_trail' });
      expect(createSysRes.status).toBe(403);
      expect(readBody<ApiErrorResponse>(createSysRes).error.code).toBe('RESERVED_TABLE');

      const renameSysRes = await request(server.app)
        .patch('/system/schema/tables/system_users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ newName: 'regular_users' });
      expect(renameSysRes.status).toBe(403);
      expect(readBody<ApiErrorResponse>(renameSysRes).error.code).toBe('RESERVED_TABLE');

      const deleteSysRes = await request(server.app)
        .delete('/system/schema/tables/system_users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ confirmDelete: true, cascade: true });
      expect(deleteSysRes.status).toBe(403);
      expect(readBody<ApiErrorResponse>(deleteSysRes).error.code).toBe('RESERVED_TABLE');

      // 2. 403 RESERVED_TABLE: adding/updating/deleting fields or creating/updating/deleting relationships
      //    on non-extensible system_* tables (system_policies, system_triggers, system_sessions)
      const nonExtensibleTables = [
        'system_policies',
        'system_triggers',
        'system_sessions',
      ];
      for (const sysTable of nonExtensibleTables) {
        const reservedTableResList = await Promise.all([
          request(server.app)
            .post(`/system/schema/tables/${sysTable}/columns`)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ name: 'custom_note', type: 'text' }),
          request(server.app)
            .patch(`/system/schema/tables/${sysTable}/columns/id`)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ nullable: true }),
          request(server.app)
            .delete(`/system/schema/tables/${sysTable}/columns/id?confirmDelete=true`)
            .set('Authorization', `Bearer ${adminToken}`),
          request(server.app)
            .post('/system/schema/relationships')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({
              kind: 'many-to-one',
              sourceTable: sysTable,
              sourceColumn: 'owner_id',
              targetTable: 'system_users',
            }),
          request(server.app)
            .patch(`/system/schema/relationships/${sysTable}/${sysTable}_user_id_fkey`)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ onDelete: 'cascade' }),
          request(server.app)
            .delete(`/system/schema/relationships/${sysTable}/${sysTable}_user_id_fkey`)
            .set('Authorization', `Bearer ${adminToken}`),
        ]);

        for (const res of reservedTableResList) {
          expect(res.status).toBe(403);
          expect(readBody<ApiErrorResponse>(res).error.code).toBe('RESERVED_TABLE');
        }
      }

      // 3. 403 RESERVED_COLUMN: built-in column (`email`, `id`), write-only (`password_hash`),
      //    virtual field (`password`), and built-in FK (`system_files_uploaded_by_fkey`)
      const postReservedColFields = ['email', 'password_hash', 'password'];
      for (const col of postReservedColFields) {
        const res = await request(server.app)
          .post('/system/schema/tables/system_users/columns')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ name: col, type: 'text' });
        expect(res.status).toBe(403);
        expect(readBody<ApiErrorResponse>(res).error.code).toBe('RESERVED_COLUMN');
      }

      const patchAndDeleteReservedCols = ['email', 'id', 'password_hash', 'password'];
      for (const col of patchAndDeleteReservedCols) {
        const patchRes = await request(server.app)
          .patch(`/system/schema/tables/system_users/columns/${col}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ nullable: true });
        expect(patchRes.status).toBe(403);
        expect(readBody<ApiErrorResponse>(patchRes).error.code).toBe('RESERVED_COLUMN');

        const delRes = await request(server.app)
          .delete(`/system/schema/tables/system_users/columns/${col}?confirmDelete=true`)
          .set('Authorization', `Bearer ${adminToken}`);
        expect(delRes.status).toBe(403);
        expect(readBody<ApiErrorResponse>(delRes).error.code).toBe('RESERVED_COLUMN');
      }

      const patchBuiltinFkRes = await request(server.app)
        .patch('/system/schema/relationships/system_files/system_files_uploaded_by_fkey')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ onDelete: 'cascade' });
      expect(patchBuiltinFkRes.status).toBe(403);
      expect(readBody<ApiErrorResponse>(patchBuiltinFkRes).error.code).toBe(
        'RESERVED_COLUMN',
      );

      const deleteBuiltinFkRes = await request(server.app)
        .delete('/system/schema/relationships/system_files/system_files_uploaded_by_fkey')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(deleteBuiltinFkRes.status).toBe(403);
      expect(readBody<ApiErrorResponse>(deleteBuiltinFkRes).error.code).toBe(
        'RESERVED_COLUMN',
      );
    });
  });

  describe('2. Table Lifecycle + Immediate Live CRUD & OpenAPI Sync', () => {
    it('creates customers (uuid PK, timestamps, enum, unique email, jsonb default) and syncs CRUD + OpenAPI immediately', async () => {
      const createTableRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'customers',
          primaryKey: 'uuid',
          timestamps: true,
          columns: [
            { name: 'name', type: 'text', nullable: false },
            {
              name: 'tier',
              type: 'enum',
              enumValues: ['free', 'pro', 'enterprise'],
              defaultValue: 'free',
            },
            { name: 'email', type: 'text', unique: true },
            {
              name: 'metadata',
              type: 'jsonb',
              defaultValue: { source: 'api' },
            },
          ],
        });

      expect(createTableRes.status).toBe(201);
      const tableMeta =
        readBody<ApiItemResponse<ManagedTableMetadata>>(createTableRes).data;
      expect(tableMeta.name).toBe('customers');
      expect(tableMeta.routePath).toBe('/customers');
      expect(tableMeta.primaryKey).toEqual(['id']);

      const tierCol = tableMeta.columns.find((c) => c.name === 'tier');
      expect(tierCol?.isEnum).toBe(true);
      expect(tierCol?.enumValues).toEqual(['free', 'pro', 'enterprise']);

      const emailCol = tableMeta.columns.find((c) => c.name === 'email');
      expect(emailCol?.unique).toBe(true);

      // Immediately insert a row via POST /customers without calling /system/schema/refresh
      const insertRes = await request(server.app)
        .post('/customers')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Acme Corporation',
          email: 'billing@acme.example',
        });

      expect(insertRes.status).toBe(201);
      const createdCustomer = readBody<ApiItemResponse<CustomerRow>>(insertRes).data;
      expect(createdCustomer.id).toMatch(UUID_REGEX);
      expect(createdCustomer.name).toBe('Acme Corporation');
      expect(createdCustomer.tier).toBe('free');
      expect(createdCustomer.email).toBe('billing@acme.example');
      expect(createdCustomer.metadata).toEqual({ source: 'api' });
      expect(typeof createdCustomer.created_at).toBe('string');
      expect(Number.isNaN(Date.parse(createdCustomer.created_at))).toBe(false);
      customerId = createdCustomer.id;

      // Immediately read via GET /customers
      const listRes = await request(server.app)
        .get('/customers')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(listRes.status).toBe(200);
      const listed = readBody<ApiListResponse<CustomerRow>>(listRes).data;
      expect(listed).toHaveLength(1);
      expect(listed[0]?.id).toBe(customerId);

      // Duplicate unique email returns 409 CONFLICT
      const dupRes = await request(server.app)
        .post('/customers')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Acme Duplicate',
          email: 'billing@acme.example',
        });
      expect(dupRes.status).toBe(409);
      expect(readBody<ApiErrorResponse>(dupRes).error.code).toBe('CONFLICT');

      // Verify /customers is live in Admin GET /system/openapi.json without manual refresh
      const openApiRes = await request(server.app)
        .get('/system/openapi.json')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(openApiRes.status).toBe(200);
      const openApi = readBody<OpenApiDocument>(openApiRes);
      expect(openApi.paths['/customers']).toBeDefined();
      expect(openApi.paths['/customers/{id}']).toBeDefined();
      expect(openApi.components?.schemas?.CustomersRow?.properties?.tier?.enum).toEqual([
        'free',
        'pro',
        'enterprise',
        null,
      ]);
    });

    it('creates invoices (bigint PK) with 64-bit string IDs and renames it to billing_invoices seamlessly', async () => {
      const createInvoicesRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'invoices',
          primaryKey: 'bigint',
          columns: [{ name: 'amount', type: 'numeric', nullable: false }],
        });

      expect(createInvoicesRes.status).toBe(201);

      const postInvoiceRes = await request(server.app)
        .post('/invoices')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ amount: 199.95 });

      expect(postInvoiceRes.status).toBe(201);
      const createdInvoice = readBody<ApiItemResponse<InvoiceRow>>(postInvoiceRes).data;
      expect(typeof createdInvoice.id).toBe('string');
      expect(createdInvoice.id).toMatch(/^\d+$/);
      expect(createdInvoice.amount).toBe('199.95');
      primaryInvoiceId = createdInvoice.id;

      // Reject renaming user table to a reserved system_* name
      const badRenameRes = await request(server.app)
        .patch('/system/schema/tables/invoices')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ newName: 'system_invoices' });
      expect(badRenameRes.status).toBe(403);
      expect(readBody<ApiErrorResponse>(badRenameRes).error.code).toBe('RESERVED_TABLE');

      // Rename invoices -> billing_invoices
      const renameRes = await request(server.app)
        .patch('/system/schema/tables/invoices')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ newName: 'billing_invoices' });

      expect(renameRes.status).toBe(200);
      const renamedMeta = readBody<ApiItemResponse<ManagedTableMetadata>>(renameRes).data;
      expect(renamedMeta.name).toBe('billing_invoices');
      expect(renamedMeta.routePath).toBe('/billing_invoices');

      // Old route /invoices is now 404
      const oldRouteRes = await request(server.app)
        .get('/invoices')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(oldRouteRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(oldRouteRes).error.code).toBe('NOT_FOUND');

      // New route /billing_invoices returns the existing row
      const newRouteRes = await request(server.app)
        .get('/billing_invoices')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(newRouteRes.status).toBe(200);
      const rows = readBody<ApiListResponse<InvoiceRow>>(newRouteRes).data;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).toBe(primaryInvoiceId);
      expect(Number(rows[0]?.amount)).toBe(199.95);
    });
  });

  describe('3. Field Lifecycle + SQL Injection Safety', () => {
    it('safely escapes hostile SQL injection default values when adding text fields', async () => {
      const hostileDefault = "O'Reilly'; DROP TABLE customers; --";

      const addFieldRes = await request(server.app)
        .post('/system/schema/tables/billing_invoices/columns')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'vendor_note',
          type: 'text',
          defaultValue: hostileDefault,
        });

      expect(addFieldRes.status).toBe(201);
      const colMeta = readBody<ApiItemResponse<ManagedColumnMetadata>>(addFieldRes).data;
      expect(colMeta.name).toBe('vendor_note');
      expect(colMeta.hasDefault).toBe(true);
      expect('isNullable' in colMeta).toBe(false);
      expect('isUnique' in colMeta).toBe(false);
      expect('isIndexed' in colMeta).toBe(false);

      // Verify customers table was NOT dropped or harmed
      const customersRes = await request(server.app)
        .get('/customers')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(customersRes.status).toBe(200);
      expect(readBody<ApiListResponse<CustomerRow>>(customersRes).data).toHaveLength(1);

      // Insert a new invoice omitting vendor_note and verify exact literal default value
      const createInvoiceRes = await request(server.app)
        .post('/billing_invoices')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ amount: 49.5 });
      expect(createInvoiceRes.status).toBe(201);
      const created = readBody<ApiItemResponse<InvoiceRow>>(createInvoiceRes).data;
      expect(created.vendor_note).toBe(hostileDefault);
    });

    it('supports renaming fields, toggling nullable/unique/indexed, changing & dropping defaultValue, and integer -> bigint conversion', async () => {
      const addRetryRes = await request(server.app)
        .post('/system/schema/tables/billing_invoices/columns')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'retry_count',
          type: 'integer',
          nullable: true,
          defaultValue: 0,
        });
      expect(addRetryRes.status).toBe(201);

      const addCodeRes = await request(server.app)
        .post('/system/schema/tables/billing_invoices/columns')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'invoice_code',
          type: 'text',
          nullable: true,
        });
      expect(addCodeRes.status).toBe(201);

      // 1. Rename retry_count -> attempt_count, set nullable: false, update defaultValue -> 3
      const renameAndUpdateRes = await request(server.app)
        .patch('/system/schema/tables/billing_invoices/columns/retry_count')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          newName: 'attempt_count',
          nullable: false,
          defaultValue: 3,
        });
      expect(renameAndUpdateRes.status).toBe(200);
      const renamedCol =
        readBody<ApiItemResponse<ManagedColumnMetadata>>(renameAndUpdateRes).data;
      expect(renamedCol.name).toBe('attempt_count');
      expect(renamedCol.nullable).toBe(false);
      expect(renamedCol.hasDefault).toBe(true);

      const rowWithDefault3Res = await request(server.app)
        .post('/billing_invoices')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ amount: 15 });
      expect(rowWithDefault3Res.status).toBe(201);
      expect(
        readBody<ApiItemResponse<InvoiceRow>>(rowWithDefault3Res).data.attempt_count,
      ).toBe(3);

      // 2. Toggle nullable -> true and drop default via defaultValue: null
      const dropDefaultRes = await request(server.app)
        .patch('/system/schema/tables/billing_invoices/columns/attempt_count')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          nullable: true,
          defaultValue: null,
        });
      expect(dropDefaultRes.status).toBe(200);
      const droppedDefaultCol =
        readBody<ApiItemResponse<ManagedColumnMetadata>>(dropDefaultRes).data;
      expect(droppedDefaultCol.nullable).toBe(true);
      expect(droppedDefaultCol.hasDefault).toBe(false);
      expect(droppedDefaultCol.defaultValue).toBeNull();

      const rowWithoutDefaultRes = await request(server.app)
        .post('/billing_invoices')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ amount: 25 });
      expect(rowWithoutDefaultRes.status).toBe(201);
      expect(
        readBody<ApiItemResponse<InvoiceRow>>(rowWithoutDefaultRes).data.attempt_count,
      ).toBeNull();

      // 3. Toggle unique: true -> false on invoice_code
      const enableUniqueRes = await request(server.app)
        .patch('/system/schema/tables/billing_invoices/columns/invoice_code')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ unique: true });
      expect(enableUniqueRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<ManagedColumnMetadata>>(enableUniqueRes).data.unique,
      ).toBe(true);

      const codeRow1Res = await request(server.app)
        .post('/billing_invoices')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ amount: 30, invoice_code: 'INV-001' });
      expect(codeRow1Res.status).toBe(201);

      const codeRowDupRes = await request(server.app)
        .post('/billing_invoices')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ amount: 35, invoice_code: 'INV-001' });
      expect(codeRowDupRes.status).toBe(409);

      const disableUniqueRes = await request(server.app)
        .patch('/system/schema/tables/billing_invoices/columns/invoice_code')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ unique: false });
      expect(disableUniqueRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<ManagedColumnMetadata>>(disableUniqueRes).data.unique,
      ).toBe(false);

      const codeRowAllowedRes = await request(server.app)
        .post('/billing_invoices')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ amount: 35, invoice_code: 'INV-001' });
      expect(codeRowAllowedRes.status).toBe(201);

      // 4. Toggle indexed: true -> false on attempt_count
      const enableIndexRes = await request(server.app)
        .patch('/system/schema/tables/billing_invoices/columns/attempt_count')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ indexed: true });
      expect(enableIndexRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<ManagedColumnMetadata>>(enableIndexRes).data.indexed,
      ).toBe(true);

      const disableIndexRes = await request(server.app)
        .patch('/system/schema/tables/billing_invoices/columns/attempt_count')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ indexed: false });
      expect(disableIndexRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<ManagedColumnMetadata>>(disableIndexRes).data.indexed,
      ).toBe(false);

      // 5. Safe type conversion: integer -> bigint
      const convertBigintRes = await request(server.app)
        .patch('/system/schema/tables/billing_invoices/columns/attempt_count')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ type: 'bigint' });
      expect(convertBigintRes.status).toBe(200);
      const bigintCol =
        readBody<ApiItemResponse<ManagedColumnMetadata>>(convertBigintRes).data;
      expect(bigintCol.type).toBe('bigint');
      expect(bigintCol.isLargeInteger).toBe(true);

      const largeIntRowRes = await request(server.app)
        .post('/billing_invoices')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ amount: 99, attempt_count: '9007199254740993' });
      expect(largeIntRowRes.status).toBe(201);
      expect(
        readBody<ApiItemResponse<InvoiceRow>>(largeIntRowRes).data.attempt_count,
      ).toBe('9007199254740993');
    });

    it('rejects altering or dropping primary key column id with 400 BAD_REQUEST', async () => {
      const patchPkRes = await request(server.app)
        .patch('/system/schema/tables/billing_invoices/columns/id')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ newName: 'invoice_pk' });
      expect(patchPkRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(patchPkRes).error.code).toBe('BAD_REQUEST');

      const deletePkRes = await request(server.app)
        .delete('/system/schema/tables/billing_invoices/columns/id?confirmDelete=true')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(deletePkRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(deletePkRes).error.code).toBe('BAD_REQUEST');
    });
  });

  describe('4. Relationships (many-to-one & many-to-many) + Automatic Foreign-Key Indexing', () => {
    it('creates a many-to-one FK (billing_invoices.customer_id -> customers.id) with automatic covering index and instant relational queries', async () => {
      const createRelRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'many-to-one',
          sourceTable: 'billing_invoices',
          sourceColumn: 'customer_id',
          targetTable: 'customers',
          onDelete: 'cascade',
        });

      expect(createRelRes.status).toBe(201);
      const relResult =
        readBody<ApiItemResponse<CreateRelationshipResult>>(createRelRes).data;
      expect(relResult.kind).toBe('many-to-one');
      if (relResult.kind !== 'many-to-one') {
        throw new Error('Expected many-to-one relationship result');
      }
      expect(relResult.sourceTable).toBe('billing_invoices');
      expect(relResult.sourceColumn).toBe('customer_id');
      expect(relResult.targetTable).toBe('customers');
      expect(relResult.targetColumn).toBe('id');
      expect(relResult.onDelete).toBe('cascade');
      customerFkConstraintName = relResult.constraintName;

      // Verify customer_id (uuid) was created WITH a covering B-tree index and 0 MISSING_FK_INDEX warnings
      const schemaRes = await request(server.app)
        .get('/system/schema')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(schemaRes.status).toBe(200);
      const snapshot = readBody<ApiItemResponse<ManagedSchemaSnapshot>>(schemaRes).data;

      const missingFkWarnings = snapshot.warnings.filter((w) => {
        const code: string = w.code;
        return code === 'MISSING_FK_INDEX';
      });
      expect(missingFkWarnings).toEqual([]);

      const invoicesTable = snapshot.tables.find((t) => t.name === 'billing_invoices');
      const customerIdCol = invoicesTable?.columns.find((c) => c.name === 'customer_id');
      expect(customerIdCol?.type).toBe('uuid');
      expect(customerIdCol?.indexed).toBe(true);

      const fkEntry = invoicesTable?.foreignKeys.find(
        (fk) => fk.constraintName === customerFkConstraintName,
      );
      expect(fkEntry).toMatchObject({
        columns: ['customer_id'],
        referencedTable: 'customers',
        referencedColumns: ['id'],
        hasCoveringIndex: true,
        onDelete: 'cascade',
      });

      // Immediately link primaryInvoiceId -> customerId and run a relational query
      const patchRes = await request(server.app)
        .patch(`/billing_invoices/${primaryInvoiceId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ customer_id: customerId });
      expect(patchRes.status).toBe(200);

      const filterParam = encodeURIComponent(
        JSON.stringify({ id: { _equals: primaryInvoiceId } }),
      );
      const queryRes = await request(server.app)
        .get(
          `/billing_invoices?select=id,amount,customer.name,customer.tier&filter=${filterParam}`,
        )
        .set('Authorization', `Bearer ${adminToken}`);

      expect(queryRes.status).toBe(200);
      const rows = readBody<ApiListResponse<InvoiceRow>>(queryRes).data;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual({
        id: primaryInvoiceId,
        amount: 199.95,
        customer: {
          name: 'Acme Corporation',
          tier: 'free',
        },
      });
    });

    it('creates a many-to-many join table (billing_invoices <-> labels) with composite PK, zero FK warnings, and live relational reads', async () => {
      const createLabelsRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'labels',
          primaryKey: 'uuid',
          columns: [{ name: 'name', type: 'text', nullable: false, unique: true }],
        });
      expect(createLabelsRes.status).toBe(201);

      const createM2mRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'many-to-many',
          sourceTable: 'billing_invoices',
          targetTable: 'labels',
        });

      expect(createM2mRes.status).toBe(201);
      const m2mResult =
        readBody<ApiItemResponse<CreateRelationshipResult>>(createM2mRes).data;
      expect(m2mResult.kind).toBe('many-to-many');
      if (m2mResult.kind !== 'many-to-many') {
        throw new Error('Expected many-to-many relationship result');
      }
      expect(m2mResult.junctionTable).toBe('billing_invoices_labels');
      expect(m2mResult.sourceColumn).toBe('billing_invoice_id');
      expect(m2mResult.targetColumn).toBe('label_id');

      // Verify composite PK and 0 MISSING_FK_INDEX warnings in GET /system/schema
      const schemaRes = await request(server.app)
        .get('/system/schema')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(schemaRes.status).toBe(200);
      const snapshot = readBody<ApiItemResponse<ManagedSchemaSnapshot>>(schemaRes).data;

      expect(
        snapshot.warnings.filter((w) => {
          const code: string = w.code;
          return code === 'MISSING_FK_INDEX';
        }),
      ).toEqual([]);

      const junctionMeta = snapshot.tables.find(
        (t) => t.name === 'billing_invoices_labels',
      );
      expect(junctionMeta).toBeDefined();
      expect(junctionMeta?.primaryKey).toEqual(['billing_invoice_id', 'label_id']);
      expect(junctionMeta?.foreignKeys).toHaveLength(2);
      for (const fk of junctionMeta?.foreignKeys ?? []) {
        expect(fk.hasCoveringIndex).toBe(true);
        expect(fk.onDelete).toBe('cascade');
      }

      // Create a label, link via POST /billing_invoices_labels, and query GET /billing_invoices?select=id,labels.name
      const labelRes = await request(server.app)
        .post('/labels')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'priority-q4' });
      expect(labelRes.status).toBe(201);
      const labelId = readBody<ApiItemResponse<LabelRow>>(labelRes).data.id;

      const linkRes = await request(server.app)
        .post('/billing_invoices_labels')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          billing_invoice_id: primaryInvoiceId,
          label_id: labelId,
        });
      expect(linkRes.status).toBe(201);

      const filterParam = encodeURIComponent(
        JSON.stringify({ id: { _equals: primaryInvoiceId } }),
      );
      const queryRes = await request(server.app)
        .get(`/billing_invoices?select=id,labels.name&filter=${filterParam}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(queryRes.status).toBe(200);
      const rows = readBody<ApiListResponse<InvoiceRow>>(queryRes).data;
      expect(rows).toEqual([
        {
          id: primaryInvoiceId,
          labels: [{ name: 'priority-q4' }],
        },
      ]);
    });

    it('drops a foreign-key constraint cleanly via DELETE /system/schema/relationships/:table/:constraintName', async () => {
      const deleteRelRes = await request(server.app)
        .delete(
          `/system/schema/relationships/billing_invoices/${customerFkConstraintName}`,
        )
        .set('Authorization', `Bearer ${adminToken}`);

      expect(deleteRelRes.status).toBe(200);
      const deletedRel =
        readBody<ApiItemResponse<DeleteRelationshipResult>>(deleteRelRes).data;
      expect(deletedRel).toEqual({
        deleted: true,
        table: 'billing_invoices',
        constraintName: customerFkConstraintName,
        droppedColumn: null,
      });

      const schemaRes = await request(server.app)
        .get('/system/schema')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(schemaRes.status).toBe(200);
      const snapshot = readBody<ApiItemResponse<ManagedSchemaSnapshot>>(schemaRes).data;
      const invoicesTable = snapshot.tables.find((t) => t.name === 'billing_invoices');
      expect(invoicesTable?.foreignKeys).toEqual([]);
      expect(invoicesTable?.columns.some((c) => c.name === 'customer_id')).toBe(true);
    });
  });

  describe('5. Row-Count Destructive Delete Brake + Insufficient DB Privileges', () => {
    it('blocks dropping a field on a non-empty table with 409 CONFLICT { rowCount } until ?confirmDelete=true is passed', async () => {
      const blockedFieldDelRes = await request(server.app)
        .delete('/system/schema/tables/billing_invoices/columns/amount')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(blockedFieldDelRes.status).toBe(409);
      const blockedErr = readBody<ApiErrorResponse>(blockedFieldDelRes).error;
      expect(blockedErr.code).toBe('CONFLICT');
      expect(typeof blockedErr.details?.rowCount).toBe('number');
      expect(Number(blockedErr.details?.rowCount)).toBeGreaterThanOrEqual(1);

      const confirmedFieldDelRes = await request(server.app)
        .delete(
          '/system/schema/tables/billing_invoices/columns/amount?confirmDelete=true',
        )
        .set('Authorization', `Bearer ${adminToken}`);

      expect(confirmedFieldDelRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<DeleteFieldResult>>(confirmedFieldDelRes).data,
      ).toEqual({
        deleted: true,
        table: 'billing_invoices',
        column: 'amount',
      });
    });

    it('blocks dropping a non-empty table with 409 CONFLICT { rowCount } until { confirmDelete: true, cascade: true } is passed', async () => {
      const blockedTableDelRes = await request(server.app)
        .delete('/system/schema/tables/billing_invoices')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(blockedTableDelRes.status).toBe(409);
      const blockedErr = readBody<ApiErrorResponse>(blockedTableDelRes).error;
      expect(blockedErr.code).toBe('CONFLICT');
      expect(typeof blockedErr.details?.rowCount).toBe('number');
      expect(Number(blockedErr.details?.rowCount)).toBeGreaterThanOrEqual(1);

      const confirmedTableDelRes = await request(server.app)
        .delete('/system/schema/tables/billing_invoices')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ confirmDelete: true, cascade: true });

      expect(confirmedTableDelRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<DeleteTableResult>>(confirmedTableDelRes).data,
      ).toEqual({
        deleted: true,
        table: 'billing_invoices',
      });

      const afterDropRes = await request(server.app)
        .get('/billing_invoices')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(afterDropRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(afterDropRes).error.code).toBe('NOT_FOUND');
    });

    it('maps PostgreSQL SQLSTATE 42501 to 403 INSUFFICIENT_DB_PRIVILEGES for a SELECT-only database role', async () => {
      await pg.pool.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'freebase_readonly_tester') THEN
            CREATE ROLE freebase_readonly_tester LOGIN PASSWORD 'readonly_test_pw_123';
          END IF;
        END
        $$;
        REVOKE CREATE ON SCHEMA public FROM PUBLIC;
        GRANT ALL ON SCHEMA public TO CURRENT_USER;
        REVOKE CREATE ON SCHEMA public FROM freebase_readonly_tester;
        GRANT USAGE ON SCHEMA public TO freebase_readonly_tester;
        GRANT SELECT ON ALL TABLES IN SCHEMA public TO freebase_readonly_tester;
      `);

      const restrictedUrl = new URL(pg.connectionString);
      restrictedUrl.username = 'freebase_readonly_tester';
      restrictedUrl.password = 'readonly_test_pw_123';

      let restrictedServer: FreebaseServerInstance | undefined;
      try {
        restrictedServer = await createFreebaseServer({
          config: {
            databaseUrl: restrictedUrl.toString(),
            enableSystemTables: false,
            bootstrapOpenAccess: true,
            logRequests: false,
          },
        });

        const createTableRes = await request(restrictedServer.app)
          .post('/system/schema/tables')
          .send({
            name: 'unprivileged_table',
            columns: [{ name: 'title', type: 'text' }],
          });

        expect(createTableRes.status).toBe(403);
        expect(readBody<ApiErrorResponse>(createTableRes).error.code).toBe(
          'INSUFFICIENT_DB_PRIVILEGES',
        );

        const alterTableRes = await request(restrictedServer.app)
          .post('/system/schema/tables/customers/columns')
          .send({
            name: 'unprivileged_col',
            type: 'text',
          });

        expect(alterTableRes.status).toBe(403);
        expect(readBody<ApiErrorResponse>(alterTableRes).error.code).toBe(
          'INSUFFICIENT_DB_PRIVILEGES',
        );
      } finally {
        await restrictedServer?.stop();
      }
    });
  });

  describe('6. Enum & Default Transitions in updateField', () => {
    it('expands enumValues without type or defaultValue while preserving existing enum default', async () => {
      const createTableRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'editorial_posts',
          primaryKey: 'uuid',
          columns: [
            { name: 'title', type: 'text', nullable: false },
            {
              name: 'stage',
              type: 'enum',
              enumValues: ['draft', 'review'],
              defaultValue: 'draft',
            },
            {
              name: 'summary',
              type: 'text',
              defaultValue: 'Pending summary',
            },
          ],
        });

      expect(createTableRes.status).toBe(201);

      // Expand enumValues omitting both `type` and `defaultValue`
      const expandEnumRes = await request(server.app)
        .patch('/system/schema/tables/editorial_posts/columns/stage')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          enumValues: ['draft', 'review', 'published'],
        });

      expect(expandEnumRes.status).toBe(200);
      const updatedStage =
        readBody<ApiItemResponse<ManagedColumnMetadata>>(expandEnumRes).data;
      expect(updatedStage.type).toBe('enum');
      expect(updatedStage.isEnum).toBe(true);
      expect(updatedStage.enumValues).toEqual(['draft', 'review', 'published']);
      expect(updatedStage.hasDefault).toBe(true);

      // Verify newly added label 'published' works immediately
      const pubPostRes = await request(server.app)
        .post('/editorial_posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ title: 'Launch Story', stage: 'published' });
      expect(pubPostRes.status).toBe(201);
      expect(readBody<ApiItemResponse<EditorialPostRow>>(pubPostRes).data.stage).toBe(
        'published',
      );

      // Verify default 'draft' was preserved across enum type replacement
      const defaultPostRes = await request(server.app)
        .post('/editorial_posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ title: 'Untouched Draft' });
      expect(defaultPostRes.status).toBe(201);
      expect(readBody<ApiItemResponse<EditorialPostRow>>(defaultPostRes).data.stage).toBe(
        'draft',
      );
    });

    it('converts an enum field to text cleanly with 200 and cleans up orphaned enum types without 2BP01', async () => {
      const convertTextRes = await request(server.app)
        .patch('/system/schema/tables/editorial_posts/columns/stage')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ type: 'text' });

      expect(convertTextRes.status).toBe(200);
      const textCol =
        readBody<ApiItemResponse<ManagedColumnMetadata>>(convertTextRes).data;
      expect(textCol.type).toBe('text');
      expect(textCol.isEnum).toBe(false);
      expect(textCol.enumValues).toBeUndefined();

      // Arbitrary non-enum text values now insert cleanly and existing rows remain intact
      const customPostRes = await request(server.app)
        .post('/editorial_posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ title: 'Custom Stage Story', stage: 'archived-legacy' });
      expect(customPostRes.status).toBe(201);
      expect(readBody<ApiItemResponse<EditorialPostRow>>(customPostRes).data.stage).toBe(
        'archived-legacy',
      );

      const enumLeftoverRes = await pg.pool.query<{ typname: string }>(
        `SELECT t.typname
         FROM pg_catalog.pg_type t
         JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
         WHERE n.nspname = 'public'
           AND t.typtype = 'e'
           AND t.typname LIKE 'editorial_posts_stage_enum%'`,
      );
      expect(enumLeftoverRes.rows).toEqual([]);
    });

    it('drops column default when defaultValue: null is sent so hasDefault === false in GET /system/schema', async () => {
      const dropDefaultRes = await request(server.app)
        .patch('/system/schema/tables/editorial_posts/columns/summary')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ defaultValue: null });

      expect(dropDefaultRes.status).toBe(200);
      const updatedSummary =
        readBody<ApiItemResponse<ManagedColumnMetadata>>(dropDefaultRes).data;
      expect(updatedSummary.hasDefault).toBe(false);
      expect(updatedSummary.defaultValue).toBeNull();

      const schemaRes = await request(server.app)
        .get('/system/schema')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(schemaRes.status).toBe(200);
      const snapshot = readBody<ApiItemResponse<ManagedSchemaSnapshot>>(schemaRes).data;
      const postsTable = snapshot.tables.find((t) => t.name === 'editorial_posts');
      const summaryCol = postsTable?.columns.find((c) => c.name === 'summary');
      expect(summaryCol).toBeDefined();
      expect(summaryCol?.hasDefault).toBe(false);
      expect(summaryCol?.defaultValue).toBeNull();

      const noSummaryPostRes = await request(server.app)
        .post('/editorial_posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ title: 'No Summary Default' });
      expect(noSummaryPostRes.status).toBe(201);
      expect(
        readBody<ApiItemResponse<EditorialPostRow>>(noSummaryPostRes).data.summary,
      ).toBeNull();
    });
  });

  describe('7. Policy Lifecycle & Fail-Closed Safety Across DDL Changes', () => {
    it('fails closed to false on a policy rule referencing a dropped column without 400 UNKNOWN_COLUMN while keeping valid rules active', async () => {
      const createTableRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'policy_docs',
          primaryKey: 'uuid',
          columns: [
            { name: 'title', type: 'text', nullable: false },
            { name: 'visibility', type: 'text', nullable: false },
            { name: 'secret_flag', type: 'text', nullable: true },
          ],
        });
      expect(createTableRes.status).toBe(201);

      // Seed 3 rows: one cleared solely by secret_flag, one public, one private
      const secretDocRes = await request(server.app)
        .post('/policy_docs')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Secret Flag Only Doc',
          visibility: 'private',
          secret_flag: 'ok',
        });
      expect(secretDocRes.status).toBe(201);

      const publicDocRes = await request(server.app)
        .post('/policy_docs')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Public Guide',
          visibility: 'public',
          secret_flag: 'nope',
        });
      expect(publicDocRes.status).toBe(201);

      const lockedDocRes = await request(server.app)
        .post('/policy_docs')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Locked Internal Memo',
          visibility: 'private',
          secret_flag: 'nope',
        });
      expect(lockedDocRes.status).toBe(201);

      // Policy 1: depends on secret_flag === 'ok'
      const secretPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'member-secret-flag-read',
          rules: [
            {
              table: 'policy_docs',
              action: 'read',
              columns: '*',
              rowFilter: { secret_flag: { _equals: 'ok' } },
            },
          ],
        });
      expect(secretPolicyRes.status).toBe(201);
      const secretPolicyId = readBody<ApiItemResponse<IdRecord>>(secretPolicyRes).data.id;

      // Policy 2: valid sibling read policy on visibility === 'public'
      const publicPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'member-public-visibility-read',
          rules: [
            {
              table: 'policy_docs',
              action: 'read',
              columns: ['id', 'title', 'visibility'],
              rowFilter: { visibility: { _equals: 'public' } },
            },
          ],
        });
      expect(publicPolicyRes.status).toBe(201);
      const publicPolicyId = readBody<ApiItemResponse<IdRecord>>(publicPolicyRes).data.id;

      for (const policyId of [secretPolicyId, publicPolicyId]) {
        const grantRes = await request(server.app)
          .post('/system/user_policies')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({
            user_id: memberUserId,
            policy_id: policyId,
          });
        expect(grantRes.status).toBe(201);
      }

      // Before column drop: member sees both 'Secret Flag Only Doc' and 'Public Guide'
      const beforeDropListRes = await request(server.app)
        .get('/policy_docs')
        .set('Authorization', `Bearer ${memberToken}`);
      expect(beforeDropListRes.status).toBe(200);
      const beforeTitles = readBody<ApiListResponse<PolicyDocRow>>(beforeDropListRes)
        .data.map((r) => r.title)
        .sort();
      expect(beforeTitles).toEqual(['Public Guide', 'Secret Flag Only Doc']);

      // Admin drops secret_flag
      const dropFieldRes = await request(server.app)
        .delete(
          '/system/schema/tables/policy_docs/columns/secret_flag?confirmDelete=true',
        )
        .set('Authorization', `Bearer ${adminToken}`);
      expect(dropFieldRes.status).toBe(200);

      // Member calling GET /policy_docs does NOT get 400 UNKNOWN_COLUMN:
      // dropped-column rule fails closed to false while valid sibling rule continues working
      const afterDropListRes = await request(server.app)
        .get('/policy_docs')
        .set('Authorization', `Bearer ${memberToken}`);
      expect(afterDropListRes.status).toBe(200);
      const afterRows = readBody<ApiListResponse<PolicyDocRow>>(afterDropListRes).data;
      expect(afterRows).toHaveLength(1);
      expect(afterRows[0]?.title).toBe('Public Guide');
    });

    it('rewrites system_policies rules on renameTable and prunes them on deleteTable so a recreated table starts locked down', async () => {
      // Rename policy_docs -> archived_policy_docs
      const renameRes = await request(server.app)
        .patch('/system/schema/tables/policy_docs')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ newName: 'archived_policy_docs' });
      expect(renameRes.status).toBe(200);

      // Old route is 404, new route retains member access automatically
      const oldRouteMemberRes = await request(server.app)
        .get('/policy_docs')
        .set('Authorization', `Bearer ${memberToken}`);
      expect(oldRouteMemberRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(oldRouteMemberRes).error.code).toBe('NOT_FOUND');

      const renamedRouteMemberRes = await request(server.app)
        .get('/archived_policy_docs')
        .set('Authorization', `Bearer ${memberToken}`);
      expect(renamedRouteMemberRes.status).toBe(200);
      const renamedRows =
        readBody<ApiListResponse<PolicyDocRow>>(renamedRouteMemberRes).data;
      expect(renamedRows).toHaveLength(1);
      expect(renamedRows[0]?.title).toBe('Public Guide');

      // Delete archived_policy_docs with confirmDelete=true -> prunes rules in system_policies
      const deleteTableRes = await request(server.app)
        .delete('/system/schema/tables/archived_policy_docs?confirmDelete=true')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(deleteTableRes.status).toBe(200);

      // Recreate brand-new table with the exact same name and a row matching the old filter
      const recreateTableRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'archived_policy_docs',
          primaryKey: 'uuid',
          columns: [
            { name: 'title', type: 'text', nullable: false },
            { name: 'visibility', type: 'text', nullable: false },
          ],
        });
      expect(recreateTableRes.status).toBe(201);

      const seedNewRowRes = await request(server.app)
        .post('/archived_policy_docs')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Brand New Sensitive Doc',
          visibility: 'public',
        });
      expect(seedNewRowRes.status).toBe(201);

      // Member starts completely locked down (404 NOT_FOUND) on the recreated table
      const memberRecreatedRes = await request(server.app)
        .get('/archived_policy_docs')
        .set('Authorization', `Bearer ${memberToken}`);
      expect(memberRecreatedRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(memberRecreatedRes).error.code).toBe('NOT_FOUND');
    });
  });

  describe('8. Concurrent Schema Mutations & Reserved/Invalid Guardrails', () => {
    it('executes 5 concurrent POST /system/schema/tables/:table/columns requests cleanly with zero 500 races', async () => {
      const createTableRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'concurrent_metrics',
          primaryKey: 'uuid',
          columns: [{ name: 'label', type: 'text', nullable: false }],
        });
      expect(createTableRes.status).toBe(201);

      const parallelFields = [
        { name: 'metric_count', type: 'integer', defaultValue: 0, indexed: true },
        { name: 'metric_code', type: 'text', unique: true },
        { name: 'is_verified', type: 'boolean', defaultValue: false },
        {
          name: 'severity',
          type: 'enum',
          enumValues: ['low', 'medium', 'high'],
          defaultValue: 'low',
        },
        { name: 'tags_payload', type: 'jsonb', defaultValue: { batch: 5 } },
      ];

      const responses = await Promise.all(
        parallelFields.map((fieldDef) =>
          request(server.app)
            .post('/system/schema/tables/concurrent_metrics/columns')
            .set('Authorization', `Bearer ${adminToken}`)
            .send(fieldDef),
        ),
      );

      for (const res of responses) {
        expect(res.status).toBe(201);
      }

      const schemaRes = await request(server.app)
        .get('/system/schema')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(schemaRes.status).toBe(200);
      const snapshot = readBody<ApiItemResponse<ManagedSchemaSnapshot>>(schemaRes).data;
      const metricsTable = snapshot.tables.find((t) => t.name === 'concurrent_metrics');
      expect(metricsTable).toBeDefined();

      const colNames = (metricsTable?.columns ?? []).map((c) => c.name);
      for (const fieldDef of parallelFields) {
        expect(colNames).toContain(fieldDef.name);
      }

      const insertMetricRes = await request(server.app)
        .post('/concurrent_metrics')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          label: 'latency-p99',
          metric_code: 'LAT-99',
          severity: 'high',
        });
      expect(insertMetricRes.status).toBe(201);
      const inserted =
        readBody<ApiItemResponse<ConcurrentMetricRow>>(insertMetricRes).data;
      expect(inserted.metric_count).toBe(0);
      expect(inserted.metric_code).toBe('LAT-99');
      expect(inserted.is_verified).toBe(false);
      expect(inserted.severity).toBe('high');
      expect(inserted.tags_payload).toEqual({ batch: 5 });
    });

    it('enforces reserved table names, forbidden identifiers, unique FK target checks, and system_users-only FK target rules', async () => {
      // Reserved table name 'admin' -> 403 RESERVED_TABLE
      const adminTableRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'admin' });
      expect(adminTableRes.status).toBe(403);
      expect(readBody<ApiErrorResponse>(adminTableRes).error.code).toBe('RESERVED_TABLE');

      // Forbidden prototype / filter operator identifiers -> 400 BAD_REQUEST
      const protoTableRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: '__proto__' });
      expect(protoTableRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(protoTableRes).error.code).toBe('BAD_REQUEST');

      // Legacy `fields` property on POST /system/schema/tables -> 400 BAD_REQUEST (must use `columns`)
      const legacyFieldsTableRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'legacy_fields_table',
          fields: [{ name: 'title', type: 'text' }],
        });
      expect(legacyFieldsTableRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(legacyFieldsTableRes).error.code).toBe(
        'BAD_REQUEST',
      );
      const legacyFieldsTableCheck = await request(server.app)
        .get('/legacy_fields_table')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(legacyFieldsTableCheck.status).toBe(404);

      const andFieldRes = await request(server.app)
        .post('/system/schema/tables/concurrent_metrics/columns')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: '_and', type: 'text' });
      expect(andFieldRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(andFieldRes).error.code).toBe('BAD_REQUEST');

      const protoFieldRes = await request(server.app)
        .post('/system/schema/tables/concurrent_metrics/columns')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: '__proto__', type: 'text' });
      expect(protoFieldRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(protoFieldRes).error.code).toBe('BAD_REQUEST');

      // FK targeting a non-unique column (customers.name) -> 422 VALIDATION_ERROR
      const nonUniqueRelRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'many-to-one',
          sourceTable: 'concurrent_metrics',
          sourceColumn: 'customer_name_ref',
          targetTable: 'customers',
          targetColumn: 'name',
        });
      expect(nonUniqueRelRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(nonUniqueRelRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      const nonUniqueFieldFkRes = await request(server.app)
        .post('/system/schema/tables/concurrent_metrics/columns')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'customer_name_fk',
          type: 'text',
          references: { table: 'customers', column: 'name' },
        });
      expect(nonUniqueFieldFkRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(nonUniqueFieldFkRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      // FK targeting system_policies -> 403 RESERVED_TABLE
      const sysPoliciesRelRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'many-to-one',
          sourceTable: 'concurrent_metrics',
          sourceColumn: 'policy_id',
          targetTable: 'system_policies',
        });
      expect(sysPoliciesRelRes.status).toBe(403);
      expect(readBody<ApiErrorResponse>(sysPoliciesRelRes).error.code).toBe(
        'RESERVED_TABLE',
      );

      const sysPoliciesFieldFkRes = await request(server.app)
        .post('/system/schema/tables/concurrent_metrics/columns')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'policy_ref_id',
          type: 'uuid',
          references: { table: 'system_policies' },
        });
      expect(sysPoliciesFieldFkRes.status).toBe(403);
      expect(readBody<ApiErrorResponse>(sysPoliciesFieldFkRes).error.code).toBe(
        'RESERVED_TABLE',
      );

      // FK targeting system_users succeeds via both /relationships and /columns
      const sysUsersRelRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'many-to-one',
          sourceTable: 'concurrent_metrics',
          sourceColumn: 'owner_id',
          targetTable: 'system_users',
        });
      expect(sysUsersRelRes.status).toBe(201);
      const sysUsersRel =
        readBody<ApiItemResponse<CreateRelationshipResult>>(sysUsersRelRes).data;
      expect(sysUsersRel.kind).toBe('many-to-one');
      if (sysUsersRel.kind !== 'many-to-one') {
        throw new Error('Expected many-to-one relationship result');
      }
      expect(sysUsersRel.targetTable).toBe('system_users');
      expect(sysUsersRel.targetColumn).toBe('id');
      expect(sysUsersRel.onDelete).toBe('set_null');

      const sysUsersFieldFkRes = await request(server.app)
        .post('/system/schema/tables/concurrent_metrics/columns')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'reviewer_id',
          type: 'uuid',
          references: { table: 'system_users' },
        });
      expect(sysUsersFieldFkRes.status).toBe(201);

      // Verify live FK insert + relational read against system_users
      const ownedMetricRes = await request(server.app)
        .post('/concurrent_metrics')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          label: 'cpu-usage',
          metric_code: 'CPU-01',
          owner_id: adminUserId,
          reviewer_id: memberUserId,
        });
      expect(ownedMetricRes.status).toBe(201);
      const ownedMetricId =
        readBody<ApiItemResponse<ConcurrentMetricRow>>(ownedMetricRes).data.id;

      const filterParam = encodeURIComponent(
        JSON.stringify({ id: { _equals: ownedMetricId } }),
      );
      const relQueryRes = await request(server.app)
        .get(`/concurrent_metrics?select=id,label,owner.email&filter=${filterParam}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(relQueryRes.status).toBe(200);
      const relRows = readBody<ApiListResponse<ConcurrentMetricRow>>(relQueryRes).data;
      expect(relRows).toEqual([
        {
          id: ownedMetricId,
          label: 'cpu-usage',
          owner: { email: 'schema-admin@example.com' },
        },
      ]);
    });
  });

  describe('9. Single-Table Inspection, Extensible System Tables, and In-Place Relationship Editing', () => {
    it('inspects single tables via GET /system/schema/tables/:table with accurate isSystem column flags and conceals internal/invalid tables', async () => {
      // 1. Extensible system tables: system_users, system_files, system_roles -> isSystem: true on all built-in columns
      const [usersMetaRes, filesMetaRes, rolesMetaRes] = await Promise.all([
        request(server.app)
          .get('/system/schema/tables/system_users')
          .set('Authorization', `Bearer ${adminToken}`),
        request(server.app)
          .get('/system/schema/tables/system_files')
          .set('Authorization', `Bearer ${adminToken}`),
        request(server.app)
          .get('/system/schema/tables/system_roles')
          .set('Authorization', `Bearer ${adminToken}`),
      ]);

      expect(usersMetaRes.status).toBe(200);
      const usersMeta =
        readBody<ApiItemResponse<ManagedTableMetadata>>(usersMetaRes).data;
      expect(usersMeta.name).toBe('system_users');
      expect(usersMeta.isSystem).toBe(true);
      expect(usersMeta.columns.length).toBeGreaterThan(0);
      expect(usersMeta.columns.map((c) => c.name)).toContain('email');
      expect(usersMeta.columns.map((c) => c.name)).not.toContain('password_hash');
      for (const col of usersMeta.columns) {
        expect(col.isSystem).toBe(true);
      }

      expect(filesMetaRes.status).toBe(200);
      const filesMeta =
        readBody<ApiItemResponse<ManagedTableMetadata>>(filesMetaRes).data;
      expect(filesMeta.name).toBe('system_files');
      expect(filesMeta.isSystem).toBe(true);
      expect(filesMeta.columns.length).toBeGreaterThan(0);
      expect(filesMeta.columns.map((c) => c.name)).toContain('original_filename');
      for (const col of filesMeta.columns) {
        expect(col.isSystem).toBe(true);
      }

      expect(rolesMetaRes.status).toBe(200);
      const rolesMeta =
        readBody<ApiItemResponse<ManagedTableMetadata>>(rolesMetaRes).data;
      expect(rolesMeta.name).toBe('system_roles');
      expect(rolesMeta.isSystem).toBe(true);
      expect(rolesMeta.columns.length).toBeGreaterThan(0);
      expect(rolesMeta.columns.map((c) => c.name)).toContain('name');
      for (const col of rolesMeta.columns) {
        expect(col.isSystem).toBe(true);
      }

      // 2. User table: customers -> isSystem: false on ALL columns (including id, created_at, updated_at)
      const customersMetaRes = await request(server.app)
        .get('/system/schema/tables/customers')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(customersMetaRes.status).toBe(200);
      const customersMeta =
        readBody<ApiItemResponse<ManagedTableMetadata>>(customersMetaRes).data;
      expect(customersMeta.name).toBe('customers');
      expect(customersMeta.isSystem).toBe(false);
      const customerColNames = customersMeta.columns.map((c) => c.name);
      expect(customerColNames).toEqual(
        expect.arrayContaining(['id', 'created_at', 'updated_at', 'name', 'tier']),
      );
      for (const col of customersMeta.columns) {
        expect(col.isSystem).toBe(false);
      }

      // 3. Internal tables & non-existent tables -> 404 NOT_FOUND
      for (const hiddenOrMissing of [
        'system_sessions',
        'system_relations',
        'does_not_exist_table',
      ]) {
        const notFoundRes = await request(server.app)
          .get(`/system/schema/tables/${hiddenOrMissing}`)
          .set('Authorization', `Bearer ${adminToken}`);
        expect(notFoundRes.status).toBe(404);
        expect(readBody<ApiErrorResponse>(notFoundRes).error.code).toBe('NOT_FOUND');
      }

      // 4. Invalid identifier -> 400 BAD_REQUEST
      const badIdentRes = await request(server.app)
        .get('/system/schema/tables/123-invalid-ident!')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(badIdentRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(badIdentRes).error.code).toBe('BAD_REQUEST');
    });

    it('supports custom columns & links on system_users, system_files, and system_roles with nullability/default guardrails, REST/upload/login/OpenAPI sync, virtual-field collision protection, and confirmDelete brakes', async () => {
      // 1. 400 BAD_REQUEST when adding a non-nullable custom column without defaultValue
      for (const sysTable of ['system_users', 'system_files', 'system_roles']) {
        const badColRes = await request(server.app)
          .post(`/system/schema/tables/${sysTable}/columns`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ name: 'required_without_default', type: 'text', nullable: false });
        expect(badColRes.status).toBe(400);
        expect(readBody<ApiErrorResponse>(badColRes).error.code).toBe('BAD_REQUEST');
      }

      // 2. 400 BAD_REQUEST when creating non-nullable M2O or polymorphic relationship auto-creating columns on system_users
      const nonNullM2oSysRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'many-to-one',
          sourceTable: 'system_users',
          sourceColumn: 'strict_role_id',
          targetTable: 'system_roles',
          nullable: false,
        });
      expect(nonNullM2oSysRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(nonNullM2oSysRes).error.code).toBe('BAD_REQUEST');

      const nonNullPolySysRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'polymorphic',
          name: 'strict_poly_ref',
          sourceTable: 'system_users',
          allowedTables: ['system_roles'],
          nullable: false,
        });
      expect(nonNullPolySysRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(nonNullPolySysRes).error.code).toBe(
        'BAD_REQUEST',
      );

      // 3. Add custom columns on system_users, system_files, and system_roles
      const addBioRes = await request(server.app)
        .post('/system/schema/tables/system_users/columns')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'bio', type: 'text', nullable: true });
      expect(addBioRes.status).toBe(201);
      expect(
        readBody<ApiItemResponse<ManagedColumnMetadata>>(addBioRes).data.isSystem,
      ).toBe(false);

      const addPlanTierRes = await request(server.app)
        .post('/system/schema/tables/system_users/columns')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'plan_tier',
          type: 'enum',
          enumValues: ['free', 'pro', 'enterprise'],
          nullable: false,
          defaultValue: 'free',
        });
      expect(addPlanTierRes.status).toBe(201);
      const planTierMeta =
        readBody<ApiItemResponse<ManagedColumnMetadata>>(addPlanTierRes).data;
      expect(planTierMeta.isSystem).toBe(false);
      expect(planTierMeta.nullable).toBe(false);
      expect(planTierMeta.hasDefault).toBe(true);
      expect(planTierMeta.enumValues).toEqual(['free', 'pro', 'enterprise']);

      const addAltTextRes = await request(server.app)
        .post('/system/schema/tables/system_files/columns')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'alt_text', type: 'text', nullable: true });
      expect(addAltTextRes.status).toBe(201);

      const addFolderRes = await request(server.app)
        .post('/system/schema/tables/system_files/columns')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'folder',
          type: 'text',
          nullable: false,
          defaultValue: 'general',
        });
      expect(addFolderRes.status).toBe(201);

      const addBadgeColorRes = await request(server.app)
        .post('/system/schema/tables/system_roles/columns')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'badge_color', type: 'text', nullable: true });
      expect(addBadgeColorRes.status).toBe(201);

      // 4. Verify PATCH /columns guardrails on system_users and system_files
      const setBioNotNullRes = await request(server.app)
        .patch('/system/schema/tables/system_users/columns/bio')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ nullable: false });
      expect(setBioNotNullRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(setBioNotNullRes).error.code).toBe('BAD_REQUEST');

      const dropPlanDefaultRes = await request(server.app)
        .patch('/system/schema/tables/system_users/columns/plan_tier')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ defaultValue: null });
      expect(dropPlanDefaultRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(dropPlanDefaultRes).error.code).toBe(
        'BAD_REQUEST',
      );

      const changeFolderTypeRes = await request(server.app)
        .patch('/system/schema/tables/system_files/columns/folder')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ type: 'integer' });
      expect(changeFolderTypeRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(changeFolderTypeRes).error.code).toBe(
        'BAD_REQUEST',
      );

      for (const reservedNewName of ['password', 'email']) {
        const renameReservedRes = await request(server.app)
          .patch('/system/schema/tables/system_users/columns/bio')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ newName: reservedNewName });
        expect(renameReservedRes.status).toBe(403);
        expect(readBody<ApiErrorResponse>(renameReservedRes).error.code).toBe(
          'RESERVED_COLUMN',
        );
      }

      // 5. Verify GET /system/schema/tables/system_users reports isSystem: false on bio & plan_tier
      const inspectUsersRes = await request(server.app)
        .get('/system/schema/tables/system_users')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(inspectUsersRes.status).toBe(200);
      const inspectedUsers =
        readBody<ApiItemResponse<ManagedTableMetadata>>(inspectUsersRes).data;
      expect(inspectedUsers.columns.find((c) => c.name === 'bio')?.isSystem).toBe(false);
      expect(inspectedUsers.columns.find((c) => c.name === 'plan_tier')?.isSystem).toBe(
        false,
      );
      expect(inspectedUsers.columns.find((c) => c.name === 'email')?.isSystem).toBe(true);

      // 6. End-to-end across POST/PATCH /system/users, POST /system/login, POST /system/files/upload,
      //    POST/PATCH /system/roles, and GET /system/openapi.json
      const createUserDefaultRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'ext-signin@example.com',
          password: 'signin-strong-password-123',
        });
      expect(createUserDefaultRes.status).toBe(201);
      const createdDefaultUser =
        readBody<ApiItemResponse<ExtendedUserRow>>(createUserDefaultRes).data;
      expect(createdDefaultUser.bio).toBeNull();
      expect(createdDefaultUser.plan_tier).toBe('free');
      const customUserId = createdDefaultUser.id;

      const customLoginRes = await request(server.app).post('/system/login').send({
        email: 'ext-signin@example.com',
        password: 'signin-strong-password-123',
      });
      expect(customLoginRes.status).toBe(200);
      expect(readBody<ApiItemResponse<LoginPayload>>(customLoginRes).data.user.id).toBe(
        customUserId,
      );

      const patchUserCustomRes = await request(server.app)
        .patch(`/system/users/${customUserId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ bio: 'Distributed systems architect', plan_tier: 'enterprise' });
      expect(patchUserCustomRes.status).toBe(200);
      const patchedUser =
        readBody<ApiItemResponse<ExtendedUserRow>>(patchUserCustomRes).data;
      expect(patchedUser.bio).toBe('Distributed systems architect');
      expect(patchedUser.plan_tier).toBe('enterprise');

      const createExplicitUserRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'ext-pro@example.com',
          password: 'pro-strong-password-123',
          bio: 'Pro tier member',
          plan_tier: 'pro',
        });
      expect(createExplicitUserRes.status).toBe(201);
      expect(
        readBody<ApiItemResponse<ExtendedUserRow>>(createExplicitUserRes).data,
      ).toMatchObject({
        email: 'ext-pro@example.com',
        bio: 'Pro tier member',
        plan_tier: 'pro',
      });

      const uploadRes = await request(server.app)
        .post('/system/files/upload?filename=hero-banner.txt')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'text/plain')
        .send('hero-banner-binary-body');
      expect(uploadRes.status).toBe(201);
      const uploadedFile = readBody<ApiItemResponse<ExtendedFileRow>>(uploadRes).data;
      expect(uploadedFile.original_filename).toBe('hero-banner.txt');
      expect(uploadedFile.alt_text).toBeNull();
      expect(uploadedFile.folder).toBe('general');
      const uploadedFileId = uploadedFile.id;

      const patchFileRes = await request(server.app)
        .patch(`/system/files/${uploadedFileId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ alt_text: 'Homepage hero illustration', folder: 'marketing' });
      expect(patchFileRes.status).toBe(200);
      const patchedFile = readBody<ApiItemResponse<ExtendedFileRow>>(patchFileRes).data;
      expect(patchedFile.alt_text).toBe('Homepage hero illustration');
      expect(patchedFile.folder).toBe('marketing');

      const createRoleRes = await request(server.app)
        .post('/system/roles')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'staff_reviewer',
          description: 'Staff engineering reviewers',
          badge_color: '#2563eb',
        });
      expect(createRoleRes.status).toBe(201);
      const createdRole = readBody<ApiItemResponse<ExtendedRoleRow>>(createRoleRes).data;
      expect(createdRole.badge_color).toBe('#2563eb');
      const customRoleId = createdRole.id;

      const patchRoleRes = await request(server.app)
        .patch(`/system/roles/${customRoleId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ badge_color: '#16a34a' });
      expect(patchRoleRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<ExtendedRoleRow>>(patchRoleRes).data.badge_color,
      ).toBe('#16a34a');

      const openApiRes = await request(server.app)
        .get('/system/openapi.json')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(openApiRes.status).toBe(200);
      const openApiSchemas = readBody<OpenApiDocument>(openApiRes).components?.schemas;
      expect(openApiSchemas?.SystemUsersRow?.properties?.bio).toBeDefined();
      expect(openApiSchemas?.SystemUsersRow?.properties?.plan_tier?.enum).toEqual([
        'free',
        'pro',
        'enterprise',
      ]);
      expect(openApiSchemas?.SystemUsersWriteInput?.properties?.bio).toBeDefined();
      expect(openApiSchemas?.SystemUsersWriteInput?.properties?.plan_tier).toBeDefined();
      expect(openApiSchemas?.SystemFilesRow?.properties?.alt_text).toBeDefined();
      expect(openApiSchemas?.SystemFilesRow?.properties?.folder).toBeDefined();
      expect(openApiSchemas?.SystemFilesWriteInput?.properties?.alt_text).toBeDefined();
      expect(openApiSchemas?.SystemFilesWriteInput?.properties?.folder).toBeDefined();
      expect(openApiSchemas?.SystemRolesRow?.properties?.badge_color).toBeDefined();
      expect(
        openApiSchemas?.SystemRolesWriteInput?.properties?.badge_color,
      ).toBeDefined();

      // 7. Custom Relationships on & targeting system_users, system_files, system_roles
      // 7a. M2O on system_users (primary_role_id -> system_roles, nullable: true) + nested M2O read
      const primaryRoleRelRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'many-to-one',
          sourceTable: 'system_users',
          sourceColumn: 'primary_role_id',
          targetTable: 'system_roles',
          nullable: true,
        });
      expect(primaryRoleRelRes.status).toBe(201);
      const primaryRoleRel =
        readBody<ApiItemResponse<CreateRelationshipResult>>(primaryRoleRelRes).data;
      if (primaryRoleRel.kind !== 'many-to-one') {
        throw new Error('Expected many-to-one relationship');
      }
      const primaryRoleConName = primaryRoleRel.constraintName;

      const assignPrimaryRoleRes = await request(server.app)
        .patch(`/system/users/${customUserId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ primary_role_id: customRoleId });
      expect(assignPrimaryRoleRes.status).toBe(200);

      const nestedUserReadRes = await request(server.app)
        .get(
          `/system/users/${customUserId}?select=id,email,primary_role.name,primary_role.badge_color`,
        )
        .set('Authorization', `Bearer ${adminToken}`);
      expect(nestedUserReadRes.status).toBe(200);
      expect(readBody<ApiItemResponse<ExtendedUserRow>>(nestedUserReadRes).data).toEqual({
        id: customUserId,
        email: 'ext-signin@example.com',
        primary_role: {
          name: 'staff_reviewer',
          badge_color: '#16a34a',
        },
      });

      // 7b. Virtual-field collision protection: M2O password_id on system_users -> system_roles
      //     allocates relation name `system_roles_password_id` instead of colliding with `password`
      const passwordIdRelRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'many-to-one',
          sourceTable: 'system_users',
          sourceColumn: 'password_id',
          targetTable: 'system_roles',
          nullable: true,
        });
      expect(passwordIdRelRes.status).toBe(201);
      const passwordIdRel =
        readBody<ApiItemResponse<CreateRelationshipResult>>(passwordIdRelRes).data;
      if (passwordIdRel.kind !== 'many-to-one') {
        throw new Error('Expected many-to-one relationship');
      }
      const passwordIdConName = passwordIdRel.constraintName;
      expect(passwordIdRel.relations.map((r) => r.name)).toContain(
        'system_roles_password_id',
      );
      expect(passwordIdRel.relations.map((r) => r.name)).not.toContain('password');

      const usersRelCheckRes = await request(server.app)
        .get('/system/schema/tables/system_users')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(usersRelCheckRes.status).toBe(200);
      const usersRelNames = readBody<ApiItemResponse<ManagedTableMetadata>>(
        usersRelCheckRes,
      ).data.relations.map((r) => r.name);
      expect(usersRelNames).toContain('system_roles_password_id');
      expect(usersRelNames).not.toContain('password');

      // 7c. M2M on system_users <-> system_roles with omitted junctionTable creates `users_roles`
      const sysM2mRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'many-to-many',
          sourceTable: 'system_users',
          targetTable: 'system_roles',
        });
      expect(sysM2mRes.status).toBe(201);
      const sysM2m = readBody<ApiItemResponse<CreateRelationshipResult>>(sysM2mRes).data;
      if (sysM2m.kind !== 'many-to-many') {
        throw new Error('Expected many-to-many relationship');
      }
      expect(sysM2m.junctionTable).toBe('users_roles');

      const junctionInspectRes = await request(server.app)
        .get('/system/schema/tables/users_roles')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(junctionInspectRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<ManagedTableMetadata>>(junctionInspectRes).data.isSystem,
      ).toBe(false);

      // 7d. Polymorphic link on system_files (`attached_to`, allowedTables: ['system_users', 'system_roles'])
      const filesPolyRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'polymorphic',
          name: 'attached_to',
          sourceTable: 'system_files',
          allowedTables: ['system_users', 'system_roles'],
          nullable: true,
        });
      expect(filesPolyRes.status).toBe(201);
      const filesPoly =
        readBody<ApiItemResponse<CreateRelationshipResult>>(filesPolyRes).data;
      if (filesPoly.kind !== 'polymorphic') {
        throw new Error('Expected polymorphic relationship');
      }
      expect(filesPoly.typeColumn).toBe('attached_to_table');
      expect(filesPoly.keyColumn).toBe('attached_to_id');
      expect(filesPoly.allowedTables).toEqual(['system_users', 'system_roles']);

      const linkFilePolyRes = await request(server.app)
        .patch(`/system/files/${uploadedFileId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ attached_to_table: 'system_roles', attached_to_id: customRoleId });
      expect(linkFilePolyRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<ExtendedFileRow>>(linkFilePolyRes).data,
      ).toMatchObject({
        attached_to_table: 'system_roles',
        attached_to_id: customRoleId,
      });

      // 8. Row-count delete brake (409 CONFLICT without confirmDelete: true) & clean deletion
      //    of custom relationships and columns on system_users, system_files, and system_roles
      const blockedDropM2oRes = await request(server.app)
        .delete(
          `/system/schema/relationships/system_users/${primaryRoleConName}?dropColumn=true`,
        )
        .set('Authorization', `Bearer ${adminToken}`);
      expect(blockedDropM2oRes.status).toBe(409);
      expect(readBody<ApiErrorResponse>(blockedDropM2oRes).error.code).toBe('CONFLICT');

      const confirmedDropM2oRes = await request(server.app)
        .delete(
          `/system/schema/relationships/system_users/${primaryRoleConName}?dropColumn=true&confirmDelete=true`,
        )
        .set('Authorization', `Bearer ${adminToken}`);
      expect(confirmedDropM2oRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<DeleteRelationshipResult>>(confirmedDropM2oRes).data
          .droppedColumn,
      ).toBe('primary_role_id');

      const confirmedDropPasswordIdRes = await request(server.app)
        .delete(
          `/system/schema/relationships/system_users/${passwordIdConName}?dropColumn=true&confirmDelete=true`,
        )
        .set('Authorization', `Bearer ${adminToken}`);
      expect(confirmedDropPasswordIdRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<DeleteRelationshipResult>>(confirmedDropPasswordIdRes)
          .data.droppedColumn,
      ).toBe('password_id');

      const blockedDropPolyRes = await request(server.app)
        .delete('/system/schema/relationships/system_files/attached_to?dropColumn=true')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(blockedDropPolyRes.status).toBe(409);
      expect(readBody<ApiErrorResponse>(blockedDropPolyRes).error.code).toBe('CONFLICT');

      const confirmedDropPolyRes = await request(server.app)
        .delete(
          '/system/schema/relationships/system_files/attached_to?dropColumn=true&confirmDelete=true',
        )
        .set('Authorization', `Bearer ${adminToken}`);
      expect(confirmedDropPolyRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<DeleteRelationshipResult>>(confirmedDropPolyRes).data
          .droppedColumns,
      ).toEqual(['attached_to_table', 'attached_to_id']);

      const dropJunctionRes = await request(server.app)
        .delete('/system/schema/tables/users_roles?confirmDelete=true')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(dropJunctionRes.status).toBe(200);

      const customFieldDrops: Array<{
        table: string;
        field: string;
        checkBrake: boolean;
      }> = [
        { table: 'system_users', field: 'bio', checkBrake: true },
        { table: 'system_users', field: 'plan_tier', checkBrake: false },
        { table: 'system_files', field: 'alt_text', checkBrake: true },
        { table: 'system_files', field: 'folder', checkBrake: false },
        { table: 'system_roles', field: 'badge_color', checkBrake: true },
      ];

      for (const item of customFieldDrops) {
        if (item.checkBrake) {
          const brakeRes = await request(server.app)
            .delete(`/system/schema/tables/${item.table}/columns/${item.field}`)
            .set('Authorization', `Bearer ${adminToken}`);
          expect(brakeRes.status).toBe(409);
          const errBody = readBody<ApiErrorResponse>(brakeRes).error;
          expect(errBody.code).toBe('CONFLICT');
          expect(Number(errBody.details?.rowCount)).toBeGreaterThanOrEqual(1);
        }

        const delRes = await request(server.app)
          .delete(
            `/system/schema/tables/${item.table}/columns/${item.field}?confirmDelete=true`,
          )
          .set('Authorization', `Bearer ${adminToken}`);
        expect(delRes.status).toBe(200);
        expect(readBody<ApiItemResponse<DeleteFieldResult>>(delRes).data).toEqual({
          deleted: true,
          table: item.table,
          column: item.field,
        });
      }

      // Verify built-in relation names on system_users (e.g. `system_roles`) cannot be hijacked by custom columns,
      // and custom FK `system_roles_id` safely falls back without displacing built-in `system_roles`
      const hijackSysRolesColRes = await request(server.app)
        .post('/system/schema/tables/system_users/columns')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'system_roles', type: 'text', nullable: true });
      expect(hijackSysRolesColRes.status).toBe(403);
      expect(readBody<ApiErrorResponse>(hijackSysRolesColRes).error.code).toBe(
        'RESERVED_COLUMN',
      );

      const sysRolesIdRelRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'many-to-one',
          sourceTable: 'system_users',
          sourceColumn: 'system_roles_id',
          targetTable: 'system_roles',
          nullable: true,
        });
      expect(sysRolesIdRelRes.status).toBe(201);
      const sysRolesIdRel =
        readBody<ApiItemResponse<CreateRelationshipResult>>(sysRolesIdRelRes).data;
      if (sysRolesIdRel.kind !== 'many-to-one') {
        throw new Error('Expected many-to-one system_roles_id result');
      }
      const sysUsersAfterRolesIdRes = await request(server.app)
        .get('/system/schema/tables/system_users')
        .set('Authorization', `Bearer ${adminToken}`);
      const sysUsersRels = readBody<ApiItemResponse<ManagedTableMetadata>>(
        sysUsersAfterRolesIdRes,
      ).data.relations;
      expect(sysUsersRels.find((r) => r.name === 'system_roles')?.kind).toBe(
        'many-to-many',
      );
      expect(
        sysUsersRels.some(
          (r) =>
            r.kind === 'many-to-one' &&
            r.sourceColumn === 'system_roles_id' &&
            r.name === 'system_roles_system_roles_id',
        ),
      ).toBe(true);

      const dropSysRolesIdRelRes = await request(server.app)
        .delete(
          `/system/schema/relationships/system_users/${sysRolesIdRel.constraintName}?dropColumn=true&confirmDelete=true`,
        )
        .set('Authorization', `Bearer ${adminToken}`);
      expect(dropSysRolesIdRelRes.status).toBe(200);

      // Verify `DEFAULT NULL` + `SET NOT NULL` bypass is blocked on system_users
      const nullDefColRes = await request(server.app)
        .post('/system/schema/tables/system_users/columns')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'temp_null_def',
          type: 'text',
          nullable: true,
          defaultValue: null,
        });
      expect(nullDefColRes.status).toBe(201);

      const blockedSetNotNullOnNullDefRes = await request(server.app)
        .patch('/system/schema/tables/system_users/columns/temp_null_def')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ nullable: false });
      expect(blockedSetNotNullOnNullDefRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(blockedSetNotNullOnNullDefRes).error.code).toBe(
        'BAD_REQUEST',
      );

      const dropTempNullDefRes = await request(server.app)
        .delete(
          '/system/schema/tables/system_users/columns/temp_null_def?confirmDelete=true',
        )
        .set('Authorization', `Bearer ${adminToken}`);
      expect(dropTempNullDefRes.status).toBe(200);

      // Verify custom columns were cleanly dropped while built-in system columns remain intact
      const [cleanUsersRes, cleanFilesRes, cleanRolesRes] = await Promise.all([
        request(server.app)
          .get('/system/schema/tables/system_users')
          .set('Authorization', `Bearer ${adminToken}`),
        request(server.app)
          .get('/system/schema/tables/system_files')
          .set('Authorization', `Bearer ${adminToken}`),
        request(server.app)
          .get('/system/schema/tables/system_roles')
          .set('Authorization', `Bearer ${adminToken}`),
      ]);
      expect(
        readBody<ApiItemResponse<ManagedTableMetadata>>(cleanUsersRes).data.columns.every(
          (c) => c.isSystem,
        ),
      ).toBe(true);
      expect(
        readBody<ApiItemResponse<ManagedTableMetadata>>(cleanFilesRes).data.columns.every(
          (c) => c.isSystem,
        ),
      ).toBe(true);
      expect(
        readBody<ApiItemResponse<ManagedTableMetadata>>(cleanRolesRes).data.columns.every(
          (c) => c.isSystem,
        ),
      ).toBe(true);
    });

    it('edits foreign-key onDelete and polymorphic allowedTables in place via PATCH /system/schema/relationships/:table/:constraintName with transactional rollback on constraint violations', async () => {
      // 1. Create rel_authors and rel_books with M2O author_id (nullable: true, onDelete: 'restrict')
      const createAuthorsRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'rel_authors',
          primaryKey: 'uuid',
          columns: [{ name: 'name', type: 'text', nullable: false }],
        });
      expect(createAuthorsRes.status).toBe(201);

      const createBooksRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'rel_books',
          primaryKey: 'uuid',
          columns: [{ name: 'title', type: 'text', nullable: false }],
        });
      expect(createBooksRes.status).toBe(201);

      const createAuthorFkRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'many-to-one',
          sourceTable: 'rel_books',
          sourceColumn: 'author_id',
          targetTable: 'rel_authors',
          nullable: true,
          onDelete: 'restrict',
        });
      expect(createAuthorFkRes.status).toBe(201);
      const createdAuthorFk =
        readBody<ApiItemResponse<CreateRelationshipResult>>(createAuthorFkRes).data;
      if (createdAuthorFk.kind !== 'many-to-one') {
        throw new Error('Expected many-to-one relationship');
      }
      const authorFkConName = createdAuthorFk.constraintName;
      expect(createdAuthorFk.onDelete).toBe('restrict');

      // 2. Verify restrict blocks deleting a referenced rel_authors row
      const author1Res = await request(server.app)
        .post('/rel_authors')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Ursula K. Le Guin' });
      expect(author1Res.status).toBe(201);
      const author1Id = readBody<ApiItemResponse<RelAuthorRow>>(author1Res).data.id;

      const book1Res = await request(server.app)
        .post('/rel_books')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ title: 'A Wizard of Earthsea', author_id: author1Id });
      expect(book1Res.status).toBe(201);
      const book1Id = readBody<ApiItemResponse<RelBookRow>>(book1Res).data.id;

      const blockedAuthorDelRes = await request(server.app)
        .delete(`/rel_authors/${author1Id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(blockedAuthorDelRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(blockedAuthorDelRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      // 3. PATCH onDelete -> 'set_null' in place (preserving constraintName) & verify deleting author sets author_id = null
      const patchSetNullRes = await request(server.app)
        .patch(`/system/schema/relationships/rel_books/${authorFkConName}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ onDelete: 'set_null' });
      expect(patchSetNullRes.status).toBe(200);
      const setNullResult =
        readBody<ApiItemResponse<UpdateRelationshipResult>>(patchSetNullRes).data;
      expect(setNullResult.kind).toBe('many-to-one');
      if (setNullResult.kind !== 'many-to-one') {
        throw new Error('Expected many-to-one update result');
      }
      expect(setNullResult.constraintName).toBe(authorFkConName);
      expect(setNullResult.onDelete).toBe('set_null');

      const delAuthor1Res = await request(server.app)
        .delete(`/rel_authors/${author1Id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delAuthor1Res.status).toBe(200);

      const getBook1AfterSetNullRes = await request(server.app)
        .get(`/rel_books/${book1Id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(getBook1AfterSetNullRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<RelBookRow>>(getBook1AfterSetNullRes).data.author_id,
      ).toBeNull();

      // 4. PATCH onDelete -> 'cascade' in place & verify deleting an author cascades to delete its book
      const patchCascadeRes = await request(server.app)
        .patch(`/system/schema/relationships/rel_books/${authorFkConName}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ onDelete: 'cascade' });
      expect(patchCascadeRes.status).toBe(200);
      const cascadeResult =
        readBody<ApiItemResponse<UpdateRelationshipResult>>(patchCascadeRes).data;
      if (cascadeResult.kind !== 'many-to-one') {
        throw new Error('Expected many-to-one update result');
      }
      expect(cascadeResult.constraintName).toBe(authorFkConName);
      expect(cascadeResult.onDelete).toBe('cascade');

      // Verify covering B-tree index remains intact (`hasCoveringIndex: true`) and zero `MISSING_FK_INDEX` warnings are emitted
      const [booksTableMetaRes, schemaAfterFkPatchRes] = await Promise.all([
        request(server.app)
          .get('/system/schema/tables/rel_books')
          .set('Authorization', `Bearer ${adminToken}`),
        request(server.app)
          .get('/system/schema')
          .set('Authorization', `Bearer ${adminToken}`),
      ]);
      expect(booksTableMetaRes.status).toBe(200);
      const booksFkAfterPatch = readBody<ApiItemResponse<ManagedTableMetadata>>(
        booksTableMetaRes,
      ).data.foreignKeys.find((fk) => fk.constraintName === authorFkConName);
      expect(booksFkAfterPatch?.hasCoveringIndex).toBe(true);
      expect(booksFkAfterPatch?.onDelete).toBe('cascade');
      expect(
        readBody<ApiItemResponse<ManagedSchemaSnapshot>>(
          schemaAfterFkPatchRes,
        ).data.warnings.filter((w) => w.table === 'rel_books'),
      ).toEqual([]);

      const author2Res = await request(server.app)
        .post('/rel_authors')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Octavia E. Butler' });
      expect(author2Res.status).toBe(201);
      const author2Id = readBody<ApiItemResponse<RelAuthorRow>>(author2Res).data.id;

      const book2Res = await request(server.app)
        .post('/rel_books')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ title: 'Kindred', author_id: author2Id });
      expect(book2Res.status).toBe(201);
      const book2Id = readBody<ApiItemResponse<RelBookRow>>(book2Res).data.id;

      const delAuthor2Res = await request(server.app)
        .delete(`/rel_authors/${author2Id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delAuthor2Res.status).toBe(200);

      const getBook2AfterCascadeRes = await request(server.app)
        .get(`/rel_books/${book2Id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(getBook2AfterCascadeRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(getBook2AfterCascadeRes).error.code).toBe(
        'NOT_FOUND',
      );

      // Remove remaining book1 so we can add a NOT NULL FK column cleanly on rel_books
      const cleanupBook1Res = await request(server.app)
        .delete(`/rel_books/${book1Id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(cleanupBook1Res.status).toBe(200);

      // 5. Verify 400 BAD_REQUEST guardrails on PATCH /system/schema/relationships/:table/:constraintName
      // 5a. onDelete: 'set_null' when FK column is NOT NULL
      const strictFkRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'many-to-one',
          sourceTable: 'rel_books',
          sourceColumn: 'strict_author_id',
          targetTable: 'rel_authors',
          nullable: false,
          onDelete: 'cascade',
        });
      expect(strictFkRes.status).toBe(201);
      const strictFk =
        readBody<ApiItemResponse<CreateRelationshipResult>>(strictFkRes).data;
      if (strictFk.kind !== 'many-to-one') {
        throw new Error('Expected many-to-one relationship');
      }

      const invalidSetNullOnNotNullRes = await request(server.app)
        .patch(`/system/schema/relationships/rel_books/${strictFk.constraintName}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ onDelete: 'set_null' });
      expect(invalidSetNullOnNotNullRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(invalidSetNullOnNotNullRes).error.code).toBe(
        'BAD_REQUEST',
      );

      // 5b. onDelete: 'restrict' when FK references system_users or system_roles
      for (const [colName, targetSysTable] of [
        ['editor_user_id', 'system_users'],
        ['reviewer_role_id', 'system_roles'],
      ] as const) {
        const sysTargetFkRes = await request(server.app)
          .post('/system/schema/relationships')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({
            kind: 'many-to-one',
            sourceTable: 'rel_books',
            sourceColumn: colName,
            targetTable: targetSysTable,
            nullable: true,
          });
        expect(sysTargetFkRes.status).toBe(201);
        const sysTargetFk =
          readBody<ApiItemResponse<CreateRelationshipResult>>(sysTargetFkRes).data;
        if (sysTargetFk.kind !== 'many-to-one') {
          throw new Error('Expected many-to-one relationship');
        }

        const restrictSysTargetRes = await request(server.app)
          .patch(`/system/schema/relationships/rel_books/${sysTargetFk.constraintName}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ onDelete: 'restrict' });
        expect(restrictSysTargetRes.status).toBe(400);
        expect(readBody<ApiErrorResponse>(restrictSysTargetRes).error.code).toBe(
          'BAD_REQUEST',
        );
      }

      // 5c. Neither or both of onDelete and allowedTables provided
      const emptyPayloadRes = await request(server.app)
        .patch(`/system/schema/relationships/rel_books/${authorFkConName}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(emptyPayloadRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(emptyPayloadRes).error.code).toBe('BAD_REQUEST');

      const bothPropsRes = await request(server.app)
        .patch(`/system/schema/relationships/rel_books/${authorFkConName}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ onDelete: 'cascade', allowedTables: ['rel_authors'] });
      expect(bothPropsRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(bothPropsRes).error.code).toBe('BAD_REQUEST');

      // 6. Polymorphic allowedTables in-place editing & transactional rollback on invalid narrowing
      const createAuditRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'rel_audit',
          primaryKey: 'uuid',
          columns: [{ name: 'action', type: 'text', nullable: false }],
        });
      expect(createAuditRes.status).toBe(201);

      const createPolyAuditRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'polymorphic',
          name: 'item',
          sourceTable: 'rel_audit',
          allowedTables: ['rel_authors'],
          nullable: true,
        });
      expect(createPolyAuditRes.status).toBe(201);

      const author3Res = await request(server.app)
        .post('/rel_authors')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'N. K. Jemisin' });
      expect(author3Res.status).toBe(201);
      const author3Id = readBody<ApiItemResponse<RelAuthorRow>>(author3Res).data.id;

      const book3Res = await request(server.app)
        .post('/rel_books')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'The Fifth Season',
          author_id: author3Id,
          strict_author_id: author3Id,
        });
      expect(book3Res.status).toBe(201);
      const book3Id = readBody<ApiItemResponse<RelBookRow>>(book3Res).data.id;

      // Writing item_table: 'rel_books' fails with 422 VALIDATION_ERROR before expanding allowedTables
      const disallowedAuditRes = await request(server.app)
        .post('/rel_audit')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          action: 'catalog_book',
          item_table: 'rel_books',
          item_id: book3Id,
        });
      expect(disallowedAuditRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(disallowedAuditRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      // Expand allowedTables in place via PATCH /system/schema/relationships/rel_audit/item
      const expandPolyRes = await request(server.app)
        .patch('/system/schema/relationships/rel_audit/item')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ allowedTables: ['rel_authors', 'rel_books'] });
      expect(expandPolyRes.status).toBe(200);
      const expandedPoly =
        readBody<ApiItemResponse<UpdateRelationshipResult>>(expandPolyRes).data;
      expect(expandedPoly.kind).toBe('polymorphic');
      if (expandedPoly.kind !== 'polymorphic') {
        throw new Error('Expected polymorphic update result');
      }
      expect(expandedPoly.name).toBe('item');
      expect(expandedPoly.allowedTables).toEqual(['rel_authors', 'rel_books']);

      // Now writing item_table: 'rel_books' succeeds with 201
      const allowedAuditRes = await request(server.app)
        .post('/rel_audit')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          action: 'catalog_book',
          item_table: 'rel_books',
          item_id: book3Id,
        });
      expect(allowedAuditRes.status).toBe(201);
      expect(readBody<ApiItemResponse<RelAuditRow>>(allowedAuditRes).data).toMatchObject({
        action: 'catalog_book',
        item_table: 'rel_books',
        item_id: book3Id,
      });

      // Narrowing allowedTables back to ['rel_authors'] while a 'rel_books' row exists fails with 422 VALIDATION_ERROR and rolls back cleanly
      const narrowFailRes = await request(server.app)
        .patch('/system/schema/relationships/rel_audit/item')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ allowedTables: ['rel_authors'] });
      expect(narrowFailRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(narrowFailRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      // Verify clean transactional rollback: metadata & previous CHECK constraint remain intact
      const inspectAuditRes = await request(server.app)
        .get('/system/schema/tables/rel_audit')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(inspectAuditRes.status).toBe(200);
      const auditMeta =
        readBody<ApiItemResponse<ManagedTableMetadata>>(inspectAuditRes).data;
      const itemRel = auditMeta.relations.find((r) => r.name === 'item');
      expect(itemRel).toMatchObject({
        kind: 'polymorphic',
        name: 'item',
        allowedTables: ['rel_authors', 'rel_books'],
      });

      const stillAllowedBookAuditRes = await request(server.app)
        .post('/rel_audit')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          action: 'reverify_book',
          item_table: 'rel_books',
          item_id: book3Id,
        });
      expect(stillAllowedBookAuditRes.status).toBe(201);

      const stillBlockedCustomerAuditRes = await request(server.app)
        .post('/rel_audit')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          action: 'unauthorized_target',
          item_table: 'customers',
          item_id: customerId,
        });
      expect(stillBlockedCustomerAuditRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(stillBlockedCustomerAuditRes).error.code).toBe(
        'VALIDATION_ERROR',
      );
    });
  });
});
