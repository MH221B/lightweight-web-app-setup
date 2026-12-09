import { afterAll, expect, spyOn, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { link, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bootstrap, quotePath } from "../src/bootstrap.ts";
import { findLeftovers, type Flavor } from "../src/rename.ts";
import { OPTIONS } from "../src/options.ts";
import {
  COMBOS,
  scaffold,
  templatesRoot,
  type DbEngine,
  type ErrorStrategy,
  type SchemaLib,
  type StyleChoice,
} from "../src/scaffold.ts";
import {
  ADAPTER_DEPS,
  NODE_OVERLAY_SETS,
  PLAIN_OVERLAY_SETS,
  defaultStyleFor,
  overlaySetFor,
  plainOverlayFor,
  type Adapter,
  type NodeOverlaySet,
  type PlainOverlaySet,
} from "../src/template-config.ts";

interface PackageJson {
  name?: string;
  license?: string;
  workspaces?: string[];
  scripts?: Record<string, string>;
  overrides?: Record<string, string | Record<string, string>>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface AngularJson {
  projects?: Record<string, AngularProject>;
}

interface AngularProject {
  prefix?: string;
  schematics?: Record<string, { style?: string }>;
  architect?: {
    build?: { options?: { styles?: string[]; inlineStyleLanguage?: string } };
    serve?: {
      options?: { prebundle?: boolean };
      configurations?: Record<string, { buildTarget?: string }>;
    };
  };
}

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CLI_ENTRY = process.env.LWAPP_CLI_ENTRY ?? join(REPO_ROOT, "cli", "dist", "index.js");
const PROJECT = "acme-notes";
const DISPLAY = "Acme Notes";
const CLIENT_PACKAGE = `${PROJECT}-client`;
const created: string[] = [];
const version = (
  JSON.parse(await readFile(join(REPO_ROOT, "cli", "package.json"), "utf8")) as { version: string }
).version;

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, "utf8")) as T;
}

async function makeTarget(flavor: Flavor, name = PROJECT): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `lwapp-${flavor}-`));
  created.push(root);
  return join(root, name);
}

async function scaffoldError(options: Parameters<typeof scaffold>[0]): Promise<unknown> {
  return scaffold(options).then(
    () => null,
    (reason: unknown) => reason,
  );
}

