export interface PickupSafetyCheck {
  id: string;
  label: string;
  hint: string;
}

export const pickupSafetyChecks = [
  { id: "fluids", label: "Уровень жидкостей проверен", hint: "Масло, антифриз, тормозная жидкость" },
  { id: "wheels", label: "Затяжка колёсных болтов проверена", hint: "Проверить ключом или уточнить момент у мастера" },
  { id: "old_parts", label: "Старые снятые детали показаны", hint: "Сфотографируйте снятые запчасти для истории" },
  { id: "cleanliness", label: "Кузов и салон без новых повреждений", hint: "ЛКП, диски, руль, сиденья" },
] as const satisfies readonly PickupSafetyCheck[];

export function buildPickupSummary(state: readonly { label: string; checked: boolean }[]) {
  const failedLabels = state.filter(item => !item.checked).map(item => item.label);
  return {
    completedCount: state.length - failedLabels.length,
    totalCount: state.length,
    allDone: failedLabels.length === 0,
    failedLabels,
    noteText: failedLabels.length ? ["Требуют проверки при приёмке после СТО", ...failedLabels.map(label => "• " + label)].join("\n") : "",
  };
}
