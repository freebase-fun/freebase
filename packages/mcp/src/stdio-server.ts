import readline from 'node:readline';

export const DEFAULT_FREEBASE_URL = 'http://localhost:3000';
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const MAX_STDIO_BATCH_SIZE = 50;

const MAX_BUFFERED_STDIN_LINES = 64;

export function normalizeFreebaseUrl(rawUrl?: string): string {
  const candidate = rawUrl !== undefined ? rawUrl.trim() : DEFAULT_FREEBASE_URL;
  const effective = candidate.length > 0 ? candidate : DEFAULT_FREEBASE_URL;
  const stripped = effective.replace(/\/+$/, '');

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(stripped);
  } catch {
    throw new Error(
      `Invalid FREEBASE_URL "${effective}" (expected an http:// or https:// URL).`,
    );
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(
      `Invalid FREEBASE_URL "${effective}" (protocol must be http:// or https://).`,
    );
  }

  return stripped;
}

export function resolveMcpCliConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): McpCliConfigResult {
  const rawToken = env['FREEBASE_TOKEN']?.trim() ?? '';
  if (rawToken.length === 0) {
    return {
      ok: false,
      errorMessage:
        'Missing required FREEBASE_TOKEN environment variable (expected a freebase_... API token).',
    };
  }

  try {
    const freebaseUrl = normalizeFreebaseUrl(env['FREEBASE_URL']);
    return {
      ok: true,
      config: {
        freebaseUrl,
        apiToken: rawToken,
      },
    };
  } catch (err: unknown) {
    return {
      ok: false,
      errorMessage: redactSecret(
        err instanceof Error ? err.message : 'Invalid FREEBASE_URL environment variable.',
        rawToken,
      ),
    };
  }
}

export function startMcpStdioServer(
  options: McpStdioServerOptions,
): McpStdioServerHandle {
  const apiToken = options.apiToken.trim();
  if (apiToken.length === 0) {
    throw new Error('apiToken is required to start the MCP stdio server.');
  }

  const baseUrl = normalizeFreebaseUrl(options.freebaseUrl);
  const endpointUrl = `${baseUrl}/system/mcp`;
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const errorOutput = options.errorOutput ?? process.stderr;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  const rl = readline.createInterface({
    input,
    crlfDelay: Infinity,
    terminal: false,
  });

  const activeControllers = new Set<AbortController>();
  let isClosed = false;
  let pendingLines = 0;
  let isInputPaused = false;
  let processingChain: Promise<void> = Promise.resolve();

  rl.on('line', (rawLine: string) => {
    if (isClosed) {
      return;
    }

    pendingLines += 1;
    if (pendingLines >= MAX_BUFFERED_STDIN_LINES && !isInputPaused) {
      isInputPaused = true;
      rl.pause();
    }

    processingChain = processingChain
      .then(async () => {
        if (isClosed) {
          return;
        }

        await forwardJsonRpcLine({
          rawLine,
          endpointUrl,
          apiToken,
          requestTimeoutMs,
          fetchFn,
          output,
          errorOutput,
          activeControllers,
        });
      })
      .finally(() => {
        pendingLines -= 1;
        if (isInputPaused && pendingLines < MAX_BUFFERED_STDIN_LINES && !isClosed) {
          isInputPaused = false;
          rl.resume();
        }
      });
  });

  const waitUntilClosed = new Promise<void>((resolve) => {
    rl.once('close', () => {
      void processingChain.finally(() => {
        resolve();
      });
    });
  });

  const close = async (): Promise<void> => {
    if (!isClosed) {
      isClosed = true;
      isInputPaused = false;
      for (const controller of activeControllers) {
        controller.abort();
      }
      activeControllers.clear();
      rl.close();
    }
    await waitUntilClosed;
  };

  return {
    endpointUrl,
    waitUntilClosed,
    close,
  };
}

export const createMcpStdioBridge = startMcpStdioServer;

export function redactSecret(text: string, secret: string): string {
  const trimmedSecret = secret.trim();
  if (trimmedSecret.length === 0 || !text.includes(trimmedSecret)) {
    return text;
  }
  return text.split(trimmedSecret).join('[REDACTED]');
}