async function walk(dir: string, base = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const path = base === "" ? entry.name : `${base}/${entry.name}`;
    if (entry.isDirectory()) files.push(...(await walk(join(dir, entry.name), path)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

async function assertScaffold(
  flavor: Flavor,
  dir: string,
  schema: SchemaLib = "zod",
  db: DbEngine = "sqlite",
  style: StyleChoice = flavor === "react" ? "both" : "scss",
  adapter: Adapter = "fastify",
  errorStrategy: ErrorStrategy = "effect",
): Promise<void> {
  const sharedPkg = await readJson<PackageJson>(join(dir, "shared", "package.json"));
  const serverPkg = await readJson<PackageJson>(join(dir, "server", "package.json"));
  const contract = await readFile(join(dir, "shared", "notes.contract.ts"), "utf8");
  const env = await readFile(join(dir, "server", "src", "env.ts"), "utf8");
  const envTest = await readFile(join(dir, "server", "test", "env.test.ts"), "utf8");
  const contractTest = await readFile(join(dir, "server", "test", "contract.test.ts"), "utf8");
  const readme = await readFile(join(dir, "README.md"), "utf8");

  if (adapter === "node") {
    expect(serverPkg.dependencies?.["@nestjs/platform-node"]).toBe(ADAPTER_DEPS.nest);
    expect(serverPkg.dependencies?.["@nestjs/platform-fastify"]).toBeUndefined();
    expect(serverPkg.dependencies?.fastify).toBeUndefined();
    expect(serverPkg.dependencies?.["@fastify/compress"]).toBeUndefined();
    expect(serverPkg.dependencies?.compression).toBe(ADAPTER_DEPS.compression);
    expect(serverPkg.devDependencies?.["@types/compression"]).toBe(ADAPTER_DEPS.compressionTypes);
    expect(readme).toContain("Node adapter");
    expect(readme).not.toContain("Fastify");
  } else {
    expect(serverPkg.dependencies?.["@nestjs/platform-node"]).toBeUndefined();
  }
  const appSource = await readFile(join(dir, "server", "src", "app.ts"), "utf8");
  const hostingSource = await readFile(join(dir, "server", "src", "hosting.ts"), "utf8");
  if (adapter === "node") {
    expect(appSource).toContain('from "@nestjs/platform-node"');
    expect(appSource).not.toContain("@nestjs/platform-fastify");
    expect(hostingSource).toContain('from "@nestjs/platform-node"');
  } else {
    expect(appSource).toContain('from "@nestjs/platform-fastify"');
  }

  const errorsSource = await readFile(
    join(dir, "server", "src", "notes", "notes.errors.ts"),
    "utf8",
  );
  const controllerSource = await readFile(
    join(dir, "server", "src", "notes", "notes.controller.ts"),
    "utf8",
  );
  const serviceSource = await readFile(
    join(dir, "server", "src", "notes", "notes.service.ts"),
    "utf8",
  );
  const plainTestPath = join(dir, "server", "test", "plain-errors.test.ts");
  if (errorStrategy === "plain") {
    expect(errorsSource).toContain("export class NotesStorageError extends Error");
    expect(errorsSource).toContain("NOTES_STORAGE_UNAVAILABLE");
    expect(errorsSource).toContain("notesUnavailableError");
    expect(errorsSource).not.toContain('from "effect"');
    expect(controllerSource).toContain("notesUnavailableError");
    expect(controllerSource).not.toContain("runNotesEffect");
    expect(serviceSource).toContain("new NotesStorageError(cause)");
    expect(serviceSource).not.toContain('from "effect"');
    if (db === "sqlite") {
      expect(serviceSource).toContain(".all()");
      expect(serviceSource).toContain(".get();");
    } else {
      expect(serviceSource).toContain("await this.db.select()");
      expect(serviceSource).toContain("await this.db");
    }
    expect((await stat(plainTestPath)).isFile()).toBe(true);
    expect(await readFile(plainTestPath, "utf8")).toContain('new Error("private failure")');
    expect(await readFile(join(dir, "server", "test", "notes.test.ts"), "utf8")).toContain(
      "returns 503 for storage failures",
    );
  } else {
    expect(errorsSource).toContain('Data.TaggedError("NotesStorageError")');
    expect(controllerSource).toContain("runNotesEffect");
    expect(serviceSource).toContain("Effect.try");
    expect(await stat(plainTestPath).catch(() => null)).toBeNull();
  }

  expect(envTest).toContain('from "@server/env"');
  expect(contractTest).toContain('from "@shared/notes.contract"');
  expect(envTest).not.toContain("variants/effect");
  expect(contractTest).not.toContain("variants/effect");
  expect((await stat(join(dir, "server", "test", "env.cases.ts"))).isFile()).toBe(true);
  expect((await stat(join(dir, "server", "test", "contract.cases.ts"))).isFile()).toBe(true);
  expect(
    await stat(join(dir, "server", "test", "env-effect.test.ts")).catch(() => null),
  ).toBeNull();
  expect(
    await stat(join(dir, "server", "test", "contract-effect.test.ts")).catch(() => null),
  ).toBeNull();
  expect(await stat(join(dir, "shared", "variants")).catch(() => null)).toBeNull();
  expect(await stat(join(dir, "server", "src", "variants")).catch(() => null)).toBeNull();

  if (flavor === "angular") {
    const notesPage = await readFile(
      join(dir, "client-angular", "src", "app", "notes", "notes-page.ts"),
      "utf8",
    );
    expect(notesPage).toContain(`selector: "${PROJECT}-notes-page"`);
  }

  const drizzleConfig = await readFile(join(dir, "server", "drizzle.config.ts"), "utf8");
  const dbClient = await readFile(join(dir, "server", "src", "db.ts"), "utf8");

  expect(await stat(join(dir, "removals.json")).catch(() => null)).toBeNull();

  if (db === "postgres") {
    expect(drizzleConfig).toContain('dialect: "postgresql"');
    expect(drizzleConfig).toContain('out: "./drizzle-pg"');
    expect((await stat(join(dir, "server", "drizzle-pg", "meta", "_journal.json"))).isFile()).toBe(
      true,
    );
    expect(
      (await readdir(join(dir, "server", "drizzle-pg"))).some((name) =>
        /^0000_.*\.sql$/.test(name),
      ),
    ).toBe(true);
    expect(await stat(join(dir, "server", "drizzle")).catch(() => null)).toBeNull();
    expect((await stat(join(dir, "server", "test", "test-database.ts"))).isFile()).toBe(true);
    expect(dbClient).toContain('from "drizzle-orm/postgres-js"');
    expect(dbClient).toContain('"../drizzle-pg"');
    expect(dbClient).toContain("@server/schema");
    expect(dbClient).toContain("current_database");
    expect(dbClient).toContain("refusing to run");
    expect(dbClient).not.toContain("bun:sqlite");
    expect(serverPkg.dependencies?.postgres).toBe("3.4.9");
    expect(env).toContain("DATABASE_URL");
    expect(env).not.toContain("DATABASE_PATH");
    expect(await readFile(join(dir, "server", "test", "env.cases.ts"), "utf8")).toContain(
      "DATABASE_URL",
    );
    expect(readme).not.toContain("SQLite");
    expect(readme).not.toContain("DATABASE_PATH");
    expect(readme).not.toContain("server/data/");
    expect(readme).toContain("starter_test_<random>");
    expect(readme).toContain("CREATEDB");
    expect(readme).toContain("never migrated or mutated");
    expect(readme).toContain("best-effort");
    expect(readme).toContain("server/drizzle-pg/");
    expect(
      await stat(join(dir, "server", "test", "test-database.probe.ts")).catch(() => null),
    ).toBeNull();
  } else {
    expect(drizzleConfig).toContain('dialect: "sqlite"');
    expect(
      (await readdir(join(dir, "server", "drizzle"))).filter((name) => name.endsWith(".sql")),
    ).toHaveLength(1);
    expect((await stat(join(dir, "server", "drizzle", "meta", "_journal.json"))).isFile()).toBe(
      true,
    );
    expect(await stat(join(dir, "server", "drizzle-pg")).catch(() => null)).toBeNull();
    expect(
      await stat(join(dir, "server", "test", "test-database.ts")).catch(() => null),
    ).toBeNull();
    expect(
      await stat(join(dir, "server", "test", "test-database.probe.ts")).catch(() => null),
    ).toBeNull();
    expect(dbClient).toContain('from "bun:sqlite"');
    expect(serverPkg.dependencies?.postgres).toBeUndefined();
    expect(env).toContain("DATABASE_PATH");
    expect(env).not.toContain("DATABASE_URL");
    expect(readme).not.toContain("PostgreSQL");
  }

  // The rendered diagram and the Verification instructions must agree with the
  // selected database. The svg is generated from the mmd, so check both.
  const diagramSource = await readFile(join(dir, "architecture.mmd"), "utf8");
  const diagram = await readFile(join(dir, "architecture.svg"), "utf8");
  const png = await readFile(join(dir, "architecture.png"));
  const pngSource =
    errorStrategy === "plain"
      ? `cli/scripts/assets/architecture.plain-${adapter}-${db}.png`
      : adapter === "node"
        ? `cli/scripts/assets/architecture.node-${db}.png`
        : db === "postgres"
          ? "cli/scripts/assets/architecture.postgres.png"
          : "architecture.png";
  if (errorStrategy === "plain") {
    expect(readme).toContain("](architecture.png)");
    expect(readme).not.toContain("cdn.jsdelivr.net");
    expect((await stat(join(dir, "architecture.png"))).isFile()).toBe(true);
  } else {
    const imageUrl = `https://cdn.jsdelivr.net/gh/MH221B/lightweight-web-app-setup@71a5f41a464181ef82be103a47a1f77be0dab3f9/${pngSource}`;
    expect(readme).toContain(`](${imageUrl})`);
  }
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  expect(png).toEqual(await readFile(join(REPO_ROOT, pngSource)));
  const databaseLabel = db === "postgres" ? "PostgreSQL" : "SQLite";
  const otherDatabaseLabel = db === "postgres" ? "SQLite" : "PostgreSQL";
  for (const text of [diagramSource, diagram]) {
    expect(text).toContain(databaseLabel);
    expect(text).not.toContain(otherDatabaseLabel);
  }
  expect(diagramSource).toContain(errorStrategy === "plain" ? "Plain errors" : "Effect");
  if (adapter === "node") {
    expect(diagramSource).toContain("Node adapter");
    expect(diagram).toContain("Node adapter");
  } else {
    expect(diagramSource).toContain("Fastify");
  }
  const sourceLabels = [
    ...Array.from(
      diagramSource.matchAll(/^\s*\w+\[\(?(.+?)\)?\]/gm),
      (match) => match[1] ?? "",
    ).flatMap((label) => label.split("<br/>")),
    ...Array.from(diagramSource.matchAll(/\|([^|]+)\|/g), (match) => match[1] ?? ""),
    ...Array.from(diagramSource.matchAll(/^\s*subgraph (.+)$/gm), (match) => match[1] ?? ""),
  ];
  const svgLabels = Array.from(
    diagram.matchAll(/<(?:text|tspan)\b[^>]*>([^<]+)<\/(?:text|tspan)>/g),
    (match) => match[1] ?? "",
  );
  expect(svgLabels.sort()).toEqual(sourceLabels.sort());
  expect(readme).toContain("shared/notes.meta.ts");
  if (db === "postgres") {
    expect(readme).toContain(
      errorStrategy === "plain" ? "`8 pass`, `24 skip`" : "`7 pass`, `24 skip`",
    );
    expect(readme).toContain(errorStrategy === "plain" ? "`26 pass`" : "`25 pass`");
  } else {
    expect(readme).not.toContain("24 skip");
    expect(readme).toContain(errorStrategy === "plain" ? "`26 pass`" : "`25 pass`");
  }

  if (schema === "zod") {
    expect(sharedPkg.dependencies).toEqual({
      "@orpc/client": "1.16.2",
      "@orpc/contract": "1.16.2",
      "@orpc/openapi-client": "1.16.2",
      zod: "3",
    });
    expect(serverPkg.dependencies?.zod).toBe("3");
    expect(serverPkg.dependencies?.effect).toBe(errorStrategy === "plain" ? undefined : "4.1.0");
    expect(sharedPkg.dependencies?.effect).toBeUndefined();
    expect(contract).toContain('import { z } from "zod";');
    expect(env).toContain('import { z } from "zod";');
  } else {
    expect(sharedPkg.dependencies).toEqual({
      "@orpc/client": "1.16.2",
      "@orpc/contract": "1.16.2",
      "@orpc/openapi-client": "1.16.2",
      effect: "4.1.0",
    });
    expect(serverPkg.dependencies?.zod).toBeUndefined();
    expect(serverPkg.dependencies?.effect).toBe("4.1.0");
    expect(contract).toContain('import { Schema, SchemaTransformation } from "effect";');
    expect(env).toContain('import { Effect, Schema } from "effect";');
  }

  const chosen = flavor === "react" ? "client" : "client-angular";
  const other = flavor === "react" ? "client-angular" : "client";

  expect((await stat(join(dir, chosen))).isDirectory()).toBe(true);
  expect(await stat(join(dir, other)).catch(() => null)).toBeNull();

  const pkg = await readJson<PackageJson>(join(dir, "package.json"));
  expect(pkg.name).toBe(PROJECT);
  expect(pkg.license).toBeUndefined();
  expect(pkg.workspaces).toEqual(
    flavor === "react" ? ["client", "server", "shared"] : ["client-angular", "server", "shared"],
  );
  expect(pkg.scripts?.test).toBe("bun run --filter server test");
  expect(pkg.scripts?.["templates:sync"]).toBeUndefined();
  expect(pkg.scripts?.["test:cli"]).toBeUndefined();

  const clientPkg = await readJson<PackageJson>(join(dir, chosen, "package.json"));
  expect(clientPkg.name).toBe(CLIENT_PACKAGE);

  // Styling assertions, keyed off the selected client's manifest.
  const stylingPackage = (name: string) => clientPkg.devDependencies?.[name];

  if (flavor === "react") {
    const main = await readFile(join(dir, "client", "src", "main.tsx"), "utf8");
    const scssFiles = (await walk(join(dir, "client"))).filter((file) => file.endsWith(".scss"));
    const hasTailwindEntry =
      (await stat(join(dir, "client", "src", "tailwind.css")).catch(() => null)) !== null;

    const clientRoot = join(dir, "client");
    const notesPage = await readFile(join(clientRoot, "src", "routes", "index.tsx"), "utf8");
    const excludedDependencies = [
      "@ui-sdk/core",
      "@ui-sdk/react",
      "cn",
      "class-variance-authority",
      "lucide-react",
      "tailwindcss",
      "@tailwindcss/vite",
      "tw-animate-css",
      "shadcn",
    ];
    const shadcnPaths = ["components.json", "src/tailwind.css", "src/components/ui", "src/lib"];
    if (style === "scss") {
      for (const path of shadcnPaths) {
        expect(await stat(join(clientRoot, path)).catch(() => null)).toBeNull();
      }
      for (const name of excludedDependencies) {
        expect(clientPkg.dependencies?.[name]).toBeUndefined();
        expect(clientPkg.devDependencies?.[name]).toBeUndefined();
      }
      expect(notesPage).not.toContain("@/components/ui/");
    } else {
      expect((await stat(join(clientRoot, "components.json"))).isFile()).toBe(true);
      expect((await stat(join(clientRoot, "src", "components", "ui"))).isDirectory()).toBe(true);
      const css = await readFile(join(clientRoot, "src", "tailwind.css"), "utf8");
      expect(css.split("\n")[0]).toBe("@layer ui-sdk;");
      expect(clientPkg.dependencies?.["@ui-sdk/core"]).toBe("^0.1.0-beta.24");
      expect(clientPkg.dependencies?.["@ui-sdk/react"]).toBe("^0.1.0-beta.24");
      for (const component of ["button", "input", "label"]) {
        expect(notesPage).toContain(`@/components/ui/${component}`);
      }
      if (style === "tailwind") {
        for (const name of ["sass", "sass-embedded"]) {
          expect(clientPkg.dependencies?.[name]).toBeUndefined();
          expect(clientPkg.devDependencies?.[name]).toBeUndefined();
        }
      }
    }

    if (style === "scss") {
      expect(scssFiles.sort()).toEqual(["src/styles.scss", "src/styles/_tokens.scss"]);
      const entry = await readFile(join(dir, "client", "src", "styles.scss"), "utf8");
      expect(entry).toContain('@use "./styles/tokens"');
      expect(entry).toContain("&:focus-visible");
      expect(main).toContain('import "./styles.scss";');
      expect(stylingPackage("sass-embedded")).toBe("1.108.2");
      expect(stylingPackage("tailwindcss")).toBeUndefined();
      expect(stylingPackage("@tailwindcss/vite")).toBeUndefined();
      expect(hasTailwindEntry).toBe(false);
    } else if (style === "tailwind") {
      expect(scssFiles).toEqual([]);
      expect(await readFile(join(dir, "client", "src", "tailwind.css"), "utf8")).toContain(
        '@import "tailwindcss";',
      );
      expect(await readFile(join(dir, "client", "vite.config.ts"), "utf8")).toContain(
        'from "@tailwindcss/vite"',
      );
      expect(main).toContain('import "./tailwind.css";');
      expect(main).not.toContain("./styles.scss");
      expect(stylingPackage("sass-embedded")).toBeUndefined();
      expect(stylingPackage("tailwindcss")).toBe("4.3.5");
      expect(stylingPackage("@tailwindcss/vite")).toBe("4.3.5");
    } else {
      expect(scssFiles.sort()).toEqual(["src/styles.scss", "src/styles/_tokens.scss"]);
      expect(hasTailwindEntry).toBe(true);
      expect(main).toContain('import "./tailwind.css";');
      expect(main).toContain('import "./styles.scss";');
      expect(main.indexOf('import "./tailwind.css";')).toBeLessThan(
        main.indexOf('import "./styles.scss";'),
      );
      expect(stylingPackage("sass-embedded")).toBe("1.108.2");
      expect(stylingPackage("tailwindcss")).toBe("4.3.5");
      expect(stylingPackage("@tailwindcss/vite")).toBe("4.3.5");
    }
    expect(await stat(join(dir, "server", "src", "styles.scss")).catch(() => null)).toBeNull();
    expect(await stat(join(dir, "shared", "tailwind.css")).catch(() => null)).toBeNull();
  } else {
    const angularJson = await readJson<AngularJson>(join(dir, "client-angular", "angular.json"));
    const angularJsonText = await readFile(join(dir, "client-angular", "angular.json"), "utf8");
    const project = angularJson.projects?.[CLIENT_PACKAGE];
    const buildOptions = project?.architect?.build?.options;
    expect(project?.architect?.serve?.options?.prebundle).toBe(false);
    const componentStyle = project?.schematics?.["@schematics/angular:component"]?.style;
    const app = await readFile(join(dir, "client-angular", "src", "app", "app.ts"), "utf8");
    const notesPageFile = await readFile(
      join(dir, "client-angular", "src", "app", "notes", "notes-page.ts"),
      "utf8",
    );
    const scssFiles = (await walk(join(dir, "client-angular", "src"))).filter((file) =>
      file.endsWith(".scss"),
    );
    const postcss =
      (await stat(join(dir, "client-angular", ".postcssrc.json")).catch(() => null)) !== null;

    // The rename must not re-serialize angular.json: Oxfmt keeps short arrays
    // inline, so an expanded `styles` block fails the generated project's check.
    expect(angularJsonText).toContain(
      {
        scss: '"styles": ["src/styles.scss"]',
        tailwind: '"styles": ["src/tailwind.css"]',
        both: '"styles": ["src/tailwind.css", "src/styles.scss"]',
      }[style],
    );

    if (style === "scss") {
      expect(buildOptions?.styles).toEqual(["src/styles.scss"]);
      expect(buildOptions?.inlineStyleLanguage).toBe("scss");
      expect(componentStyle).toBe("scss");
      expect(app).toContain('styleUrl: "./app.scss"');
      expect(notesPageFile).toContain('styleUrl: "./notes-page.scss"');
      expect(scssFiles.sort()).toEqual([
        "app/app.scss",
        "app/notes/notes-page.scss",
        "styles.scss",
        "styles/_tokens.scss",
      ]);
      expect(postcss).toBe(false);
      expect(stylingPackage("sass-embedded")).toBe("1.108.2");
      expect(stylingPackage("tailwindcss")).toBeUndefined();
    } else if (style === "tailwind") {
      expect(buildOptions?.styles).toEqual(["src/tailwind.css"]);
      expect(buildOptions?.inlineStyleLanguage).toBeUndefined();
      expect(componentStyle).toBe("css");
      expect(app).not.toContain("styleUrl");
      expect(notesPageFile).not.toContain("styleUrl");
      expect(scssFiles).toEqual([]);
      expect(postcss).toBe(true);
      expect(
        await readJson<{ plugins: Record<string, unknown> }>(
          join(dir, "client-angular", ".postcssrc.json"),
        ),
      ).toEqual({ plugins: { "@tailwindcss/postcss": {} } });
      expect(stylingPackage("sass-embedded")).toBeUndefined();
      expect(stylingPackage("tailwindcss")).toBe("4.3.5");
      expect(stylingPackage("@tailwindcss/postcss")).toBe("4.3.5");
      expect(stylingPackage("postcss")).toBe("8.5.32");
    } else {
      expect(buildOptions?.styles).toEqual(["src/tailwind.css", "src/styles.scss"]);
      expect(buildOptions?.inlineStyleLanguage).toBe("scss");
      expect(componentStyle).toBe("scss");
      expect(app).toContain('styleUrl: "./app.scss"');
      expect(notesPageFile).toContain('styleUrl: "./notes-page.scss"');
      expect(postcss).toBe(true);
      expect(stylingPackage("sass-embedded")).toBe("1.108.2");
      expect(stylingPackage("tailwindcss")).toBe("4.3.5");
      expect(stylingPackage("@tailwindcss/postcss")).toBe("4.3.5");
      expect(stylingPackage("postcss")).toBe("8.5.32");
    }
    expect(await stat(join(dir, "server", "src", "styles.scss")).catch(() => null)).toBeNull();
    expect(await stat(join(dir, "shared", "tailwind.css")).catch(() => null)).toBeNull();
  }

  const filters = Object.entries(pkg.scripts ?? {}).flatMap(([key, value]) =>
    [...value.matchAll(/--filter\s+(\S+)/g)].map((match) => ({ key, target: match[1] })),
  );
  expect(filters.length).toBeGreaterThan(0);
  expect([...new Set(filters.map(({ target }) => target))].sort()).toEqual(
    ["server", CLIENT_PACKAGE].sort(),
  );

  if (flavor === "react") {
    expect(pkg.scripts?.dev).toBe("bun run --parallel dev:client dev:server");
    expect(pkg.scripts?.["dev:client"]).toBe(`bun run --filter ${CLIENT_PACKAGE} dev`);
    expect(pkg.scripts?.build).toBe(`bun run --filter ${CLIENT_PACKAGE} build`);
    expect(pkg.scripts?.check).toBe("bun run routes && vp check");
    expect(pkg.scripts?.["dev:angular"]).toBeUndefined();
    expect(pkg.overrides?.["@angular/build"]).toBeUndefined();
  } else {
    expect(pkg.scripts?.dev).toBeUndefined();
    expect(pkg.scripts?.routes).toBeUndefined();
    expect(pkg.scripts?.build).toBe(`bun run --filter ${CLIENT_PACKAGE} build`);
    expect(pkg.scripts?.["dev:angular-client"]).toBe(`bun run --filter ${CLIENT_PACKAGE} start`);
    expect(pkg.scripts?.check).toBe(`vp check && bun run --filter ${CLIENT_PACKAGE} lint`);
    expect(pkg.scripts?.typecheck).toBe("vp check --no-fmt --no-lint");
    expect(pkg.overrides?.["@angular/build"]).toEqual({ vite: "8.3.8" });
  }

  const vite = await readFile(join(dir, "vite.config.ts"), "utf8");
  if (flavor === "react") {
    expect(vite).toContain("client/dist/**");
    expect(vite).not.toContain("client-angular");
  } else {
    expect(vite).toContain("client-angular/**");
    expect(vite).not.toContain("client/src/routeTree.gen.ts");
  }
  expect(vite).not.toContain("cli/");
  const gitignore = await readFile(join(dir, ".gitignore"), "utf8");
  expect(gitignore).not.toContain("cli/");

  if (flavor === "angular") {
    const angular = await readJson<AngularJson>(join(dir, "client-angular", "angular.json"));
    const project = angular.projects?.[CLIENT_PACKAGE];
    expect(Object.keys(angular.projects ?? {})).toEqual([CLIENT_PACKAGE]);
    expect(project?.prefix).toBe(PROJECT);
    expect(project?.architect?.serve?.configurations?.production.buildTarget).toBe(
      `${CLIENT_PACKAGE}:build:production`,
    );
    expect(JSON.stringify(angular)).not.toContain("client-angular:");

    const eslint = await readFile(join(dir, "client-angular", "eslint.config.mjs"), "utf8");
    expect(eslint).toContain(`prefix: "${PROJECT}"`);
    expect(eslint).not.toContain('prefix: "app"');

    const app = await readFile(join(dir, "client-angular", "src", "app", "app.ts"), "utf8");
    expect(app).toContain(`selector: "${PROJECT}-root"`);
    expect(app).toContain(`<h1>${DISPLAY}</h1>`);

    const index = await readFile(join(dir, "client-angular", "src", "index.html"), "utf8");
    expect(index).toContain(`<${PROJECT}-root></${PROJECT}-root>`);
    expect(index).toContain(`<title>${DISPLAY}</title>`);
  } else {
    const index = await readFile(join(dir, "client", "index.html"), "utf8");
    expect(index).toContain(`<title>${DISPLAY}</title>`);
    const root = await readFile(join(dir, "client", "src", "routes", "__root.tsx"), "utf8");
    expect(root).toContain(`<h1>${DISPLAY}</h1>`);
  }

  for (const file of await walk(dir)) {
    if (file.endsWith(".png")) continue;
    const text = await readFile(join(dir, file), "utf8");
    expect({ file, cr: text.includes("\r") }).toEqual({ file, cr: false });
    expect({ file, starter: text.includes("lightweight-web-app-starter") }).toEqual({
      file,
      starter: false,
    });
    expect({ file, title: text.includes("Lightweight web app") }).toEqual({ file, title: false });
    for (const token of [
      "--filter client ",
      "/variants/",
      'selector: "app-',
      "<app-root",
      "</app-root>",
      'prefix: "app"',
      ...(flavor === "react" ? ["client-angular", "@angular/"] : ["@client/", "routeTree.gen.ts"]),
    ]) {
      expect({ file, token, found: text.includes(token) }).toEqual({ file, token, found: false });
    }
  }

  expect((await stat(join(dir, ".gitignore"))).isFile()).toBe(true);
  expect((await stat(join(dir, ".npmrc"))).isFile()).toBe(true);
  expect((await stat(join(dir, ".gitattributes"))).isFile()).toBe(true);
  expect(await stat(join(dir, "_gitignore")).catch(() => null)).toBeNull();
  expect(await stat(join(dir, "bun.lock")).catch(() => null)).toBeNull();
  // The starter license must not ship as the generated project's license, but
  // the MIT notice for the copied starter code must still accompany it.
  expect(await stat(join(dir, "LICENSE")).catch(() => null)).toBeNull();
  const notices = await readFile(join(dir, "THIRD_PARTY_NOTICES.md"), "utf8");
  expect(notices).toContain("MIT License");
  expect(notices).toContain("Copyright (c) 2026 MH221B");
  expect(notices).toContain("lightweight-web-app-setup");

  expect(readme.startsWith(`# ${DISPLAY}\n`)).toBe(true);
  expect(readme).not.toContain("Copying this baseline");
  expect(readme).not.toContain("Keeping only the Angular flavor");
  if (flavor === "react") {
    expect(readme).not.toContain("Angular flavor");
    expect(readme).toContain("bun run dev");
  } else {
    expect(readme).not.toContain("React flavor");
    expect(readme).toContain("bun run dev:angular");
  }
  expect(readme).toContain(
    schema === "zod" ? "Zod validates request bodies;" : "Effect Schema validates request bodies;",
  );
  if (errorStrategy === "plain") {
    expect(readme).toContain("Plain TypeScript errors are caught by the Notes controller");
    expect(readme).not.toContain("Effect handles storage errors");
    expect(readme).toContain("- `server/test/notes.test.ts`\n- `server/test/plain-errors.test.ts`");
  } else {
    expect(readme).not.toContain("plain-errors.test.ts");
  }
  if (schema === "zod") {
    if (errorStrategy === "plain") {
      expect(readme).toContain(
        db === "postgres" ? "oRPC v1, Zod, Drizzle, PostgreSQL" : "oRPC v1, Zod, Drizzle, SQLite",
      );
      expect(readme).not.toContain("oRPC v1, Effect, Zod,");
    }
  } else {
    expect(readme).toContain(
      db === "postgres"
        ? "oRPC v1, Effect, Drizzle, PostgreSQL"
        : "oRPC v1, Effect, Drizzle, SQLite",
    );
    expect(readme).not.toContain("oRPC v1, Effect, Zod, Drizzle, SQLite");
  }

  expect(readme).toContain(
    "Client styling is configured in the client directory. See its package manifest and stylesheet entries for the selected setup.",
  );
  expect(readme).not.toContain("The checked-in React and Angular clients use SCSS.");
}

for (const combo of COMBOS) {
  test(`scaffolds ${combo.flavor} ${combo.schema} ${combo.db} ${combo.style}`, async () => {
    const dir = await makeTarget(combo.flavor);
    const result = await scaffold({
      flavor: combo.flavor,
      projectName: PROJECT,
      targetDir: dir,
      schema: combo.schema,
      db: combo.db,
      style: combo.style,
    });
    expect(result.schema).toBe(combo.schema);
    expect(result.db).toBe(combo.db);
    expect(result.style).toBe(combo.style);
    expect(result.adapter).toBe("fastify");
    expect(result.errorStrategy).toBe("effect");
    await assertScaffold(combo.flavor, dir, combo.schema, combo.db, combo.style);
  });
}

const NODE_SCAFFOLD_CASES = [
  { flavor: "react", schema: "zod", db: "sqlite" },
  { flavor: "react", schema: "effect", db: "sqlite" },
  { flavor: "react", schema: "zod", db: "postgres" },
  { flavor: "react", schema: "effect", db: "postgres" },
  { flavor: "angular", schema: "zod", db: "sqlite" },
] as const;

for (const combo of NODE_SCAFFOLD_CASES) {
  test(`scaffolds node adapter ${combo.flavor} ${combo.schema} ${combo.db}`, async () => {
    const dir = await makeTarget(combo.flavor);
    const result = await scaffold({
      flavor: combo.flavor,
      projectName: PROJECT,
      targetDir: dir,
      schema: combo.schema,
      db: combo.db,
      style: "scss",
      adapter: "node",
    });
    expect(result.schema).toBe(combo.schema);
    expect(result.db).toBe(combo.db);
    expect(result.style).toBe("scss");
    expect(result.adapter).toBe("node");
    await assertScaffold(combo.flavor, dir, combo.schema, combo.db, "scss", "node");
  });
}

test("scaffolds node adapter with Tailwind", async () => {
  const dir = await makeTarget("react");
  const result = await scaffold({
    flavor: "react",
    projectName: PROJECT,
    targetDir: dir,
    schema: "zod",
    db: "sqlite",
    style: "tailwind",
    adapter: "node",
  });
  expect(result.style).toBe("tailwind");
  expect(result.adapter).toBe("node");
  await assertScaffold("react", dir, "zod", "sqlite", "tailwind", "node");
});

test("node-zod-sqlite refuses an existing variant file", async () => {
  for (const path of ["server/src/env.ts", "shared/notes.contract.ts"]) {
    const dir = await makeTarget("react");
    const file = join(dir, path);
    const text = `// hand-written ${path}\n`;
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);

    const error = await scaffold({
      flavor: "react",
      projectName: PROJECT,
      targetDir: dir,
      schema: "zod",
      db: "sqlite",
      adapter: "node",
    }).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).toHaveProperty("message", `Cannot determine existing scaffold variant: ${path}`);
    expect(await readFile(file, "utf8")).toBe(text);
  }
});

test("node-zod-sqlite reports a user-owned app.ts as an overlay conflict", async () => {
  const dir = await makeTarget("react");
  const app = join(dir, "server", "src", "app.ts");
  const text = "// hand-written app\nexport const app = 1;\n";
  await mkdir(dirname(app), { recursive: true });
  await writeFile(app, text);

  const error = await scaffold({
    flavor: "react",
    projectName: PROJECT,
    targetDir: dir,
    schema: "zod",
    db: "sqlite",
    adapter: "node",
  }).then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(Error);
  expect(error).toHaveProperty(
    "message",
    "Overlay conflicts with an existing file: server/src/app.ts",
  );
  expect(await readFile(app, "utf8")).toBe(text);
});

test("adapter dependency versions stay consistent", async () => {
  const root = await readJson<PackageJson>(join(REPO_ROOT, "server", "package.json"));
  const node = await readJson<PackageJson>(
    join(REPO_ROOT, "cli", "node-adapter", "server", "package.json"),
  );
  for (const manifest of [root, node]) {
    expect(manifest.dependencies?.["@nestjs/common"]).toBe(ADAPTER_DEPS.nest);
    expect(manifest.dependencies?.["@nestjs/core"]).toBe(ADAPTER_DEPS.nest);
    expect(manifest.dependencies?.["@orpc/nest"]).toBe(ADAPTER_DEPS.orpcNest);
  }
  expect(root.dependencies?.["@nestjs/platform-fastify"]).toBe(ADAPTER_DEPS.nest);
  expect(node.dependencies?.["@nestjs/platform-node"]).toBe(ADAPTER_DEPS.nest);
});

test("Angular dev server serves its main module", async () => {
  const child = spawn(
    "node",
    ["node_modules/@angular/cli/bin/ng.js", "serve", "--host", "127.0.0.1", "--port", "0"],
    {
      cwd: join(REPO_ROOT, "client-angular"),
      env: { ...process.env, PORT: "0", NO_COLOR: "1" },
    },
  );
  let output = "";
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`Dev server timed out:\n${output}`)),
        20_000,
      );
      const onData = (chunk: Buffer) => {
        output += chunk.toString();
        const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)\//);
        if (match) {
          clearTimeout(timeout);
          resolve(match[0]);
        }
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      child.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once("exit", (code) => {
        clearTimeout(timeout);
        reject(new Error(`Dev server exited with ${code}:\n${output}`));
      });
    });
    const response = await fetch(new URL("main.js", url));
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("Failed to resolve import");
    expect(output).not.toContain("Failed to resolve dependency");
  } finally {
    child.kill();
  }
}, 30_000);

