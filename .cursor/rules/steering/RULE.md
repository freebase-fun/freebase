---
description: "Freebase architecture, stack, locked decisions, and landmines"
alwaysApply: true
---

# Freebase Steering Context

Durable ground truth loaded into every session. Full details live in `docs/architecture.md` and `docs/reference.md`. Update this file (or add an ADR) when a decision changes.

## What It Is

- Open-source backend in a box: point at Postgres, get an instant backend.
- AI-first (full API + MCP), config stored as data, spreadsheet-style Studio UI.

## Stack & Shape

- **Server:** TypeScript on Node; dynamic SQL via Kysely + `pg` (Postgres 14+).
- **Admin UI:** React 19, Vite, TanStack Router & Query, Zustand, React Flow, Freebase Design System (L1–L5 CSS Modules).
- **Deploy:** Single Docker image; all operator config via `.env` vars (documented in `.env.example` and `docs/reference.md`).
- **Tests:** Integration tests against real Postgres.

## Locked Architecture Decisions

- **One access check for every request** before any query or write — no bypass routes.
- **"Not allowed" looks identical to "not found"** to the caller.
- **No setup on user tables** — read the live Postgres schema; DB user only needs create rights for `system_` tables.
- **Config is data, not code** — runtime settings, policies, triggers, and links live in `system_` tables; Postgres owns physical schema.
- **Allow-only permissions** — roles group policies; server enforces column allowlists, row filters, and after-save checks at every nesting level (no DB roles, no RLS).
- **One filter format everywhere** — camelCase JSON filters (`_equals`, `_lessThanOrEquals`) with server-bound `$USER_ID` / `$NOW` params.
- **Single-query nested reads** with guaranteed ordering; **one core write function** reused by batches (all-or-nothing) and nested writes.
- **Pluggable auth, uniform after** — short JWT + rotating DB refresh token; policies resolved per request.
- **AI is a user** (`kind = "ai"`) governed by the same roles and policies; MCP acts only as its AI user.
- **Pooler-safe & no Redis required** — no session-level Postgres settings; job queue lives in `system_jobs`.

## Code & Security Standards

- DRY, modular, extensible code ("future-proofed YAGNI") — reuse existing abstractions before inventing new ones.
- Strictly typed TypeScript; named exports; interfaces over types; maps over enums.
- Parameterized Kysely SQL only — never concatenate user input or filter values.
- Index every column used for relations or lookups in `system_` tables.
- Startup retries Postgres with graceful shutdown; health check pings DB.

## Landmines

- **Large IDs:** Always serialize as strings so JS clients don't round them.
- **Bookmark pagination:** Append ID tiebreaker, handle mixed directions/nulls, and sign bookmarks; reject tampered ones.
- **Deep pages:** Keep the first-sort-column hint so 200k-row pages stay fast.
- **Polymorphic IDs:** Validate format/range before casting so dirty rows return `null` instead of crashing.
