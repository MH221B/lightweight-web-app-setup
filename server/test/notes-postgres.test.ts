import { beforeAll, describe, expect, spyOn, test } from "bun:test";
import net from "node:net";
import type { Server } from "node:http";
import { createApp } from "@server/app";
import { createDb, migrateDb } from "@server/variants/postgres/db";
import { NotesModule } from "@server/variants/postgres/notes/notes.module";
import { notes } from "@server/variants/postgres/notes/schema";
import {
  installSuiteCleanup,
  openTestDatabase,
  postgresCapability,
  type TestDatabase,
} from "./test-database";

const { databaseUrl, required, canProvision } = await postgresCapability();

describe.skipIf(!canProvision)("notes api (postgres)", () => {
  let database: TestDatabase;
  let db: Awaited<ReturnType<typeof createDb>>;
  let app: Awaited<ReturnType<typeof createApp>>;

  beforeAll(async () => {
    const opened = await openTestDatabase(databaseUrl, required);
    if (!opened) throw new Error("DATABASE_URL role lost CREATEDB after the capability check");
    database = opened;
    db = await createDb(database.url);
    await migrateDb(db);
    await migrateDb(db);
    await db.delete(notes);
    app = await createApp(db, { serveClient: false, notesModule: NotesModule });
  });

  installSuiteCleanup(
    () => database,
    () => [
      async () => {
        if (app) await app.close();
      },
      async () => {
        if (db) await db.$client.end({ timeout: 5 });
      },
    ],
  );

  const request = async (
    url: string,
    options: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ) => {
    const response = await app.inject({
      url,
      method: options.method === "POST" ? "POST" : "GET",
      headers: options.headers,
      payload: options.body,
    });
    return { status: response.statusCode, json: () => response.json() };
  };

  const postJson = (body: unknown) => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  async function listeningPort(): Promise<number> {
    const server = app.getHttpServer() as Server;
    if (!server.listening) await app.listen(0, "127.0.0.1");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing server address");
    return address.port;
  }

  function chunkedBody(text: string, parts = 1): string[] {
    const size = Math.ceil(text.length / parts);
    const chunks: string[] = [];
    for (let index = 0; index < text.length; index += size) {
      const piece = text.slice(index, index + size);
      chunks.push(`${piece.length.toString(16)}\r\n${piece}\r\n`);
    }
    chunks.push("0\r\n\r\n");
    return chunks;
  }

  function decodeChunked(text: string): string {
    let decoded = "";
    let index = 0;
    for (;;) {
      const lineEnd = text.indexOf("\r\n", index);
      if (lineEnd < 0) return decoded;
      const size = Number.parseInt(text.slice(index, lineEnd), 16);
      if (!Number.isFinite(size) || size === 0) return decoded;
      decoded += text.slice(lineEnd + 2, lineEnd + 2 + size);
      index = lineEnd + 2 + size + 2;
    }
  }

  async function rawPost(
    port: number,
    headers: string[],
    chunks: string[],
    gap = 0,
  ): Promise<{ status: number; body: unknown }> {
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host: "127.0.0.1", port }, async () => {
        socket.write(
          [
            "POST /api/notes HTTP/1.1",
            "Host: 127.0.0.1",
            "Content-Type: application/json",
            "Connection: close",
            ...headers,
            "",
            "",
          ].join("\r\n"),
        );
        for (const chunk of chunks) {
          if (socket.destroyed) break;
          socket.write(chunk);
          if (gap) await new Promise((done) => setTimeout(done, gap));
        }
      });
      let data = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => (data += chunk));
      socket.on("error", reject);
      socket.on("close", () => {
        const [head, ...rest] = data.split("\r\n\r\n");
        const status = Number(head?.split(" ")[1]);
        const raw = rest.join("\r\n\r\n").trim();
        const body = head?.toLowerCase().includes("transfer-encoding: chunked")
          ? decodeChunked(raw)
          : raw;
        resolve({ status, body: body ? JSON.parse(body) : null });
      });
    });
  }

  test("creates a note and returns it in the list", async () => {
    const empty = await request("/api/notes");
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ notes: [] });

    const created = await request("/api/notes", postJson({ text: "  hello  " }));
    expect(created.status).toBe(201);

    const createdBody = await created.json();
    expect(createdBody.note.text).toBe("hello");
    expect(typeof createdBody.note.id).toBe("number");
    expect(typeof createdBody.note.createdAt).toBe("string");

    const listed = await request("/api/notes");
    expect(listed.status).toBe(200);

    const listedBody = await listed.json();
    expect(listedBody.notes).toHaveLength(1);
    expect(listedBody.notes[0].text).toBe("hello");
    expect(listedBody.notes[0].id).toBe(createdBody.note.id);
  });

  test("rejects whitespace-only text", async () => {
    const res = await request("/api/notes", postJson({ text: "   " }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Note text must be 1-200 characters",
    });
  });

  test("rejects text longer than 200 characters", async () => {
    const res = await request("/api/notes", postJson({ text: "x".repeat(201) }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Note text must be 1-200 characters",
    });
  });

  test("rejects malformed JSON", async () => {
    const res = await request("/api/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid JSON body" });
  });

  test("returns 413 for bodies over the limit", async () => {
    const res = await request("/api/notes", postJson({ text: "x".repeat(1_200_000) }));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "Payload too large" });
  });

  test("returns JSON 404 for API misses", async () => {
    for (const path of ["/api", "/api/unknown"]) {
      const res = await request(path);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "Not found" });
    }
  });

  test("rejects missing and non-string text", async () => {
    for (const body of [{}, { text: null }, { text: 42 }, { text: [] }]) {
      const res = await request("/api/notes", postJson(body));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "Note text must be 1-200 characters" });
    }
  });

  test("returns 503 for storage failures", async () => {
    const brokenDb = await createDb(database.url);
    const brokenApp = await createApp(brokenDb, {
      serveClient: false,
      notesModule: NotesModule,
    });
    await brokenDb.$client.end({ timeout: 5 });
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      const list = await brokenApp.inject({ method: "GET", url: "/api/notes" });
      const create = await brokenApp.inject({
        method: "POST",
        url: "/api/notes",
        headers: { "content-type": "application/json" },
        payload: JSON.stringify({ text: "hello" }),
      });
      for (const response of [list, create]) {
        expect(response.statusCode).toBe(503);
        expect(response.json()).toEqual({ error: "Notes are unavailable" });
      }
    } finally {
      log.mockRestore();
      await brokenApp.close();
    }
  });

  test("browser API uses actual Nest routes and preserves errors", async () => {
    await app.listen(0, "127.0.0.1");
    const address = app.getHttpServer().address();
    if (!address || typeof address === "string") throw new Error("Missing server address");
    const original = Object.getOwnPropertyDescriptor(globalThis, "location");
    Object.defineProperty(globalThis, "location", {
      configurable: true,
      value: { origin: `http://127.0.0.1:${address.port}` },
    });
    try {
      const { createNote, fetchNotes } = await import("../../shared/api");
      const note = await createNote("  typed client  ");
      expect(note.text).toBe("typed client");
      expect((await fetchNotes()).some((item) => item.id === note.id)).toBe(true);
      await createNote(" ").then(
        () => {
          throw new Error("Expected invalid note to be rejected");
        },
        (error: unknown) =>
          expect(error).toHaveProperty("message", "Note text must be 1-200 characters"),
      );
    } finally {
      if (original) Object.defineProperty(globalThis, "location", original);
      else Reflect.deleteProperty(globalThis, "location");
    }
  });

  test("empty JSON parity across real HTTP framings", async () => {
    const port = await listeningPort();
    const empty = "0\r\n\r\n";
    for (const [name, headers, chunks] of [
      ["content-length 0", ["Content-Length: 0"], []],
      ["chunked empty", ["Transfer-Encoding: chunked"], [empty]],
      [
        "chunked empty with charset",
        ["Transfer-Encoding: chunked", "Content-Type: application/json; charset=utf-8"],
        [empty],
      ],
      ["chunked empty with trailers", ["Transfer-Encoding: chunked"], ["0\r\nX-Probe: 1\r\n\r\n"]],
    ] as const) {
      const response = await rawPost(port, [...headers], [...chunks]);
      expect({ name, ...response }).toEqual({
        name,
        status: 400,
        body: { error: "Request failed (400)" },
      });
    }

    const streamed = await rawPost(
      port,
      ["Transfer-Encoding: chunked"],
      chunkedBody(JSON.stringify({ text: "streamed note" }), 2),
      10,
    );
    expect(streamed.status).toBe(201);
    expect(streamed.body).toHaveProperty("note.text", "streamed note");

    const invalid = await rawPost(port, ["Transfer-Encoding: chunked"], chunkedBody("{not json"));
    expect(invalid).toEqual({ status: 400, body: { error: "Invalid JSON body" } });

    const validation = await rawPost(
      port,
      ["Transfer-Encoding: chunked"],
      chunkedBody(JSON.stringify({ text: "   " })),
    );
    expect(validation).toEqual({
      status: 400,
      body: { error: "Note text must be 1-200 characters" },
    });
  });
});