test("keeps existing files and reports the skip", async () => {
  const dir = await makeTarget("react");
  const existing = join(dir, "README.md");
  const existingText = "# My notes\n\nThe lightweight-web-app-starter name is taken.\n";
  await mkdir(dir, { recursive: true });
  await writeFile(existing, existingText);

  const lines: string[] = [];
  const log = spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  try {
    const result = await scaffold({
      flavor: "react",
      projectName: PROJECT,
      targetDir: dir,
      schema: "zod",
      db: "sqlite",
    });
    expect(result.skipped).toEqual(["README.md"]);
  } finally {
    log.mockRestore();
  }

  expect(await readFile(existing, "utf8")).toBe(existingText);
  expect(lines).toEqual([]);
});

test("keeps a user-owned LICENSE and still adds the starter notice", async () => {
  const dir = await makeTarget("react");
  const ownLicense = join(dir, "LICENSE");
  const ownText = "Copyright (c) 2026 Acme\n";
  await mkdir(dir, { recursive: true });
  await writeFile(ownLicense, ownText);

  const result = await scaffold({
    flavor: "react",
    projectName: PROJECT,
    targetDir: dir,
    schema: "zod",
    db: "sqlite",
  });

  expect(result.skipped).toContain("LICENSE");
  expect(await readFile(ownLicense, "utf8")).toBe(ownText);
  expect(await readFile(join(dir, "THIRD_PARTY_NOTICES.md"), "utf8")).toContain(
    "Copyright (c) 2026 MH221B",
  );
  const pkg = await readJson<PackageJson>(join(dir, "package.json"));
  expect(pkg.license).toBeUndefined();
});

