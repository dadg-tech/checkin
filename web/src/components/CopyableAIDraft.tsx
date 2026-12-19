import { useState } from "react";
import { copyText } from "../lib/host-bridge.ts";

export function CopyableAIDraft({ label, text }: { label: string; text: string }) {
  const [status, setStatus] = useState("");
  return (
    <div className="maintenance-field">
      <textarea aria-label={label} readOnly rows={8} value={text} />
      <button type="button" className="section-action" onClick={async () => {
        setStatus(await copyText(text) ? "Скопировано" : "Выделите текст и скопируйте вручную.");
      }}>Скопировать</button>
      <small role="status">{status}</small>
    </div>
  );
}
