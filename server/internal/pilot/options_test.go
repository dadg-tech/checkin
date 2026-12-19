package pilot

import (
	"errors"
	"math"
	"slices"
	"testing"

	"checkin/server/internal/domain"
)

const quoteTime = "2027-01-02T09:00"

func TestBasketComparesDeliveredTotalsForEachAppointment(t *testing.T) {
	t.Parallel()
	needs := []Need{
		{Name: "Масло", Unit: "ml", Quantity: 5000, SupplyID: 7, FromStock: 1000},
		{Name: "Масляный фильтр", Unit: "pcs", Quantity: 1},
		{Name: "Салонный фильтр", Unit: "pcs", Quantity: 1, SupplyID: 8, FromStock: 1},
	}
	service := Partner{Kind: "service", ID: "s"}
	oil := Part{Index: 0, SKU: "oil-4", Price: 40001, Compatible: true, Original: true}
	filter := Part{Index: 1, SKU: "filter", Price: 20002, Compatible: true}
	original := Part{Index: 1, SKU: "filter-o", Price: 30000, Compatible: true, Original: true}
	first := Offer{ID: 1, Partner: Partner{Kind: "shop", ID: "a"}, Slot: "2027-01-02T10:00", Delivery: 10000, Parts: []Part{oil, filter, original}}
	second := Offer{ID: 2, Partner: Partner{Kind: "shop", ID: "b"}, Slot: "2027-01-02T10:55", Delivery: 5000, Parts: []Part{{Index: 1, SKU: "b", Compatible: true, Price: 17000}}}
	third := Offer{ID: 3, Partner: Partner{Kind: "shop", ID: "c"}, Slot: "2027-01-02T13:30", Delivery: 2000, Parts: []Part{{Index: 1, SKU: "c", Compatible: true, Price: 9000}}}
	r := Request{State: "open", Draft: Draft{Kind: "maintenance", Needs: needs}, Offers: []Offer{
		first, second, third,
		{ID: 4, Partner: service, Slot: "2027-01-02T11:00", Labor: 60000, Turnkey: 131000},
		{ID: 5, Partner: service, Slot: "2027-01-02T14:00", Labor: 63000},
	}}
	for _, o := range r.Offers {
		if err := ValidateOffer(r, o, quoteTime); err != nil {
			t.Fatal(err)
		}
	}
	actual := Options(r, quoteTime)
	if len(actual) != 5 {
		t.Fatalf("expected two complete baskets per slot and one turnkey, got %+v", actual)
	}
	for i, want := range []Option{
		{OfferID: 5, Mode: "basket", Total: 124001, Purchases: []Purchase{{1, oil}, {3, third.Parts[0]}}},
		{OfferID: 4, Mode: "basket", Total: 130003, Purchases: []Purchase{{1, oil}, {1, filter}}},
		{OfferID: 4, Mode: "turnkey", Total: 131000},
		{OfferID: 4, Mode: "original", Total: 140001, Purchases: []Purchase{{1, oil}, {1, original}}},
		{OfferID: 5, Mode: "original", Total: 143001, Purchases: []Purchase{{1, oil}, {1, original}}},
	} {
		got := actual[i]
		if got.OfferID != want.OfferID || got.Mode != want.Mode || got.Total != want.Total || !slices.Equal(got.Purchases, want.Purchases) {
			t.Errorf("option %d = %+v, want %+v", i, got, want)
		}
	}
	afterDelivery := Options(r, "2027-01-02T10:00")
	if len(afterDelivery) != 1 || afterDelivery[0].Mode != "turnkey" {
		t.Fatalf("cannot book a basket without oil: %+v", afterDelivery)
	}
	if got := Options(r, "2027-01-02T11:00"); len(got) != 0 {
		t.Fatalf("expired slot: %+v", got)
	}
}

func TestBasketUsesOnlyConfirmedCompatibleParts(t *testing.T) {
	t.Parallel()
	r := Request{State: "open", Draft: Draft{Kind: "issue", Needs: []Need{{Quantity: 1}}}, Offers: []Offer{
		{ID: 1, Partner: Partner{Kind: "service"}, Slot: "2027-01-02T13:00", Labor: 100},
		{ID: 2, Partner: Partner{Kind: "shop"}, Slot: "2027-01-02T12:00", Parts: []Part{{Index: 0, SKU: "x", Price: 555}}},
	}}
	if got := Options(r, quoteTime); len(got) != 0 {
		t.Fatalf("incompatible offer: %+v", got)
	}
	r.Offers[1].Parts[0].Compatible = true
	r.Offers[1].Parts[0].Original = true
	if got := Options(r, quoteTime); len(got) != 1 || got[0].Total != 655 || got[0].Mode != "basket" {
		t.Fatalf("original basket repeated or missing: %+v", got)
	}
	r.Needs[0].FromStock = 1
	if got := Options(r, quoteTime); len(got) != 1 || got[0].Total != 100 || len(got[0].Purchases) > 0 {
		t.Fatalf("stock already paid for: %+v", got)
	}
	r.State = "booked"
	if got := Options(r, quoteTime); len(got) != 0 {
		t.Fatalf("booking already made: %+v", got)
	}
}

