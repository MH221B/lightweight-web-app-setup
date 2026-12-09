import { mkdir, readFile, readdir, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DOTFILES,
  STYLE_OVERLAYS,
  defaultStyleFor,
  overlaySetFor,
  plainOverlayFor,
  type Adapter,
  type DbEngine,
  type ErrorStrategy,
  type SchemaLib,
  type StyleChoice,
} from "./template-config.ts";
export type { DbEngine, ErrorStrategy, SchemaLib, StyleChoice } from "./template-config.ts";
import {
  findLeftovers,
  humanize,
  renameProject,
  validateProjectName,
  type Flavor,
} from "./rename.ts";

const DEFAULT_TEMPLATES_DIR = fileURLToPath(new URL("../templates", import.meta.url));
const DOTFILE_NAMES = Object.fromEntries(
  Object.entries(DOTFILES).map(([name, mapped]) => [mapped, name]),
);
const STARTER_LICENSE = "LICENSE";
const THIRD_PARTY_NOTICES = "THIRD_PARTY_NOTICES.md";

interface PackageJson {
  dependencies?: Record<string, string>;
  [key: string]: unknown;
}

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, "utf8")) as T;
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`);
}

function replaceOnceInFile(text: string, find: string, replacement: string, where: string): string {
  const count = text.split(find).length - 1;
  if (count !== 1) {
    throw new Error(`Plain errors: expected exactly one ${where} in README.md, found ${count}`);
  }
  return text.replace(find, replacement);
}

const DIAGRAM_IMAGE =
  /\]\(https:\/\/cdn\.jsdelivr\.net\/gh\/MH221B\/lightweight-web-app-setup@[0-9a-f]+\/(?:cli\/scripts\/assets\/)?architecture(?:\.node-(?:sqlite|postgres)|\.postgres)?\.png\)/g;

function replaceDiagramImage(text: string): string {
  const count = text.match(DIAGRAM_IMAGE)?.length ?? 0;
  if (count !== 1) {
    throw new Error(
      `Plain errors: expected exactly one diagram image in README.md, found ${count}`,
    );
  }
  return text.replace(DIAGRAM_IMAGE, "](architecture.png)");
}

async function transformPlainManifests(
  targetDir: string,
  written: string[],
  schema: SchemaLib,
): Promise<void> {
  const serverFile = join(targetDir, "server", "package.json");
  if (!written.includes("server/package.json")) {
    throw new Error("Plain errors: expected to write server/package.json");
  }
  const server = await readJson<PackageJson>(serverFile);
  const serverDependencies = server.dependencies;
  if (typeof serverDependencies?.effect !== "string") {
    throw new Error("Plain errors: server/package.json is missing its effect dependency");
  }

  if (schema === "effect") {
    if (!written.includes("shared/package.json")) {
      throw new Error("Plain errors: expected to write shared/package.json");
    }
    const shared = await readJson<PackageJson>(join(targetDir, "shared", "package.json"));
    if (typeof shared.dependencies?.effect !== "string") {
      throw new Error("Plain errors: shared/package.json is missing its effect dependency");
    }
    return;
  }

  delete serverDependencies.effect;
  await writeJson(serverFile, server);

  const sharedFile = join(targetDir, "shared", "package.json");
  if (!written.includes("shared/package.json")) return;
  const shared = await readJson<PackageJson>(sharedFile);
  if (shared.dependencies && "effect" in shared.dependencies) {
    delete shared.dependencies.effect;
    await writeJson(sharedFile, shared);
  }
}

async function transformPlainReadme(
  targetDir: string,
  written: string[],
  skipped: string[],
  schema: SchemaLib,
  db: DbEngine,
): Promise<void> {
  if (skipped.includes("README.md")) return;
  if (!written.includes("README.md")) {
    throw new Error("Plain errors: expected to write README.md");
  }
  const file = join(targetDir, "README.md");
  let text = await readFile(file, "utf8");
  text = replaceOnceInFile(
    text,
    "Effect handles storage errors",
    "Plain TypeScript errors are caught by the Notes controller",
    "storage-error sentence",
  );
  if (schema === "zod") {
    text = replaceOnceInFile(text, "oRPC v1, Effect, Zod,", "oRPC v1, Zod,", "layout stack line");
  }
  text = replaceOnceInFile(
    text,
    "- `server/test/notes.test.ts`\n",
    "- `server/test/notes.test.ts`\n- `server/test/plain-errors.test.ts`\n",
    "Notes test removal bullet",
  );
  text = replaceDiagramImage(text);
  text = replaceOnceInFile(text, "`25 pass`", "`26 pass`", "verification count");
  if (db === "postgres") {
    text = replaceOnceInFile(text, "`7 pass`", "`8 pass`", "PostgreSQL skip count");
  }
  await writeFile(file, text);
}

async function transformPlainProject(
  targetDir: string,
  written: string[],
  skipped: string[],
  schema: SchemaLib,
  db: DbEngine,
): Promise<void> {
  await transformPlainManifests(targetDir, written, schema);
  await transformPlainReadme(targetDir, written, skipped, schema, db);
}

function thirdPartyNotices(license: string): string {
  return [
    "# Third-party notices",
    "",
    "This project was generated from the lightweight-web-app-setup starter and",
    "contains portions of its source code. The starter is licensed under the MIT",
    "License, reproduced below. This notice does not set the license for this",
    "project.",
    "",
    license.trimEnd(),
    "",
  ].join("\n");
}

// A generated project belongs to its user, so it must not inherit the starter's
// LICENSE or package.json license field. The MIT terms still cover the starter
// code copied into the project, so keep the copyright and permission notice in
// a separate third-party notice file.
async function preserveStarterNotice(
  templateDir: string,
  targetDir: string,
  written: string[],
  skipped: string[],
): Promise<void> {
  const license = await readFile(join(templateDir, STARTER_LICENSE), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    },
  );
  if (license === null) return;

  // A user-provided LICENSE is theirs; never delete or overwrite it.
  if (!skipped.includes(STARTER_LICENSE)) {
    await rm(join(targetDir, STARTER_LICENSE), { force: true });
    const index = written.indexOf(STARTER_LICENSE);
    if (index >= 0) written.splice(index, 1);
  }

  if (skipped.includes(THIRD_PARTY_NOTICES)) return;
  await writeFile(join(targetDir, THIRD_PARTY_NOTICES), thirdPartyNotices(license));
  written.push(THIRD_PARTY_NOTICES);
}

export const COMBOS = (["react", "angular"] as const).flatMap((flavor) =>
  (["zod", "effect"] as const).flatMap((schema) =>
    (["sqlite", "postgres"] as const).flatMap((db) =>
      (["scss", "tailwind", "both"] as const).map((style) => ({ flavor, schema, db, style })),
    ),
  ),
);

export const NODE_COMBOS = (["react", "angular"] as const).flatMap((flavor) =>
  (["zod", "effect"] as const).flatMap((schema) =>
    (["sqlite", "postgres"] as const).flatMap((db) =>
      (["scss", "tailwind", "both"] as const).map((style) => ({
        flavor,
        schema,
        db,
        style,
        adapter: "node" as const,
      })),
    ),
  ),
);

// Cover each flavor's default across data choices and both alternatives on
// the cheapest data combination. COMBOS retains the full scaffold oracle.
export const CI_COMBOS = (["react", "angular"] as const).flatMap((flavor) => [
  ...(["zod", "effect"] as const).flatMap((schema) =>
    (["sqlite", "postgres"] as const).map((db) => ({
      flavor,
      schema,
      db,
      style: defaultStyleFor(flavor),
    })),
  ),
  ...(flavor === "react" ? (["scss", "tailwind"] as const) : (["tailwind", "both"] as const)).map(
    (style) => ({ flavor, schema: "zod" as const, db: "sqlite" as const, style }),
  ),
]);

// Node samples use each flavor's default; scaffold tests cover other styles.
export const NODE_CI_COMBOS = (
  [
    { flavor: "react", schema: "zod", db: "sqlite" },
    { flavor: "react", schema: "effect", db: "sqlite" },
    { flavor: "react", schema: "zod", db: "postgres" },
    { flavor: "react", schema: "effect", db: "postgres" },
    { flavor: "angular", schema: "zod", db: "sqlite" },
  ] as const
).map((combo) => ({
  ...combo,
  style: defaultStyleFor(combo.flavor),
  adapter: "node" as const,
}));

export interface ScaffoldOptions {
  flavor: Flavor;
  projectName: string;
  targetDir: string;
  templatesDir?: string;
  schema: SchemaLib;
  db: DbEngine;
  style?: StyleChoice;
  adapter?: Adapter;
  errorStrategy?: ErrorStrategy;
}

export interface ScaffoldResult {
  targetDir: string;
  projectName: string;
  displayName: string;
  flavor: Flavor;
  schema: SchemaLib;
  db: DbEngine;
  style: StyleChoice;
  adapter: Adapter;
  errorStrategy: ErrorStrategy;
  skipped: string[];
  removed: string[];
}

export function templatesRoot(): string {
  return resolve(process.env.LWAPP_TEMPLATES_DIR ?? DEFAULT_TEMPLATES_DIR);
}

function mappedName(name: string): string {
  return DOTFILE_NAMES[name] ?? name;
}

async function copyTree(
  source: string,
  destination: string,
  written: string[],
  skipped: string[],
  overlay = false,
  base = "",
): Promise<void> {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const name = mappedName(entry.name);
    const to = join(destination, name);
    const path = base === "" ? name : `${base}/${name}`;
    if (entry.isDirectory()) {
      await copyTree(from, to, written, skipped, overlay, path);
    } else if (entry.isFile()) {
      if (overlay && path === "removals.json") continue;
      await mkdir(dirname(to), { recursive: true });
      const data = await readFile(from);
      if (overlay && written.includes(path)) {
        await writeFile(to, data);
        continue;
      }
      try {
        // "wx" fails instead of truncating: a merge never destroys a user file.
        await writeFile(to, data, { flag: "wx" });
        written.push(path);
      } catch (error) {
        if ((error as { code?: string }).code !== "EEXIST") throw error;
        if (overlay) throw new Error(`Overlay conflicts with an existing file: ${path}`);
        skipped.push(path);
      }
    } else throw new Error(`Unsupported template entry: ${from}`);
  }
}

async function readRemovals(overlayDir: string): Promise<string[]> {
  const file = join(overlayDir, "removals.json");
  const info = await stat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) return [];
  if (!info.isFile()) throw new Error(`Invalid removals.json in ${overlayDir}`);
  const parsed = JSON.parse(await readFile(file, "utf8")) as unknown;
  if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== "string")) {
    throw new Error(`Invalid removals.json in ${overlayDir}`);
  }
  return parsed as string[];
}

async function applyRemovals(
  parsed: string[],
  targetDir: string,
  written: string[],
): Promise<string[]> {
  const removed: string[] = [];
  const prunable = new Set<string>();
  for (const entry of parsed) {
    const directory = entry.endsWith("/");
    const path = directory ? entry.slice(0, -1) : entry;
    const targets = written.filter(
      (item) => item === path || (directory && item.startsWith(`${path}/`)),
    );
    if (targets.length === 0) continue; // never written here: the user owns it
    for (const target of targets) {
      await rm(join(targetDir, target), { force: true });
      // Remember the declared directory and its empty descendants, deepest
      // first later; `server/drizzle/meta/` would otherwise keep
      // `server/drizzle/` alive. Never climb above the declared path, and
      // never prune for a plain file entry.
      if (!directory) continue;
      for (let dir = parentPath(target); dir !== ""; dir = parentPath(dir)) {
        prunable.add(dir);
        if (dir === path) break;
      }
    }
    const dropped = new Set(targets);
    for (let index = written.length - 1; index >= 0; index -= 1) {
      const current = written[index];
      if (current !== undefined && dropped.has(current)) written.splice(index, 1);
    }
    removed.push(entry);
  }

  // Deepest first, and rmdir only: a directory that still holds a user file
  // (or any other scaffold file) throws ENOTEMPTY, which is swallowed, so
  // user-owned content always survives.
  for (const dir of [...prunable].sort((a, b) => b.split("/").length - a.split("/").length)) {
    await rmdir(join(targetDir, dir)).catch(() => {});
  }
  return removed;
}

// `written` paths are "/"-separated on every platform (copyTree builds them
// that way). Use a POSIX parent rather than node:path's platform-specific
// dirname, so the `dir === path` boundary and the depth sort compare the
// exact strings that were recorded.
function parentPath(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
}

export async function scaffold(options: ScaffoldOptions): Promise<ScaffoldResult> {
  const style = options.style ?? defaultStyleFor(options.flavor);
  const adapter = options.adapter ?? "fastify";
  const errorStrategy = options.errorStrategy ?? "effect";
  const combos = adapter === "node" ? NODE_COMBOS : COMBOS;
  if (
    !combos.some(
      ({ flavor, schema, db, style: candidate }) =>
        flavor === options.flavor &&
        schema === options.schema &&
        db === options.db &&
        candidate === style,
    )
  )
    throw new Error("Unsupported scaffold combination");
  const invalid = validateProjectName(options.projectName);
  if (invalid) throw new Error(invalid);

  const templatesDir = resolve(options.templatesDir ?? templatesRoot());
  const templateDir = join(templatesDir, options.flavor);
  const templateInfo = await stat(templateDir).catch(() => null);
  if (!templateInfo?.isDirectory()) {
    throw new Error(
      `Missing template for "${options.flavor}" at ${templateDir}. Run "bun run templates:sync".`,
    );
  }

  const set = overlaySetFor(options.schema, options.db, adapter);
  const styleOverlay = STYLE_OVERLAYS[options.flavor][style];
  const overlaySets: string[] = [];
  if (set !== null) overlaySets.push(set);
  if (styleOverlay !== null) overlaySets.push(styleOverlay);
  if (errorStrategy === "plain") overlaySets.push(plainOverlayFor(options.db, adapter));
  const overlays: Array<{ dir: string; removals: string[] }> = [];
  for (const overlaySet of overlaySets) {
    const overlayDir = join(dirname(templatesDir), "overlays", options.flavor, overlaySet);
    const overlayInfo = await stat(overlayDir).catch(() => null);
    if (!overlayInfo?.isDirectory()) {
      throw new Error(
        `Missing overlay "${overlaySet}" for "${options.flavor}" at ${overlayDir}. Run "bun run templates:sync".`,
      );
    }
    overlays.push({ dir: overlayDir, removals: await readRemovals(overlayDir) });
  }
  const targetDir = resolve(options.targetDir);
  if (errorStrategy === "plain") {
    for (const path of ["server/package.json", "shared/package.json"]) {
      const existing = await stat(join(targetDir, path)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (existing) throw new Error(`Cannot scaffold plain errors over an existing ${path}`);
    }
  }
  if (set === null || set === "node-zod-sqlite") {
    for (const path of ["server/src/env.ts", "shared/notes.contract.ts"]) {
      const existing = await stat(join(targetDir, path)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (existing) throw new Error(`Cannot determine existing scaffold variant: ${path}`);
    }
  }
  await mkdir(targetDir, { recursive: true });
  const written: string[] = [];
  const skipped: string[] = [];
  await copyTree(templateDir, targetDir, written, skipped);

  const removed: string[] = [];
  for (const overlay of overlays) {
    // Removals first: each overlay frees its own paths before writing.
    removed.push(...(await applyRemovals(overlay.removals, targetDir, written)));
    await copyTree(overlay.dir, targetDir, written, skipped, true);
  }

  if (errorStrategy === "plain") {
    await transformPlainProject(targetDir, written, skipped, options.schema, options.db);
  }

  await preserveStarterNotice(templateDir, targetDir, written, skipped);

  const displayName = humanize(options.projectName);
  const spans = await renameProject({
    targetDir,
    projectName: options.projectName,
    displayName,
    flavor: options.flavor,
    skipped: new Set(skipped),
  });

  // Scan only what the scaffold wrote: a skipped path belongs to the user and
  // may legitimately mention starter terms.
  const leftovers = await findLeftovers(
    targetDir,
    options.flavor,
    options.projectName,
    written,
    spans,
  );
  if (leftovers.length > 0) {
    throw new Error(`Leftover starter names after rename:\n  ${leftovers.join("\n  ")}`);
  }

  return {
    targetDir,
    projectName: options.projectName,
    displayName,
    flavor: options.flavor,
    schema: options.schema,
    db: options.db,
    style: style,
    adapter,
    errorStrategy,
    skipped: skipped,
    removed: removed,
  };
}
