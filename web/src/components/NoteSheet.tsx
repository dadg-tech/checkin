import "../styles/records.css";
import "../styles/secondary.css";
import type { CarNote } from "@shared/types";
import { useCarScope } from "../lib/car-scope.ts";
import { t } from "../lib/i18n.ts";

export function NoteSheet({ note }: { note: CarNote }) {
  const { api } = useCarScope();
  return <div>
    {note.text && <p className="compose-details home-note-text">{note.text}</p>}
    {note.fileName && (
      note.mimeType.startsWith("image/")
        ? <figure className="operation-receipt">
          <a href={api.noteFileUrl(note.id) + "?download=1"} download={note.fileName}>
            <img src={api.noteFileUrl(note.id)} alt={note.fileName} />
          </a>
        </figure>
        : <a className="compose-document" href={api.noteFileUrl(note.id)} download={note.fileName}>
          {t("Home.download")} · {note.fileName}
        </a>
    )}
  </div>;
}
