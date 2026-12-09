# lwapp

Scaffold a fresh Bun monorepo from the lightweight web app starter. Choose a client flavor, a validation library, an error-handling style, a database, a server adapter, and a styling choice:

- **React 19** on Vite+ with TanStack Router and Query
- **Angular 22** on the Angular CLI (standalone, zoneless, Signal Forms)
- **Validation:** Zod (default) or Effect Schema. Both speak Standard Schema through the shared oRPC contract, so client code is identical.
- **Error handling:** Effect (default) or plain TypeScript errors. `--plain-errors` is independent of the validation choice and changes only how Notes storage failures are handled.
- **Database:** SQLite (default) or PostgreSQL. Clients are unaffected; storage is server-side only.
- **Server adapter:** Fastify 5.12.8 on NestJS 12.6.3 (default) or the opt-in Nest Node adapter (`--node-adapter`).
- **Styling:** React defaults to SCSS and Tailwind CSS with shadcn/ui; Angular defaults to SCSS. Either flavor can select SCSS, Tailwind CSS, or both.

Both flavors sit against the same NestJS API — Fastify by default, or the opt-in Nest Node adapter — with the oRPC v1 contract and Drizzle schema, on SQLite by default or PostgreSQL when selected.

## Usage

```bash
npx lwapp
```

The CLI asks for a project name, a framework, a schema library, an error-handling style, a database, a server adapter, a styling choice, and a target directory. It copies the matching starter, renames the root package, the client package, every workspace `--filter` reference, the Angular project key/targets/prefix and selectors, the page title and heading, and the README title. Existing files are never overwritten; any skipped path is printed. Variant conflicts and existing files whose variant cannot be determined stop scaffolding. Plain-error scaffolds also reject an existing `server/package.json` or `shared/package.json` before writing anything. It then runs `bun install` plus the database migration when Bun is on `PATH`.

### Non-interactive

```bash
npx lwapp --react my-app
npx lwapp --react --effect my-app
npx lwapp --react --plain-errors my-app
npx lwapp --react --effect --plain-errors my-app
npx lwapp --angular my-app
npx lwapp --react --postgres my-app
npx lwapp --angular --effect --postgres my-app
npx lwapp --react --node-adapter my-app
npx lwapp --react --postgres --node-adapter my-app
npx lwapp --react --tailwind my-app
npx lwapp --angular --both my-app
npx lwapp --react --no-install my-app
```

A non-TTY run missing `--react`/`--angular` or the target directory exits with this recipe instead of silently choosing a framework. The project name defaults to the resolved target directory's basename; use `--name <name>` to override it, including when the directory name is not a valid project name. `--zod` and `--sqlite` are unattended defaults; styling defaults to `--both` for React and `--scss` for Angular. The server adapter defaults to Fastify unless `--node-adapter` is passed. Error handling defaults to Effect unless `--plain-errors` is passed, independently of `--zod` or `--effect`.

### Flags

| Flag              | Meaning                                                           |
| ----------------- | ----------------------------------------------------------------- |
| `--react`         | Scaffold the React client                                         |
| `--angular`       | Scaffold the Angular client                                       |
| `--zod`           | Validate with Zod (the unattended default)                        |
| `--effect`        | Validate with Effect Schema                                       |
| `--sqlite`        | Store data in SQLite (the unattended default)                     |
| `--postgres`      | Store data in PostgreSQL                                          |
| `--node-adapter`  | Use the Nest Node adapter instead of Fastify                      |
| `--plain-errors`  | Handle storage errors with plain TypeScript instead of Effect     |
| `--scss`          | Style with SCSS (Angular default; no shadcn/ui in React)          |
| `--tailwind`      | Style with Tailwind CSS (with shadcn/ui in React)                 |
| `--both`          | Use SCSS and Tailwind CSS (React default; with shadcn/ui)         |
| `--name <name>`   | Project and npm package name (lowercase letters, digits, hyphens) |
| `--no-install`    | Skip `bun install` and the database migration                     |
| `-h`, `--help`    | Show usage                                                        |
| `-v`, `--version` | Show the CLI version                                              |

## Templates and overlays

`cli/templates/<flavor>/` is the default tree: Zod on SQLite, with SCSS and Tailwind CSS plus shadcn/ui for React, or SCSS for Angular. Up to three overlay sets apply per scaffold — one composed server set (schema/database, optionally with the Node adapter), then one styling set, then, when `--plain-errors` is selected, one plain-error set:

