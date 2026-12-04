import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { sql, type Expression, type SqlBool } from 'kysely';
import type { AccessGate } from '../access/access-gate.js';
import type { ServerConfig } from '../config/server-config.js';
import type { DatabaseClient } from '../db/database-types.js';
import { AppError, mapDatabaseError } from '../errors/app-error.js';
import type { ServerPlugin, WriteLifecycleEvent } from '../plugins/server-plugin.js';
import { compileFilterToSql } from '../query-engine/index.js';
import type { SchemaRegistry } from '../schema/schema-types.js';
import { insertUploadedSystemFileInTransaction } from '../write-engine/index.js';
import { parseAndStreamUpload, sanitizeFilename } from './multipart-parser.js';
import type { ByteRange, StorageAdapter } from './storage-types.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SAFE_INLINE_EXACT_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'application/pdf',
  'text/plain',
]);

export interface FileServiceDependencies {
  dbClient: DatabaseClient;
  accessGate: AccessGate;
  config: ServerConfig;
  storageAdapter: StorageAdapter;
  getSchemaRegistry: () => SchemaRegistry;
  plugins: readonly ServerPlugin[];
}

export interface FileService {
  handleUpload(req: Request, res: Response): Promise<void>;
  handleDownloadContent(req: Request, res: Response, fileId: string): Promise<void>;
}

interface StoredFileMetadataRow {
  id: string;
  storage: string;
  storage_key: string;
  original_filename: string;
  mime_type: string;
  size_bytes: string | number | bigint;
  checksum_sha256: string;
}

