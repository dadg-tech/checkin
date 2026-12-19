import { useState } from "react";
import { createRoot } from "react-dom/client";
import { PartFitment } from "../../src/components/ownership/PartFitment.tsx";
import type { PartsCatalog } from "../../src/lib/parts-catalog.ts";

const position = { zone: "brakes", name: "Диск", side: "left", axle: "front" } as const;
const vehicle = {
  document: "Тестовая карта комплектации", model: "A1", trim: "Standard", productionDate: "2021-05-01", options: { ABS: true },
};
const catalog: PartsCatalog = {
  async search(query, signal) {
    // Simulate a provider that ignores cancellation and still sends a response.
    const response = await fetch("/catalog", { method: "POST", body: JSON.stringify(query) });
    const data = await response.json();
    if (signal.aborted) document.body.dataset.lateResponse = "true";
    if (!response.ok) throw new Error(data.message);
    return data;
  },
};

function Fixture() {
  const [id, setId] = useState(1);
  const current = {
    ...position, id: String(id), serviceLogId: id, doneDate: "2025-01-10", sku: `HISTORY-${id}`,
    purchaseUrl: "", amountKopecks: null, expenseId: null, odometerKm: 15000,
  };
  return <>
    <button onClick={() => setId(id + 1)}>Сменить машину</button>
    <PartFitment car={{ id, name: `Авто ${id}` }} position={position} catalog={catalog}
      history={{ current, distanceKm: 0, previous: [] }} logs={new Map()} onOpenServiceLog={() => {}}
      vehicle={vehicle} saved={[]} busy={false} onSave={() => {}} />
  </>;
}

createRoot(document.querySelector("main")!).render(<Fixture />);
