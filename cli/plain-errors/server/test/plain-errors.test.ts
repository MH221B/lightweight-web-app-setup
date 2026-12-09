import { Module } from "@nestjs/common";
import { ImplementInterceptor, ORPC_MODULE_CONFIG_SYMBOL } from "@orpc/nest";
import { describe, expect, test } from "bun:test";
import { createApp } from "@server/app";
import { NotesController } from "@server/notes/notes.controller";
import { NOTES_ORPC_CONFIG } from "@server/notes/notes.errors";
import { NotesService } from "@server/notes/notes.service";

const fakeNotesService = {
  async list(): Promise<never> {
    throw new Error("private failure");
  },
  async create(_text: string): Promise<never> {
    throw new Error("private failure");
  },
};

@Module({
  providers: [
    { provide: NotesService, useValue: fakeNotesService },
    ImplementInterceptor,
    { provide: ORPC_MODULE_CONFIG_SYMBOL, useValue: NOTES_ORPC_CONFIG },
  ],
  controllers: [NotesController],
})
class FailingNotesModule {}

describe("plain error handling", () => {
  test("returns a generic 500 for unexpected service failures", async () => {
    const app = await createApp({}, { serveClient: false, notesModule: FailingNotesModule });
    try {
      const list = await app.inject({ method: "GET", url: "/api/notes" });
      const create = await app.inject({
        method: "POST",
        url: "/api/notes",
        headers: { "content-type": "application/json" },
        payload: JSON.stringify({ text: "hello" }),
      });

      for (const response of [list, create]) {
        expect(response.statusCode).toBe(500);
        expect(response.json()).toEqual({ error: "Internal server error" });
        expect(response.body).not.toContain("private failure");
      }
    } finally {
      await app.close();
    }
  });
});
