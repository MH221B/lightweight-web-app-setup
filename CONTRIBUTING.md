# Contributing

This repository contains the starter source. Users scaffold projects with `npx lwapp`; contributors work here (see the [README](README.md)).

## Install

```bash
bun install
```

## Develop

React flavor:

```bash
bun run dev
```

- Client: <http://localhost:5173>

Angular flavor:

```bash
bun run dev:angular
```

- Client: <http://localhost:5173> (Angular dev server)
- If React already uses 5173, Angular prints and uses the next free port (5174).

Angular dependency prebundling is disabled because Bun's isolated install places shared dependencies outside the Angular client's resolution path.

Both commands use `bun run --parallel` to start the client and API. The API defaults to <http://localhost:3000>. Vite and `client-angular/proxy.conf.mjs` proxy `/api` to `PORT` (default 3000). Set `PORT` for both processes when changing it.

For separate terminals, run `bun run dev:server` with `bun run dev:client` or `bun run --filter client-angular start`.

## Build and static checks

```bash
bun run check
```

`bun run check` runs three steps:

1. `bun run routes` — `tsr generate` regenerates the git-ignored `client/src/routeTree.gen.ts` without a full build.
2. `vp check` — Oxfmt formats `client/`, `client-angular/`, `server/`, and `shared/`. Oxlint and type-aware Oxlint with `typescript-go`/tsgolint lint and type-check everything except `client-angular/`. Run from the repository root to use `vite.config.ts`.
3. `bun run --filter client-angular lint` — angular-eslint 22.8.0 checks Angular TypeScript and inline and external templates on Bun with TypeScript 6.0.3.

`client-angular/` is outside the `vp check` lint and type checks: tsrs uses TypeScript 7, which Angular 22 rejects, and Oxlint lacks Angular template rules. `ng build` type-checks Angular.

`bun run typecheck` is the same type check without formatting, linting, or Angular: `bun run routes && vp check --no-fmt --no-lint`.

`bun run verify` is the full gate: `check` + `test` + `build` for both clients. Its CLI tests regenerate `cli/templates/` and `cli/overlays/`.

## Verification

From a fresh clone:

```bash
bun install --frozen-lockfile
bun run verify
```

Expected: `bun run check` (format, lint, typecheck, angular-eslint) and `bun run build` (React and Angular) exit 0; the integration tests report `38 pass`, `24 skip`, `0 fail` locally (the 18 gated tests plus two skipped hooks per gated file; Bun 1.4.5 counts a skipped suite's hooks as skips), and `56 pass` when `DATABASE_URL` is set (the role needs `CREATEDB`).

The default server and its generated Fastify baseline are gate-tested on NestJS 12.6.3 with Fastify 5.12.8. The opt-in `--node-adapter` scaffold runs the same server suite on the Nest Node adapter. CI has a dedicated five-entry Node matrix — React with Zod/Effect × SQLite/PostgreSQL, plus Angular with Zod/SQLite — that runs `bun install`, `bun run check`, and `bun run test`, with the PostgreSQL 17 service and `DATABASE_URL` only on PostgreSQL entries. Counts are unchanged from the default suite: `38 pass`, `24 skip` locally and `56 pass` with `DATABASE_URL`.

CI also has one `plain` matrix job covering every server combination with React's default `both` styling: schema Zod/Effect × database SQLite/PostgreSQL × adapter Fastify/Node, eight entries in total. Each entry scaffolds with `--plain-errors` and `--no-install`, installs the generated project, then runs `bun run check` and `bun run test`; PostgreSQL entries use the PostgreSQL 17 service and `DATABASE_URL` exactly as the existing scaffold job does. Every plain SQLite suite reports `26 pass` with no skips; PostgreSQL entries report `26 pass` with `DATABASE_URL` set, or `8 pass`, `24 skip` without it. CI requires the full suites to pass without skips.

Production check:

```bash
bun run build
bun run start
```

Then confirm:

```powershell
curl.exe -s -o NUL -w "%{http_code}`n" http://localhost:3000/
curl.exe -s -o NUL -w "%{http_code}`n" http://localhost:3000/some/deep/link
curl.exe -s -i http://localhost:3000/api
curl.exe -s -i http://localhost:3000/api/unknown
```

Expected: `200`, `200`, and JSON `404` responses for both `/api` and `/api/unknown`.

When a browser is available, open <http://localhost:5173> with `bun run dev`, add a note, refresh, and confirm it remains. Repeat with `bun run dev:angular`. The API must run on port 3000. Run one dev server at a time to keep Angular on 5173; otherwise it prints its chosen port.