export function createFileService(deps: FileServiceDependencies): FileService {
  return {
    async handleUpload(req: Request, res: Response): Promise<void> {
      if (!deps.config.enableSystemTables) {
        if (!req.readableEnded) {
          res.setHeader('Connection', 'close');
        }
        throw new AppError('NOT_FOUND');
      }

      const schemaRegistry = deps.getSchemaRegistry();
      const filesTable = schemaRegistry.tables.get('system_files');
      if (!filesTable || filesTable.isInternal) {
        if (!req.readableEnded) {
          res.setHeader('Connection', 'close');
        }
        throw new AppError('NOT_FOUND');
      }

      const preDecision = await deps.accessGate.authorizeTableAction(
        req.actor,
        'system_files',
        'create',
      );
      if (!preDecision.allowed) {
        if (!req.readableEnded) {
          res.setHeader('Connection', 'close');
        }
        throw new AppError('NOT_FOUND');
      }

      const fileId = randomUUID();
      const uploadState: { storageKey: string | null; objectWritten: boolean } = {
        storageKey: null,
        objectWritten: false,
      };

      let parsedSummary: Awaited<ReturnType<typeof parseAndStreamUpload>>;
      try {
        parsedSummary = await parseAndStreamUpload(req, {
          maxFileBytes: deps.config.storageMaxFileBytes,
          queryFilename: readOptionalSingleQuery(req.query.filename),
          queryTitle: readOptionalSingleQuery(req.query.title),
          queryMetadata: readOptionalSingleQuery(req.query.metadata),
          onFileStream: async (part) => {
            const computedKey = `${fileId}/${sanitizeFilename(part.originalFilename)}`;
            uploadState.storageKey = computedKey;

            await deps.storageAdapter.putObject({
              storageKey: computedKey,
              contentType: part.mimeType,
              body: part.stream,
            });
            uploadState.objectWritten = true;
          },
        });
      } catch (err) {
        if (!req.readableEnded) {
          res.setHeader('Connection', 'close');
        }
        if (uploadState.objectWritten && uploadState.storageKey !== null) {
          await deps.storageAdapter
            .deleteObject(uploadState.storageKey)
            .catch(() => undefined);
        }
        throw err;
      }

      if (uploadState.storageKey === null) {
        throw new AppError('BAD_REQUEST', 'Upload did not contain a file payload');
      }

      const finalStorageKey = uploadState.storageKey;
      const writeCtx = {
        schemaRegistry: deps.getSchemaRegistry(),
        accessGate: deps.accessGate,
        actor: req.actor,
        compileFilter: compileFilterToSql,
        maxNestingDepth: deps.config.maxNestingDepth,
        storageAdapter: deps.storageAdapter,
      };

      let committed: { record: Record<string, unknown>; event: WriteLifecycleEvent };
      try {
        committed = await deps.dbClient.withTimeout(async (trx) => {
          const uploaded = await insertUploadedSystemFileInTransaction(
            trx,
            {
              id: fileId,
              storage: deps.storageAdapter.driver,
              storageKey: finalStorageKey,
              filenameDownload: parsedSummary.filenameDownload,
              title: parsedSummary.title ?? null,
              hasTitle: parsedSummary.hasTitle,
              mimeType: parsedSummary.mimeType,
              sizeBytes: parsedSummary.sizeBytes,
              checksumSha256: parsedSummary.checksumSha256,
              metadata: parsedSummary.metadata,
              hasMetadata: parsedSummary.hasMetadata,
            },
            writeCtx,
          );
          for (const plugin of deps.plugins) {
            if (plugin.onBeforeCommit) {
              await plugin.onBeforeCommit(trx, [uploaded.event]);
            }
          }
          return uploaded;
        });
      } catch (err) {
        await deps.storageAdapter.deleteObject(finalStorageKey).catch(() => undefined);
        throw mapDatabaseError(err);
      }

      for (const plugin of deps.plugins) {
        if (plugin.onAfterWrite) {
          try {
            await plugin.onAfterWrite([committed.event]);
          } catch (err) {
            console.error(
              JSON.stringify({
                level: 'error',
                event: 'plugin.after_write_failed',
                plugin: plugin.name,
                message: err instanceof Error ? err.message : 'Unknown plugin error',
              }),
            );
          }
        }
      }

      res.status(201).json({ data: committed.record });
    },

    async handleDownloadContent(
      req: Request,
      res: Response,
      fileId: string,
    ): Promise<void> {
      if (!deps.config.enableSystemTables) {
        throw new AppError('NOT_FOUND');
      }

      const schemaRegistry = deps.getSchemaRegistry();
      const filesTable = schemaRegistry.tables.get('system_files');
      if (!filesTable || filesTable.isInternal) {
        throw new AppError('NOT_FOUND');
      }

      const fileRow = await deps.dbClient.withTimeout(async (trx) => {
        const readDecision = await deps.accessGate.authorizeTableAction(
          req.actor,
          'system_files',
          'read',
          trx,
        );
        if (!readDecision.allowed || !UUID_REGEX.test(fileId)) {
          throw new AppError('NOT_FOUND');
        }

        const wherePredicates: Expression<SqlBool>[] = [
          sql<SqlBool>`${sql.id('t', 'id')} = ${fileId}::uuid`,
        ];

        if (readDecision.rowFilter !== null) {
          const compiledRowFilter = await compileFilterToSql(
            readDecision.rowFilter,
            filesTable,
            {
              schemaRegistry,
              accessGate: deps.accessGate,
              actor: req.actor,
              alias: 't',
              executor: trx,
              maxDepth: deps.config.maxNestingDepth,
              enforceFieldVisibility: false,
            },
          );
          wherePredicates.push(sql<SqlBool>`(${compiledRowFilter})`);
        }

        const queryResult = await sql<StoredFileMetadataRow>`
          SELECT
            id,
            storage,
            storage_key,
            original_filename,
            mime_type,
            size_bytes,
            checksum_sha256
          FROM ${sql.id(filesTable.schemaName, 'system_files')} AS ${sql.id('t')}
          WHERE ${sql.join(wherePredicates, sql` AND `)}
          LIMIT 1
        `.execute(trx);

        const row = queryResult.rows[0];
        if (!row) {
          throw new AppError('NOT_FOUND');
        }
        return row;
      });

      const etagValue = `"${fileRow.checksum_sha256}"`;
      const forceDownload = isTruthyDownloadQuery(req.query.download);
      const contentDisposition = buildContentDispositionHeader(
        fileRow.original_filename,
        fileRow.mime_type,
        forceDownload,
      );

      const ifNoneMatch = getSingleHeader(req.headers['if-none-match']);
      if (
        ifNoneMatch !== undefined &&
        matchesIfNoneMatch(ifNoneMatch, fileRow.checksum_sha256)
      ) {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('ETag', etagValue);
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        res.status(304).end();
        return;
      }

      const totalBytes = Number(fileRow.size_bytes);
      const rawRangeHeader = getSingleHeader(req.headers.range);

      let byteRange: ByteRange | undefined;
      if (rawRangeHeader !== undefined && /^bytes=/i.test(rawRangeHeader.trim())) {
        const parsedRange = parseByteRangeHeader(rawRangeHeader.trim(), totalBytes);
        if (parsedRange === null) {
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
          res
            .status(416)
            .setHeader('Content-Range', `bytes */${totalBytes}`)
            .json({
              error: {
                code: 'BAD_REQUEST',
                message: 'Requested byte range is not satisfiable',
                details: { size_bytes: totalBytes },
              },
            });
          return;
        }
        byteRange = parsedRange;
      }

      const objectResult = await deps.storageAdapter.getObject(
        fileRow.storage_key,
        byteRange,
      );

      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('ETag', etagValue);
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('Content-Type', fileRow.mime_type);
      res.setHeader('Content-Disposition', contentDisposition);

      if (byteRange !== undefined) {
        const rangeLen = byteRange.end - byteRange.start + 1;
        res.status(206);
        res.setHeader(
          'Content-Range',
          `bytes ${byteRange.start}-${byteRange.end}/${totalBytes}`,
        );
        res.setHeader('Content-Length', String(rangeLen));
      } else {
        res.status(200);
        res.setHeader('Content-Length', String(totalBytes));
      }

      if (req.method === 'HEAD') {
        const iterator = objectResult.stream[Symbol.asyncIterator]();
        if (iterator.return) {
          await iterator.return(undefined).catch(() => undefined);
        }
        res.end();
        return;
      }

      try {
        for await (const chunk of objectResult.stream) {
          if (res.writableEnded || res.destroyed || res.closed) {
            break;
          }
          const canContinue = res.write(chunk);
          if (!canContinue) {
            const drained = await waitForDrainOrClose(res);
            if (!drained) {
              break;
            }
          }
        }

        if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
      } catch (err) {
        if (!res.headersSent) {
          res.removeHeader('X-Content-Type-Options');
          res.removeHeader('Accept-Ranges');
          res.removeHeader('ETag');
          res.removeHeader('Content-Security-Policy');
          res.removeHeader('Content-Type');
          res.removeHeader('Content-Disposition');
          res.removeHeader('Content-Length');
          res.removeHeader('Content-Range');
          throw err;
        }
        if (!res.destroyed) {
          res.destroy();
        }
      }
    },
  };
}