test("rejects variant conflicts with existing files", async () => {
  const dir = await makeTarget("react");
  // Deliberate split: `server/src/env.ts` is shipped by both the base tree and
  // the overlay, so a pre-existing copy wins at both layers. The other overlay
  // paths (contract, tests, manifests) are base-written and must still be
  // replaced with the effect content in the same run.
  const userEnv = join(dir, "server", "src", "env.ts");
  const userText = "// hand-written env\nexport const env = { PORT: 4000 };\n";
  await mkdir(dirname(userEnv), { recursive: true });
  await writeFile(userEnv, userText);

  const error = await scaffold({
    flavor: "react",
    projectName: PROJECT,
    targetDir: dir,
    schema: "effect",
    db: "sqlite",
  }).then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(Error);
  expect(error).toHaveProperty(
    "message",
    "Overlay conflicts with an existing file: server/src/env.ts",
  );
  expect(await readFile(userEnv, "utf8")).toBe(userText);

  const rerun = await makeTarget("react");
  const options = {
    flavor: "react" as const,
    projectName: PROJECT,
    targetDir: rerun,
    db: "sqlite" as const,
  };
  await scaffold({ ...options, schema: "effect" });
  const rerunError = await scaffold({ ...options, schema: "zod" }).then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(rerunError).toBeInstanceOf(Error);
  expect(rerunError).toHaveProperty(
    "message",
    "Cannot determine existing scaffold variant: server/src/env.ts",
  );
});

