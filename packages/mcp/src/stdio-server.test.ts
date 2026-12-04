import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_FREEBASE_URL,
  MAX_STDIO_BATCH_SIZE,
  normalizeFreebaseUrl,
  redactSecret,
  resolveMcpCliConfig,
  startMcpStdioServer,
} from './index.js';

const VALID_TOKEN = 'freebase_test_valid_token_9f8e7d6c5b4a';
const FORBIDDEN_TOKEN = 'freebase_test_revoked_token_00000000';

interface RecordedRequest {
  method: string | undefined;
  url: string | undefined;
  authorization: string | undefined;
  contentType: string | undefined;
  accept: string | undefined;
  body: unknown;
}

describe('freebase-mcp stdio server', () => {
  let httpServer: http.Server | undefined;
  let baseUrl = '';
  let recordedRequests: RecordedRequest[] = [];

  beforeEach(async () => {
    recordedRequests = [];
    httpServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
      });
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        let parsedBody: unknown = rawBody;
        try {
          parsedBody = JSON.parse(rawBody) as unknown;
        } catch {
          // Keep raw string if unparseable
        }

        const authorization =
          typeof req.headers.authorization === 'string'
            ? req.headers.authorization
            : undefined;
        const contentType =
          typeof req.headers['content-type'] === 'string'
            ? req.headers['content-type']
            : undefined;
        const accept =
          typeof req.headers.accept === 'string' ? req.headers.accept : undefined;

        recordedRequests.push({
          method: req.method,
          url: req.url,
          authorization,
          contentType,
          accept,
          body: parsedBody,
        });

        if (req.method !== 'POST' || req.url !== '/system/mcp') {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              error: { code: 'NOT_FOUND', message: 'Route not found' },
            }),
          );
          return;
        }

        if (authorization !== `Bearer ${VALID_TOKEN}`) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              error: {
                code: 'FORBIDDEN',
                message: 'Invalid or revoked API token',
              },
            }),
          );
          return;
        }

        if (Array.isArray(parsedBody)) {
          const replies: Record<string, unknown>[] = [];
          for (const item of parsedBody) {
            if (isRecord(item) && Object.prototype.hasOwnProperty.call(item, 'id')) {
              replies.push({
                jsonrpc: '2.0',
                id: item['id'] ?? null,
                result: { echoedMethod: item['method'] ?? 'unknown' },
              });
            }
          }

          if (replies.length === 0) {
            res.writeHead(202);
            res.end();
            return;
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(replies, null, 2));
          return;
        }

        if (
          !isRecord(parsedBody) ||
          parsedBody['jsonrpc'] !== '2.0' ||
          typeof parsedBody['method'] !== 'string' ||
          parsedBody['method'].trim().length === 0
        ) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: isRecord(parsedBody) ? (parsedBody['id'] ?? null) : null,
              error: { code: -32600, message: 'Invalid Request' },
            }),
          );
          return;
        }

        const hasId =
          Object.prototype.hasOwnProperty.call(parsedBody, 'id') &&
          parsedBody['id'] !== undefined;
        if (!hasId) {
          res.writeHead(202);
          res.end();
          return;
        }

        const reqId = parsedBody['id'] ?? null;
        const method =
          typeof parsedBody['method'] === 'string' ? parsedBody['method'] : '';

        if (method === 'initialize') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          // Intentionally pretty-printed to verify single-line framing on stdout
          res.end(
            JSON.stringify(
              {
                jsonrpc: '2.0',
                id: reqId,
                result: {
                  protocolVersion: '2024-11-05',
                  capabilities: { tools: {} },
                  serverInfo: { name: 'freebase-mcp', version: '0.1.0' },
                },
              },
              null,
              2,
            ),
          );
          return;
        }

        if (method === 'tools/list') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: reqId,
              result: {
                tools: [
                  {
                    name: 'list_records',
                    description: 'List records from an allowed table',
                    inputSchema: { type: 'object' },
                  },
                ],
              },
            }),
          );
          return;
        }

        if (method === 'tools/call') {
          const params = isRecord(parsedBody['params']) ? parsedBody['params'] : {};
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: reqId,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      calledTool: params['name'] ?? null,
                      rows: [{ id: 'task-1', title: 'Ship MCP package' }],
                    }),
                  },
                ],
              },
            }),
          );
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: reqId,
            error: { code: -32601, message: `Method not found: ${method}` },
          }),
        );
      });
    });

    await new Promise<void>((resolve) => {
      if (!httpServer) {
        resolve();
        return;
      }
      httpServer.listen(0, '127.0.0.1', () => {
        resolve();
      });
    });

    const address = httpServer.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Expected TCP AddressInfo for local test server');
    }
    const tcpAddress: AddressInfo = address;
    baseUrl = `http://127.0.0.1:${tcpAddress.port}`;
  });

  afterEach(async () => {
    const serverToClose = httpServer;
    httpServer = undefined;
    if (serverToClose) {
      await new Promise<void>((resolve, reject) => {
        serverToClose.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });
    }
  });

  it('normalizes FREEBASE_URL and validates required FREEBASE_TOKEN config', () => {
    expect(normalizeFreebaseUrl()).toBe(DEFAULT_FREEBASE_URL);
    expect(normalizeFreebaseUrl('http://localhost:3000///')).toBe(
      'http://localhost:3000',
    );
    expect(() => normalizeFreebaseUrl('ftp://localhost:3000')).toThrow(
      /Invalid FREEBASE_URL/,
    );

    const missing = resolveMcpCliConfig({});
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.errorMessage).toContain('FREEBASE_TOKEN');
    }

    const valid = resolveMcpCliConfig({
      FREEBASE_URL: 'https://api.example.com/',
      FREEBASE_TOKEN: `  ${VALID_TOKEN}  `,
    });
    expect(valid).toEqual({
      ok: true,
      config: {
        freebaseUrl: 'https://api.example.com',
        apiToken: VALID_TOKEN,
      },
    });
  });

  it('bridges initialize, notifications/initialized, tools/list, tools/call, batches, and malformed JSON with exact single-line framing', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const errorOutput = new PassThrough();

    const stdoutCollector = collectStream(output);
    const stderrCollector = collectStream(errorOutput);

    const server = startMcpStdioServer({
      freebaseUrl: `${baseUrl}///`,
      apiToken: VALID_TOKEN,
      input,
      output,
      errorOutput,
    });

    expect(server.endpointUrl).toBe(`${baseUrl}/system/mcp`);

    const inboundLines = [
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'cursor-test', version: '1.0.0' },
        },
      }),
      '',
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      }),
      '{malformed-json-line',
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
      }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 'call-3',
        method: 'tools/call',
        params: {
          name: 'list_records',
          arguments: { table: 'tasks' },
        },
      }),
      JSON.stringify([
        { jsonrpc: '2.0', method: 'notifications/progress' },
        { jsonrpc: '2.0', id: 'batch-1', method: 'ping' },
      ]),
    ];

    input.write(`${inboundLines.join('\n')}\n`);
    input.end();

    await server.waitUntilClosed;
    output.end();
    errorOutput.end();

    const rawStdout = await stdoutCollector;
    const rawStderr = await stderrCollector;

    expect(rawStderr).toBe('');
    expect(rawStdout.endsWith('\n')).toBe(true);

    const stdoutLines = rawStdout.slice(0, -1).split('\n');
    // 5 responses expected: initialize (1), parse error (null), tools/list (2), tools/call ('call-3'), batch (['batch-1'])
    // notifications/initialized and blank lines emit nothing!
    expect(stdoutLines).toHaveLength(5);

    const parsedResponses = stdoutLines.map((line) => JSON.parse(line) as unknown);

    expect(parsedResponses[0]).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'freebase-mcp', version: '0.1.0' },
      },
    });

    expect(parsedResponses[1]).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32700,
        message: 'Parse error',
      },
    });

    expect(parsedResponses[2]).toEqual({
      jsonrpc: '2.0',
      id: 2,
      result: {
        tools: [
          {
            name: 'list_records',
            description: 'List records from an allowed table',
            inputSchema: { type: 'object' },
          },
        ],
      },
    });

    expect(parsedResponses[3]).toEqual({
      jsonrpc: '2.0',
      id: 'call-3',
      result: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              calledTool: 'list_records',
              rows: [{ id: 'task-1', title: 'Ship MCP package' }],
            }),
          },
        ],
      },
    });

    expect(parsedResponses[4]).toEqual([
      {
        jsonrpc: '2.0',
        id: 'batch-1',
        result: { echoedMethod: 'ping' },
      },
    ]);

    // Verify all 5 valid JSON-RPC payloads hit /system/mcp with Bearer auth
    expect(recordedRequests).toHaveLength(5);
    for (const recorded of recordedRequests) {
      expect(recorded.method).toBe('POST');
      expect(recorded.url).toBe('/system/mcp');
      expect(recorded.authorization).toBe(`Bearer ${VALID_TOKEN}`);
      expect(recorded.contentType).toContain('application/json');
      expect(recorded.accept).toBe('application/json');
    }
  });

  it('translates HTTP 403 auth errors and network failures into JSON-RPC -32000 errors for requests with an id while keeping notifications silent on stdout', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const errorOutput = new PassThrough();

    const stdoutCollector = collectStream(output);
    const stderrCollector = collectStream(errorOutput);

    const server = startMcpStdioServer({
      freebaseUrl: baseUrl,
      apiToken: FORBIDDEN_TOKEN,
      input,
      output,
      errorOutput,
    });

    input.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      })}\n`,
    );
    input.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 'forbidden-req-1',
        method: 'tools/list',
      })}\n`,
    );
    input.end();

    await server.waitUntilClosed;
    output.end();
    errorOutput.end();

    const rawStdout = await stdoutCollector;
    const rawStderr = await stderrCollector;

    const stdoutLines = rawStdout.trim().split('\n');
    expect(stdoutLines).toHaveLength(1);

    const errorReply = JSON.parse(stdoutLines[0] ?? '') as Record<string, unknown>;
    expect(errorReply['jsonrpc']).toBe('2.0');
    expect(errorReply['id']).toBe('forbidden-req-1');
    expect(errorReply['error']).toEqual({
      code: -32000,
      message: 'MCP HTTP 403 Forbidden: Invalid or revoked API token',
    });
    expect(rawStderr).toContain('403');

    // Verify network error also produces -32000 so host never hangs
    const netIn = new PassThrough();
    const netOut = new PassThrough();
    const netErr = new PassThrough();
    const netStdoutCollector = collectStream(netOut);

    const unreachableServer = startMcpStdioServer({
      freebaseUrl: 'http://127.0.0.1:1',
      apiToken: VALID_TOKEN,
      input: netIn,
      output: netOut,
      errorOutput: netErr,
      requestTimeoutMs: 2_000,
    });

    netIn.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 99,
        method: 'initialize',
      })}\n`,
    );
    netIn.end();

    await unreachableServer.waitUntilClosed;
    netOut.end();
    netErr.end();

    const netStdout = await netStdoutCollector;
    const netReply = JSON.parse(netStdout.trim()) as Record<string, unknown>;
    expect(netReply['jsonrpc']).toBe('2.0');
    expect(netReply['id']).toBe(99);
    expect(isRecord(netReply['error']) && netReply['error']['code']).toBe(-32000);
  });

  it('runs cli.ts cleanly as a child process, includes #!/usr/bin/env node shebang, builds executable dist/cli.js, and exits 1 when FREEBASE_TOKEN is missing', async () => {
    const srcDir = path.dirname(fileURLToPath(import.meta.url));
    const pkgDir = path.resolve(srcDir, '..');
    const cliPath = path.resolve(srcDir, 'cli.ts');
    const cliSource = readFileSync(cliPath, 'utf8');
    expect(cliSource.startsWith('#!/usr/bin/env node\n')).toBe(true);

    const pkgJson = JSON.parse(
      readFileSync(path.resolve(pkgDir, 'package.json'), 'utf8'),
    ) as { bin?: Record<string, string>; scripts?: Record<string, string> };
    expect(pkgJson.bin?.['freebase-mcp']).toBe('./dist/cli.js');
    expect(pkgJson.scripts?.['build']).toContain('chmodSync');

    const distCliPath = path.resolve(pkgDir, 'dist', 'cli.js');
    if (!existsSync(distCliPath)) {
      const tscPath = path.resolve(pkgDir, '..', '..', 'node_modules', '.bin', 'tsc');
      execFileSync(tscPath, ['-p', path.resolve(pkgDir, 'tsconfig.json')], {
        cwd: pkgDir,
      });
      execFileSync(
        process.execPath,
        ['-e', "require('node:fs').chmodSync('dist/cli.js', 0o755)"],
        { cwd: pkgDir },
      );
    }
    const distStat = statSync(distCliPath);
    expect((distStat.mode & 0o111) !== 0).toBe(true);
    expect(readFileSync(distCliPath, 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(
      true,
    );

    // Execute compiled dist/cli.js directly via OS shebang (without invoking node explicitly)
    const directExecResult = await runDirectExecutable(
      distCliPath,
      {
        FREEBASE_URL: baseUrl,
        FREEBASE_TOKEN: VALID_TOKEN,
      },
      `${JSON.stringify({ jsonrpc: '2.0', id: 'bin-exec-1', method: 'initialize' })}\n`,
    );
    expect(directExecResult.exitCode).toBe(0);
    expect(directExecResult.stderr).toBe('');
    const directReply = JSON.parse(directExecResult.stdout.trim()) as Record<
      string,
      unknown
    >;
    expect(directReply['id']).toBe('bin-exec-1');

    // 1. Missing FREEBASE_TOKEN -> exit code 1, stderr message, zero stdout bytes
    const missingTokenResult = await runCliProcess(cliPath, {
      FREEBASE_URL: baseUrl,
      FREEBASE_TOKEN: '',
    });
    expect(missingTokenResult.exitCode).toBe(1);
    expect(missingTokenResult.stdout).toBe('');
    expect(missingTokenResult.stderr).toContain('FREEBASE_TOKEN');

    // 2. Valid FREEBASE_TOKEN -> full stdio handshake over child process pipes
    const validRunResult = await runCliProcess(
      cliPath,
      {
        FREEBASE_URL: baseUrl,
        FREEBASE_TOKEN: VALID_TOKEN,
      },
      [
        JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'initialize' }),
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/list' }),
      ].join('\n') + '\n',
    );

    expect(validRunResult.exitCode).toBe(0);
    expect(validRunResult.stderr).toBe('');

    const lines = validRunResult.stdout.trim().split('\n');
    expect(lines).toHaveLength(2);
    const first = JSON.parse(lines[0] ?? '') as Record<string, unknown>;
    const second = JSON.parse(lines[1] ?? '') as Record<string, unknown>;
    expect(first['id']).toBe(10);
    expect(second['id']).toBe(11);
  });

  it('handles id: null, malformed {} objects, batch limits, stdout backpressure on EOF, and never leaks FREEBASE_TOKEN in stderr or stdout', async () => {
    expect(redactSecret(`Header Bearer ${VALID_TOKEN} failed`, VALID_TOKEN)).toBe(
      'Header Bearer [REDACTED] failed',
    );

    const input = new PassThrough();
    const output = new PassThrough({ highWaterMark: 32 });
    const errorOutput = new PassThrough();

    const stdoutCollector = collectStream(output);
    const stderrCollector = collectStream(errorOutput);

    const oversizedBatch = Array.from({ length: MAX_STDIO_BATCH_SIZE + 1 }, (_, idx) => ({
      jsonrpc: '2.0',
      id: idx + 1,
      method: 'ping',
    }));

    const server = startMcpStdioServer({
      freebaseUrl: baseUrl,
      apiToken: VALID_TOKEN,
      input,
      output,
      errorOutput,
    });

    const linesToSend = [
      JSON.stringify({}),
      JSON.stringify([]),
      JSON.stringify(oversizedBatch),
      JSON.stringify({ jsonrpc: '2.0', id: null, method: 'initialize' }),
    ];

    input.write(`${linesToSend.join('\n')}\n`);
    input.end();

    await server.waitUntilClosed;
    output.end();
    errorOutput.end();

    const rawStdout = await stdoutCollector;
    const rawStderr = await stderrCollector;
    expect(rawStderr).toBe('');

    const replies = rawStdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(replies).toHaveLength(4);

    // 1. {} (missing jsonrpc & method, no id) -> -32600 Invalid Request (not swallowed as notification!)
    expect(replies[0]).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    });

    // 2. [] -> -32600 Invalid Request locally (zero upstream call)
    expect(replies[1]).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    });

    // 3. > 50 batch items -> -32600 Invalid Request locally (zero upstream call)
    expect(replies[2]).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32600,
        message: `Invalid Request: batch array exceeds maximum size of ${MAX_STDIO_BATCH_SIZE}`,
      },
    });

    // 4. Explicit "id": null -> treated as request and returns "id": null response
    expect(replies[3]?.['jsonrpc']).toBe('2.0');
    expect(replies[3]?.['id']).toBeNull();
    expect(isRecord(replies[3]?.['result'])).toBe(true);

    // Only {} and { id: null, method: 'initialize' } hit upstream
    expect(recordedRequests).toHaveLength(2);

    // 5. Verify FREEBASE_TOKEN is strictly scrubbed from stderr & stdout even if echoed in fetch error or 500 body
    let callIdx = 0;
    const leakingFetch: typeof fetch = () => {
      callIdx += 1;
      if (callIdx === 1) {
        return Promise.reject(
          new Error(`Proxy rejected Authorization: Bearer ${VALID_TOKEN}`),
        );
      }
      return Promise.resolve(
        new Response(`Upstream crashed while verifying token ${VALID_TOKEN}`, {
          status: 500,
          statusText: 'Internal Server Error',
          headers: { 'Content-Type': 'text/plain' },
        }),
      );
    };

    const leakIn = new PassThrough();
    const leakOut = new PassThrough();
    const leakErr = new PassThrough();
    const leakStdoutPromise = collectStream(leakOut);
    const leakStderrPromise = collectStream(leakErr);

    const leakServer = startMcpStdioServer({
      freebaseUrl: baseUrl,
      apiToken: VALID_TOKEN,
      input: leakIn,
      output: leakOut,
      errorOutput: leakErr,
      fetchImpl: leakingFetch,
    });

    leakIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'leak-1', method: 'ping' })}\n`);
    leakIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'leak-2', method: 'ping' })}\n`);
    leakIn.end();

    await leakServer.waitUntilClosed;
    leakOut.end();
    leakErr.end();

    const leakStdout = await leakStdoutPromise;
    const leakStderr = await leakStderrPromise;

    expect(leakStdout).not.toContain(VALID_TOKEN);
    expect(leakStderr).not.toContain(VALID_TOKEN);
    expect(leakStdout).toContain('[REDACTED]');
    expect(leakStderr).toContain('[REDACTED]');
  });
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function collectStream(stream: NodeJS.ReadableStream): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    });
    stream.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    stream.on('error', reject);
  });
}

interface CliRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

function runCliProcess(
  cliPath: string,
  envOverrides: Record<string, string>,
  stdinPayload?: string,
): Promise<CliRunResult> {
  return new Promise<CliRunResult>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', cliPath], {
      env: {
        ...process.env,
        ...envOverrides,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });
    child.on('error', reject);
    child.on('close', (exitCode) => {
      resolve({
        exitCode,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
    });

    if (stdinPayload !== undefined) {
      child.stdin.write(stdinPayload);
    }
    child.stdin.end();
  });
}

function runDirectExecutable(
  binPath: string,
  envOverrides: Record<string, string>,
  stdinPayload?: string,
): Promise<CliRunResult> {
  return new Promise<CliRunResult>((resolve, reject) => {
    const child = spawn(binPath, [], {
      env: {
        ...process.env,
        ...envOverrides,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });
    child.on('error', reject);
    child.on('close', (exitCode) => {
      resolve({
        exitCode,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
    });

    if (stdinPayload !== undefined) {
      child.stdin.write(stdinPayload);
    }
    child.stdin.end();
  });
}
