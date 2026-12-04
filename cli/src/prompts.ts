import { confirm, input, select } from "@inquirer/prompts";
import { validateProjectName, type Flavor } from "./rename.ts";
import type { DbEngine, SchemaLib } from "./scaffold.ts";
import type { Adapter, StyleChoice } from "./template-config.ts";

export async function askProjectName(): Promise<string> {
  return input({
    message: "Project name:",
    default: "my-app",
    validate: (value) => validateProjectName(value) ?? true,
  });
}

export async function askFlavor(): Promise<Flavor> {
  return select<Flavor>({
    message: "Client framework:",
    choices: [
      { name: "React 19 (Vite+, TanStack Router and Query)", value: "react" },
      { name: "Angular 22 (Angular CLI, Signal Forms)", value: "angular" },
    ],
  });
}

export async function askDirectory(projectName: string): Promise<string> {
  return input({ message: "Target directory:", default: projectName });
}

export async function askSchemaLibrary(): Promise<SchemaLib> {
  return select<SchemaLib>({
    message: "Schema library:",
    default: "zod",
    choices: [
      { name: "Zod — default", value: "zod" },
      { name: "Effect Schema", value: "effect" },
    ],
  });
}

export async function askDatabase(): Promise<DbEngine> {
  return select<DbEngine>({
    message: "Database:",
    default: "sqlite",
    choices: [
      { name: "SQLite — default", value: "sqlite" },
      { name: "PostgreSQL", value: "postgres" },
    ],
  });
}

export async function askAdapter(): Promise<Adapter> {
  return select<Adapter>({
    message: "Server adapter:",
    default: "fastify",
    choices: [
      { name: "Fastify — default", value: "fastify" },
      { name: "Node", value: "node" },
    ],
  });
}

export async function resolveAdapter(
  adapter: Adapter | undefined,
  interactive: boolean,
  prompt: () => Promise<Adapter> = askAdapter,
): Promise<Adapter> {
  if (adapter !== undefined) return adapter;
  if (!interactive) return "fastify";
  return prompt();
}

export async function askStyling(): Promise<StyleChoice> {
  return select<StyleChoice>({
    message: "Styling:",
    default: "scss",
    choices: [
      { name: "SCSS — default", value: "scss" },
      { name: "Tailwind CSS", value: "tailwind" },
      { name: "SCSS and Tailwind CSS", value: "both" },
    ],
  });
}

export async function confirmNonEmpty(targetDir: string): Promise<boolean> {
  return confirm({
    message: `Target directory ${targetDir} is not empty. Scaffold into it anyway?`,
    default: false,
  });
}
