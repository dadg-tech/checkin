package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

type payDuration struct {
	Kind  string `json:"kind"`
	Unit  string `json:"unit"`
	Count int    `json:"count"`
}

type payPlan struct {
	ID       string                     `json:"id"`
	AppID    string                     `json:"app_id"`
	Features map[string]json.RawMessage `json:"features"`
}

type payPrice struct {
	ID       string      `json:"id"`
	PlanID   string      `json:"plan_version_id"`
	Amount   int64       `json:"amount"`
	Currency string      `json:"currency"`
	Duration payDuration `json:"duration"`
}

type payCatalog struct {
	Enabled        bool       `json:"checkout_enabled"`
	SandboxRenewal bool       `json:"auto_renew_supported"`
	Prices         []payPrice `json:"prices"`
	Plans          []payPlan  `json:"plans"`
	Trials         []struct {
		ID       string      `json:"id"`
		PlanID   string      `json:"plan_version_id"`
		Duration payDuration `json:"duration"`
	} `json:"trial_policies"`
}

func (p *DADGPay) payCatalog(ctx context.Context) (payCatalog, error) {
	var catalog payCatalog
	status, err := p.request(ctx, http.MethodGet, "/api/v1/catalog", "", nil, &catalog)
	if err != nil || status != http.StatusOK {
		return payCatalog{}, errors.New("Pay catalog unavailable")
	}
	return catalog, nil
}

type billingOffer struct {
	priceID       string
	CheckoutScope string      `json:"checkoutScope"`
	PriceKopecks  int64       `json:"priceKopecks"`
	Duration      payDuration `json:"duration"`
}

func (d payDuration) supported() bool {
	if d.Count <= 0 {
		return false
	}
	return d.Unit == "day" && d.Count <= 3660 && (d.Kind == "calendar" || d.Kind == "fixed") ||
		d.Kind == "calendar" && (d.Unit == "month" && d.Count <= 120 || d.Unit == "year" && d.Count <= 10)
}

func (c payCatalog) proPlan(id string) bool {
	for _, plan := range c.Plans {
		if id != "" && plan.ID == id && plan.AppID == "checkin" &&
			string(plan.Features["checkin.premium"]) == "true" &&
			string(plan.Features["checkin.max_cars"]) == "5" &&
			string(plan.Features["checkin.analytics"]) == "true" {
			return true
		}
	}
	return false
}

func (p *DADGPay) subscriptionOffers(c payCatalog, userID domain.UserID, link store.BillingLink) ([]billingOffer, *payDuration) {
	var planID string
	for _, price := range c.Prices {
		if p.priceID != "" && price.ID == p.priceID && price.ID != p.reviewPriceID && c.proPlan(price.PlanID) {
			planID = price.PlanID
			break
		}
	}
	var trial *payDuration
	for _, policy := range c.Trials {
		if p.policyID != "" && policy.ID == p.policyID && policy.Duration.supported() && c.proPlan(policy.PlanID) &&
			(p.priceID == "" || policy.PlanID == planID) {
			trial = &policy.Duration
			break
		}
	}
	if !c.Enabled || planID == "" {
		return nil, trial
	}
	var offers []billingOffer
	for _, price := range c.Prices {
		if price.PlanID != planID || price.ID == "" || price.ID == p.reviewPriceID || price.Currency != "RUB" ||
			price.Amount <= 0 || price.Amount > 1<<53-1 || !price.Duration.supported() {
			continue
		}
		d := price.Duration
		if price.ID != p.priceID && !(d.Unit == "day" && (d.Count == 30 || d.Count == 365) ||
			d.Unit == "month" && (d.Count == 1 || d.Count == 12) || d.Unit == "year" && d.Count == 1) {
			continue
		}
		offer := billingOffer{priceID: price.ID, CheckoutScope: p.checkoutScope(userID, link, price.ID), PriceKopecks: price.Amount, Duration: d}
		if price.ID == p.priceID {
			offers = append([]billingOffer{offer}, offers...)
		} else {
			offers = append(offers, offer)
		}
	}
	return offers, trial
}