test("keeps user files inside a removed sqlite directory", async () => {
  const dir = await makeTarget("react");
  await mkdir(join(dir, "server", "drizzle"), { recursive: true });
  await writeFile(join(dir, "server", "drizzle", "custom.sql"), "-- mine\n");
  const result = await scaffold({
    flavor: "react",
    projectName: PROJECT,
    targetDir: dir,
    schema: "zod",
    db: "postgres",
  });
  expect(result.removed).toEqual(["server/drizzle.config.ts", "server/drizzle/"]);
  expect(await readFile(join(dir, "server", "drizzle", "custom.sql"), "utf8")).toBe("-- mine\n");
  expect(
    (await readdir(join(dir, "server", "drizzle"))).filter((name) => name.endsWith(".sql")),
  ).toEqual(["custom.sql"]);
  expect(await stat(join(dir, "server", "drizzle", "meta")).catch(() => null)).toBeNull();
});

test("scaffolds a numeric name with the fallback prefix", async () => {
  const dir = await makeTarget("angular", "123");
  const result = await scaffold({
    flavor: "angular",
    projectName: "123",
    targetDir: dir,
    schema: "zod",
    db: "sqlite",
  });
  expect(result.displayName).toBe("123");

  const angular = await readJson<AngularJson>(join(dir, "client-angular", "angular.json"));
  expect(angular.projects?.["123-client"]?.prefix).toBe("app");
  const app = await readFile(join(dir, "client-angular", "src", "app", "app.ts"), "utf8");
  expect(app).toContain('selector: "app-root"');
});

test("accepts the starter name as the project name", async () => {
  const name = "lightweight-web-app-starter";
  const dir = await makeTarget("react", name);
  const result = await scaffold({
    flavor: "react",
    projectName: name,
    targetDir: dir,
    schema: "zod",
    db: "sqlite",
  });
  expect(result.displayName).toBe("Lightweight Web App Starter");
  const pkg = await readJson<PackageJson>(join(dir, "package.json"));
  expect(pkg.name).toBe(name);
  expect(pkg.scripts?.["dev:client"]).toBe(`bun run --filter ${name}-client dev`);
  const readme = await readFile(join(dir, "README.md"), "utf8");
  expect(readme.startsWith("# Lightweight Web App Starter\n")).toBe(true);
});

test("does not hide leftovers matching the project name", async () => {
  const dir = await makeTarget("react", "client-angular");
  await scaffold({
    flavor: "react",
    projectName: "client-angular",
    targetDir: dir,
    schema: "zod",
    db: "sqlite",
  });
  const path = "unexpected.txt";
  await writeFile(join(dir, path), "client-angular");
  expect(await findLeftovers(dir, "react", "client-angular", [path])).toContain(
    "unexpected.txt: client-angular",
  );
});

test("prints literal paths in both next steps and manual instructions", async () => {
  const targetDir = process.platform === "win32" ? "C:\\space $(`x`)" : "/tmp/space ' $(`x`)";
  expect(quotePath(targetDir)).toBe(
    process.platform === "win32" ? "'C:\\space $(`x`)'" : "'/tmp/space '\\'' $(`x`)'",
  );
  const lines: string[] = [];
  const log = spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  try {
    await bootstrap({ targetDir, flavor: "react", install: false, db: "sqlite" });
  } finally {
    log.mockRestore();
  }
  expect(lines).toContain(`    cd ${quotePath(targetDir)}`);
});

test.skipIf(process.platform !== "win32")(
  "resolves relative Windows PATH entries absolutely",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "lwapp-path-"));
    created.push(root);
    await mkdir(join(root, "tools"));
    await link(process.execPath, join(root, "tools", "bun.exe"));
    const module = join(REPO_ROOT, "cli", "src", "bootstrap.ts").replaceAll("\\", "/");
    const result = spawnSync(
      process.execPath,
      ["-e", `import { resolveBun } from ${JSON.stringify(module)}; console.log(resolveBun());`],
      { cwd: root, env: { ...process.env, PATH: "tools" }, encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(result.stdout.trim().toLowerCase()).toBe(join(root, "tools", "bun.exe").toLowerCase());
  },
);

test("the built entry starts with the node shebang", async () => {
  const entry = await readFile(CLI_ENTRY, "utf8");
  expect(entry.split("\n")[0]).toBe("#!/usr/bin/env node");
});

test("prints the flag recipe when stdin is not a TTY", () => {
  const result = spawnSync("node", [CLI_ENTRY], { encoding: "utf8", input: "" });
  const output = `${result.stdout}${result.stderr}`;
  expect(result.status).not.toBe(0);
  expect(output).toContain("lwapp needs a TTY for prompts. Non-interactive usage:");
  expect(output).toContain("npx lwapp --react my-app");
  expect(output).toContain("npx lwapp --angular my-app");
  expect(output).toContain("--node-adapter");
  for (const args of [["--react"], ["my-app"]]) {
    const missing = spawnSync("node", [CLI_ENTRY, ...args], { encoding: "utf8", input: "" });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("lwapp needs a TTY for prompts. Non-interactive usage:");
  }
  for (const option of OPTIONS) {
    expect(output).toContain(option.flags.replace(/^-[a-z], /, ""));
  }
  const help = spawnSync("node", [CLI_ENTRY, "--help"], { encoding: "utf8" });
  expect(help.status).toBe(0);
  expect(help.stdout).toContain("--node-adapter");
  expect(help.stdout).toContain("--plain-errors");
  for (const option of OPTIONS) {
    expect(help.stdout).toContain(option.flags);
    expect(help.stdout).toContain(option.description);
  }
});

test("derives and validates non-interactive names, with an explicit override", async () => {
  const root = await mkdtemp(join(tmpdir(), "lwapp-name-"));
  created.push(root);
  const env = { ...process.env, LWAPP_TEMPLATES_DIR: templatesRoot() };
  const dir = join(root, "derived-app");
  const derived = spawnSync("node", [CLI_ENTRY, "--react", "--no-install", join(dir, ".")], {
    encoding: "utf8",
    env,
  });
  expect(derived.status).toBe(0);
  expect((await readJson<PackageJson>(join(dir, "package.json"))).name).toBe("derived-app");

  const invalidDir = join(root, "Invalid Name");
  const invalid = spawnSync("node", [CLI_ENTRY, "--react", "--no-install", invalidDir], {
    encoding: "utf8",
    env,
  });
  expect(invalid.status).toBe(1);
  expect(invalid.stderr).toContain("Use lowercase letters, digits, and hyphens only");
  expect(invalid.stderr).toContain("--name <name>");
  expect(await stat(invalidDir).catch(() => null)).toBeNull();

  const override = spawnSync(
    "node",
    [CLI_ENTRY, "--react", "--name", "override-app", "--no-install", invalidDir],
    { encoding: "utf8", env },
  );
  expect(override.status).toBe(0);
  expect((await readJson<PackageJson>(join(invalidDir, "package.json"))).name).toBe("override-app");
});

test("prints DATABASE_URL in the postgres manual recipe", async () => {
  const dir = await makeTarget("react");
  const env = { ...process.env, PATH: "", LWAPP_TEMPLATES_DIR: templatesRoot() };
  const result = spawnSync(
    process.execPath,
    [CLI_ENTRY, "--react", "--postgres", "--name", PROJECT, dir],
    { encoding: "utf8", env },
  );
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(
    process.platform === "win32"
      ? '    $env:DATABASE_URL = "postgres://user:pass@localhost:5432/my_app"; bun run db:migrate'
      : "    DATABASE_URL=postgres://user:pass@localhost:5432/my_app bun run db:migrate",
  );
  expect(result.stdout).not.toContain("> Installing dependencies");
});

test("spawned entry scaffolds the react flavor", async () => {
  const dir = await makeTarget("react");
  const env = { ...process.env };
  if (!env.LWAPP_TEMPLATES_DIR) env.LWAPP_TEMPLATES_DIR = templatesRoot();
  const result = spawnSync("node", [CLI_ENTRY, "--react", "--name", PROJECT, "--no-install", dir], {
    encoding: "utf8",
    env,
  });
  expect(result.status).toBe(0);
  expect(result.stdout.split("\n")[0]).toBe(`lwapp ${version}`);
  expect((await stat(join(dir, "client"))).isDirectory()).toBe(true);
  const shared = await readJson<PackageJson>(join(dir, "shared", "package.json"));
  expect(shared.dependencies?.zod).toBeDefined();
  const server = await readJson<PackageJson>(join(dir, "server", "package.json"));
  expect(server.dependencies?.["@nestjs/platform-node"]).toBeUndefined();
  expect(server.dependencies?.fastify).toBeDefined();
  expect((await stat(join(dir, "server", "drizzle"))).isDirectory()).toBe(true);
});

