import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ScalarDocsHtmlOptions {
  title?: string;
  openApiUrl?: string;
  bundleUrl?: string;
}

interface ScalarDocsConfiguration {
  showSidebar: boolean;
  hideClientButton: boolean;
  telemetry: boolean;
  showDeveloperTools: 'never';
  authentication: {
    preferredSecurityScheme: 'bearerAuth';
    securitySchemes: {
      bearerAuth: {
        token: string;
      };
    };
  };
}

const PACKAGED_SCALAR_BUNDLE_FILENAME = 'scalar-standalone.js';

let cachedScalarBundlePromise: Promise<Buffer> | null = null;

/**
 * Resolves the absolute filesystem path to the local `@scalar/api-reference` browser standalone
 * bundle (`scalar-standalone.js` when packaged in `dist/`, or `@scalar/api-reference` in dev/test)
 * without importing Scalar's Vue SSR entrypoint.
 */
export function resolveScalarStandaloneBundlePath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const coLocatedBundle = path.resolve(currentDir, PACKAGED_SCALAR_BUNDLE_FILENAME);
  if (existsSync(coLocatedBundle)) {
    return coLocatedBundle;
  }

  const requireFromHere = createRequire(import.meta.url);
  const entryPath = requireFromHere.resolve('@scalar/api-reference');
  return path.resolve(path.dirname(entryPath), 'browser', 'standalone.js');
}

/**
 * Reads and caches the local `@scalar/api-reference` standalone JavaScript bundle once on first
 * request so `/system/docs` operates completely offline with zero external CDN dependencies.
 */
export function resolveScalarStandaloneBundle(): Promise<Buffer> {
  if (!cachedScalarBundlePromise) {
    const bundlePath = resolveScalarStandaloneBundlePath();
    cachedScalarBundlePromise = readFile(bundlePath).catch((err: unknown) => {
      cachedScalarBundlePromise = null;
      throw err;
    });
  }
  return cachedScalarBundlePromise;
}

/**
 * Builds the self-hosted HTML5 page for `GET /system/docs`.
 *
 * Security & privacy guarantees:
 * - Zero external CDN links (`standalone.js` is served locally from `/system/docs/scalar.js`)
 * - Zero Scalar request proxy (`proxyUrl` is omitted so browser requests go directly to this server)
 * - Zero telemetry (`telemetry: false`, `showDeveloperTools: 'never'`)
 * - Built-in Bearer token bar fetches `/system/openapi.json` with `Authorization: Bearer <token>`
 *   AND pre-populates `bearerAuth` for Try-It calls, storing tokens only in tab `sessionStorage`.
 */
