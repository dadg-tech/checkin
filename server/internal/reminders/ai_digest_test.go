package reminders

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func TestAIDigestDelivery(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, kind, period string
		club, optIn        bool
		upstreamStatus     int
		quotaExhausted     bool
		wantCalls          int32
		wantInsight        bool
	}{
		{"weekly cached retry", "weekly", "2026-W51", true, true, 200, false, 1, true},
		{"monthly cached retry", "monthly", "2026-11", true, true, 200, false, 1, true},
		{"upstream failure", "weekly", "2026-W51", true, true, 502, false, 1, false},
		{"quota exhausted", "weekly", "2026-W51", true, true, 200, true, 0, false},
		{"opted out", "weekly", "2026-W51", true, false, 200, false, 0, false},
		{"non club", "weekly", "2026-W51", false, true, 200, false, 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			const summary = "Расход топлива вырос. Проверьте давление в шинах."
			ctx := t.Context()
			db := reminderStore(t)
			scope, car := activeCar(t, db, 101)
			whitelisted := 0
			if tc.club {
				whitelisted = 1
			}
			if _, err := db.DB.ExecContext(ctx, "UPDATE users SET whitelisted = ? WHERE id = ?", whitelisted, scope.UserID); err != nil {
				t.Fatal(err)
			}
			if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{AIInsights: &tc.optIn}); err != nil {
				t.Fatal(err)
			}
			for i, liters := range []int64{10000, 50000, 65000} {
				expense := domain.Expense{
					Date: []string{"2026-10-20", "2026-11-20", "2026-12-19"}[i], Category: domain.Fuel,
					Amount: 400000, LitersML: &liters, OdometerKm: new(int64(10000 + i*1000)), Source: domain.Manual, IsFullTank: true,
				}
				if _, _, err := car.CreateExpenseWithTemplate(ctx, expense, "", nil); err != nil {
					t.Fatal(err)
				}
			}
			now := time.Date(2026, 12, 20, 7, 0, 0, 0, time.UTC)
			if tc.quotaExhausted {
				ok, err := db.ReserveAIQuota(ctx, scope.UserID, scope.CarID, domain.AIQuotaText, "2026-12", 1, domain.Timestamp())
				if !ok || err != nil {
					t.Fatalf("reserve quota: %t, %v", ok, err)
				}
			}
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				var request struct {
					Store    *bool
					Messages []struct{ Content string }
				}
				var input ai.DigestInsightInput
				if err := json.NewDecoder(r.Body).Decode(&request); err != nil || len(request.Messages) != 2 ||
					request.Store == nil || *request.Store || json.Unmarshal([]byte(request.Messages[1].Content), &input) != nil {
					t.Error("unexpected AI request")
				} else if input.Kind != tc.kind || input.FuelAnomaly == nil || input.FuelAnomaly.IncreasePercent != 30 ||
					(tc.kind == "monthly" && len(input.CategoryChanges) != 1) {
					t.Errorf("unexpected input: %+v", input)
				}
				w.WriteHeader(tc.upstreamStatus)
				if tc.upstreamStatus == 200 {
					json.NewEncoder(w).Encode(map[string]any{
						"choices": []any{map[string]any{"message": map[string]string{"content": summary}}},
					})
				}
			}))
			defer upstream.Close()
			sender := &fakeSender{}
			if tc.wantInsight {
				sender.failChat = 101
			}
			svc, err := New(db, sender, "", func() time.Time { return now })
			if err != nil {
				t.Fatal(err)
			}
			svc.SetAI(ai.New(ai.Config{
				BaseURL: upstream.URL, AssistantModel: "test-model", TextMonthlyLimit: 1,
				Now: func() time.Time { return now },
			}, db, db))
			send := svc.sendWeeklyDigest
			if tc.kind == "monthly" {
				send = svc.sendMonthlyReport
			}
			if err := send(ctx, scope); (tc.wantInsight && !errors.Is(err, errSend)) || (!tc.wantInsight && err != nil) {
				t.Fatalf("first send: %v", err)
			}
			if tc.wantInsight {
				sender.failChat = 0
				if err := send(ctx, scope); err != nil || len(sender.sends) != 2 {
					t.Fatalf("retry: sends=%d, err=%v", len(sender.sends), err)
				}
			}
			if calls.Load() != tc.wantCalls || len(sender.sends) == 0 {
				t.Fatalf("provider calls=%d, sends=%d", calls.Load(), len(sender.sends))
			}
			for _, sent := range sender.sends {
				if strings.Contains(sent.text, summary) != tc.wantInsight {
					t.Errorf("unexpected report: %s", sent.text)
				}
			}
			cached, err := db.GetAIDigestInsight(ctx, scope.CarID, tc.kind, tc.period)
			wantCached := ""
			if tc.wantInsight {
				wantCached = summary
			}
			if err != nil || cached != wantCached {
				t.Errorf("cached summary=%q, err=%v", cached, err)
			}
		})
	}
}

func TestPaidDigestRenewsWithoutWebSession(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, _ := activeCar(t, db, 101)
	if _, err := db.EnsureDevGuest(ctx, 101, ""); err != nil {
		t.Fatal(err)
	}
	if err := db.LinkDADGIdentityWithLink(ctx, scope.UserID, "issuer", "subject", "link", 1); err != nil {
		t.Fatal(err)
	}
	if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{AIInsights: new(true)}); err != nil {
		t.Fatal(err)
	}
	if err := db.SaveAIDigestInsight(ctx, scope.CarID, "weekly", "period", "Cached paid insight"); err != nil {
		t.Fatal(err)
	}
	db.ConfigureDADGPay("issuer", func(ctx context.Context, userID domain.UserID) {
		rights := store.BillingRights{ValidUntil: time.Now().Add(time.Minute), Analytics: true}
		link := store.BillingLink{ID: "link", Generation: 1}
		if err := db.SaveDADGPaySnapshot(ctx, userID, "issuer", link, time.Now(), rights, new(int64(1))); err != nil {
			t.Error(err)
		}
	})
	svc, err := New(db, &fakeSender{}, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	svc.SetAI(ai.New(ai.Config{BaseURL: "http://127.0.0.1:1", AssistantModel: "test-model"}, db, db))
	if got := svc.digestInsight(ctx, scope, "weekly", "period", nil); !strings.Contains(got, "Cached paid insight") {
		t.Fatalf("scheduled digest did not use the renewed lease: %q", got)
	}
}