- `cli/overlays/<flavor>/effect-sqlite/` — the Effect Schema files.
- `cli/overlays/<flavor>/zod-postgres/` — the PostgreSQL client, tables, service, entry, env, committed `drizzle-pg/` history, canonical PostgreSQL tests, and `removals.json`.
- `cli/overlays/<flavor>/effect-postgres/` — both of the above, complete (no layering).
- `cli/overlays/<flavor>/node-zod-sqlite/` — the Nest Node adapter on Zod and SQLite.
- `cli/overlays/<flavor>/node-effect-sqlite/` — the Nest Node adapter on Effect Schema and SQLite.
- `cli/overlays/<flavor>/node-zod-postgres/` — the Nest Node adapter on Zod and PostgreSQL, including the `drizzle-pg/` history.
- `cli/overlays/<flavor>/node-effect-postgres/` — the Nest Node adapter on Effect Schema and PostgreSQL.
- `cli/overlays/react/style-scss/` — the plain SCSS React files and removals for Tailwind and shadcn/ui files.
- `cli/overlays/react/style-tailwind/` — the React manifest and entry without SCSS, plus removals for SCSS files.
- `cli/overlays/angular/style-tailwind/` — the Tailwind manifest, `.postcssrc.json`, `tailwind.css`, utility-class components, and removals for SCSS files.
- `cli/overlays/angular/style-both/` — the Angular Tailwind files while keeping the SCSS entry and component styles, with an empty `removals.json`.
- `cli/overlays/<flavor>/plain-fastify-sqlite/` — plain Notes errors, controller, and SQLite service, the plain-only test, and the local Fastify/SQLite diagram.
- `cli/overlays/<flavor>/plain-fastify-postgres/` — the same plain files with the PostgreSQL service and Fastify/PostgreSQL diagram.
- `cli/overlays/<flavor>/plain-node-sqlite/` — the plain files with the SQLite service and Node/SQLite diagram.
- `cli/overlays/<flavor>/plain-node-postgres/` — the plain files with the PostgreSQL service and Node/PostgreSQL diagram.

The `node-*` sets are composed at generation time from the matching schema/database set plus the Node adapter inputs: `app.ts` and `hosting.ts` are replaced, the server manifest is transformed to `@nestjs/platform-node` and `compression`, and the README and diagram are rewritten. Selecting `--node-adapter` uses one of these sets instead of the Fastify schema/database set; when `--plain-errors` is also selected, the matching plain-error set still applies after it.

The plain-error sets contain only source and diagram files. They do not carry READMEs or manifests: the scaffold transforms the already-composed project instead. With Zod, that removes the direct `effect` dependency from the generated server manifest (and from the shared manifest if present); with Effect Schema, Effect stays in both because schema validation still uses it. The README keeps its selected adapter/database prose, gains the plain-error wording and verification count, and points at the local `architecture.png`. Plain mode rejects an existing `server/package.json` or `shared/package.json` before writing anything, so a user-owned manifest is never inspected or modified.

The scaffold copies the tree, runs the schema/database set's removals (only paths the tree wrote: the sqlite `drizzle.config.ts` and `drizzle/`), copies that set, then runs the styling set's removals and copies it. When selected, the plain-error set is applied last, so it replaces the matching Notes source and diagram while retaining the chosen adapter, database, schema, and styling. Removal entries are root-relative (`client/src/styles.scss`), and a trailing slash removes a directory and prunes it. Existing files are never overwritten; an overlay conflict, including a conflict inside the plain-error set, stops scaffolding and can leave other newly copied files behind. `--postgres` scaffolds need `DATABASE_URL`; without it the bootstrap prints the manual recipe including the variable and exits 0. Node adapter scaffolds keep the same bootstrap and database behavior as their Fastify counterparts.

## Requirements

- Node.js 22.13 or newer to run the CLI (npx uses plain Node)
- Bun for the scaffold's install and migration (see the root `package.json` for the pinned version); without it, the CLI prints the manual commands

## What you get

The scaffold keeps the selected client workspace directory, the server and shared workspaces, and the static-hosting code. SQLite scaffolds keep `server/drizzle/`; PostgreSQL scaffolds remove it and use `server/drizzle-pg/`. Node adapter scaffolds swap `@nestjs/platform-fastify` and `fastify` for `@nestjs/platform-node` and `compression`, and replace `server/src/app.ts` and `server/src/hosting.ts`; the client, shared, schema, and database layers are unchanged. It omits `node_modules/`, build output, `server/data/`, the generated route tree, and `bun.lock`; `bun install` regenerates the lockfile for the new project.
