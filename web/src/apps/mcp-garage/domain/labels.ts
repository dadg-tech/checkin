export const labels: Readonly<Record<string, string>> = {
  fuel: "Топливо",
  service: "Обслуживание",
  wash: "Мойка",
  parking: "Парковка",
  insurance: "Страхование",
  tires: "Шины",
  other: "Другое",
};
export const statusLabel: Readonly<Record<string, string>> = {
  overdue: "Срок прошёл",
  due_soon: "Скоро",
  ok: "По плану",
};
export const categoryOptions = Object.entries(labels);
export const tankLabels: Readonly<Record<string, string>> = {
  full: "Полный бак",
  partial: "Частичная заправка",
  unknown: "Неизвестно",
};
export const fieldLabels: Readonly<Record<string, string>> = {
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
};
export const importStatusLabels: Readonly<Record<string, string>> = {
  preview: "Предпросмотр",
  committed: "Записан",
  rolled_back: "Откачен",
  expired: "Истёк",
};
export const rowStatusLabels: Readonly<Record<string, string>> = {
  ready: "К записи",
  possible: "Возможный дубль",
  duplicate: "Дубль",
  invalid: "Ошибка",
  created: "Создан",
  skipped: "Пропущен",
  error: "Ошибка",
  rolled_back: "Откачен",
};
export const matchReasonLabels: Readonly<Record<string, string>> = {
  sameFields: "совпадают все поля",
  sameDateAndAmount: "совпадают дата и сумма",
  externalTransactionId: "совпадает ID операции",
};

export function labelFor(key: string | undefined) {
  return (
    fieldLabels[String(key)] || String(key).replace(/([a-z])([A-Z])/g, "$1 $2")
  );
}

export function categoryLabel(c: unknown) {
  return labels[String(c)] || String(c || "Другое");
}

export function isSecretKey(key: string) {
  return /token|secret|password|filepath|uploadurl/i.test(key);
}