export function isSafeInlineMimeType(rawMimeType: string): boolean {
  const semiIdx = rawMimeType.indexOf(';');
  const baseMime = (semiIdx === -1 ? rawMimeType : rawMimeType.slice(0, semiIdx))
    .trim()
    .toLowerCase();

  if (SAFE_INLINE_EXACT_MIMES.has(baseMime)) {
    return true;
  }

  return baseMime.startsWith('audio/') || baseMime.startsWith('video/');
}

export function buildContentDispositionHeader(
  filename: string,
  mimeType: string,
  forceDownload: boolean,
): string {
  const dispositionType =
    !forceDownload && isSafeInlineMimeType(mimeType) ? 'inline' : 'attachment';

  const strippedControls = stripAsciiControls(filename).trim();
  const baseParts = strippedControls.split(/[\\/]/);
  let extractedBase = '';
  for (let i = baseParts.length - 1; i >= 0; i -= 1) {
    const candidate = baseParts[i]?.trim();
    if (candidate && candidate !== '.' && candidate !== '..') {
      extractedBase = candidate;
      break;
    }
  }

  const rawSafeBase = extractedBase.length > 0 ? extractedBase : 'download';
  const safeBase = Buffer.from(rawSafeBase, 'utf8').toString('utf8');

  const asciiFallback = safeBase
    .replace(/["\\]+/g, '')
    .replace(/[^\x20-\x7e]+/g, '_')
    .trim();
  const finalAscii = asciiFallback.length > 0 ? asciiFallback : 'download';

  const rfc5987Encoded = encodeURIComponent(safeBase).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );

  return `${dispositionType}; filename="${finalAscii}"; filename*=UTF-8''${rfc5987Encoded}`;
}

function stripAsciiControls(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) {
      out += value.charAt(i);
    }
  }
  return out;
}

