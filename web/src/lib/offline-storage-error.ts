export const OFFLINE_STORAGE_UNAVAILABLE_MESSAGE =
  "Не удалось сохранить на устройстве: локальное хранилище браузера недоступно. Попробуйте снова при подключении к сети.";

export class OfflineStorageUnavailableError extends Error {
  constructor(message = OFFLINE_STORAGE_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = "OfflineStorageUnavailableError";
  }
}
