import "../styles/records.css";
import CarHistory from "../components/CarHistory.tsx";
import { displayCarName } from "../lib/car-name.ts";
import { useMobile } from "./context.ts";

export default function VehicleHistory() {
  const { car, back, journalOrigin, expenses, sheets, forms, canAddExpense, openExpense } = useMobile();
  return <CarHistory car={car} carName={displayCarName(car.name)} onBack={back} fromVehicle={journalOrigin === "garage"}
    onEditExpense={expenses.handleOpenEditExpense} onOpenServiceLog={sheets.handleOpenServiceLog}
    onOpenIssue={forms.serviceControls.onOpenIssue} onAddExpense={canAddExpense ? () => openExpense() : undefined} />;
}