test("spawned entry scaffolds the angular flavor", async () => {
  const dir = await makeTarget("angular");
  // Deliberately unset: this child must resolve templates next to its own entry
  // (`dist/../templates`), which is the packaged default the artifact smoke uses.
  const env = { ...process.env };
  delete env.LWAPP_TEMPLATES_DIR;
  const result = spawnSync(
    "node",
    [CLI_ENTRY, "--angular", "--effect", "--postgres", "--name", PROJECT, "--no-install", dir],
    {
      encoding: "utf8",
      env,
    },
  );
  expect(result.status).toBe(0);
  expect(result.stdout.split("\n")[0]).toBe(`lwapp ${version}`);
  expect(result.stdout).toContain("DATABASE_URL");
  expect(result.stdout).toContain("bun run db:migrate");
  expect(result.stdout.indexOf("DATABASE_URL")).toBeLessThan(result.stdout.indexOf("Done."));
  expect((await stat(join(dir, "client-angular"))).isDirectory()).toBe(true);
  const shared = await readJson<PackageJson>(join(dir, "shared", "package.json"));
  expect(shared.dependencies?.effect).toBeDefined();
  expect((await stat(join(dir, "server", "drizzle-pg"))).isDirectory()).toBe(true);
});

test("spawned entry scaffolds the Node adapter", async () => {
  const dir = await makeTarget("react");
  const env = { ...process.env, LWAPP_TEMPLATES_DIR: templatesRoot() };
  const result = spawnSync(
    "node",
    [CLI_ENTRY, "--react", "--node-adapter", "--name", PROJECT, "--no-install", dir],
    { encoding: "utf8", env },
  );
  expect(result.status).toBe(0);
  const server = await readJson<PackageJson>(join(dir, "server", "package.json"));
  expect(server.dependencies?.["@nestjs/platform-node"]).toBe(ADAPTER_DEPS.nest);
  expect(server.dependencies?.fastify).toBeUndefined();
  expect(await readFile(join(dir, "server", "src", "app.ts"), "utf8")).toContain(
    'from "@nestjs/platform-node"',
  );
});

test("spawned entry scaffolds Zod with plain errors", async () => {
  const dir = await makeTarget("react");
  const result = spawnSync(
    "node",
    [CLI_ENTRY, "--react", "--plain-errors", "--name", PROJECT, "--no-install", dir],
    {
      encoding: "utf8",
      input: "",
      env: { ...process.env, LWAPP_TEMPLATES_DIR: templatesRoot() },
    },
  );
  expect(result.status).toBe(0);
  expect(`${result.stdout}${result.stderr}`).not.toContain("Error handling:");
  const server = await readJson<PackageJson>(join(dir, "server", "package.json"));
  const shared = await readJson<PackageJson>(join(dir, "shared", "package.json"));
  expect(server.dependencies?.effect).toBeUndefined();
  expect(shared.dependencies?.effect).toBeUndefined();
  const readme = await readFile(join(dir, "README.md"), "utf8");
  expect(readme).toContain("Plain TypeScript errors are caught by the Notes controller");
  expect(readme).toContain("oRPC v1, Zod, Drizzle, SQLite");
  expect(readme).not.toContain("oRPC v1, Effect, Zod,");
  expect(readme).toContain("](architecture.png)");
  expect((await stat(join(dir, "server", "test", "plain-errors.test.ts"))).isFile()).toBe(true);
  expect(await readFile(join(dir, "server", "src", "notes", "notes.errors.ts"), "utf8")).toContain(
    "export class NotesStorageError extends Error",
  );
});

test("spawned entry scaffolds Effect Schema with plain errors", async () => {
  const dir = await makeTarget("react");
  const result = spawnSync(
    "node",
    [CLI_ENTRY, "--react", "--effect", "--plain-errors", "--name", PROJECT, "--no-install", dir],
    {
      encoding: "utf8",
      input: "",
      env: { ...process.env, LWAPP_TEMPLATES_DIR: templatesRoot() },
    },
  );
  expect(result.status).toBe(0);
  expect(`${result.stdout}${result.stderr}`).not.toContain("Error handling:");
  const server = await readJson<PackageJson>(join(dir, "server", "package.json"));
  const shared = await readJson<PackageJson>(join(dir, "shared", "package.json"));
  expect(server.dependencies?.effect).toBe("4.1.0");
  expect(shared.dependencies?.effect).toBe("4.1.0");
  const readme = await readFile(join(dir, "README.md"), "utf8");
  expect(readme).toContain("Plain TypeScript errors are caught by the Notes controller");
  expect(readme).toContain("oRPC v1, Effect, Drizzle, SQLite");
  expect(readme).toContain("](architecture.png)");
  expect((await stat(join(dir, "server", "test", "plain-errors.test.ts"))).isFile()).toBe(true);
  expect(
    await readFile(join(dir, "server", "src", "notes", "notes.errors.ts"), "utf8"),
  ).not.toContain('from "effect"');
});

test("spawned entry keeps Effect errors when --plain-errors is omitted", async () => {
  const dir = await makeTarget("react");
  const result = spawnSync("node", [CLI_ENTRY, "--react", "--name", PROJECT, "--no-install", dir], {
    encoding: "utf8",
    input: "",
    env: { ...process.env, LWAPP_TEMPLATES_DIR: templatesRoot() },
  });
  expect(result.status).toBe(0);
  expect(`${result.stdout}${result.stderr}`).not.toContain("Error handling:");
  const server = await readJson<PackageJson>(join(dir, "server", "package.json"));
  const shared = await readJson<PackageJson>(join(dir, "shared", "package.json"));
  expect(server.dependencies?.effect).toBe("4.1.0");
  expect(shared.dependencies?.effect).toBeUndefined();
  const readme = await readFile(join(dir, "README.md"), "utf8");
  expect(readme).toContain("Effect handles storage errors");
  expect(readme).toContain(
    "https://cdn.jsdelivr.net/gh/MH221B/lightweight-web-app-setup@71a5f41a464181ef82be103a47a1f77be0dab3f9/architecture.png",
  );
  expect(
    await stat(join(dir, "server", "test", "plain-errors.test.ts")).catch(() => null),
  ).toBeNull();
  expect(await readFile(join(dir, "server", "src", "notes", "notes.errors.ts"), "utf8")).toContain(
    "Data.TaggedError",
  );
});

test("rejects conflicting database flags before writing", async () => {
  const dir = await makeTarget("react");
  const env = { ...process.env, LWAPP_TEMPLATES_DIR: templatesRoot() };
  const result = spawnSync(
    "node",
    [CLI_ENTRY, "--react", "--sqlite", "--postgres", "--name", PROJECT, "--no-install", dir],
    { encoding: "utf8", env },
  );
  expect(result.status).toBe(1);
  expect(`${result.stdout}${result.stderr}`).toContain("Choose one of --sqlite or --postgres.");
  expect(await stat(dir).catch(() => null)).toBeNull();
});

test("layers a styling overlay on a schema overlay", async () => {
  const dir = await makeTarget("react");
  const result = await scaffold({
    flavor: "react",
    projectName: PROJECT,
    targetDir: dir,
    schema: "zod",
    db: "postgres",
    style: "tailwind",
  });

  expect(result.style).toBe("tailwind");
  expect(result.removed).toEqual([
    "server/drizzle.config.ts",
    "server/drizzle/",
    "client/src/styles.scss",
    "client/src/styles/",
  ]);
  expect(await readFile(join(dir, "client", "src", "tailwind.css"), "utf8")).toContain(
    '@import "tailwindcss";',
  );
  expect(await stat(join(dir, "client", "src", "styles.scss")).catch(() => null)).toBeNull();
  expect(await stat(join(dir, "client", "src", "styles")).catch(() => null)).toBeNull();
  expect(await readFile(join(dir, "server", "src", "db.ts"), "utf8")).toContain(
    "drizzle-orm/postgres-js",
  );
  expect((await stat(join(dir, "server", "drizzle-pg", "meta", "_journal.json"))).isFile()).toBe(
    true,
  );
  expect(await readFile(join(dir, "README.md"), "utf8")).toContain("DATABASE_URL");
});

test("keeps a user-owned stylesheet at a styling removal path", async () => {
  const dir = await makeTarget("react");
  const own = join(dir, "client", "src", "styles.scss");
  const text = "/* mine */\n";
  await mkdir(dirname(own), { recursive: true });
  await writeFile(own, text);

  const result = await scaffold({
    flavor: "react",
    projectName: PROJECT,
    targetDir: dir,
    schema: "zod",
    db: "sqlite",
    style: "tailwind",
  });

  expect(await readFile(own, "utf8")).toBe(text);
  expect(result.removed).toEqual(["client/src/styles/"]);
  expect(result.skipped).toContain("client/src/styles.scss");
  expect(await readFile(join(dir, "client", "src", "tailwind.css"), "utf8")).toContain(
    '@import "tailwindcss";',
  );
  expect(await readFile(join(dir, "client", "src", "routes", "__root.tsx"), "utf8")).toContain(
    "max-w-[42rem]",
  );
  expect(await stat(join(dir, "client", "src", "styles")).catch(() => null)).toBeNull();
});

test("syncs the Angular PostCSS dotfile through the overlay map", async () => {
  expect(
    (
      await stat(
        join(
          REPO_ROOT,
          "cli",
          "overlays",
          "angular",
          "style-tailwind",
          "client-angular",
          "_postcssrc.json",
        ),
      )
    ).isFile(),
  ).toBe(true);

  const dir = await makeTarget("angular");
  await scaffold({
    flavor: "angular",
    projectName: PROJECT,
    targetDir: dir,
    schema: "zod",
    db: "sqlite",
    style: "tailwind",
  });
  const postcss = await readJson<{ plugins: Record<string, unknown> }>(
    join(dir, "client-angular", ".postcssrc.json"),
  );
  expect(Object.keys(postcss.plugins)).toEqual(["@tailwindcss/postcss"]);
  expect(await stat(join(dir, "client-angular", "_postcssrc.json")).catch(() => null)).toBeNull();
});

