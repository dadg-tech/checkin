import type { RecordAuthor } from "@shared/types";
import { useGarageAccess } from "../lib/garage-access.tsx";

export function RecordByline({ author }: { author?: RecordAuthor }) {
  const { userId } = useGarageAccess();
  if (!author || author.id === userId) return null;
  const name = author.displayName.trim() || "участник семьи";
  return <span className="record-byline">Записал {name}</span>;
}
