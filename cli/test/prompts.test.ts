import { expect, mock, test } from "bun:test";

test("prompts offer their documented defaults and choices", async () => {
  const captured: Record<string, Record<string, unknown>> = {};
  await mock.module("@inquirer/prompts", () => ({
    select: async (config: Record<string, unknown>) => {
      captured[String(config["message"])] = config;
      const choices = config["choices"] as Array<{ value: string }> | undefined;
      return choices?.[0]?.value ?? "";
    },
    input: async () => "",
    confirm: async () => false,
  }));

  const { askAdapter, askDatabase, askErrorStrategy, askStyling } =
    await import("../src/prompts.ts");
  await askDatabase();
  await askAdapter();
  await askErrorStrategy();
  await askStyling("react");
  const reactStyling = captured["Styling:"] ?? {};
  await askStyling("angular");

  const database = captured["Database:"] ?? {};
  expect(database["default"]).toBe("sqlite");
  const databaseChoices = database["choices"] as Array<{ name: string; value: string }>;
  expect(databaseChoices.map((choice) => choice.value)).toEqual(["sqlite", "postgres"]);
  expect(databaseChoices[0]?.name).toContain("SQLite");
  expect(databaseChoices[0]?.name).toContain("default");
  expect(databaseChoices[1]?.name).toContain("PostgreSQL");

  const adapter = captured["Server adapter:"] ?? {};
  expect(adapter["default"]).toBe("fastify");
  const adapterChoices = adapter["choices"] as Array<{ name: string; value: string }>;
  expect(adapterChoices.map((choice) => choice.value)).toEqual(["fastify", "node"]);
  expect(adapterChoices[0]?.name).toContain("Fastify");
  expect(adapterChoices[0]?.name).toContain("default");
  expect(adapterChoices[1]?.name).toContain("Node");

  const errorStrategy = captured["Error handling:"] ?? {};
  expect(errorStrategy["default"]).toBe("effect");
  const errorChoices = errorStrategy["choices"] as Array<{ name: string; value: string }>;
  expect(errorChoices.map((choice) => choice.value)).toEqual(["effect", "plain"]);
  expect(errorChoices[0]?.name).toContain("Effect");
  expect(errorChoices[0]?.name).toContain("default");
  expect(errorChoices[1]?.name).toContain("Plain");

  expect(reactStyling["default"]).toBe("both");
  const reactChoices = reactStyling["choices"] as Array<{ name: string; value: string }>;
  expect(reactChoices.map((choice) => choice.value)).toEqual(["both", "tailwind", "scss"]);
  expect(reactChoices[0]?.name).toContain("default");
  expect(reactChoices[0]?.name).toContain("shadcn/ui");

  const styling = captured["Styling:"] ?? {};
  expect(styling["default"]).toBe("scss");
  const stylingChoices = styling["choices"] as Array<{ name: string; value: string }>;
  expect(stylingChoices.map((choice) => choice.value)).toEqual(["scss", "tailwind", "both"]);
  expect(stylingChoices[0]?.name).toContain("SCSS");
  expect(stylingChoices[0]?.name).toContain("default");
  expect(stylingChoices[1]?.name).toContain("Tailwind");
  expect(stylingChoices[2]?.name).toContain("Tailwind");
  mock.restore();
});

test("adapter resolver applies the flag and interactive defaults without prompting", async () => {
  const { resolveAdapter } = await import("../src/prompts.ts");
  let prompts = 0;
  const prompt = async () => {
    prompts += 1;
    return "node" as const;
  };

  expect(await resolveAdapter(undefined, false, prompt)).toBe("fastify");
  expect(prompts).toBe(0);
  expect(await resolveAdapter("node", false, prompt)).toBe("node");
  expect(prompts).toBe(0);
  expect(await resolveAdapter("fastify", true, prompt)).toBe("fastify");
  expect(prompts).toBe(0);
  expect(await resolveAdapter(undefined, true, prompt)).toBe("node");
  expect(prompts).toBe(1);
});

test("error-strategy resolver applies the flag and Effect default without prompting", async () => {
  const { resolveErrorStrategy } = await import("../src/prompts.ts");
  let prompts = 0;
  const prompt = async () => {
    prompts += 1;
    return "plain" as const;
  };

  expect(await resolveErrorStrategy(undefined, false, prompt)).toBe("effect");
  expect(prompts).toBe(0);
  expect(await resolveErrorStrategy("plain", false, prompt)).toBe("plain");
  expect(prompts).toBe(0);
  expect(await resolveErrorStrategy("effect", true, prompt)).toBe("effect");
  expect(prompts).toBe(0);
  expect(await resolveErrorStrategy(undefined, true, prompt)).toBe("plain");
  expect(prompts).toBe(1);
});
