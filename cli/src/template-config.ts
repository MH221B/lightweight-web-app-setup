export const DOTFILES: Record<string, string> = {
  ".gitattributes": "_gitattributes",
  ".gitignore": "_gitignore",
  ".npmrc": "_npmrc",
  ".postcssrc.json": "_postcssrc.json",
};

export type Flavor = "react" | "angular";
export type SchemaLib = "zod" | "effect";
export type DbEngine = "sqlite" | "postgres";
export type StyleChoice = "scss" | "tailwind" | "both";
export type Adapter = "fastify" | "node";
export type ErrorStrategy = "effect" | "plain";
export type PlainOverlaySet =
  | "plain-fastify-sqlite"
  | "plain-fastify-postgres"
  | "plain-node-sqlite"
  | "plain-node-postgres";
export const PLAIN_OVERLAY_SETS = [
  "plain-fastify-sqlite",
  "plain-fastify-postgres",
  "plain-node-sqlite",
  "plain-node-postgres",
] as const satisfies readonly PlainOverlaySet[];
export const CLIENT_DIR: Record<Flavor, string> = { react: "client", angular: "client-angular" };
export const ADAPTER_DEPS = {
  nest: "12.6.3",
  orpcNest: "1.16.2",
  compression: "^1.8.2",
  compressionTypes: "^1.8.1",
} as const;
export const OVERLAY_SETS = ["effect-sqlite", "zod-postgres", "effect-postgres"] as const;
export type OverlaySet = (typeof OVERLAY_SETS)[number];
export type NodeOverlaySet =
  | "node-zod-sqlite"
  | "node-effect-sqlite"
  | "node-zod-postgres"
  | "node-effect-postgres";
export const NODE_OVERLAY_SETS = [
  "node-zod-sqlite",
  "node-effect-sqlite",
  "node-zod-postgres",
  "node-effect-postgres",
] as const satisfies readonly NodeOverlaySet[];
export const STYLE_OVERLAYS: Record<Flavor, Record<StyleChoice, string | null>> = {
  react: {
    scss: "style-scss",
    tailwind: "style-tailwind",
    both: null,
  },
  angular: {
    scss: null,
    tailwind: "style-tailwind",
    both: "style-both",
  },
};

export function defaultStyleFor(flavor: Flavor): StyleChoice {
  return flavor === "react" ? "both" : "scss";
}

export function overlaySetFor(
  schema: SchemaLib,
  db: DbEngine,
  adapter: Adapter = "fastify",
): OverlaySet | NodeOverlaySet | null {
  if (adapter === "node") return `node-${schema}-${db}`;
  if (db === "postgres") return schema === "effect" ? "effect-postgres" : "zod-postgres";
  return schema === "effect" ? "effect-sqlite" : null;
}

export function plainOverlayFor(db: DbEngine, adapter: Adapter = "fastify"): PlainOverlaySet {
  return `plain-${adapter}-${db}`;
}