test("rejects conflicting styling flags before writing", async () => {
  const dir = await makeTarget("react");
  const env = { ...process.env, LWAPP_TEMPLATES_DIR: templatesRoot() };
  const result = spawnSync(
    "node",
    [CLI_ENTRY, "--react", "--scss", "--tailwind", "--name", PROJECT, "--no-install", dir],
    { encoding: "utf8", env },
  );
  expect(result.status).toBe(1);
  expect(`${result.stdout}${result.stderr}`).toContain(
    "Choose one of --scss, --tailwind, or --both.",
  );
  expect(await stat(dir).catch(() => null)).toBeNull();
});

const NODE_OVERLAYS = join(REPO_ROOT, "cli", "overlays");
const NODE_CASES: Array<{ set: NodeOverlaySet; schema: SchemaLib; db: DbEngine }> = [
  { set: "node-zod-sqlite", schema: "zod", db: "sqlite" },
  { set: "node-effect-sqlite", schema: "effect", db: "sqlite" },
  { set: "node-zod-postgres", schema: "zod", db: "postgres" },
  { set: "node-effect-postgres", schema: "effect", db: "postgres" },
];

function mermaidLabels(source: string): string[] {
  return [
    ...Array.from(source.matchAll(/^\s*\w+\[\(?(.+?)\)?\]/gm), (match) => match[1] ?? "").flatMap(
      (label) => label.split("<br/>"),
    ),
    ...Array.from(source.matchAll(/\|([^|]+)\|/g), (match) => match[1] ?? ""),
    ...Array.from(source.matchAll(/^\s*subgraph (.+)$/gm), (match) => match[1] ?? ""),
  ];
}

function svgLabels(markup: string): string[] {
  return Array.from(
    markup.matchAll(/<(?:text|tspan)\b[^>]*>([^<]+)<\/(?:text|tspan)>/g),
    (match) => match[1] ?? "",
  );
}

test("node-overlay maps every schema/database pair to a Node set", () => {
  expect([...NODE_OVERLAY_SETS]).toEqual(NODE_CASES.map(({ set }) => set));
  const fastifySets = {
    "zod-sqlite": null,
    "effect-sqlite": "effect-sqlite",
    "zod-postgres": "zod-postgres",
    "effect-postgres": "effect-postgres",
  } as const;
  for (const schema of ["zod", "effect"] as const) {
    for (const db of ["sqlite", "postgres"] as const) {
      const key = `${schema}-${db}` as keyof typeof fastifySets;
      expect(overlaySetFor(schema, db, "node")).toBe(`node-${schema}-${db}`);
      expect(overlaySetFor(schema, db)).toBe(fastifySets[key]);
      expect(overlaySetFor(schema, db, "fastify")).toBe(fastifySets[key]);
    }
  }
});

for (const flavor of ["react", "angular"] as const) {
  test(`node-overlay composes every ${flavor} Node set`, async () => {
    for (const { set, schema, db } of NODE_CASES) {
      expect(overlaySetFor(schema, db, "node")).toBe(set);
      const dir = join(NODE_OVERLAYS, flavor, set);
      const pkg = await readJson<PackageJson>(join(dir, "server", "package.json"));
      const dependencies = pkg.dependencies ?? {};
      const devDependencies = pkg.devDependencies ?? {};

      expect(dependencies["@nestjs/common"]).toBe(ADAPTER_DEPS.nest);
      expect(dependencies["@nestjs/core"]).toBe(ADAPTER_DEPS.nest);
      expect(dependencies["@nestjs/platform-node"]).toBe(ADAPTER_DEPS.nest);
      expect(dependencies["@nestjs/platform-fastify"]).toBeUndefined();
      expect(dependencies.fastify).toBeUndefined();
      expect(dependencies["@fastify/compress"]).toBeUndefined();
      expect(dependencies["@orpc/nest"]).toBe(ADAPTER_DEPS.orpcNest);
      expect(dependencies.compression).toBe(ADAPTER_DEPS.compression);
      expect(devDependencies["@types/compression"]).toBe(ADAPTER_DEPS.compressionTypes);
      expect(pkg.scripts?.test).toBe("bun test");

      if (db === "postgres") {
        expect(dependencies.postgres).toBe("3.4.9");
        expect(
          (await stat(join(dir, "server", "drizzle-pg", "meta", "_journal.json"))).isFile(),
        ).toBe(true);
      } else {
        expect(dependencies.postgres).toBeUndefined();
        expect(await stat(join(dir, "server", "drizzle-pg")).catch(() => null)).toBeNull();
      }
      if (schema === "effect") {
        expect(dependencies.zod).toBeUndefined();
        expect(dependencies.effect).toBe("4.1.0");
      } else {
        expect(dependencies.zod).toBe("3");
      }

      const app = await readFile(join(dir, "server", "src", "app.ts"), "utf8");
      const hosting = await readFile(join(dir, "server", "src", "hosting.ts"), "utf8");
      expect(app).toContain('from "@nestjs/platform-node"');
      expect(app).not.toContain("@nestjs/platform-fastify");
      expect(hosting).toContain(
        'import type { NodeRequest, NodeResponse } from "@nestjs/platform-node";',
      );

      const readme = await readFile(join(dir, "README.md"), "utf8");
      expect(readme).toContain("NestJS Node adapter API on Bun");
      expect(readme).toContain("using the Nest Node adapter on Bun.");
      expect(readme).toContain("they exercise the NestJS Node app against");
      expect(readme).toContain("NestJS with the Node adapter on Bun");
      expect(readme).toContain(
        "Compressible responses of at least 1024 bytes are gzip-compressed when the client requests gzip.",
      );
      expect(readme).not.toContain("Fastify");
      expect(readme).not.toContain("negotiated encodings");
      expect(readme).toContain(flavor === "react" ? "React 19 client" : "Angular 22 client");
      if (schema === "effect") {
        expect(readme).toContain("Effect Schema validates request bodies;");
        expect(readme).not.toContain("Zod validates request bodies;");
      } else {
        expect(readme).toContain("Zod validates request bodies;");
      }
      if (db === "postgres") {
        expect(readme).toContain("PostgreSQL");
        expect(readme).not.toContain("SQLite");
      } else {
        expect(readme).toContain("SQLite");
        expect(readme).not.toContain("PostgreSQL");
      }

      const diagramSource = await readFile(join(dir, "architecture.mmd"), "utf8");
      const diagram = await readFile(join(dir, "architecture.svg"), "utf8");
      const databaseLabel = db === "postgres" ? "PostgreSQL" : "SQLite";
      const otherDatabaseLabel = db === "postgres" ? "SQLite" : "PostgreSQL";
      for (const text of [diagramSource, diagram]) {
        expect(text).toContain("Node adapter");
        expect(text).toContain(databaseLabel);
        expect(text).not.toContain(otherDatabaseLabel);
        expect(text).not.toContain("Fastify");
      }
      expect(svgLabels(diagram).sort()).toEqual(mermaidLabels(diagramSource).sort());

      const removalsFile = join(dir, "removals.json");
      if (db === "postgres") {
        const removals = await readJson<string[]>(removalsFile);
        expect(removals).toContain("server/drizzle.config.ts");
        expect(removals).toContain("server/drizzle/");
      } else {
        expect(await stat(removalsFile).catch(() => null)).toBeNull();
      }
    }
  });
}

test("omitted React style matches explicit both across adapters and data choices", async () => {
  for (const adapter of ["fastify", "node"] as const) {
    for (const schema of ["zod", "effect"] as const) {
      for (const db of ["sqlite", "postgres"] as const) {
        const implicitDir = await makeTarget("react");
        const explicitDir = await makeTarget("react");
        const base = { flavor: "react" as const, projectName: PROJECT, schema, db, adapter };
        const implicit = await scaffold({ ...base, targetDir: implicitDir });
        const explicit = await scaffold({ ...base, targetDir: explicitDir, style: "both" });
        expect(implicit.style).toBe("both");
        expect(explicit.style).toBe("both");
        await assertScaffold("react", implicitDir, schema, db, "both", adapter);
        const implicitFiles = (await walk(join(implicitDir, "client"))).sort();
        const explicitFiles = (await walk(join(explicitDir, "client"))).sort();
        expect(implicitFiles).toEqual(explicitFiles);
        for (const file of implicitFiles) {
          expect(await readFile(join(implicitDir, "client", file))).toEqual(
            await readFile(join(explicitDir, "client", file)),
          );
        }
      }
    }
  }
});

test("omitted Angular style remains scss", async () => {
  const dir = await makeTarget("angular");
  const result = await scaffold({
    flavor: "angular",
    projectName: PROJECT,
    targetDir: dir,
    schema: "zod",
    db: "sqlite",
  });
  expect(result.style).toBe("scss");
  await assertScaffold("angular", dir, "zod", "sqlite", "scss");
});

test("scss overlay leaves user-owned files at removal paths intact", async () => {
  const dir = await makeTarget("react");
  const owned = [
    "client/components.json",
    "client/src/tailwind.css",
    "client/src/components/ui/custom.tsx",
    "client/src/lib/custom.ts",
  ];
  for (const path of owned) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), `owned: ${path}\n`);
  }
  const result = await scaffold({
    flavor: "react",
    projectName: PROJECT,
    targetDir: dir,
    schema: "zod",
    db: "sqlite",
    style: "scss",
  });
  for (const path of owned) {
    expect(await readFile(join(dir, path), "utf8")).toBe(`owned: ${path}\n`);
  }
  expect(result.skipped).toContain("client/components.json");
  expect(result.skipped).toContain("client/src/tailwind.css");
  expect(
    await stat(join(dir, "client", "src", "components", "ui", "button.tsx")).catch(() => null),
  ).toBeNull();
  expect(await stat(join(dir, "client", "src", "lib", "utils.ts")).catch(() => null)).toBeNull();
});

