import { localizedLabels, t } from "./locale";

export const labels = localizedLabels({
  fuel: "Топливо",
  service: "Обслуживание",
  wash: "Мойка",
  parking: "Парковка",
  insurance: "Страхование",
  tires: "Шины",
  other: "Другое",
}, {
  fuel: "Fuel",
  service: "Service",
  wash: "Car wash",
  parking: "Parking",
  insurance: "Insurance",
  tires: "Tires",
  other: "Other",
});
export const statusLabel = localizedLabels({
  overdue: "Срок прошёл",
  due_soon: "Скоро",
  ok: "По плану",
}, {
  overdue: "Overdue",
  due_soon: "Due soon",
  ok: "On schedule",
});
export const categoryOptions = () => Object.entries(labels());
export const tankLabels = localizedLabels({
  full: "Полный бак",
  partial: "Частичная заправка",
  unknown: "Неизвестно",
}, {
  full: "Full tank",
  partial: "Partial fill",
  unknown: "Unknown",
});
export const fieldLabels = localizedLabels({
  vin: "VIN",
  plate: "Госномер",
  engine: "Двигатель",
  engineNumber: "Номер двигателя",
  trim: "Комплектация",
  color: "Цвет",
  productionDate: "Дата производства",
  country: "Страна происхождения",
  purchaseDate: "Дата покупки",
  purchasePriceKopecks: "Стоимость покупки",
  purchasePrice: "Стоимость покупки",
  initialOdometerKm: "Начальный пробег",
  receivedDate: "Дата получения",
  ownership: "Владение и покупка",
  insurancePolicies: "Страховые полисы",
  items: "Дополнительные сведения",
  company: "Страховая компания",
  policyNumber: "Номер полиса",
  kind: "Тип полиса",
  startDate: "Начало действия",
  endDate: "Окончание действия",
  premiumKopecks: "Стоимость полиса",
  notes: "Примечание",
  originalName: "Файл",
  contentType: "Тип файла",
  sizeBytes: "Размер",
  createdAt: "Добавлен",
  expenseId: "Расход",
  serviceLogId: "Работа",
  targetType: "Тип связи",
  targetId: "ID связи",
  deletedAt: "Удалён",
  odometerKm: "Пробег",
  recordedDate: "Дата записи",
  source: "Источник",
  title: "Название",
  date: "Дата",
  amountKopecks: "Сумма",
  comment: "Комментарий",
  status: "Статус",
}, {
  vin: "VIN",
  plate: "License plate",
  engine: "Engine",
  engineNumber: "Engine number",
  trim: "Trim",
  color: "Color",
  productionDate: "Production date",
  country: "Country of origin",
  purchaseDate: "Purchase date",
  purchasePriceKopecks: "Purchase price",
  purchasePrice: "Purchase price",
  initialOdometerKm: "Initial odometer",
  receivedDate: "Date received",
  ownership: "Purchase and ownership",
  insurancePolicies: "Insurance policies",
  items: "Additional details",
  company: "Insurer",
  policyNumber: "Policy number",
  kind: "Policy type",
  startDate: "Start date",
  endDate: "End date",
  premiumKopecks: "Premium",
  notes: "Note",
  originalName: "File",
  contentType: "File type",
  sizeBytes: "Size",
  createdAt: "Added",
  expenseId: "Expense",
  serviceLogId: "Service",
  targetType: "Link type",
  targetId: "Link ID",
  deletedAt: "Deleted",
  odometerKm: "Odometer",
  recordedDate: "Record date",
  source: "Source",
  title: "Title",
  date: "Date",
  amountKopecks: "Amount",
  comment: "Comment",
  status: "Status",
});
export const importStatusLabels = localizedLabels({
  preview: "Предпросмотр",
  committed: "Записан",
  rolled_back: "Отменён",
  expired: "Истёк",
}, {
  preview: "Preview",
  committed: "Imported",
  rolled_back: "Rolled back",
  expired: "Expired",
});
export const rowStatusLabels = localizedLabels({
  ready: "К записи",
  possible: "Возможный дубль",
  duplicate: "Дубль",
  invalid: "Ошибка",
  created: "Создан",
  skipped: "Пропущен",
  error: "Ошибка",
  rolled_back: "Отменён",
}, {
  ready: "Ready to import",
  possible: "Possible duplicate",
  duplicate: "Duplicate",
  invalid: "Error",
  created: "Created",
  skipped: "Skipped",
  error: "Error",
  rolled_back: "Rolled back",
});
export const matchReasonLabels = localizedLabels({
  sameFields: "совпадают все поля",
  sameDateAndAmount: "совпадают дата и сумма",
  externalTransactionId: "совпадает ID операции",
}, {
  sameFields: "all fields match",
  sameDateAndAmount: "date and amount match",
  externalTransactionId: "transaction ID matches",
});

export function labelFor(key: string | undefined) {
  return (
    fieldLabels()[String(key)] || String(key).replace(/([a-z])([A-Z])/g, "$1 $2")
  );
}

export function categoryLabel(c: unknown) {
  return labels()[String(c)] || String(c || t("Другое", "Other"));
}

export function isSecretKey(key: string) {
  return /token|secret|password|filepath|uploadurl/i.test(key);
}
