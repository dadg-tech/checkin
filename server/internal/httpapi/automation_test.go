package httpapi_test

import (
	"fmt"
	"net/http"
	"testing"
)

func TestBankNoticeHookNotifiesOwnerOnce(t *testing.T) {
	t.Parallel()
	notifier := &inboundNotifierStub{}
	garage, _ := openInboundGarage(t, notifier)
	api := garage.handler
	owner := devLogin(t, api)
	car := listCars(t, api, owner)[0]
	token := issueAutomationTokenFor(t, api, owner, car.ID, "notice")
	body := fmt.Sprintf(`{"text":%q}`, "Покупка, карта *0000. 2350,40 RUB. TATNEFT. Доступно 9000,07 RUB")
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/bank-notice", body, token), http.StatusCreated)
	if notifier.count() != 1 {
		t.Fatalf("notifications = %d, want 1", notifier.count())
	}
	call := notifier.calls[0]
	if call.chatID != ownerID || call.carID != car.ID || call.name != car.Name || call.draft.SourceLabel != "Уведомление банка" {
		t.Fatalf("notification = %+v", call)
	}
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/bank-notice", body, token), http.StatusOK)
	if notifier.count() != 1 {
		t.Fatalf("duplicate notification = %d", notifier.count())
	}
}
