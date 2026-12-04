import { createHash, createHmac } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat, unlink } from 'node:fs/promises';
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestPostgres, type TestPostgresInstance } from '@freebase-fun/test-harness';
import {
  buildContentDispositionHeader,
  buildS3ObjectUrl,
  createFreebaseServer,
  createLocalStorageAdapter,
  createS3StorageAdapter,
  loadServerConfig,
  redactConnectionCredentials,
  signAwsSigV4Headers,
  type FreebaseServerInstance,
  type CreateRelationshipResult,
  type SystemFileRow,
  type WriteLifecycleEvent,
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

interface RecordedS3Call {
  method: string;
  pathname: string;
  authorization: string;
  contentSha256: string;
  range?: string;
}

function readBody<T>(res: { body: T }): T {
  return res.body;
}

function sha256Hex(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function verifySigV4Request(params: {
  req: IncomingMessage;
  body: Buffer;
  expectedAccessKeyId: string;
  secretAccessKey: string;
  expectedRegion: string;
}): boolean {
  const authHeader =
    typeof params.req.headers.authorization === 'string'
      ? params.req.headers.authorization
      : '';
  const amzDate =
    typeof params.req.headers['x-amz-date'] === 'string'
      ? params.req.headers['x-amz-date']
      : '';
  const contentSha256 =
    typeof params.req.headers['x-amz-content-sha256'] === 'string'
      ? params.req.headers['x-amz-content-sha256']
      : '';

  const authMatch =
    /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request,\s*SignedHeaders=([^,]+),\s*Signature=([0-9a-f]{64})$/.exec(
      authHeader,
    );
  if (!authMatch) {
    return false;
  }

  const [, accessKeyId, dateStamp, region, signedHeadersRaw, providedSig] = authMatch;
  if (
    accessKeyId !== params.expectedAccessKeyId ||
    region !== params.expectedRegion ||
    !amzDate.startsWith(dateStamp ?? '')
  ) {
    return false;
  }

  const actualPayloadHash = sha256Hex(params.body);
  if (contentSha256 !== actualPayloadHash) {
    return false;
  }

  const rawUrl = params.req.url ?? '/';
  const parsedUrl = new URL(rawUrl, `http://${params.req.headers.host ?? 'localhost'}`);
  const signedHeaderList = (signedHeadersRaw ?? '').split(';');

  const canonicalHeaders = signedHeaderList
    .map((headerName) => {
      const rawVal = params.req.headers[headerName];
      const strVal = Array.isArray(rawVal) ? (rawVal[0] ?? '') : (rawVal ?? '');
      return `${headerName}:${strVal.trim().replace(/\s+/g, ' ')}\n`;
    })
    .join('');

  const canonicalRequest = [
    params.req.method ?? 'GET',
    parsedUrl.pathname,
    '',
    canonicalHeaders,
    signedHeadersRaw ?? '',
    contentSha256,
  ].join('\n');

  const credentialScope = `${dateStamp ?? ''}/${region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp ?? '');
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const expectedSig = createHmac('sha256', kSigning)
    .update(stringToSign, 'utf8')
    .digest('hex');

  return expectedSig === providedSig;
}

async function listAllFilesRecursively(dirPath: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
  const results: string[] = [];
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const nested = await listAllFilesRecursively(full);
      results.push(...nested);
    } else {
      results.push(full);
    }
  }
  return results;
}

describe('File Storage — Config, Adapters, Local Disk & S3 Integration', () => {
  describe('1. Config Validation, Path Traversal Guard & S3 URL Encoding', () => {
    it('validates storage config defaults, unlimited 0 max bytes, negative rejection, and required S3 credentials', () => {
      const defaults = loadServerConfig({
        DATABASE_URL: 'postgres://localhost:5432/freebase',
      });
      expect(defaults.storageDriver).toBe('local');
      expect(defaults.storageLocalDir).toBe('./storage');
      expect(defaults.storageMaxFileBytes).toBe(52_428_800);
      expect(defaults.s3Region).toBe('us-east-1');
      expect(defaults.s3ForcePathStyle).toBe(false);

      const unlimited = loadServerConfig({
        DATABASE_URL: 'postgres://localhost:5432/freebase',
        STORAGE_MAX_FILE_BYTES: '0',
      });
      expect(unlimited.storageMaxFileBytes).toBe(0);

      expect(() =>
        loadServerConfig({
          DATABASE_URL: 'postgres://localhost:5432/freebase',
          STORAGE_MAX_FILE_BYTES: '-1',
        }),
      ).toThrow(/STORAGE_MAX_FILE_BYTES/);

      expect(() =>
        loadServerConfig({
          DATABASE_URL: 'postgres://localhost:5432/freebase',
          STORAGE_DRIVER: 'gcs',
        }),
      ).toThrow(/STORAGE_DRIVER/);

      expect(() =>
        loadServerConfig({
          DATABASE_URL: 'postgres://localhost:5432/freebase',
          STORAGE_DRIVER: 's3',
        }),
      ).toThrow(/S3_BUCKET/);

      expect(() =>
        loadServerConfig({
          DATABASE_URL: 'postgres://localhost:5432/freebase',
          STORAGE_DRIVER: 's3',
          S3_BUCKET: 'uploads',
        }),
      ).toThrow(/S3_ACCESS_KEY_ID/);

      expect(() =>
        loadServerConfig({
          DATABASE_URL: 'postgres://localhost:5432/freebase',
          STORAGE_DRIVER: 's3',
          S3_BUCKET: 'uploads',
          S3_ACCESS_KEY_ID: 'AKIA_TEST',
        }),
      ).toThrow(/S3_SECRET_ACCESS_KEY/);

      expect(() =>
        loadServerConfig({
          DATABASE_URL: 'postgres://localhost:5432/freebase',
          S3_ENDPOINT: 'https://user:secret@s3.example.com',
        }),
      ).toThrow(/must not embed credentials/);

      expect(
        redactConnectionCredentials(
          'Invalid URL: postgres://freebase:super_secret_pw_123@bad host:5432/db',
        ),
      ).toBe('Invalid URL: postgres://freebase:[REDACTED]@bad host:5432/db');
      expect(
        redactConnectionCredentials(
          'postgresql://admin:another_secret@db.internal:5432/prod',
        ),
      ).toBe('postgresql://admin:[REDACTED]@db.internal:5432/prod');
    });

    it('blocks local storage path traversal attempts and encodes S3 virtual-hosted + path-style URLs per RFC 3986', async () => {
      const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'freebase-local-guard-'));
      try {
        const adapter = createLocalStorageAdapter({ localDir: tmpRoot });

        await expect(
          adapter.putObject({
            storageKey: '../escape.txt',
            contentType: 'text/plain',
            body: Buffer.from('nope'),
          }),
        ).rejects.toThrow(/escapes configured storage directory/);

        await expect(adapter.getObject('nested/../../escape.txt')).rejects.toThrow(
          /escapes configured storage directory/,
        );

        await expect(adapter.deleteObject('nested\\escape.txt')).rejects.toThrow(
          /Invalid storage key/,
        );

        // Idempotent delete on non-existent valid key succeeds cleanly
        await expect(
          adapter.deleteObject('missing-id/file.txt'),
        ).resolves.toBeUndefined();
      } finally {
        await rm(tmpRoot, { recursive: true, force: true });
      }

      const virtualHosted = buildS3ObjectUrl(
        {
          bucket: 'assets-prod',
          region: 'eu-west-1',
          forcePathStyle: false,
        },
        "1234/report (final)!'*.pdf",
      );
      expect(virtualHosted.toString()).toBe(
        'https://assets-prod.s3.eu-west-1.amazonaws.com/1234/report%20%28final%29%21%27%2A.pdf',
      );

      const pathStyleR2 = buildS3ObjectUrl(
        {
          bucket: 'assets-prod',
          region: 'auto',
          endpoint: 'https://acct123.r2.cloudflarestorage.com?z=9&a=1',
          forcePathStyle: true,
        },
        '1234/avatar+v2 100%.png',
      );
      expect(pathStyleR2.toString()).toBe(
        'https://acct123.r2.cloudflarestorage.com/assets-prod/1234/avatar%2Bv2%20100%25.png?z=9&a=1',
      );

      // Direct SigV4 signing normalizes unencoded !'()* in pathname + sorts query params canonically
      const signedWithSpecials = signAwsSigV4Headers({
        method: 'GET',
        url: new URL(
          'https://assets-prod.s3.us-east-1.amazonaws.com/1234/file!name(1).txt?z=last&a=first',
        ),
        region: 'us-east-1',
        accessKeyId: 'AKIA_UNIT',
        secretAccessKey: 'super-secret-unit-key-never-log',
        payloadHash: sha256Hex(''),
        now: new Date('2026-11-30T00:00:00.000Z'),
      });
      const signedCanonical = signAwsSigV4Headers({
        method: 'GET',
        url: new URL(
          'https://assets-prod.s3.us-east-1.amazonaws.com/1234/file%21name%281%29.txt?a=first&z=last',
        ),
        region: 'us-east-1',
        accessKeyId: 'AKIA_UNIT',
        secretAccessKey: 'super-secret-unit-key-never-log',
        payloadHash: sha256Hex(''),
        now: new Date('2026-11-30T00:00:00.000Z'),
      });
      expect(signedWithSpecials.authorization).toBe(signedCanonical.authorization);

      // Content-Disposition handles UTF-8, CR/LF/control injection, path separators, and lone UTF-16 surrogates
      const utf8Disp = buildContentDispositionHeader(
        '../../evil\r\n/résumé "2026"\uD800.pdf',
        'application/pdf',
        false,
      );
      expect(utf8Disp).not.toMatch(/[\r\n]/);
      expect(utf8Disp).toBe(
        'inline; filename="r_sum_ 2026_.pdf"; filename*=UTF-8\'\'r%C3%A9sum%C3%A9%20%222026%22%EF%BF%BD.pdf',
      );
    });

    it('enforces AbortSignal timeout on hung S3 endpoints and never leaks S3_SECRET_ACCESS_KEY in errors', async () => {
      const secretKey = 'DO_NOT_LEAK_THIS_S3_SECRET_KEY_999';
      const openConnections = new Set<ServerResponse>();
      const hungServer = createServer((_req, res) => {
        openConnections.add(res);
      });

      await new Promise<void>((resolve) => {
        hungServer.listen(0, '127.0.0.1', () => {
          resolve();
        });
      });

      try {
        const addr = hungServer.address();
        const port = addr && typeof addr === 'object' ? addr.port : 0;
        const adapter = createS3StorageAdapter({
          bucket: 'hung-bucket',
          region: 'us-east-1',
          endpoint: `http://127.0.0.1:${port}`,
          accessKeyId: 'AKIA_HUNG',
          secretAccessKey: secretKey,
          forcePathStyle: true,
          requestTimeoutMs: 80,
        });

        let caughtPutErr: unknown;
        try {
          await adapter.putObject({
            storageKey: 'id/test.txt',
            contentType: 'text/plain',
            body: Buffer.from('hello'),
          });
        } catch (err) {
          caughtPutErr = err;
        }
        expect(caughtPutErr).toBeInstanceOf(Error);
        const errText =
          caughtPutErr instanceof Error
            ? `${caughtPutErr.message} ${caughtPutErr.stack ?? ''}`
            : '';
        expect(errText).toContain('timed out');
        expect(errText).not.toContain(secretKey);
      } finally {
        for (const res of openConnections) {
          res.destroy();
        }
        await new Promise<void>((resolve) => {
          hungServer.close(() => {
            resolve();
          });
        });
      }
    });
  });

  describe('2. Local Disk End-to-End Integration with Real Postgres', () => {
    let pg: TestPostgresInstance;
    let server: FreebaseServerInstance;
    let localStorageDir: string;
    const writeEvents: WriteLifecycleEvent[] = [];

    let adminToken = '';
    let aliceToken = '';
    let aliceUserId = '';
    let bobToken = '';
    let publicRoleId = '';

    beforeAll(async () => {
      pg = await startTestPostgres();
      localStorageDir = await mkdtemp(path.join(os.tmpdir(), 'freebase-storage-e2e-'));

      server = await createFreebaseServer({
        config: {
          databaseUrl: pg.connectionString,
          enableSystemTables: true,
          bootstrapOpenAccess: false,
          adminEmail: 'admin@storage.test',
          adminPassword: 'admin-password-123',
          storageDriver: 'local',
          storageLocalDir: localStorageDir,
          storageMaxFileBytes: 4096, // 4 KB server cap for testing limit enforcement
          logRequests: false,
        },
        plugins: [
          {
            name: 'storage-test-recorder',
            onAfterWrite: (events) => {
              writeEvents.push(...events);
            },
          },
        ],
      });

      const adminLoginRes = await request(server.app)
        .post('/system/login')
        .send({ email: 'admin@storage.test', password: 'admin-password-123' });
      expect(adminLoginRes.status).toBe(200);
      adminToken =
        readBody<ApiItemResponse<LoginPayload>>(adminLoginRes).data.access_token;

      // Create Alice, Bob, and "public" role
      const aliceRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ email: 'alice@storage.test', password: 'alice-password-123' });
      expect(aliceRes.status).toBe(201);
      aliceUserId = readBody<ApiItemResponse<{ id: string }>>(aliceRes).data.id;

      const bobRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ email: 'bob@storage.test', password: 'bob-password-123' });
      expect(bobRes.status).toBe(201);

      const publicRoleRes = await request(server.app)
        .post('/system/roles')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'public', description: 'Anonymous and authenticated baseline' });
      expect(publicRoleRes.status).toBe(201);
      publicRoleId = readBody<ApiItemResponse<{ id: string }>>(publicRoleRes).data.id;

      const aliceLogin = await request(server.app)
        .post('/system/login')
        .send({ email: 'alice@storage.test', password: 'alice-password-123' });
      aliceToken = readBody<ApiItemResponse<LoginPayload>>(aliceLogin).data.access_token;

      const bobLogin = await request(server.app)
        .post('/system/login')
        .send({ email: 'bob@storage.test', password: 'bob-password-123' });
      bobToken = readBody<ApiItemResponse<LoginPayload>>(bobLogin).data.access_token;
    });

    afterAll(async () => {
      try {
        await (server as FreebaseServerInstance | undefined)?.stop();
      } finally {
        await rm(localStorageDir, { recursive: true, force: true }).catch(
          () => undefined,
        );
        await (pg as TestPostgresInstance | undefined)?.stop();
      }
    });

    it('bootstraps system_files with covering uploaded_by index and zero MISSING_FK_INDEX warnings', () => {
      const registry = server.getSchemaRegistry();
      const filesSchema = registry.tables.get('system_files');
      expect(filesSchema).toBeDefined();
      expect(filesSchema?.routePath).toBe('/system/files');
      expect(filesSchema?.isInternal).toBe(false);
      expect(filesSchema?.foreignKeys.every((fk) => fk.hasCoveringIndex)).toBe(true);

      const fkWarnings = registry.warnings.filter((w) => {
        const code: string = w.code;
        return code === 'MISSING_FK_INDEX' && w.table === 'system_files';
      });
      expect(fkWarnings).toEqual([]);
    });

    it('conceals POST /system/files/upload with 404 NOT_FOUND from unauthorized callers before storing any file', async () => {
      const unauthRes = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${bobToken}`)
        .attach('file', Buffer.from('unauthorized-bytes'), {
          filename: 'secret.txt',
          contentType: 'text/plain',
        });

      expect(unauthRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(unauthRes).error.code).toBe('NOT_FOUND');
      expect(await listAllFilesRecursively(localStorageDir)).toEqual([]);
    });

    it('supports multipart upload (with title & metadata) and raw binary upload (X-File-Name), verifying disk bytes, sha256, and onAfterWrite', async () => {
      // Grant Alice owner-only CRUD on system_files (with 2 KB per-policy checkFilter cap on create)
      const alicePolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'alice-private-files',
          rules: [
            {
              table: 'system_files',
              action: 'create',
              columns: ['title', 'metadata'],
              checkFilter: {
                _and: [
                  { size_bytes: { _lessThanOrEquals: 2048 } },
                  {
                    _or: [
                      { mime_type: { _startsWith: 'image/' } },
                      { mime_type: { _equals: 'application/pdf' } },
                      { mime_type: { _equals: 'text/html' } },
                      { mime_type: { _equals: 'text/plain' } },
                    ],
                  },
                ],
              },
            },
            {
              table: 'system_files',
              action: 'read',
              columns: '*',
              rowFilter: { uploaded_by: { _equals: '$USER_ID' } },
            },
            {
              table: 'system_files',
              action: 'update',
              columns: ['title', 'original_filename', 'metadata'],
              rowFilter: { uploaded_by: { _equals: '$USER_ID' } },
            },
            {
              table: 'system_files',
              action: 'delete',
              columns: '*',
              rowFilter: { uploaded_by: { _equals: '$USER_ID' } },
            },
          ],
        });
      expect(alicePolicyRes.status).toBe(201);
      const alicePolicyId =
        readBody<ApiItemResponse<{ id: string }>>(alicePolicyRes).data.id;

      const grantRes = await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ user_id: aliceUserId, policy_id: alicePolicyId });
      expect(grantRes.status).toBe(201);

      // 1. Multipart upload (file BEFORE title and metadata to exercise trailing text fields!)
      const pngBytes = Buffer.from(
        '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489',
        'hex',
      );
      const expectedPngSha = sha256Hex(pngBytes);

      writeEvents.length = 0;
      const multipartRes = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${aliceToken}`)
        .attach('file', pngBytes, {
          filename: '../../My Avatar (2026).png',
          contentType: 'image/png',
        })
        .field('title', 'Alice Profile Avatar')
        .field('metadata', JSON.stringify({ alt: 'Alice smiling', width: 1 }));

      expect(multipartRes.status).toBe(201);
      const uploadedPng = readBody<ApiItemResponse<SystemFileRow>>(multipartRes).data;
      expect(uploadedPng.storage).toBe('local');
      expect(uploadedPng.original_filename).toBe('My Avatar (2026).png');
      expect(uploadedPng.storage_key).toBe(`${uploadedPng.id}/My_Avatar_2026_.png`);
      expect(uploadedPng.title).toBe('Alice Profile Avatar');
      expect(uploadedPng.mime_type).toBe('image/png');
      expect(uploadedPng.size_bytes).toBe(String(pngBytes.length));
      expect(uploadedPng.checksum_sha256).toBe(expectedPngSha);
      expect(uploadedPng.uploaded_by).toBe(aliceUserId);
      expect(uploadedPng.metadata).toEqual({ alt: 'Alice smiling', width: 1 });

      // Verify real file on local disk
      const diskBytes = await readFile(
        path.join(localStorageDir, uploadedPng.storage_key),
      );
      expect(Buffer.compare(diskBytes, pngBytes)).toBe(0);

      // Verify onAfterWrite fired
      expect(writeEvents).toHaveLength(1);
      expect(writeEvents[0]?.table).toBe('system_files');
      expect(writeEvents[0]?.action).toBe('create');
      expect(writeEvents[0]?.actor.userId).toBe(aliceUserId);

      // 2. Raw binary upload with X-File-Name and X-File-Title
      const pdfBytes = Buffer.from(
        '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF',
      );
      const binaryRes = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${aliceToken}`)
        .set('Content-Type', 'application/pdf')
        .set('X-File-Name', 'invoice-2026.pdf')
        .set('X-File-Title', 'Invoice 2026')
        .send(pdfBytes);

      expect(binaryRes.status).toBe(201);
      const uploadedPdf = readBody<ApiItemResponse<SystemFileRow>>(binaryRes).data;
      expect(uploadedPdf.original_filename).toBe('invoice-2026.pdf');
      expect(uploadedPdf.title).toBe('Invoice 2026');
      expect(uploadedPdf.mime_type).toBe('application/pdf');
      expect(uploadedPdf.size_bytes).toBe(String(pdfBytes.length));
      expect(uploadedPdf.checksum_sha256).toBe(sha256Hex(pdfBytes));
    });

    it('conceals private files from Bob (404 on metadata & content) until granted via the "public" role', async () => {
      const listRes = await request(server.app)
        .get('/system/files')
        .set('Authorization', `Bearer ${aliceToken}`);
      expect(listRes.status).toBe(200);
      const aliceFiles = readBody<ApiListResponse<SystemFileRow>>(listRes).data;
      const aliceFile = aliceFiles.find((f) => f.title === 'Alice Profile Avatar');
      const privateInvoice = aliceFiles.find((f) => f.title === 'Invoice 2026');
      if (!aliceFile || !privateInvoice) {
        throw new Error('Expected Alice uploaded avatar and invoice files');
      }

      // Bob gets 404 on both metadata and content
      const bobMetaRes = await request(server.app)
        .get(`/system/files/${aliceFile.id}`)
        .set('Authorization', `Bearer ${bobToken}`);
      expect(bobMetaRes.status).toBe(404);

      const bobContentRes = await request(server.app)
        .get(`/system/files/${aliceFile.id}/content`)
        .set('Authorization', `Bearer ${bobToken}`);
      expect(bobContentRes.status).toBe(404);

      // Invalid UUID syntax on /content returns 404 NOT_FOUND
      const badUuidRes = await request(server.app)
        .get('/system/files/not-a-uuid/content')
        .set('Authorization', `Bearer ${aliceToken}`);
      expect(badUuidRes.status).toBe(404);

      // Attach a public read policy (deliberately omitting storage_key from columns!) to "public" role
      const pubPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'public-read-tagged-files',
          rules: [
            {
              table: 'system_files',
              action: 'read',
              columns: ['id', 'original_filename', 'mime_type', 'size_bytes'],
              rowFilter: { title: { _equals: 'Alice Profile Avatar' } },
            },
          ],
        });
      expect(pubPolicyRes.status).toBe(201);
      const pubPolicyId = readBody<ApiItemResponse<{ id: string }>>(pubPolicyRes).data.id;

      const rolePolRes = await request(server.app)
        .post('/system/role_policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ role_id: publicRoleId, policy_id: pubPolicyId });
      expect(rolePolRes.status).toBe(201);

      // Bob AND anonymous callers can now download Alice's avatar while Invoice 2026 remains 404!
      const anonDownloadRes = await request(server.app)
        .get(`/system/files/${aliceFile.id}/content`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => {
            chunks.push(c);
          });
          res.on('end', () => {
            cb(null, Buffer.concat(chunks));
          });
        });
      expect(anonDownloadRes.status).toBe(200);
      expect((anonDownloadRes.body as Buffer).length).toBe(Number(aliceFile.size_bytes));

      // Metadata hides storage_key from Bob, while Invoice 2026 remains concealed as 404
      const bobAllowedMeta = await request(server.app)
        .get(`/system/files/${aliceFile.id}`)
        .set('Authorization', `Bearer ${bobToken}`);
      expect(bobAllowedMeta.status).toBe(200);
      expect(readBody<ApiItemResponse>(bobAllowedMeta).data.storage_key).toBeUndefined();

      const bobInvoiceContent = await request(server.app)
        .get(`/system/files/${privateInvoice.id}/content`)
        .set('Authorization', `Bearer ${bobToken}`);
      expect(bobInvoiceContent.status).toBe(404);
    });

    it('rolls back with 422 VALIDATION_ERROR on policy checkFilter failure AND leaves zero orphan files on disk', async () => {
      const filesBefore = await listAllFilesRecursively(localStorageDir);

      // Alice's checkFilter caps size_bytes <= 2048 (while server STORAGE_MAX_FILE_BYTES is 4096)
      const overPolicyBytes = Buffer.alloc(3000, 0x41);
      const sizeFailRes = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${aliceToken}`)
        .attach('file', overPolicyBytes, {
          filename: 'too-big-for-role.png',
          contentType: 'image/png',
        });

      expect(sizeFailRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(sizeFailRes).error.code).toBe('VALIDATION_ERROR');

      // Disallowed mime_type (`application/zip`) also fails checkFilter with 422 and zero orphan file
      const mimeFailRes = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${aliceToken}`)
        .attach('file', Buffer.from('PK\x03\x04'), {
          filename: 'archive.zip',
          contentType: 'application/zip',
        });

      expect(mimeFailRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(mimeFailRes).error.code).toBe('VALIDATION_ERROR');

      const filesAfter = await listAllFilesRecursively(localStorageDir);
      expect(filesAfter.sort()).toEqual(filesBefore.sort());
    });

    it('enforces STORAGE_MAX_FILE_BYTES while streaming with 400 LIMIT_EXCEEDED and zero orphan files', async () => {
      const filesBefore = await listAllFilesRecursively(localStorageDir);

      // Server STORAGE_MAX_FILE_BYTES is 4096; Admin has no policy checkFilter, testing server cap directly
      const oversizedPayload = Buffer.alloc(5500, 0x7a);

      const multipartCapRes = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', oversizedPayload, {
          filename: 'huge.bin',
          contentType: 'application/octet-stream',
        });
      expect(multipartCapRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(multipartCapRes).error.code).toBe(
        'LIMIT_EXCEEDED',
      );

      const rawCapRes = await request(server.app)
        .post('/system/files/upload?filename=huge-raw.bin')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/octet-stream')
        .send(oversizedPayload);
      expect(rawCapRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(rawCapRes).error.code).toBe('LIMIT_EXCEEDED');

      const filesAfter = await listAllFilesRecursively(localStorageDir);
      expect(filesAfter.sort()).toEqual(filesBefore.sort());
    });

    it('serves safe inline vs forced attachment + CSP sandbox on HTML/SVG, ETag -> 304, and Range -> 206 / 416', async () => {
      const textContent = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'utf8');
      const txtUpload = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', textContent, {
          filename: 'alphabet.txt',
          contentType: 'text/plain',
        });
      expect(txtUpload.status).toBe(201);
      const txtFile = readBody<ApiItemResponse<SystemFileRow>>(txtUpload).data;

      // Safe inline + security headers
      const inlineRes = await request(server.app)
        .get(`/system/files/${txtFile.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(inlineRes.status).toBe(200);
      expect(inlineRes.headers['x-content-type-options']).toBe('nosniff');
      expect(inlineRes.headers['accept-ranges']).toBe('bytes');
      expect(inlineRes.headers['etag']).toBe(`"${txtFile.checksum_sha256}"`);
      expect(inlineRes.headers['content-security-policy']).toBe(
        "default-src 'none'; sandbox",
      );
      expect(inlineRes.headers['content-disposition']).toMatch(
        /^inline; filename="alphabet\.txt"/,
      );
      expect(inlineRes.text).toBe(textContent.toString('utf8'));

      // ?download=true forces attachment even on safe inline mime_type
      const forcedDlRes = await request(server.app)
        .get(`/system/files/${txtFile.id}/content?download=true`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(forcedDlRes.status).toBe(200);
      expect(forcedDlRes.headers['content-disposition']).toMatch(
        /^attachment; filename="alphabet\.txt"/,
      );

      // ETag If-None-Match -> 304 Not Modified
      const notModifiedRes = await request(server.app)
        .get(`/system/files/${txtFile.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('If-None-Match', `"${txtFile.checksum_sha256}"`);
      expect(notModifiedRes.status).toBe(304);
      expect(notModifiedRes.text).toBe('');

      // Range: bytes=0-9 -> 206 Partial Content
      const rangeRes = await request(server.app)
        .get(`/system/files/${txtFile.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Range', 'bytes=0-9');
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers['content-range']).toBe(`bytes 0-9/${textContent.length}`);
      expect(rangeRes.headers['content-length']).toBe('10');
      expect(rangeRes.text).toBe('0123456789');

      // Out-of-range -> 416
      const badRangeRes = await request(server.app)
        .get(`/system/files/${txtFile.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Range', 'bytes=500-600');
      expect(badRangeRes.status).toBe(416);
      expect(badRangeRes.headers['content-range']).toBe(`bytes */${textContent.length}`);

      // Active XSS formats (text/html and image/svg+xml) MUST force attachment + CSP sandbox
      const htmlUpload = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'text/html')
        .set('X-File-Name', 'evil"quote.html')
        .send(Buffer.from('<script>alert(1)</script>'));
      expect(htmlUpload.status).toBe(201);
      const htmlFile = readBody<ApiItemResponse<SystemFileRow>>(htmlUpload).data;
      expect(htmlFile.original_filename).toBe('evil"quote.html');

      const htmlGet = await request(server.app)
        .get(`/system/files/${htmlFile.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(htmlGet.status).toBe(200);
      expect(htmlGet.headers['content-disposition']).toBe(
        'attachment; filename="evilquote.html"; filename*=UTF-8\'\'evil%22quote.html',
      );
      expect(htmlGet.headers['content-security-policy']).toBe(
        "default-src 'none'; sandbox",
      );
      expect(htmlGet.headers['x-content-type-options']).toBe('nosniff');

      const svgUpload = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', Buffer.from('<svg onload="alert(1)"></svg>'), {
          filename: 'icon.svg',
          contentType: 'image/svg+xml',
        });
      expect(svgUpload.status).toBe(201);
      const svgFile = readBody<ApiItemResponse<SystemFileRow>>(svgUpload).data;

      const svgGet = await request(server.app)
        .get(`/system/files/${svgFile.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(svgGet.status).toBe(200);
      expect(svgGet.headers['content-disposition']).toMatch(
        /^attachment; filename="icon\.svg"/,
      );
      expect(svgGet.headers['content-security-policy']).toBe(
        "default-src 'none'; sandbox",
      );
    });

    it('allows PATCH on mutable metadata while blocking immutable columns (422) and direct POST /system/files (400)', async () => {
      // Direct POST /system/files -> 400 BAD_REQUEST
      const directCreateRes = await request(server.app)
        .post('/system/files')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          storage: 'local',
          storage_key: 'fake/passwd',
          original_filename: 'passwd',
          mime_type: 'text/plain',
          size_bytes: 10,
          checksum_sha256: 'deadbeef',
        });
      expect(directCreateRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(directCreateRes).error.code).toBe('BAD_REQUEST');
      expect(readBody<ApiErrorResponse>(directCreateRes).error.message).toContain(
        'POST /system/files/upload',
      );

      // Batch create on system_files -> 400 BAD_REQUEST
      const batchCreateRes = await request(server.app)
        .post('/system/batch')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          operations: [
            {
              action: 'create',
              table: 'system_files',
              data: { original_filename: 'fake.txt' },
            },
          ],
        });
      expect(batchCreateRes.status).toBe(400);

      // Upload a file to test PATCH
      const upRes = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${aliceToken}`)
        .attach('file', Buffer.from('hello patch'), {
          filename: 'draft.txt',
          contentType: 'text/plain',
        });
      expect(upRes.status).toBe(201);
      const file = readBody<ApiItemResponse<SystemFileRow>>(upRes).data;

      // PATCH title, original_filename, and metadata succeeds and bumps updated_at
      const patchOkRes = await request(server.app)
        .patch(`/system/files/${file.id}`)
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          title: 'Final Notes',
          original_filename: 'final-notes.txt',
          metadata: { reviewed: true },
        });
      expect(patchOkRes.status).toBe(200);
      const patched = readBody<ApiItemResponse<SystemFileRow>>(patchOkRes).data;
      expect(patched.title).toBe('Final Notes');
      expect(patched.original_filename).toBe('final-notes.txt');
      expect(patched.metadata).toEqual({ reviewed: true });
      expect(new Date(patched.updated_at).getTime()).toBeGreaterThanOrEqual(
        new Date(file.updated_at).getTime(),
      );

      // Even Admin cannot PATCH immutable columns (`size_bytes`, `storage_key`, `mime_type`, `checksum_sha256`, `storage`, `uploaded_by`, `created_at`, `updated_at`) -> 422
      for (const immutablePayload of [
        { size_bytes: 999 },
        { storage_key: 'other/path.txt' },
        { mime_type: 'application/octet-stream' },
        { checksum_sha256: '00'.repeat(32) },
        { storage: 's3' },
        { uploaded_by: null },
        { created_at: '2020-01-01T00:00:00.000Z' },
        { updated_at: '2020-01-01T00:00:00.000Z' },
        { original_filename: '../../evil.txt' },
      ]) {
        const badPatch = await request(server.app)
          .patch(`/system/files/${file.id}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send(immutablePayload);
        expect(badPatch.status).toBe(422);
        expect(readBody<ApiErrorResponse>(badPatch).error.code).toBe('VALIDATION_ERROR');
      }
    });

    it('links user tables (profiles.avatar_id -> system_files.id), fetches nested avatar in one query, and documents OpenAPI accurately', async () => {
      const createProfilesRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'profiles',
          primaryKey: 'uuid',
          columns: [{ name: 'name', type: 'text', nullable: false }],
        });
      expect(createProfilesRes.status).toBe(201);

      // onDelete: 'restrict' on system_files FK is rejected with 400 BAD_REQUEST
      const restrictFkRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'many-to-one',
          sourceTable: 'profiles',
          sourceColumn: 'avatar_id',
          targetTable: 'system_files',
          onDelete: 'restrict',
        });
      expect(restrictFkRes.status).toBe(400);

      // Nullable FK defaults to set_null
      const relRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'many-to-one',
          sourceTable: 'profiles',
          sourceColumn: 'avatar_id',
          targetTable: 'system_files',
          nullable: true,
        });
      expect(relRes.status).toBe(201);
      const relData = readBody<ApiItemResponse<CreateRelationshipResult>>(relRes).data;
      if (relData.kind !== 'many-to-one') {
        throw new Error('Expected many-to-one relationship');
      }
      expect(relData.onDelete).toBe('set_null');

      const avatarUpload = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', Buffer.from('avatar-png-bytes'), {
          filename: 'ada-avatar.png',
          contentType: 'image/png',
        });
      expect(avatarUpload.status).toBe(201);
      const avatarFile = readBody<ApiItemResponse<SystemFileRow>>(avatarUpload).data;

      const profileCreateRes = await request(server.app)
        .post('/profiles')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Ada Lovelace',
          avatar_id: avatarFile.id,
        });
      expect(profileCreateRes.status).toBe(201);

      const joinedRes = await request(server.app)
        .get(
          '/profiles?select=id,name,avatar.id,avatar.original_filename,avatar.mime_type',
        )
        .set('Authorization', `Bearer ${adminToken}`);
      expect(joinedRes.status).toBe(200);
      const profiles = readBody<
        ApiListResponse<{
          id: string;
          name: string;
          avatar: { id: string; original_filename: string; mime_type: string } | null;
        }>
      >(joinedRes).data;
      expect(profiles).toHaveLength(1);
      expect(profiles[0]?.name).toBe('Ada Lovelace');
      expect(profiles[0]?.avatar).toEqual({
        id: avatarFile.id,
        original_filename: 'ada-avatar.png',
        mime_type: 'image/png',
      });

      // Verify OpenAPI documents /system/files/upload and /system/files/{id}/content and omits POST /system/files
      const openApiRes = await request(server.app)
        .get('/system/openapi.json')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(openApiRes.status).toBe(200);
      const paths = (
        openApiRes.body as { paths: Record<string, Record<string, unknown>> }
      ).paths;
      expect(paths['/system/files/upload']?.post).toBeDefined();
      expect(paths['/system/files/{id}/content']?.get).toBeDefined();
      expect(paths['/system/files']?.get).toBeDefined();
      expect(paths['/system/files']?.post).toBeUndefined();

      // Deleting the avatar file sets profiles.avatar_id = NULL and deletes physical file from disk
      const avatarDiskPath = path.join(localStorageDir, avatarFile.storage_key);
      await expect(stat(avatarDiskPath)).resolves.toBeDefined();

      const delAvatarRes = await request(server.app)
        .delete(`/system/files/${avatarFile.id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delAvatarRes.status).toBe(200);

      await expect(stat(avatarDiskPath)).rejects.toThrow();

      const profileAfterDel = await request(server.app)
        .get('/profiles?select=id,name,avatar_id')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(
        readBody<ApiListResponse<{ avatar_id: string | null }>>(profileAfterDel).data[0]
          ?.avatar_id,
      ).toBeNull();
    });

    it('removes physical files on DELETE /system/files/:id (even without read access to storage_key) AND DELETE /system/files?filter=...', async () => {
      // Create two files as Admin
      const f1Res = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', Buffer.from('cleanup-1'), {
          filename: 'cleanup-1.txt',
          contentType: 'text/plain',
        })
        .field('title', 'batch-clean');
      const f2Res = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', Buffer.from('cleanup-2'), {
          filename: 'cleanup-2.txt',
          contentType: 'text/plain',
        })
        .field('title', 'batch-clean');
      const f3Res = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', Buffer.from('cleanup-3-blind-deleter'), {
          filename: 'cleanup-3.txt',
          contentType: 'text/plain',
        })
        .field('title', 'blind-delete');

      const f1 = readBody<ApiItemResponse<SystemFileRow>>(f1Res).data;
      const f2 = readBody<ApiItemResponse<SystemFileRow>>(f2Res).data;
      const f3 = readBody<ApiItemResponse<SystemFileRow>>(f3Res).data;

      // Grant Bob delete-only permission on rows with title='blind-delete' (ZERO read access to storage_key!)
      const bobDelPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'bob-blind-delete-files',
          rules: [
            {
              table: 'system_files',
              action: 'delete',
              columns: ['id'],
              rowFilter: { title: { _equals: 'blind-delete' } },
            },
          ],
        });
      const bobPolId = readBody<ApiItemResponse<{ id: string }>>(bobDelPolicyRes).data.id;
      const bobUsersRes = await request(server.app)
        .get(
          `/system/users?filter=${encodeURIComponent(JSON.stringify({ email: { _equals: 'bob@storage.test' } }))}`,
        )
        .set('Authorization', `Bearer ${adminToken}`);
      const bobId = readBody<ApiListResponse<{ id: string }>>(bobUsersRes).data[0]?.id;

      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ user_id: bobId, policy_id: bobPolId });

      const f3Path = path.join(localStorageDir, f3.storage_key);
      await expect(stat(f3Path)).resolves.toBeDefined();

      const bobDelRes = await request(server.app)
        .delete(`/system/files/${f3.id}`)
        .set('Authorization', `Bearer ${bobToken}`);
      expect(bobDelRes.status).toBe(200);
      expect(readBody<ApiItemResponse>(bobDelRes).data).toEqual({});
      await expect(stat(f3Path)).rejects.toThrow();

      // Bulk filter delete removes both f1 and f2 from disk
      const f1Path = path.join(localStorageDir, f1.storage_key);
      const f2Path = path.join(localStorageDir, f2.storage_key);
      await expect(stat(f1Path)).resolves.toBeDefined();
      await expect(stat(f2Path)).resolves.toBeDefined();

      const filterDelRes = await request(server.app)
        .delete(
          `/system/files?filter=${encodeURIComponent(JSON.stringify({ title: { _equals: 'batch-clean' } }))}`,
        )
        .set('Authorization', `Bearer ${adminToken}`);
      expect(filterDelRes.status).toBe(200);
      expect(
        (filterDelRes.body as { meta: { deleted_count: number } }).meta.deleted_count,
      ).toBe(2);

      await expect(stat(f1Path)).rejects.toThrow();
      await expect(stat(f2Path)).rejects.toThrow();
    });

    it('enforces multi-rule create checkFilters, blocks nested creates while allowing nested link/update/delete, and preserves files on batch rollback', async () => {
      // 1. Multi-rule create policy: Rule 1 allows ['title'] for image/*; Rule 2 allows ['metadata'] for size_bytes <= 64
      const carolRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ email: 'carol@storage.test', password: 'carol-password-123' });
      expect(carolRes.status).toBe(201);
      const carolId = readBody<ApiItemResponse<{ id: string }>>(carolRes).data.id;

      const multiRulePol = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'carol-multi-rule-upload',
          rules: [
            {
              table: 'system_files',
              action: 'create',
              columns: ['title'],
              checkFilter: { mime_type: { _startsWith: 'image/' } },
            },
            {
              table: 'system_files',
              action: 'create',
              columns: ['metadata'],
              checkFilter: { size_bytes: { _lessThanOrEquals: 64 } },
            },
            {
              table: 'system_files',
              action: 'read',
              columns: '*',
              rowFilter: { uploaded_by: { _equals: '$USER_ID' } },
            },
          ],
        });
      expect(multiRulePol.status).toBe(201);
      const multiPolId = readBody<ApiItemResponse<{ id: string }>>(multiRulePol).data.id;

      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ user_id: carolId, policy_id: multiPolId });

      const carolLogin = await request(server.app)
        .post('/system/login')
        .send({ email: 'carol@storage.test', password: 'carol-password-123' });
      const carolToken =
        readBody<ApiItemResponse<LoginPayload>>(carolLogin).data.access_token;

      // Carol sends `title` with 200-byte PNG -> Rule 1 (image/*) passes!
      const r1Ok = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${carolToken}`)
        .attach('file', Buffer.alloc(200, 0x89), {
          filename: 'banner.png',
          contentType: 'image/png',
        })
        .field('title', 'Banner');
      expect(r1Ok.status).toBe(201);

      // Carol sends `title` with 10-byte text/plain -> Rule 1 fails (not image/*) -> 422!
      const filesBeforeR1Fail = await listAllFilesRecursively(localStorageDir);
      const r1Fail = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${carolToken}`)
        .attach('file', Buffer.from('plain text'), {
          filename: 'note.txt',
          contentType: 'text/plain',
        })
        .field('title', 'Note');
      expect(r1Fail.status).toBe(422);
      expect((await listAllFilesRecursively(localStorageDir)).sort()).toEqual(
        filesBeforeR1Fail.sort(),
      );

      // Carol sends `metadata` ONLY with 10-byte text/plain -> Rule 2 (<= 64 bytes) passes!
      const r2Ok = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${carolToken}`)
        .attach('file', Buffer.from('tiny note'), {
          filename: 'tiny.txt',
          contentType: 'text/plain',
        })
        .field('metadata', JSON.stringify({ tag: 'tiny' }));
      expect(r2Ok.status).toBe(201);

      // Carol sends BOTH `title` AND `metadata` with 200-byte PNG -> Rule 1 AND Rule 2 fails (200 > 64) -> 422!
      const bothFail = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${carolToken}`)
        .attach('file', Buffer.alloc(200, 0x89), {
          filename: 'both-big.png',
          contentType: 'image/png',
        })
        .field('title', 'Both Big')
        .field('metadata', JSON.stringify({ tag: 'big' }));
      expect(bothFail.status).toBe(422);

      // Carol sends BOTH `title` AND `metadata` with 32-byte PNG -> satisfies BOTH Rule 1 and Rule 2 -> 201!
      const bothOk = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${carolToken}`)
        .attach('file', Buffer.alloc(32, 0x89), {
          filename: 'both-small.png',
          contentType: 'image/png',
        })
        .field('title', 'Both Small')
        .field('metadata', JSON.stringify({ tag: 'small' }));
      expect(bothOk.status).toBe(201);

      // 2. Nested M2O writes on `profiles.avatar`: nested create blocked (400), nested link & update allowed!
      const nestedFakeCreate = await request(server.app)
        .post('/profiles')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Evil Nested Create',
          avatar: {
            storage: 'local',
            storage_key: '../../etc/passwd',
            original_filename: 'passwd',
            mime_type: 'text/plain',
            size_bytes: 12,
            checksum_sha256: 'aa'.repeat(32),
          },
        });
      expect(nestedFakeCreate.status).toBe(400);
      expect(readBody<ApiErrorResponse>(nestedFakeCreate).error.code).toBe('BAD_REQUEST');

      const realAvatarRes = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', Buffer.from('grace-avatar'), {
          filename: 'grace.png',
          contentType: 'image/png',
        });
      const realAvatar = readBody<ApiItemResponse<SystemFileRow>>(realAvatarRes).data;

      // Nested link (`avatar: { id }`)
      const graceProfileRes = await request(server.app)
        .post('/profiles')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Grace Hopper',
          avatar: { id: realAvatar.id },
        });
      expect(graceProfileRes.status).toBe(201);
      const graceProfileId =
        readBody<ApiItemResponse<{ id: string }>>(graceProfileRes).data.id;

      // Nested update (`avatar: { id, title }`) updates mutable metadata
      const nestedUpdateRes = await request(server.app)
        .patch(`/profiles/${graceProfileId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          avatar: { id: realAvatar.id, title: 'Rear Admiral Grace Hopper' },
        });
      expect(nestedUpdateRes.status).toBe(200);
      const updatedAvatarCheck = await request(server.app)
        .get(`/system/files/${realAvatar.id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(
        readBody<ApiItemResponse<SystemFileRow>>(updatedAvatarCheck).data.title,
      ).toBe('Rear Admiral Grace Hopper');

      // 3. Batch rollback safety + M2M nested delete cleanup
      const batchFileRes = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', Buffer.from('must-survive-rollback'), {
          filename: 'rollback-safe.txt',
          contentType: 'text/plain',
        });
      const batchFile = readBody<ApiItemResponse<SystemFileRow>>(batchFileRes).data;
      const batchFilePath = path.join(localStorageDir, batchFile.storage_key);

      // Step 0 deletes batchFile, Step 1 fails -> DB row AND disk file MUST survive!
      const failedBatchRes = await request(server.app)
        .post('/system/batch')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          operations: [
            { action: 'delete', table: 'system_files', id: batchFile.id },
            { action: 'create', table: 'nonexistent_table_xyz', data: { name: 'boom' } },
          ],
        });
      expect(failedBatchRes.status).toBe(404);
      await expect(stat(batchFilePath)).resolves.toBeDefined();
      const stillInDb = await request(server.app)
        .get(`/system/files/${batchFile.id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(stillInDb.status).toBe(200);

      // Create M2M `projects` <-> `system_files` and verify nested M2M delete removes physical file on commit
      await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'projects',
          primaryKey: 'uuid',
          columns: [{ name: 'title', type: 'text', nullable: false }],
        });
      const m2mRelRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'many-to-many',
          sourceTable: 'projects',
          targetTable: 'system_files',
        });
      expect(m2mRelRes.status).toBe(201);

      const projCreate = await request(server.app)
        .post('/projects')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Apollo',
          system_files: { link: [batchFile.id] },
        });
      expect(projCreate.status).toBe(201);
      const projId = readBody<ApiItemResponse<{ id: string }>>(projCreate).data.id;

      // Nested M2M delete removes junction link, system_files row, AND physical file after commit!
      const projNestedDel = await request(server.app)
        .patch(`/projects/${projId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          system_files: { delete: [batchFile.id] },
        });
      expect(projNestedDel.status).toBe(200);
      await expect(stat(batchFilePath)).rejects.toThrow();
    });

    it('supports polymorphic links targeting ["posts", "system_files"], nested O2M file deletes on system_users, and ON DELETE SET NULL when an uploader is deleted', async () => {
      // 1. Create `posts` (bigint PK) and `messages` with polymorphic `attachment` -> ['posts', 'system_files']
      const postsTblRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'posts',
          primaryKey: 'bigint',
          columns: [{ name: 'headline', type: 'text', nullable: false }],
        });
      expect(postsTblRes.status).toBe(201);

      const messagesTblRes = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'messages',
          primaryKey: 'bigint',
          columns: [{ name: 'body', type: 'text', nullable: false }],
        });
      expect(messagesTblRes.status).toBe(201);

      const polyRes = await request(server.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          kind: 'polymorphic',
          name: 'attachment',
          sourceTable: 'messages',
          allowedTables: ['posts', 'system_files'],
          nullable: true,
        });
      expect(polyRes.status).toBe(201);

      // Grant Bob read access to `posts` and `messages`, while Bob only sees public `system_files`
      const bobMsgPolRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'bob-read-posts-messages',
          rules: [
            { table: 'posts', action: 'read', columns: '*' },
            { table: 'messages', action: 'read', columns: '*' },
          ],
        });
      expect(bobMsgPolRes.status).toBe(201);
      const bobMsgPolId = readBody<ApiItemResponse<{ id: string }>>(bobMsgPolRes).data.id;

      const bobLookup = await request(server.app)
        .get(
          `/system/users?filter=${encodeURIComponent(JSON.stringify({ email: { _equals: 'bob@storage.test' } }))}`,
        )
        .set('Authorization', `Bearer ${adminToken}`);
      const bobUserId = readBody<ApiListResponse<{ id: string }>>(bobLookup).data[0]?.id;

      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ user_id: bobUserId, policy_id: bobMsgPolId });

      // Upload a private file as Admin and create a post
      const privUpload = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', Buffer.from('diagram-png'), {
          filename: 'arch-diagram.png',
          contentType: 'image/png',
        })
        .field('title', 'Private Architecture Diagram');
      expect(privUpload.status).toBe(201);
      const privFile = readBody<ApiItemResponse<SystemFileRow>>(privUpload).data;

      const postCreate = await request(server.app)
        .post('/posts')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ headline: 'Release v1.0' });
      expect(postCreate.status).toBe(201);
      const postId = readBody<ApiItemResponse<{ id: string }>>(postCreate).data.id;

      await request(server.app)
        .post('/messages')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          body: 'Attached diagram',
          attachment_table: 'system_files',
          attachment_id: privFile.id,
        });
      await request(server.app)
        .post('/messages')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          body: 'Attached post',
          attachment_table: 'posts',
          attachment_id: postId,
        });

      // Admin resolves both the uuid system_files row and bigint posts row in one SQL query
      const adminMsgsRes = await request(server.app)
        .get(
          '/messages?sort=id&select=id,body,attachment:posts.id,attachment:posts.headline,attachment:system_files.id,attachment:system_files.original_filename,attachment:system_files.mime_type',
        )
        .set('Authorization', `Bearer ${adminToken}`);
      expect(adminMsgsRes.status).toBe(200);
      const adminMsgs = readBody<
        ApiListResponse<{
          body: string;
          attachment: Record<string, unknown> | null;
        }>
      >(adminMsgsRes).data;
      expect(adminMsgs).toHaveLength(2);
      expect(adminMsgs[0]?.attachment).toEqual({
        _table: 'system_files',
        id: privFile.id,
        original_filename: 'arch-diagram.png',
        mime_type: 'image/png',
      });
      expect(adminMsgs[1]?.attachment).toEqual({
        _table: 'posts',
        id: postId,
        headline: 'Release v1.0',
      });

      // Polymorphic filter across _table: "system_files" + mime_type works cleanly
      const polyFilterRes = await request(server.app)
        .get(
          `/messages?filter=${encodeURIComponent(
            JSON.stringify({
              attachment: {
                _table: { _equals: 'system_files' },
                mime_type: { _startsWith: 'image/' },
              },
            }),
          )}`,
        )
        .set('Authorization', `Bearer ${adminToken}`);
      expect(polyFilterRes.status).toBe(200);
      expect(readBody<ApiListResponse>(polyFilterRes).data).toHaveLength(1);

      // Bob sees the post attachment, while the private system_files attachment resolves to null!
      const bobMsgsRes = await request(server.app)
        .get('/messages?sort=id&select=id,body,attachment')
        .set('Authorization', `Bearer ${bobToken}`);
      expect(bobMsgsRes.status).toBe(200);
      const bobMsgs =
        readBody<ApiListResponse<{ attachment: Record<string, unknown> | null }>>(
          bobMsgsRes,
        ).data;
      expect(bobMsgs[0]?.attachment).toBeNull();
      expect(bobMsgs[1]?.attachment).toMatchObject({
        _table: 'posts',
        id: postId,
        headline: 'Release v1.0',
      });

      // 2. Create a temporary user Dan, upload two files as Dan, delete one via nested O2M on system_users, then delete Dan
      const danRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ email: 'dan@storage.test', password: 'dan-password-123' });
      expect(danRes.status).toBe(201);
      const danId = readBody<ApiItemResponse<{ id: string }>>(danRes).data.id;

      const danPolRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'dan-upload',
          rules: [
            { table: 'system_files', action: 'create', columns: '*' },
            {
              table: 'system_files',
              action: 'read',
              columns: '*',
              rowFilter: { uploaded_by: { _equals: '$USER_ID' } },
            },
          ],
        });
      const danPolId = readBody<ApiItemResponse<{ id: string }>>(danPolRes).data.id;
      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ user_id: danId, policy_id: danPolId });

      const danLogin = await request(server.app)
        .post('/system/login')
        .send({ email: 'dan@storage.test', password: 'dan-password-123' });
      const danToken =
        readBody<ApiItemResponse<LoginPayload>>(danLogin).data.access_token;

      const danFile1Res = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${danToken}`)
        .attach('file', Buffer.from('dan-o2m-delete'), {
          filename: 'dan-1.txt',
          contentType: 'text/plain',
        });
      const danFile1 = readBody<ApiItemResponse<SystemFileRow>>(danFile1Res).data;
      const danFile1Path = path.join(localStorageDir, danFile1.storage_key);

      const danFile2Res = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${danToken}`)
        .attach('file', Buffer.from('dan-survives-user-delete'), {
          filename: 'dan-2.txt',
          contentType: 'text/plain',
        });
      const danFile2 = readBody<ApiItemResponse<SystemFileRow>>(danFile2Res).data;
      const danFile2Path = path.join(localStorageDir, danFile2.storage_key);

      // Nested O2M delete on PATCH /system/users/:id removes danFile1 row AND physical disk file!
      const o2mDelRes = await request(server.app)
        .patch(`/system/users/${danId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          system_files: { delete: [danFile1.id] },
        });
      expect(o2mDelRes.status).toBe(200);
      await expect(stat(danFile1Path)).rejects.toThrow();

      // Deleting Dan sets uploaded_by = null on danFile2 while keeping danFile2 intact on disk!
      const delDanRes = await request(server.app)
        .delete(`/system/users/${danId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delDanRes.status).toBe(200);

      await expect(stat(danFile2Path)).resolves.toBeDefined();
      const danFile2After = await request(server.app)
        .get(`/system/files/${danFile2.id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(danFile2After.status).toBe(200);
      expect(
        readBody<ApiItemResponse<SystemFileRow>>(danFile2After).data.uploaded_by,
      ).toBeNull();
    });

    it('handles 0-byte empty files, suffix/open-ended Ranges, HEAD, oversized metadata/duplicate parts, mid-upload aborts, and missing disk files (ENOENT -> 404)', async () => {
      // 1. 0-byte multipart upload & download + 0-byte Range -> 416
      const zeroUp = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', Buffer.alloc(0), {
          filename: 'résumé 2026.pdf',
          contentType: 'application/pdf',
        });
      expect(zeroUp.status).toBe(201);
      const zeroFile = readBody<ApiItemResponse<SystemFileRow>>(zeroUp).data;
      expect(zeroFile.size_bytes).toBe('0');
      expect(zeroFile.checksum_sha256).toBe(sha256Hex(''));

      const zeroGet = await request(server.app)
        .get(`/system/files/${zeroFile.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(zeroGet.status).toBe(200);
      expect(zeroGet.headers['content-length']).toBe('0');
      expect(zeroGet.headers['content-disposition']).toContain(
        "filename*=UTF-8''r%C3%A9sum%C3%A9%202026.pdf",
      );

      const zeroRange = await request(server.app)
        .get(`/system/files/${zeroFile.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Range', 'bytes=0-0');
      expect(zeroRange.status).toBe(416);
      expect(zeroRange.headers['content-range']).toBe('bytes */0');

      // 2. Suffix range (`bytes=-6`), open-ended range (`bytes=10-`), and HEAD request
      const sampleUp = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'text/plain')
        .set('X-File-Name', 'ranges.txt')
        .send(Buffer.from('0123456789ABCDEF', 'utf8'));
      expect(sampleUp.status).toBe(201);
      const sampleFile = readBody<ApiItemResponse<SystemFileRow>>(sampleUp).data;

      const suffixRes = await request(server.app)
        .get(`/system/files/${sampleFile.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Range', 'bytes=-6');
      expect(suffixRes.status).toBe(206);
      expect(suffixRes.headers['content-range']).toBe('bytes 10-15/16');
      expect(suffixRes.text).toBe('ABCDEF');

      const openEndRes = await request(server.app)
        .get(`/system/files/${sampleFile.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Range', 'bytes=10-');
      expect(openEndRes.status).toBe(206);
      expect(openEndRes.headers['content-range']).toBe('bytes 10-15/16');
      expect(openEndRes.text).toBe('ABCDEF');

      const headRes = await request(server.app)
        .head(`/system/files/${sampleFile.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(headRes.status).toBe(200);
      expect(headRes.headers['content-length']).toBe('16');
      expect(headRes.headers['etag']).toBe(`"${sampleFile.checksum_sha256}"`);

      // 3. Underlying file missing on disk (`ENOENT`) -> clean 404 NOT_FOUND JSON
      await unlink(path.join(localStorageDir, sampleFile.storage_key));
      const missingDiskGet = await request(server.app)
        .get(`/system/files/${sampleFile.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(missingDiskGet.status).toBe(404);
      expect(readBody<ApiErrorResponse>(missingDiskGet).error.code).toBe('NOT_FOUND');

      // 4. Giant >64KB `metadata` text field & duplicate `file` parts clean up staged files
      const filesSnapshot = await listAllFilesRecursively(localStorageDir);

      const giantMetaRes = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .field('metadata', JSON.stringify({ pad: 'x'.repeat(70_000) }))
        .attach('file', Buffer.from('tiny'), {
          filename: 'after-huge-meta.txt',
          contentType: 'text/plain',
        });
      expect(giantMetaRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(giantMetaRes).error.code).toBe('LIMIT_EXCEEDED');

      const dupFileRes = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', Buffer.from('first-part'), {
          filename: 'first.txt',
          contentType: 'text/plain',
        })
        .attach('file', Buffer.from('second-part'), {
          filename: 'second.txt',
          contentType: 'text/plain',
        });
      expect(dupFileRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(dupFileRes).error.code).toBe('BAD_REQUEST');

      expect((await listAllFilesRecursively(localStorageDir)).sort()).toEqual(
        filesSnapshot.sort(),
      );

      // 5. Mid-upload TCP client abort on raw binary stream leaves zero `.tmp-*` or orphan rows
      const boundPort = await server.start(0);
      await new Promise<void>((resolve) => {
        const rawReq = httpRequest({
          hostname: '127.0.0.1',
          port: boundPort,
          path: '/system/files/upload',
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminToken}`,
            'Content-Type': 'application/octet-stream',
            'X-File-Name': 'aborted-mid-stream.bin',
            'Content-Length': '2048',
          },
        });
        rawReq.on('error', () => undefined);
        rawReq.write(Buffer.alloc(512, 0xaa), () => {
          rawReq.destroy();
          setTimeout(resolve, 60);
        });
      });

      const afterAbortFiles = await listAllFilesRecursively(localStorageDir);
      expect(afterAbortFiles.some((f) => f.includes('.tmp-'))).toBe(false);
      expect(afterAbortFiles.sort()).toEqual(filesSnapshot.sort());
    });
  });

  describe('3. S3 Adapter (STORAGE_DRIVER=s3) End-to-End against In-Process SigV4 HTTP Server', () => {
    const S3_BUCKET = 'freebase-integration-bucket';
    const S3_REGION = 'us-east-1';
    const S3_ACCESS_KEY = 'AKIA_FREEBASE_LOCAL_TEST';
    const S3_SECRET_KEY = 'freebase-super-secret-s3-signing-key-2026';

    let pg: TestPostgresInstance;
    let s3HttpServer: Server;
    let s3Endpoint = '';
    let server: FreebaseServerInstance;
    let adminToken = '';
    let memberToken = '';

    const s3Objects = new Map<string, { body: Buffer; contentType: string }>();
    const recordedCalls: RecordedS3Call[] = [];

    beforeAll(async () => {
      pg = await startTestPostgres();

      s3HttpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          const body = Buffer.concat(chunks);
          const parsedUrl = new URL(
            req.url ?? '/',
            `http://${req.headers.host ?? 'localhost'}`,
          );

          const sigValid = verifySigV4Request({
            req,
            body,
            expectedAccessKeyId: S3_ACCESS_KEY,
            secretAccessKey: S3_SECRET_KEY,
            expectedRegion: S3_REGION,
          });

          recordedCalls.push({
            method: req.method ?? 'GET',
            pathname: parsedUrl.pathname,
            authorization:
              typeof req.headers.authorization === 'string'
                ? req.headers.authorization
                : '',
            contentSha256:
              typeof req.headers['x-amz-content-sha256'] === 'string'
                ? req.headers['x-amz-content-sha256']
                : '',
            ...(typeof req.headers.range === 'string'
              ? { range: req.headers.range }
              : {}),
          });

          if (!sigValid) {
            res.writeHead(403, { 'Content-Type': 'application/xml' });
            res.end('<Error><Code>SignatureDoesNotMatch</Code></Error>');
            return;
          }

          const expectedPrefix = `/${S3_BUCKET}/`;
          if (!parsedUrl.pathname.startsWith(expectedPrefix)) {
            res.writeHead(404);
            res.end();
            return;
          }

          const decodedKey = parsedUrl.pathname
            .slice(expectedPrefix.length)
            .split('/')
            .map((seg) => decodeURIComponent(seg))
            .join('/');

          if (req.method === 'PUT') {
            s3Objects.set(decodedKey, {
              body,
              contentType:
                typeof req.headers['content-type'] === 'string'
                  ? req.headers['content-type']
                  : 'application/octet-stream',
            });
            res.writeHead(200, { ETag: `"${sha256Hex(body)}"` });
            res.end();
            return;
          }

          if (req.method === 'GET') {
            const stored = s3Objects.get(decodedKey);
            if (!stored) {
              res.writeHead(404);
              res.end();
              return;
            }

            const rangeHdr = req.headers.range;
            if (typeof rangeHdr === 'string' && rangeHdr.startsWith('bytes=')) {
              const parts = rangeHdr.slice('bytes='.length).split('-');
              const start = Number.parseInt(parts[0] ?? '0', 10);
              const end = Number.parseInt(parts[1] ?? String(stored.body.length - 1), 10);
              const slice = stored.body.subarray(start, end + 1);
              res.writeHead(206, {
                'Content-Type': stored.contentType,
                'Content-Length': String(slice.length),
                'Content-Range': `bytes ${start}-${end}/${stored.body.length}`,
              });
              res.end(slice);
              return;
            }

            res.writeHead(200, {
              'Content-Type': stored.contentType,
              'Content-Length': String(stored.body.length),
            });
            res.end(stored.body);
            return;
          }

          if (req.method === 'DELETE') {
            s3Objects.delete(decodedKey);
            res.writeHead(204);
            res.end();
            return;
          }

          res.writeHead(405);
          res.end();
        });
      });

      await new Promise<void>((resolve) => {
        s3HttpServer.listen(0, '127.0.0.1', () => {
          const addr = s3HttpServer.address();
          if (addr && typeof addr === 'object') {
            s3Endpoint = `http://127.0.0.1:${addr.port}`;
          }
          resolve();
        });
      });

      server = await createFreebaseServer({
        config: {
          databaseUrl: pg.connectionString,
          enableSystemTables: true,
          bootstrapOpenAccess: false,
          adminEmail: 's3admin@storage.test',
          adminPassword: 's3admin-password-123',
          storageDriver: 's3',
          s3Bucket: S3_BUCKET,
          s3Region: S3_REGION,
          s3Endpoint,
          s3AccessKeyId: S3_ACCESS_KEY,
          s3SecretAccessKey: S3_SECRET_KEY,
          s3ForcePathStyle: true,
          logRequests: false,
        },
      });

      const loginRes = await request(server.app)
        .post('/system/login')
        .send({ email: 's3admin@storage.test', password: 's3admin-password-123' });
      adminToken = readBody<ApiItemResponse<LoginPayload>>(loginRes).data.access_token;

      // Create a restricted member with a 512-byte checkFilter rule to test S3 rollback cleanup
      const memberRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ email: 's3member@storage.test', password: 's3member-password-123' });
      const memberId = readBody<ApiItemResponse<{ id: string }>>(memberRes).data.id;

      const polRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 's3-tiny-quota',
          rules: [
            {
              table: 'system_files',
              action: 'create',
              columns: '*',
              checkFilter: { size_bytes: { _lessThanOrEquals: 512 } },
            },
          ],
        });
      const polId = readBody<ApiItemResponse<{ id: string }>>(polRes).data.id;

      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ user_id: memberId, policy_id: polId });

      const memberLogin = await request(server.app)
        .post('/system/login')
        .send({ email: 's3member@storage.test', password: 's3member-password-123' });
      memberToken =
        readBody<ApiItemResponse<LoginPayload>>(memberLogin).data.access_token;
    });

    afterAll(async () => {
      try {
        await (server as FreebaseServerInstance | undefined)?.stop();
      } finally {
        await new Promise<void>((resolve) => {
          s3HttpServer.close(() => {
            resolve();
          });
        });
        await (pg as TestPostgresInstance | undefined)?.stop();
      }
    });

    it('uploads, streams full + Range downloads, rolls back orphan S3 objects on checkFilter failure, and deletes S3 objects on row delete', async () => {
      recordedCalls.length = 0;
      const payload = Buffer.from('S3-SigV4-Verified-Payload-0123456789', 'utf8');

      // 1. Upload to S3
      const uploadRes = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', payload, {
          filename: 'cloud report (v1).txt',
          contentType: 'text/plain',
        })
        .field('title', 'S3 Stored Document');

      expect(uploadRes.status).toBe(201);
      const uploaded = readBody<ApiItemResponse<SystemFileRow>>(uploadRes).data;
      expect(uploaded.storage).toBe('s3');
      expect(s3Objects.has(uploaded.storage_key)).toBe(true);

      const putCall = recordedCalls.find((c) => c.method === 'PUT');
      expect(putCall?.authorization).toContain(
        `AWS4-HMAC-SHA256 Credential=${S3_ACCESS_KEY}/`,
      );
      expect(putCall?.contentSha256).toBe(sha256Hex(payload));

      // 2. Full GET from S3
      const fullGet = await request(server.app)
        .get(`/system/files/${uploaded.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(fullGet.status).toBe(200);
      expect(fullGet.text).toBe(payload.toString('utf8'));

      // 3. Partial Range GET from S3 (`bytes=3-16` -> `SigV4-Verified`)
      const rangeGet = await request(server.app)
        .get(`/system/files/${uploaded.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Range', 'bytes=3-16');
      expect(rangeGet.status).toBe(206);
      expect(rangeGet.headers['content-range']).toBe(`bytes 3-16/${payload.length}`);
      expect(rangeGet.text).toBe('SigV4-Verified');
      expect(
        recordedCalls.some((c) => c.method === 'GET' && c.range === 'bytes=3-16'),
      ).toBe(true);

      // 4. Member uploads 1024-byte file (> 512-byte checkFilter) -> 422 rollback triggers signed S3 DELETE
      const objectCountBeforeFail = s3Objects.size;
      const failRes = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${memberToken}`)
        .attach('file', Buffer.alloc(1024, 0x62), {
          filename: 'exceeds-s3-quota.bin',
          contentType: 'application/octet-stream',
        });
      expect(failRes.status).toBe(422);
      expect(s3Objects.size).toBe(objectCountBeforeFail);
      expect(recordedCalls.some((c) => c.method === 'DELETE')).toBe(true);

      // 5. Deleting the uploaded S3 row removes the object from S3
      const deleteRes = await request(server.app)
        .delete(`/system/files/${uploaded.id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(deleteRes.status).toBe(200);
      expect(s3Objects.has(uploaded.storage_key)).toBe(false);

      // 6. >1 MB upload exercises S3 disk-spool staging (`freebase-s3-spool-*`), special key chars, and cleans up os.tmpdir()
      const spooledPayload = Buffer.alloc(1_200_000, 0x5a);
      const spoolUploadRes = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', spooledPayload, {
          filename: 'spooled+bundle!(v2).bin',
          contentType: 'application/octet-stream',
        });
      expect(spoolUploadRes.status).toBe(201);
      const spooledFile = readBody<ApiItemResponse<SystemFileRow>>(spoolUploadRes).data;
      expect(spooledFile.size_bytes).toBe(String(spooledPayload.length));
      expect(spooledFile.checksum_sha256).toBe(sha256Hex(spooledPayload));

      const tmpEntries = await readdir(os.tmpdir());
      expect(tmpEntries.filter((name) => name.startsWith('freebase-s3-spool-'))).toEqual(
        [],
      );

      const spooledDownload = await request(server.app)
        .get(`/system/files/${spooledFile.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => {
            chunks.push(c);
          });
          res.on('end', () => {
            cb(null, Buffer.concat(chunks));
          });
        });
      expect(spooledDownload.status).toBe(200);
      expect(Buffer.compare(spooledDownload.body as Buffer, spooledPayload)).toBe(0);

      // 7. 0-byte upload & download on S3 + missing S3 object (`404`) -> clean 404 NOT_FOUND
      const s3ZeroUp = await request(server.app)
        .post('/system/files/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'text/plain')
        .set('X-File-Name', 'empty-s3.txt')
        .send(Buffer.alloc(0));
      expect(s3ZeroUp.status).toBe(201);
      const s3ZeroFile = readBody<ApiItemResponse<SystemFileRow>>(s3ZeroUp).data;

      const s3ZeroGet = await request(server.app)
        .get(`/system/files/${s3ZeroFile.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(s3ZeroGet.status).toBe(200);
      expect(s3ZeroGet.headers['content-length']).toBe('0');

      s3Objects.delete(spooledFile.storage_key);
      const missingS3Get = await request(server.app)
        .get(`/system/files/${spooledFile.id}/content`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(missingS3Get.status).toBe(404);
      expect(readBody<ApiErrorResponse>(missingS3Get).error.code).toBe('NOT_FOUND');

      // 8. Direct S3 adapter put/get/delete with spaces, +, !'()*, and % in storageKey passes SigV4 verification
      const trickyKey = "direct-check/report + (final)!'* 100%.txt";
      await server.storageAdapter.putObject({
        storageKey: trickyKey,
        contentType: 'text/plain',
        body: Buffer.from('special-key-ok'),
      });
      expect(s3Objects.has(trickyKey)).toBe(true);
      const trickyObj = await server.storageAdapter.getObject(trickyKey);
      const trickyChunks: Buffer[] = [];
      for await (const chunk of trickyObj.stream) {
        trickyChunks.push(chunk);
      }
      expect(Buffer.concat(trickyChunks).toString('utf8')).toBe('special-key-ok');
      await server.storageAdapter.deleteObject(trickyKey);
      expect(s3Objects.has(trickyKey)).toBe(false);
    });
  });
});
