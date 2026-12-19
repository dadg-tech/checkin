package botchat

import (
	"strconv"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestInsuranceRenewCallbackOwnerOnly(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, garage, msg, shared, _ := setupFamilyBot(t)
	owner := garage.account.ForCar(domain.CarScope{UserID: garage.scope.UserID, CarID: shared.ID})
	policy, err := owner.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "Ингосстрах", PolicyNumber: "ОС-1", Kind: domain.InsuranceOSAGO,
		StartDate: "2026-01-10", EndDate: "2027-01-10",
	})
	if err != nil {
		t.Fatal(err)
	}
	data := callbackCarKey(shared.ID) + ":insurance:" + strconv.FormatInt(policy.ID, 10) + ":2027-01-10"
	unchanged := func() {
		t.Helper()
		policies, err := owner.InsurancePolicies(ctx)
		if err != nil || len(policies) != 1 || policies[0].EndDate != "2027-01-10" {
			t.Fatalf("policy = %+v, %v", policies, err)
		}
	}

	svc.HandleUpdate(ctx, callbackUpdate(811, 811, data))
	if len(msg.callbacks) == 0 || !strings.Contains(msg.callbacks[len(msg.callbacks)-1], "владел") {
		t.Fatalf("editor callback = %v", msg.callbacks)
	}
	unchanged()

	private, err := garage.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "РЕСО", PolicyNumber: "К-9", Kind: domain.InsuranceKASKO,
		StartDate: "2026-03-01", EndDate: "2027-03-01",
	})
	if err != nil {
		t.Fatal(err)
	}
	privateData := callbackCarKey(garage.scope.CarID) + ":insurance:" + strconv.FormatInt(private.ID, 10) + ":2027-03-01"
	svc.HandleUpdate(ctx, callbackUpdate(811, 811, privateData))
	if len(msg.callbacks) == 0 || !strings.Contains(msg.callbacks[len(msg.callbacks)-1], "недоступ") {
		t.Fatalf("foreign car callback = %v", msg.callbacks)
	}
	policies, err := garage.InsurancePolicies(ctx)
	if err != nil || len(policies) != 1 || policies[0].EndDate != "2027-03-01" {
		t.Fatalf("private policy = %+v, %v", policies, err)
	}

	svc.HandleUpdate(ctx, callbackUpdate(888, 888, data))
	unchanged()

	svc.HandleUpdate(ctx, callbackUpdate(777, 777, data))
	card := msg.lastMessage()
	if !strings.Contains(card.Text, "Полис продлён") || !strings.Contains(card.Text, "10 января 2028") || !strings.Contains(card.Text, "Ингосстрах") {
		t.Fatalf("owner confirmation = %q", card.Text)
	}
	if len(card.Buttons) == 0 || card.Buttons[0][0].Text != "Изменить в гараже" || !strings.Contains(card.Buttons[0][0].WebAppURL, "action=passport") {
		t.Fatalf("edit link = %+v", card.Buttons)
	}
	policies, err = owner.InsurancePolicies(ctx)
	if err != nil || policies[0].EndDate != "2028-01-10" || policies[0].StartDate != "2026-01-10" {
		t.Fatalf("renewed policy = %+v, %v", policies, err)
	}

	svc.HandleUpdate(ctx, callbackUpdate(777, 777, data))
	if !strings.Contains(msg.lastMessage().Text, "уже продлён") || !strings.Contains(msg.lastMessage().Text, "10 января 2028") {
		t.Fatalf("repeat = %q", msg.lastMessage().Text)
	}
	policies, err = owner.InsurancePolicies(ctx)
	if err != nil || policies[0].EndDate != "2028-01-10" {
		t.Fatalf("repeat changed the policy: %+v, %v", policies, err)
	}
}
