import { useGarageAccess } from "../lib/garage-access.tsx";
import { driveInPrice, SubscribeLink } from "./TelegramLink.tsx";

export function AccessBanner() {
  const { readOnly, editor, canSubscribe, onRefresh, refreshing, refreshMessage, onDismissCheckoutError } = useGarageAccess();
  if (onDismissCheckoutError) return (
    <section className="access-banner" role="alert">
      <p>Оформление подписки временно недоступно. Если вы уже оплатили, проверьте доступ через «DriveIn Club» в профиле.</p>
      <div className="access-banner-actions">
        <button type="button" className="access-banner-btn" onClick={onDismissCheckoutError}>Понятно</button>
      </div>
    </section>
  );
  if (!readOnly) return null;
  return (
    <section className="access-banner" role="status">
      <p>
        {editor
          ? "Гараж владельца сейчас только для просмотра. Новые записи недоступны, пока владелец не продлит доступ."
          : <>Доступны просмотр, сохранение сервисной книжки в PDF и скачивание расходов таблицей. Для записи вернитесь в DADG Garage и проверьте доступ.
            {canSubscribe && ` ${driveInPrice}`}</>}
      </p>
      <div className="access-banner-actions">
        {!editor && canSubscribe ? (
          <SubscribeLink className="access-banner-btn">Продлить подписку</SubscribeLink>
        ) : null}
        <button type="button" className="access-banner-btn" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? "Проверяем…" : "Проверить доступ"}
        </button>
      </div>
      {refreshMessage && !editor && <p>{refreshMessage}</p>}
    </section>
  );
}
