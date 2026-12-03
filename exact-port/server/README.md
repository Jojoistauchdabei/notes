# Federwerk server — clean TypeScript / Node ESM port

A dependency-free port of the original `server/` component (index.js, auth.js,
db.js, docs.js, events.js, files.js, shares.js, ratelimit.js, mcp.js,
schema.sql; the MCP JSON-RPC core `mcpserver/`, and optional `gc.js`) into
TypeScript running on modern Node (ESM, native type-stripping, `node:sqlite`).

**Zero external dependencies.** Only `node:http`, `node:sqlite`, `node:crypto`
(+ Node built-ins `node:fs` / `node:path` / `node:url` / `node:readline`).
Nothing is fetched from npm.

## Run

```sh
node index.ts            # or: node --env-file=.env index.ts
# env:
FW_PORT=8080 FW_HOST=0.0.0.0
FW_DATA_DIR=/srv/federwerk/data        # SQLite (auth.db, social.db, users/<id>/docs.db)
FW_FILES_DIR=/srv/federwerk/files      # hot content-addressed file store (required for uploads)
FW_ARCHIVE_DIR=/srv/federwerk/archive  # cold tier; defaults to FW_FILES_DIR
FW_APP_DIR=/srv/federwerk/app          # static app under dist/
FW_SESSION_SECRET=...                  # reserved; sessions are server-side scrypt
FW_PUBLIC_URL=https://notes.example    # allowed Origin + Secure cookie
FW_FORCE_SECURE=1                      # Secure cookie
FW_SESSION_DAYS=90
FW_VERIFY_READ=1                       # re-hash files on read (default on)
FW_VERSION=...
# rate limits: FW_LOGIN_MAX_FAILS FW_LOGIN_LOCK_MS FW_LOGIN_MAX_LOCK_MS
#   FW_REGISTER_MAX FW_REGISTER_LOCK_MS FW_REGISTER_MAX_LOCK_MS FW_RATELIMIT_MAX_ENTRIES
# LLM tools (optional): DEEPSEEK_API_KEY DEEPSEEK_BASE_URL DEEPSEEK_MODEL
```

Node >= 22.6 (native TypeScript type stripping); Node >= 24 recommended.

## Endpoints (unchanged)

- `GET /api/health` (no auth)
- `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`,
  `GET /api/auth/me`
- `GET /api/docs?kind=note|folder&since=<ms>&limit=N`, `PUT /api/docs`,
  `GET /api/docs/:id`, `DELETE /api/docs/:id`
- `GET /api/folders`, `PUT /api/folders`, `DELETE /api/folders/:id`
- `GET /api/files`, `POST /api/files` (multipart: `sha256`, `mime`, `file`),
  `GET /api/files/:sha256`, `HEAD /api/files/:sha256`
- `POST /api/shares`, `GET /api/shares`, `GET /api/shares/:code`,
  `PATCH /api/shares/:code`, `DELETE /api/shares/:code`,
  `GET /api/shares/:code/events?after=&limit=`, `POST /api/shares/:code/events`
- `GET /api/events` (SSE; `channels=`, `share=`)
- `POST /api/mcp` (+ `/api/mcp/`) — JSON-RPC 2.0 MCP, 26 tools, per-request identity
- static SPA under `FW_APP_DIR/dist`, same-origin check

## Semantics preserved

- **Last-Write-Wins sync**: `updated_at`; older pushes rejected atomically; same
  timestamp applies (idempotent retry); tombstones (`deleted_at`); separate
  folders LWW; delta pull `updated_at > since`.
- **scrypt sessions**: `scrypt(N=16384,r=8,p=1,64)`, random 16-byte salt, salted
  hash; random 32-byte session token, server-side `sha256(token)` storage,
  `HttpOnly SameSite=Lax` cookie `fw_session`, 90-day sessions, revocable
  logout, expired-session purge, constant-time verify, no user-enumeration
  oracle, **rate limiting** (login per-email + per-IP, registration per-IP,
  exponential lock, bounded memory), registration 409→login fallback.
- **Content-addressed files**: name = lowercase hex SHA-256; client sha verified
  (422 on mismatch); sharded `<sha[0:2]>/<sha[2:4]>/<sha>.<ext>`; hot+cold
  tiers; dedupe; atomic `.partial`→rename; read-time re-hash (500 on corrupt);
  404 unknown / 410 missing; ETag; file-reference index (`file_refs`,
  `awfile:` scan) for GC.
- **Live shares**: `s`+11 `[a-z0-9]` codes (uniform rejection sampling);
  read/edit; owner-only patch/revoke; revoked/expired block read; 11 event
  kinds; seq-ordered ring buffer (20000); payload ≤256 KiB.
- **SSE** `/api/events`: `event: change`, no payload, `retry: 5000`, `: ping`
  keepalive, channels, share watching + `notifyShare` (no self-echo),
  reconnect-friendly.
- **SQLite**: `node:sqlite` `DatabaseSync`, WAL, busy_timeout, STRICT; auth.db
  (users/sessions) + per-user `users/<id>/docs.db` + shared social.db;
  `schema.sql` file schema.
- **MCP**: JSON-RPC 2.0, `initialize`, `notifications/initialized`, `ping`,
  `tools/list`, `tools/call`; `PROTOCOL_VERSION` 2024-11-05; SM-2; advanced
  search; wikilink graph; `ownedSession=false` (logout can't kill caller).

## Layout

```
index.ts            HTTP server, routing, multipart, static, origin check
auth.ts             scrypt + sessions + cookies + rate limiting
db.ts               node:sqlite openers, schemas, tierPaths
docs.ts             documents + folders, LWW sync, validation
files.ts            content-addressed SHA-256 store + file_refs
shares.ts           live-share + share_events
events.ts           SSE pub/sub + share watch
ratelimit.ts        createLimiter
mcp.ts              createMcpDeps (SQLite-backed MCP handlers)
gc.ts               optional file GC / cold-storage CLI
schema.sql          file schema (shared with db.ts + gc.ts)
mcpserver/index.ts  JSON-RPC core (26 tools)
mcpserver/content.ts content model, SM-2, search, graph
mcpserver/llm.ts    OpenAI-compatible LLM adapter + parseCards
test/               node --test suites (no extra deps)
```

## Test

```sh
node --test test/        # or: npm test
```