func TestCarePricesAndPass(t *testing.T) {
	t.Parallel()
	o := Offer{ID: 3, Partner: Partner{Kind: "care"}, Slot: "2027-01-02T10:00", Turnkey: 100000, Discount: 30, Visits: 4}
	r := Request{State: "open", Draft: Draft{Kind: "wash", Class: "SUV"}, Offers: []Offer{o}}
	if err := ValidateOffer(r, o, quoteTime); err != nil {
		t.Fatal(err)
	}
	if got := Options(r, quoteTime); len(got) != 1 || got[0].Total != 100000 || got[0].Mode != "turnkey" {
		t.Fatalf("discount already included: %+v", got)
	}
	r.PassID = 9
	if err := ValidateOffer(r, o, quoteTime); err == nil {
		t.Fatal("prepaid wash charged again")
	}
	o.Turnkey, o.Discount, o.Visits = 0, 0, 1
	if err := ValidateOffer(r, o, quoteTime); err != nil {
		t.Fatal(err)
	}
	r.Offers[0] = o
	if got := Options(r, quoteTime); len(got) != 1 || got[0].Total != 0 || got[0].Mode != "pass" {
		t.Fatalf("prepaid wash: %+v", got)
	}
}

func TestRejectInvalidPartnerOffer(t *testing.T) {
	t.Parallel()
	r := Request{Draft: Draft{Kind: "maintenance", Needs: []Need{{Quantity: 1}, {Quantity: 1, FromStock: 1}}}}
	valid := Offer{Partner: Partner{Kind: "shop"}, Slot: "2027-01-02T12:00", Parts: []Part{{Index: 0, SKU: "abc", Compatible: true, Price: 111}}}
	for name, edit := range map[string]func(*Offer){
		"past":              func(o *Offer) { o.Slot = quoteTime },
		"invalid date":      func(o *Offer) { o.Slot = "2027-02-30T12:00" },
		"noncanonical":      func(o *Offer) { o.Slot = "2027-02-20T9:00" },
		"wrong partner":     func(o *Offer) { o.Partner.Kind = "care" },
		"wrong price type":  func(o *Offer) { o.Labor = 100 },
		"negative shipping": func(o *Offer) { o.Delivery = -1 },
		"overflow":          func(o *Offer) { o.Parts[0].Price = math.MaxInt64 },
		"unconfirmed":       func(o *Offer) { o.Parts[0].Compatible = false },
		"blank sku":         func(o *Offer) { o.Parts[0].SKU = "  " },
		"stocked":           func(o *Offer) { o.Parts[0].Index = 1 },
		"bad index":         func(o *Offer) { o.Parts[0].Index = -1 },
		"missing index":     func(o *Offer) { o.Parts[0].Index = 2 },
	} {
		t.Run(name, func(t *testing.T) {
			o := valid
			o.Parts = slices.Clone(valid.Parts)
			edit(&o)
			var invalid *domain.ValidationError
			if err := ValidateOffer(r, o, quoteTime); !errors.As(err, &invalid) {
				t.Fatalf("expected validation failure, got %v", err)
			}
		})
	}
}

func TestTurnkeyPriceIsIndependentOfBasket(t *testing.T) {
	t.Parallel()
	service := Offer{ID: 1, Partner: Partner{Kind: "service"}, Slot: "2027-01-02T13:00",
		Labor: 800_000, Turnkey: 4_000_000, TurnkeyLabor: 1_000_000}
	shop := Offer{ID: 2, Partner: Partner{Kind: "shop"}, Slot: "2027-01-02T12:00", Delivery: 50_000,
		Parts: []Part{{Index: 0, SKU: "F", Compatible: true, Price: 2_900_000}}}
	r := Request{State: "open", Draft: Draft{Kind: "maintenance", Needs: []Need{{Quantity: 1}}}, Offers: []Offer{service, shop}}
	if err := ValidateOffer(r, service, quoteTime); err != nil {
		t.Fatal(err)
	}
	if got := Options(r, quoteTime); len(got) != 2 || got[0].Total != 3_750_000 || got[1].Total != 4_000_000 || len(got[1].Purchases) != 0 {
		t.Fatalf("mixed the two prices: %+v", got)
	}
	r.Offers[1].Parts[0].Price = 0
	if got := Options(r, quoteTime); len(got) != 1 || got[0].Mode != "turnkey" {
		t.Fatalf("missing price was counted as free: %+v", got)
	}
	service.TurnkeyLabor = service.Turnkey + 1
	if err := ValidateOffer(r, service, quoteTime); err == nil {
		t.Fatal("negative material price")
	}
}