async function forwardJsonRpcLine(ctx: ForwardLineContext): Promise<void> {
  const trimmed = ctx.rawLine.trim();
  if (trimmed.length === 0) {
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    await writeJsonLine(
      ctx.output,
      createJsonRpcErrorResponse(null, -32700, 'Parse error'),
    );
    return;
  }

  const envelope = inspectInboundEnvelope(parsed);
  if (envelope.kind === 'invalid') {
    await writeJsonLine(
      ctx.output,
      createJsonRpcErrorResponse(null, -32600, envelope.message),
    );
    return;
  }

  const controller = new AbortController();
  ctx.activeControllers.add(controller);

  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(ctx.requestTimeoutMs),
  ]);

  let response: Response;
  let responseText: string;
  try {
    response = await ctx.fetchFn(ctx.endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${ctx.apiToken}`,
      },
      body: JSON.stringify(parsed),
      signal,
    });
    responseText = await response.text();
  } catch (err: unknown) {
    const detail = redactSecret(formatErrorMessage(err), ctx.apiToken);
    ctx.errorOutput.write(`[freebase-mcp] Upstream request failed: ${detail}\n`);
    await emitFallbackErrorIfExpected(
      ctx.output,
      envelope,
      `MCP upstream request failed: ${detail}`,
    );
    return;
  } finally {
    ctx.activeControllers.delete(controller);
  }

  if (!response.ok) {
    const parsedErrorBody = tryParseJson(responseText);
    if (
      response.status !== 401 &&
      response.status !== 403 &&
      isJsonRpcPayload(parsedErrorBody)
    ) {
      if (envelope.expectsReply) {
        await writeJsonLine(ctx.output, parsedErrorBody);
      }
      return;
    }

    const detail = redactSecret(
      extractHttpErrorDetail(
        response.status,
        response.statusText,
        parsedErrorBody,
        responseText,
      ),
      ctx.apiToken,
    );
    ctx.errorOutput.write(`[freebase-mcp] Upstream HTTP ${response.status}: ${detail}\n`);
    await emitFallbackErrorIfExpected(ctx.output, envelope, detail);
    return;
  }

  if (
    response.status === 202 ||
    response.status === 204 ||
    responseText.trim().length === 0
  ) {
    if (!envelope.expectsReply || response.status === 202 || response.status === 204) {
      return;
    }

    await emitFallbackErrorIfExpected(
      ctx.output,
      envelope,
      'Empty response body received from MCP server.',
    );
    return;
  }

  const parsedResponseBody = tryParseJson(responseText);
  if (parsedResponseBody === undefined) {
    ctx.errorOutput.write('[freebase-mcp] Upstream returned non-JSON response body.\n');
    await emitFallbackErrorIfExpected(
      ctx.output,
      envelope,
      'Invalid JSON response received from MCP server.',
    );
    return;
  }

  if (!envelope.expectsReply) {
    return;
  }

  await writeJsonLine(ctx.output, parsedResponseBody);
}

function inspectInboundEnvelope(parsed: unknown): InboundEnvelope {
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return { kind: 'invalid', message: 'Invalid Request' };
    }

    if (parsed.length > MAX_STDIO_BATCH_SIZE) {
      return {
        kind: 'invalid',
        message: `Invalid Request: batch array exceeds maximum size of ${MAX_STDIO_BATCH_SIZE}`,
      };
    }

    const requestIds: JsonRpcId[] = [];
    for (const item of parsed) {
      if (!isPlainObject(item)) {
        requestIds.push(null);
        continue;
      }
      if (hasRequestId(item)) {
        requestIds.push(normalizeJsonRpcId(item['id']));
        continue;
      }
      if (!isValidJsonRpcNotificationObject(item)) {
        requestIds.push(null);
      }
    }

    return {
      kind: 'batch',
      expectsReply: requestIds.length > 0,
      requestIds,
    };
  }

  if (!isPlainObject(parsed)) {
    return { kind: 'invalid', message: 'Invalid Request' };
  }

  if (hasRequestId(parsed)) {
    return {
      kind: 'single',
      expectsReply: true,
      requestId: normalizeJsonRpcId(parsed['id']),
    };
  }

  if (isValidJsonRpcNotificationObject(parsed)) {
    return {
      kind: 'single',
      expectsReply: false,
      requestId: null,
    };
  }

  return {
    kind: 'single',
    expectsReply: true,
    requestId: null,
  };
}

function isValidJsonRpcNotificationObject(item: Record<string, unknown>): boolean {
  if (item['jsonrpc'] !== '2.0') {
    return false;
  }
  const method = item['method'];
  if (typeof method !== 'string' || method.trim().length === 0) {
    return false;
  }
  if (
    Object.prototype.hasOwnProperty.call(item, 'params') &&
    item['params'] !== undefined &&
    !isPlainObject(item['params']) &&
    !Array.isArray(item['params'])
  ) {
    return false;
  }
  return true;
}

async function emitFallbackErrorIfExpected(
  output: NodeJS.WritableStream,
  envelope: ValidInboundEnvelope,
  message: string,
): Promise<void> {
  if (!envelope.expectsReply) {
    return;
  }

  if (envelope.kind === 'batch') {
    const batchErrors = envelope.requestIds.map((id) =>
      createJsonRpcErrorResponse(id, -32000, message),
    );
    await writeJsonLine(output, batchErrors);
    return;
  }

  await writeJsonLine(
    output,
    createJsonRpcErrorResponse(envelope.requestId, -32000, message),
  );
}

function createJsonRpcErrorResponse(
  id: JsonRpcId,
  code: number,
  message: string,
): JsonRpcErrorResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code,
      message,
    },
  };
}

async function writeJsonLine(
  output: NodeJS.WritableStream,
  payload: unknown,
): Promise<void> {
  const line = `${JSON.stringify(payload)}\n`;
  if (output.write(line)) {
    return;
  }

  await new Promise<void>((resolve) => {
    const onDone = (): void => {
      output.removeListener('drain', onDone);
      output.removeListener('close', onDone);
      output.removeListener('error', onDone);
      resolve();
    };
    output.once('drain', onDone);
    output.once('close', onDone);
    output.once('error', onDone);
  });
}

function hasRequestId(obj: Record<string, unknown>): boolean {
  return Object.prototype.hasOwnProperty.call(obj, 'id') && obj['id'] !== undefined;
}

function normalizeJsonRpcId(rawId: unknown): JsonRpcId {
  if (typeof rawId === 'string' || rawId === null) {
    return rawId;
  }
  if (typeof rawId === 'number' && Number.isFinite(rawId)) {
    return rawId;
  }
  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isJsonRpcPayload(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.length > 0 && value.every((entry) => isSingleJsonRpcObject(entry));
  }
  return isSingleJsonRpcObject(value);
}

function isSingleJsonRpcObject(value: unknown): boolean {
  if (!isPlainObject(value) || value['jsonrpc'] !== '2.0') {
    return false;
  }
  return (
    Object.prototype.hasOwnProperty.call(value, 'result') || isPlainObject(value['error'])
  );
}

function tryParseJson(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

function extractHttpErrorDetail(
  status: number,
  statusText: string,
  parsedBody: unknown,
  rawText: string,
): string {
  const prefix =
    statusText.trim().length > 0
      ? `MCP HTTP ${status} ${statusText.trim()}`
      : `MCP HTTP ${status}`;

  if (isPlainObject(parsedBody)) {
    const nestedError = parsedBody['error'];
    if (isPlainObject(nestedError) && typeof nestedError['message'] === 'string') {
      const msg = nestedError['message'].trim();
      if (msg.length > 0) {
        return `${prefix}: ${msg}`;
      }
    }
    if (typeof parsedBody['message'] === 'string') {
      const msg = parsedBody['message'].trim();
      if (msg.length > 0) {
        return `${prefix}: ${msg}`;
      }
    }
  }

  const compactText = rawText.replace(/\s+/g, ' ').trim();
  if (compactText.length > 0 && compactText.length <= 200) {
    return `${prefix}: ${compactText}`;
  }

  return prefix;
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim();
  }
  return String(err);
}

export type JsonRpcId = string | number | null;

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcErrorResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  error: JsonRpcErrorObject;
}

export interface McpCliConfig {
  freebaseUrl: string;
  apiToken: string;
}

export type McpCliConfigResult =
  | {
      ok: true;
      config: McpCliConfig;
    }
  | {
      ok: false;
      errorMessage: string;
    };

export interface McpStdioServerOptions {
  freebaseUrl?: string;
  apiToken: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  errorOutput?: NodeJS.WritableStream;
  requestTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface McpStdioServerHandle {
  readonly endpointUrl: string;
  readonly waitUntilClosed: Promise<void>;
  close: () => Promise<void>;
}

interface ForwardLineContext {
  rawLine: string;
  endpointUrl: string;
  apiToken: string;
  requestTimeoutMs: number;
  fetchFn: typeof fetch;
  output: NodeJS.WritableStream;
  errorOutput: NodeJS.WritableStream;
  activeControllers: Set<AbortController>;
}

type ValidInboundEnvelope =
  | {
      kind: 'single';
      expectsReply: boolean;
      requestId: JsonRpcId;
    }
  | {
      kind: 'batch';
      expectsReply: boolean;
      requestIds: JsonRpcId[];
    };

type InboundEnvelope =
  | ValidInboundEnvelope
  | {
      kind: 'invalid';
      message: string;
    };
