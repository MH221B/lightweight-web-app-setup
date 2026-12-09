import { Controller, Inject } from "@nestjs/common";
import { Implement, implement } from "@orpc/nest";
import { notesContract } from "@shared/notes.contract";
import { NotesStorageError, notesUnavailableError } from "@server/notes/notes.errors";
import { NotesService } from "@server/notes/notes.service";

@Controller()
export class NotesController {
  constructor(@Inject(NotesService) private readonly notesService: NotesService) {}

  @Implement(notesContract.list)
  list() {
    return implement(notesContract.list).handler(async () => {
      const notes = await this.run(() => this.notesService.list());
      return { notes };
    });
  }

  @Implement(notesContract.create)
  create() {
    return implement(notesContract.create).handler(async ({ input }) => {
      const note = await this.run(() => this.notesService.create(input.text));
      return { note };
    });
  }

  private async run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof NotesStorageError) throw notesUnavailableError(error);
      throw error;
    }
  }
}