export function buildScalarDocsHtml(options: ScalarDocsHtmlOptions = {}): string {
  const title = options.title ?? 'Freebase API Reference';
  const openApiUrl = options.openApiUrl ?? '/system/openapi.json';
  const bundleUrl = options.bundleUrl ?? '/system/docs/scalar.js';

  const configuration: ScalarDocsConfiguration = {
    showSidebar: true,
    hideClientButton: true,
    telemetry: false,
    showDeveloperTools: 'never',
    authentication: {
      preferredSecurityScheme: 'bearerAuth',
      securitySchemes: {
        bearerAuth: {
          token: '',
        },
      },
    },
  };

  const serializedConfig = escapeSingleQuotedAttr(JSON.stringify(configuration));

  return [
    '<!doctype html>',
    '<html lang="en">',
    '  <head>',
    '    <meta charset="utf-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1" />',
    `    <title>${escapeHtmlText(title)}</title>`,
    '    <style>',
    '      body {',
    '        margin: 0;',
    '        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;',
    '      }',
    '      .freebase-docs-banner {',
    '        display: flex;',
    '        flex-wrap: wrap;',
    '        align-items: center;',
    '        justify-content: space-between;',
    '        gap: 0.625rem 1rem;',
    '        padding: 0.625rem 1rem;',
    '        font-size: 0.8125rem;',
    '        line-height: 1.4;',
    '        color: #f8fafc;',
    '        background: #0f172a;',
    '        border-bottom: 1px solid #334155;',
    '      }',
    '      .freebase-docs-brand {',
    '        display: flex;',
    '        flex-wrap: wrap;',
    '        align-items: center;',
    '        gap: 0.5rem 0.75rem;',
    '      }',
    '      .freebase-docs-status {',
    '        padding: 0.15rem 0.5rem;',
    '        border-radius: 999px;',
    '        font-size: 0.75rem;',
    '        font-weight: 600;',
    '        background: #1e293b;',
    '        color: #e2e8f0;',
    '        border: 1px solid #475569;',
    '      }',
    '      .freebase-docs-status[data-state="authenticated"] {',
    '        background: #064e3b;',
    '        color: #ecfdf5;',
    '        border-color: #10b981;',
    '      }',
    '      .freebase-docs-status[data-state="error"] {',
    '        background: #7f1d1d;',
    '        color: #fef2f2;',
    '        border-color: #f87171;',
    '      }',
    '      .freebase-docs-controls {',
    '        display: flex;',
    '        flex-wrap: wrap;',
    '        align-items: center;',
    '        gap: 0.5rem;',
    '      }',
    '      .freebase-docs-token-input {',
    '        width: 18rem;',
    '        max-width: 65vw;',
    '        min-height: 2rem;',
    '        padding: 0.25rem 0.625rem;',
    '        border-radius: 0.375rem;',
    '        border: 1px solid #64748b;',
    '        background: #020617;',
    '        color: #ffffff;',
    '        font-size: 0.8125rem;',
    '      }',
    '      .freebase-docs-token-input::placeholder {',
    '        color: #cbd5e1;',
    '      }',
    '      .freebase-docs-btn {',
    '        min-height: 2rem;',
    '        padding: 0.25rem 0.75rem;',
    '        border-radius: 0.375rem;',
    '        border: 1px solid #3b82f6;',
    '        background: #1d4ed8;',
    '        color: #ffffff;',
    '        font-size: 0.8125rem;',
    '        font-weight: 600;',
    '        cursor: pointer;',
    '      }',
    '      .freebase-docs-btn-secondary {',
    '        border-color: #64748b;',
    '        background: #1e293b;',
    '        color: #f8fafc;',
    '      }',
    '      .freebase-docs-banner a {',
    '        color: #93c5fd;',
    '        font-weight: 500;',
    '        text-decoration: none;',
    '      }',
    '      .freebase-docs-banner a:hover {',
    '        text-decoration: underline;',
    '      }',
    '    </style>',
    '  </head>',
    '  <body>',
    '    <header class="freebase-docs-banner">',
    '      <div class="freebase-docs-brand">',
    '        <strong>Self-Hosted API Explorer</strong>',
    '        <span id="freebase-docs-status" class="freebase-docs-status" data-state="anonymous">Anonymous spec</span>',
    '      </div>',
    '      <form id="freebase-docs-auth-form" class="freebase-docs-controls">',
    '        <input',
    '          id="freebase-docs-token"',
    '          class="freebase-docs-token-input"',
    '          type="password"',
    '          autocomplete="off"',
    '          spellcheck="false"',
    '          aria-label="Bearer access token"',
    '          placeholder="Paste Bearer token (JWT or freebase_...) to load your tables & routes"',
    '        />',
    '        <button type="submit" class="freebase-docs-btn">Load Spec</button>',
    '        <button type="button" id="freebase-docs-clear" class="freebase-docs-btn freebase-docs-btn-secondary">Clear</button>',
    `        <a href="${escapeDoubleQuotedAttr(openApiUrl)}">OpenAPI 3.1 JSON</a>`,
    '      </form>',
    '    </header>',
    `    <div id="freebase-api-reference" data-url="${escapeDoubleQuotedAttr(openApiUrl)}" data-configuration='${serializedConfig}'></div>`,
    `    <script src="${escapeDoubleQuotedAttr(bundleUrl)}"></script>`,
    '    <script>',
    '      (function () {',
    '        var STORAGE_KEY = "freebase_docs_bearer_token";',
    '        var mountRoot = document.getElementById("freebase-api-reference");',
    '        var form = document.getElementById("freebase-docs-auth-form");',
    '        var input = document.getElementById("freebase-docs-token");',
    '        var clearBtn = document.getElementById("freebase-docs-clear");',
    '        var statusEl = document.getElementById("freebase-docs-status");',
    '        if (!mountRoot || !form || !input || !clearBtn || !statusEl) return;',
    '        var specUrl = mountRoot.getAttribute("data-url") || "/system/openapi.json";',
    '        var rawCfg = mountRoot.getAttribute("data-configuration") || "{}";',
    '        var baseCfg = JSON.parse(rawCfg);',
    '        var activeInstance = null;',
    '',
    '        function normalizeToken(raw) {',
    '          var trimmed = String(raw || "").trim();',
    '          return trimmed.replace(/^Bearer\\s+/i, "").trim();',
    '        }',
    '',
    '        function setStatus(text, state) {',
    '          statusEl.textContent = text;',
    '          statusEl.setAttribute("data-state", state);',
    '        }',
    '',
    '        function readSavedToken() {',
    '          try {',
    '            return normalizeToken(window.sessionStorage.getItem(STORAGE_KEY) || "");',
    '          } catch (_e) {',
    '            return "";',
    '          }',
    '        }',
    '',
    '        function writeSavedToken(token) {',
    '          try {',
    '            if (token) {',
    '              window.sessionStorage.setItem(STORAGE_KEY, token);',
    '            } else {',
    '              window.sessionStorage.removeItem(STORAGE_KEY);',
    '            }',
    '          } catch (_e) {}',
    '        }',
    '',
    '        function mountSpec(specDoc, token) {',
    '          if (!window.Scalar || typeof window.Scalar.createApiReference !== "function") {',
    '            setStatus("Failed to initialize local Scalar bundle", "error");',
    '            return;',
    '          }',
    '          if (activeInstance && typeof activeInstance.destroy === "function") {',
    '            activeInstance.destroy();',
    '            activeInstance = null;',
    '          }',
    '          mountRoot.replaceChildren();',
    '          var mountTarget = document.createElement("div");',
    '          mountRoot.appendChild(mountTarget);',
    '          var nextCfg = Object.assign({}, baseCfg, {',
    '            content: specDoc,',
    '            authentication: {',
    '              preferredSecurityScheme: "bearerAuth",',
    '              securitySchemes: {',
    '                bearerAuth: { token: token || "" }',
    '              }',
    '            }',
    '          });',
    '          activeInstance = window.Scalar.createApiReference(mountTarget, nextCfg);',
    '        }',
    '',
    '        function loadSpec(rawToken) {',
    '          var token = normalizeToken(rawToken);',
    '          var headers = { Accept: "application/json" };',
    '          if (token) {',
    '            headers.Authorization = "Bearer " + token;',
    '          }',
    '          setStatus(token ? "Loading caller-scoped spec..." : "Loading public spec...", "anonymous");',
    '          fetch(specUrl, { headers: headers, cache: "no-store" })',
    '            .then(function (res) {',
    '              if (!res.ok) {',
    '                var err = new Error("HTTP " + res.status);',
    '                err.status = res.status;',
    '                throw err;',
    '              }',
    '              return res.json();',
    '            })',
    '            .then(function (specDoc) {',
    '              var pathCount = specDoc && specDoc.paths ? Object.keys(specDoc.paths).length : 0;',
    '              writeSavedToken(token);',
    '              mountSpec(specDoc, token);',
    '              if (token) {',
    '                setStatus("Authenticated (" + pathCount + " paths)", "authenticated");',
    '              } else {',
    '                setStatus("Anonymous (" + pathCount + " paths)", "anonymous");',
    '              }',
    '            })',
    '            .catch(function (err) {',
    '              var code = err && err.status ? err.status : "error";',
    '              setStatus(code === 401 ? "401 Invalid or expired token" : "Spec load failed (" + code + ")", "error");',
    '            });',
    '        }',
    '',
    '        form.addEventListener("submit", function (ev) {',
    '          ev.preventDefault();',
    '          loadSpec(input.value);',
    '        });',
    '',
    '        clearBtn.addEventListener("click", function () {',
    '          input.value = "";',
    '          writeSavedToken("");',
    '          loadSpec("");',
    '        });',
    '',
    '        var initialToken = readSavedToken();',
    '        if (initialToken) {',
    '          input.value = initialToken;',
    '        }',
    '        loadSpec(initialToken);',
    '      })();',
    '    </script>',
    '  </body>',
    '</html>',
    '',
  ].join('\n');
}

function escapeHtmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeDoubleQuotedAttr(value: string): string {
  return escapeHtmlText(value).replace(/"/g, '&quot;');
}

function escapeSingleQuotedAttr(value: string): string {
  return escapeHtmlText(value).replace(/'/g, '&#39;');
}
