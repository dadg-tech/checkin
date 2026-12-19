import { t } from '../lib/i18n.ts';
import type { RecordAuthor } from "@shared/types";
import { useGarageAccess } from "../lib/garage-access.tsx";

export function RecordByline({ author }: { author?: RecordAuthor }) {
  const { userId } = useGarageAccess();
  if (!author || author.id === userId) return null;
  const name = author.displayName.trim() || t("RecordByline.familyMember");
  return <span className="record-byline">{t("RecordByline.recordedBy")} {name}</span>;
}
