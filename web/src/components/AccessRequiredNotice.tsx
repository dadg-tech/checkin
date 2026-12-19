import { Icon } from "./Icons.tsx";
import { driveInPrice, SubscribeLink } from "./TelegramLink.tsx";

export function AccessRequiredNotice({ canSubscribe, onCheck }: { canSubscribe?: boolean; onCheck?: () => void }) {
  return (
    <div className="auth-notice" role="alert">
      <strong>Доступ к гаражу</strong>
      {canSubscribe
        ? "Войдите по приглашению или оформите подписку через Tribute. После оплаты вступите в закрытый канал обновлений DADG Garage с этого аккаунта Telegram и проверьте доступ."
        : "Вход по приглашению. Если подписка уже есть, вступите в закрытый канал DADG Garage по полученной ссылке и проверьте доступ с того же аккаунта Telegram."}
      {canSubscribe && ` ${driveInPrice}`}
      {canSubscribe && <SubscribeLink className="access-subscribe">Оформить подписку <Icon name="forward" size={16} /></SubscribeLink>}
      {onCheck && <button type="button" className="auth-secondary-btn" onClick={onCheck}>Проверить доступ</button>}
    </div>
  );
}
