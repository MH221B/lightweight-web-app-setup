import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createNote, fetchNotes } from "@shared/api";
import { NOTE_MAX_LENGTH } from "@shared/notes.contract";

export const Route = createFileRoute("/")({
  component: NotesPage,
});

const notesQueryKey = ["notes"] as const;

function NotesPage() {
  const queryClient = useQueryClient();
  const [text, setText] = useState("");

  const notes = useQuery({
    queryKey: notesQueryKey,
    queryFn: fetchNotes,
  });

  const create = useMutation({
    mutationFn: createNote,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: notesQueryKey });
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = text.trim();
    if (!value) return;

    create.mutate(value, {
      onSuccess: () => setText(""),
    });
  }

  return (
    <section className="panel mt-4 rounded-lg border border-border bg-card p-4">
      <h2 className="mb-3 text-xl font-semibold">Notes</h2>

      <form
        className="note-form grid grid-cols-1 items-end gap-2 min-[40rem]:grid-cols-[minmax(0,1fr)_auto]"
        onSubmit={submit}
      >
        <Label className="min-[40rem]:col-span-2" htmlFor="note">
          New note
        </Label>
        <Input
          id="note"
          name="note"
          value={text}
          onChange={(event) => setText(event.target.value)}
          minLength={1}
          maxLength={NOTE_MAX_LENGTH}
          required
        />
        <Button type="submit" disabled={create.isPending} focusableWhenDisabled>
          {create.isPending ? "Saving..." : "Add note"}
        </Button>
      </form>

      {create.isError ? (
        <p className="status status--error mt-3 text-sm text-destructive" role="alert">
          {create.error.message}
        </p>
      ) : null}

      {notes.isPending ? (
        <p className="status mt-3 text-sm text-muted-foreground">Loading notes...</p>
      ) : null}
      {notes.isError ? (
        <p className="status status--error mt-3 text-sm text-destructive" role="alert">
          {notes.error.message}
        </p>
      ) : null}
      {notes.data?.length === 0 ? (
        <p className="status mt-3 text-sm text-muted-foreground">No notes yet.</p>
      ) : null}

      <ul className="note-list mt-4 grid list-none gap-2 p-0">
        {notes.data?.map((note) => (
          <li
            className="note rounded-lg border border-border border-l-[3px] border-l-primary bg-background px-3 py-2 [overflow-wrap:anywhere]"
            key={note.id}
          >
            {note.text}
          </li>
        ))}
      </ul>
    </section>
  );
}