test("non-TTY styling defaults and explicit flags follow the selected flavor", async () => {
  for (const [flavor, flag, expected] of [
    ["react", undefined, "both"],
    ["react", "--scss", "scss"],
    ["react", "--tailwind", "tailwind"],
    ["angular", undefined, "scss"],
  ] as const) {
    const dir = await makeTarget(flavor);
    const args = [CLI_ENTRY, `--${flavor}`, "--name", PROJECT, "--no-install"];
    if (flag) args.push(flag);
    args.push(dir);
    const result = spawnSync("node", args, {
      encoding: "utf8",
      input: "",
      env: { ...process.env, LWAPP_TEMPLATES_DIR: templatesRoot() },
    });
    expect(result.status).toBe(0);
    await assertScaffold(flavor, dir, "zod", "sqlite", expected);
  }
});

const PLAIN_CASES: Array<{ set: PlainOverlaySet; db: DbEngine; adapter: Adapter }> = [
  { set: "plain-fastify-sqlite", db: "sqlite", adapter: "fastify" },
  { set: "plain-fastify-postgres", db: "postgres", adapter: "fastify" },
  { set: "plain-node-sqlite", db: "sqlite", adapter: "node" },
  { set: "plain-node-postgres", db: "postgres", adapter: "node" },
];

test("plain-overlay maps every adapter/database pair", () => {
  expect([...PLAIN_OVERLAY_SETS]).toEqual(PLAIN_CASES.map(({ set }) => set));
  for (const { set, db, adapter } of PLAIN_CASES) {
    expect(plainOverlayFor(db, adapter)).toBe(set);
  }
});

for (const flavor of ["react", "angular"] as const) {
  for (const { set, db, adapter } of PLAIN_CASES) {
    test(`plain-overlay composes the ${flavor} ${set} set`, async () => {
      const dir = join(REPO_ROOT, "cli", "overlays", flavor, set);
      expect((await walk(dir)).sort()).toEqual(
        [
          "architecture.mmd",
          "architecture.png",
          "architecture.svg",
          "server/src/notes/notes.controller.ts",
          "server/src/notes/notes.errors.ts",
          "server/src/notes/notes.service.ts",
          "server/test/plain-errors.test.ts",
        ].sort(),
      );
      expect(await stat(join(dir, "README.md")).catch(() => null)).toBeNull();
      expect(await stat(join(dir, "server", "package.json")).catch(() => null)).toBeNull();
      expect(await stat(join(dir, "shared", "package.json")).catch(() => null)).toBeNull();
      expect(await stat(join(dir, "removals.json")).catch(() => null)).toBeNull();

      const source = await readFile(join(dir, "architecture.mmd"), "utf8");
      const svg = await readFile(join(dir, "architecture.svg"), "utf8");
      const databaseLabel = db === "postgres" ? "PostgreSQL" : "SQLite";
      expect(source).toContain("Plain errors");
      expect(source).toContain(databaseLabel);
      expect(source).toContain(adapter === "node" ? "Node adapter" : "Fastify");
      expect(svgLabels(svg).sort()).toEqual(mermaidLabels(source).sort());
      const png = await readFile(join(dir, "architecture.png"));
      expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      expect(
        await readFile(join(dir, "server", "src", "notes", "notes.errors.ts"), "utf8"),
      ).toContain("export class NotesStorageError extends Error");
      expect(
        await readFile(join(dir, "server", "src", "notes", "notes.controller.ts"), "utf8"),
      ).toContain("notesUnavailableError");
      const service = await readFile(
        join(dir, "server", "src", "notes", "notes.service.ts"),
        "utf8",
      );
      expect(service).toContain("new NotesStorageError(cause)");
      expect(service).not.toContain('from "effect"');
    });
  }
}

const PLAIN_SCAFFOLD_CASES = (["react", "angular"] as const).flatMap((flavor) =>
  (["zod", "effect"] as const).flatMap((schema) =>
    (["sqlite", "postgres"] as const).flatMap((db) =>
      (["fastify", "node"] as const).map((adapter) => ({
        flavor,
        schema,
        db,
        adapter,
        style: defaultStyleFor(flavor),
      })),
    ),
  ),
);

for (const combo of PLAIN_SCAFFOLD_CASES) {
  test(`scaffolds plain errors ${combo.flavor} ${combo.schema} ${combo.db} ${combo.adapter}`, async () => {
    const dir = await makeTarget(combo.flavor);
    const result = await scaffold({
      ...combo,
      projectName: PROJECT,
      targetDir: dir,
      errorStrategy: "plain",
    });
    expect(result.flavor).toBe(combo.flavor);
    expect(result.schema).toBe(combo.schema);
    expect(result.db).toBe(combo.db);
    expect(result.style).toBe(combo.style);
    expect(result.adapter).toBe(combo.adapter);
    expect(result.errorStrategy).toBe("plain");
    await assertScaffold(
      combo.flavor,
      dir,
      combo.schema,
      combo.db,
      combo.style,
      combo.adapter,
      "plain",
    );
  });
}

for (const flavor of ["react", "angular"] as const) {
  test(`plain errors cover every ${flavor} style`, async () => {
    for (const style of ["scss", "tailwind", "both"] as const) {
      const dir = await makeTarget(flavor);
      const result = await scaffold({
        flavor,
        projectName: PROJECT,
        targetDir: dir,
        schema: "zod",
        db: "sqlite",
        style,
        errorStrategy: "plain",
      });
      expect(result.style).toBe(style);
      expect(result.errorStrategy).toBe("plain");
      await assertScaffold(flavor, dir, "zod", "sqlite", style, "fastify", "plain");
    }
  });
}

test("plain READMEs list the plain test in the Notes removal instructions", async () => {
  for (const flavor of ["react", "angular"] as const) {
    const dir = await makeTarget(flavor);
    await scaffold({
      flavor,
      projectName: PROJECT,
      targetDir: dir,
      schema: "zod",
      db: "sqlite",
      errorStrategy: "plain",
    });
    const readme = await readFile(join(dir, "README.md"), "utf8");
    expect(readme).toContain("- `server/test/notes.test.ts`\n- `server/test/plain-errors.test.ts`");
  }
});

test("plain errors reject user-owned manifests before writing", async () => {
  const selections = [
    { schema: "zod", db: "sqlite", adapter: "fastify" },
    { schema: "effect", db: "postgres", adapter: "fastify" },
  ] as const;
  for (const manifest of ["server/package.json", "shared/package.json"]) {
    for (const selection of selections) {
      const dir = await makeTarget("react");
      const file = join(dir, manifest);
      const text = `// hand-written ${manifest}\n`;
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, text);

      const error = await scaffoldError({
        flavor: "react",
        projectName: PROJECT,
        targetDir: dir,
        errorStrategy: "plain",
        ...selection,
      });
      expect(error).toBeInstanceOf(Error);
      expect(error).toHaveProperty(
        "message",
        `Cannot scaffold plain errors over an existing ${manifest}`,
      );
      expect(await readFile(file, "utf8")).toBe(text);
      expect(await walk(dir)).toEqual([manifest]);
    }
  }
});

test("plain errors preserve user-owned diagrams and Notes sources", async () => {
  const cases = [
    {
      path: "architecture.mmd",
      text: "-- hand-written diagram\n",
      selection: { schema: "zod", db: "sqlite", adapter: "fastify" },
    },
    {
      path: "architecture.mmd",
      text: "-- hand-written overlay diagram\n",
      selection: { schema: "effect", db: "postgres", adapter: "fastify" },
    },
    {
      path: "server/src/notes/notes.controller.ts",
      text: "// hand-written controller\nexport const controller = 1;\n",
      selection: { schema: "zod", db: "sqlite", adapter: "fastify" },
    },
    {
      path: "server/src/notes/notes.service.ts",
      text: "// hand-written service\nexport const service = 1;\n",
      selection: { schema: "effect", db: "postgres", adapter: "fastify" },
    },
  ] as const;
  for (const { path, text, selection } of cases) {
    const dir = await makeTarget("react");
    const file = join(dir, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);

    const error = await scaffoldError({
      flavor: "react",
      projectName: PROJECT,
      targetDir: dir,
      errorStrategy: "plain",
      ...selection,
    });
    expect(error).toBeInstanceOf(Error);
    expect(error).toHaveProperty("message", `Overlay conflicts with an existing file: ${path}`);
    expect(await readFile(file, "utf8")).toBe(text);
  }
});

test("plain errors skip a user-owned README in base mode and conflict in overlay mode", async () => {
  const text = "# My notes\n\nEffect handles storage errors is my own sentence.\n";
  const baseDir = await makeTarget("react");
  const baseReadme = join(baseDir, "README.md");
  await mkdir(baseDir, { recursive: true });
  await writeFile(baseReadme, text);
  const base = await scaffold({
    flavor: "react",
    projectName: PROJECT,
    targetDir: baseDir,
    schema: "zod",
    db: "sqlite",
    errorStrategy: "plain",
  });
  expect(base.errorStrategy).toBe("plain");
  expect(base.skipped).toContain("README.md");
  expect(await readFile(baseReadme, "utf8")).toBe(text);

  const overlayDir = await makeTarget("react");
  const overlayReadme = join(overlayDir, "README.md");
  await mkdir(overlayDir, { recursive: true });
  await writeFile(overlayReadme, text);
  const error = await scaffoldError({
    flavor: "react",
    projectName: PROJECT,
    targetDir: overlayDir,
    schema: "effect",
    db: "postgres",
    errorStrategy: "plain",
  });
  expect(error).toBeInstanceOf(Error);
  expect(error).toHaveProperty("message", "Overlay conflicts with an existing file: README.md");
  expect(await readFile(overlayReadme, "utf8")).toBe(text);
});

afterAll(async () => {
  await Promise.all(created.map((dir) => rm(dir, { recursive: true, force: true })));
});
