import { useState } from "react";
import { useSessionQuery } from "../../lib/queries.ts";
import type { PartsTab } from "../../lib/shop-links.ts";
import { PartsCatalog, usePartsDepartureGuard } from "./PartsApp.tsx";
import "../../components/ownership/OwnershipSheet.css";
import "./PartsApp.css";

export default function WorkspaceParts() {
  const { data } = useSessionQuery();
  const [tab, setTab] = useState<PartsTab>("parts");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  usePartsDepartureGuard(dirty || busy);
  return <div className="parts-app min-w-0">
    <PartsCatalog tab={tab} onTabChange={setTab} cpaTemplate={data?.shopLinks?.kolesaDaromCpaTemplate}
      installationEvents={{ onDirty: setDirty, onBusy: setBusy }} />
  </div>;
}
