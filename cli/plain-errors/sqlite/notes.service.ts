import { Inject, Injectable } from "@nestjs/common";
import { desc } from "drizzle-orm";
import type { AppDatabase } from "@server/schema";
import { notes, type Note } from "@server/notes/schema";
import { NotesStorageError } from "@server/notes/notes.errors";

@Injectable()
export class NotesService {
  constructor(@Inject("DATABASE") private readonly db: AppDatabase) {}

  async list(): Promise<Note[]> {
    try {
      return this.db.select().from(notes).orderBy(desc(notes.id)).all();
    } catch (cause) {
      throw new NotesStorageError(cause);
    }
  }

  async create(text: string): Promise<Note> {
    try {
      const row = this.db
        .insert(notes)
        .values({ text, createdAt: new Date().toISOString() })
        .returning()
        .get();

      if (row === undefined) {
        throw new Error("Insert returned no row");
      }

      return row;
    } catch (cause) {
      throw new NotesStorageError(cause);
    }
  }
}