function waitForDrainOrClose(res: Response): Promise<boolean> {
  if (res.writableEnded || res.destroyed || res.closed) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    const cleanup = (): void => {
      res.off('drain', onDrain);
      res.off('close', onCloseOrError);
      res.off('error', onCloseOrError);
    };
    const onDrain = (): void => {
      cleanup();
      resolve(true);
    };
    const onCloseOrError = (): void => {
      cleanup();
      resolve(false);
    };
    res.on('drain', onDrain);
    res.on('close', onCloseOrError);
    res.on('error', onCloseOrError);
  });
}

function matchesIfNoneMatch(headerVal: string, checksumSha256: string): boolean {
  const trimmed = headerVal.trim();
  if (trimmed === '*') {
    return true;
  }

  const target = `"${checksumSha256}"`;
  const weakTarget = `W/"${checksumSha256}"`;
  const candidates = trimmed.split(',').map((item) => item.trim());
  return candidates.some((tag) => tag === target || tag === weakTarget);
}

function parseByteRangeHeader(rangeHeader: string, totalBytes: number): ByteRange | null {
  if (totalBytes <= 0 || !Number.isSafeInteger(totalBytes)) {
    return null;
  }

  const spec = rangeHeader.slice('bytes='.length).trim();
  if (spec.includes(',')) {
    return null;
  }

  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) {
    return null;
  }

  const startStr = match[1] ?? '';
  const endStr = match[2] ?? '';

  if (startStr === '' && endStr === '') {
    return null;
  }

  const totalBig = BigInt(totalBytes);

  if (startStr === '') {
    const suffixBig = BigInt(endStr);
    if (suffixBig <= 0n) {
      return null;
    }
    const startBig = suffixBig >= totalBig ? 0n : totalBig - suffixBig;
    return { start: Number(startBig), end: totalBytes - 1 };
  }

  const startBig = BigInt(startStr);
  if (startBig < 0n || startBig >= totalBig) {
    return null;
  }

  const start = Number(startBig);
  if (endStr === '') {
    return { start, end: totalBytes - 1 };
  }

  const rawEndBig = BigInt(endStr);
  if (rawEndBig < startBig) {
    return null;
  }

  const clampedEndBig = rawEndBig >= totalBig ? totalBig - 1n : rawEndBig;
  return {
    start,
    end: Number(clampedEndBig),
  };
}

function isTruthyDownloadQuery(raw: unknown): boolean {
  const val = readOptionalSingleQuery(raw);
  if (!val) {
    return false;
  }
  const lower = val.trim().toLowerCase();
  return lower === 'true' || lower === '1';
}

function readOptionalSingleQuery(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    return raw;
  }
  if (Array.isArray(raw) && typeof raw[0] === 'string') {
    return raw[0];
  }
  return undefined;
}

function getSingleHeader(header: string | string[] | undefined): string | undefined {
  if (typeof header === 'string') {
    return header;
  }
  if (Array.isArray(header) && typeof header[0] === 'string') {
    return header[0];
  }
  return undefined;
}
