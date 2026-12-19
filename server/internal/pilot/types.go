package pilot

import (
	"errors"

	"checkin/server/internal/domain"
)

var ErrConflict = errors.New("pilot: state changed")

type Location struct {
	Latitude  float64 `json:"latitude"`
	Longitude float64 `json:"longitude"`
}

type Partner struct {
	ID         string    `json:"id"`
	Name       string    `json:"name"`
	Kind       string    `json:"kind"` // service, shop, care
	Address    string    `json:"address"`
	Location   *Location `json:"location,omitempty"`
	TelegramID int64     `json:"-"`
}

type Need struct {
	Name      string `json:"name"`
	Unit      string `json:"unit"` // pcs, ml
	Quantity  int64  `json:"quantity"`
	SupplyID  int64  `json:"supplyId,omitempty"`
	FromStock int64  `json:"fromStock,omitempty"`
}

type Draft struct {
	Kind            string   `json:"kind"` // maintenance, issue, wash, detailing
	SourceID        int64    `json:"sourceId,omitempty"`
	ExpectedTitle   string   `json:"expectedTitle,omitempty"`
	ExpectedVehicle string   `json:"expectedVehicle,omitempty"`
	Scope           string   `json:"scope,omitempty"`
	Class           string   `json:"class"`
	Note            string   `json:"note"`
	Needs           []Need   `json:"needs"`
	Partners        []string `json:"partners"`
	PassID          int64    `json:"passId,omitempty"` // confirmed request with prepaid washes
}

type Part struct {
	Index      int    `json:"index"` // zero based position in Needs
	SKU        string `json:"sku"`
	Original   bool   `json:"original"`
	Compatible bool   `json:"compatible"`
	Price      int64  `json:"priceKopecks"` // total for entire missing quantity
}

type Offer struct {
	ID           int64   `json:"id"`
	Partner      Partner `json:"partner"`
	Slot         string  `json:"slot,omitempty"` // YYYY-MM-DDTHH:mm Kazan local. shop: delivery
	Labor        int64   `json:"laborKopecks,omitempty"`
	Turnkey      int64   `json:"turnkeyKopecks,omitempty"`
	TurnkeyLabor int64   `json:"turnkeyLaborKopecks,omitempty"` // optional component of Turnkey, independent of Labor
	Delivery     int64   `json:"deliveryKopecks"`               // required for /parts, including explicit free delivery
	Unavailable  string  `json:"unavailable,omitempty"`         // busy, expired
	Parts        []Part  `json:"parts,omitempty"`
	Discount     int     `json:"discount,omitempty"` // % off already reflected in turnkey
	Visits       int     `json:"visits,omitempty"`   // 4 = monthly pass including current wash
	Details      string  `json:"details,omitempty"`
}

type Purchase struct {
	OfferID int64 `json:"offerId"`
	Part
}

type Option struct {
	OfferID   int64      `json:"offerId"`
	Mode      string     `json:"mode"` // turnkey, basket, original, pass
	Total     int64      `json:"totalKopecks"`
	Purchases []Purchase `json:"purchases,omitempty"`
}

type Report struct {
	Date           string `json:"date"`
	Amount         int64  `json:"amountKopecks"` // work order amount, excludes external shop purchases
	Details        string `json:"details"`
	WarrantyMonths int    `json:"warrantyMonths"`
}

// Revision quotes only the service's share, just like Report.
type Revision struct {
	ID      int64  `json:"id"`
	Amount  int64  `json:"amountKopecks"`
	Details string `json:"details"`
}

type Payment struct {
	ExpenseID       int64 `json:"expenseId,omitempty"`
	Amount          int64 `json:"amountKopecks"`
	ExpectedMatches int   `json:"expectedMatches,omitempty"` // new payment only
}

type Request struct {
	DeliveryTo string `json:"-"`
	Draft
	ID               int64     `json:"id"`
	Title            string    `json:"title"`
	Vehicle          string    `json:"vehicle"`
	State            string    `json:"state"` // open, booked, reported, confirmed, cancelled
	Offers           []Offer   `json:"offers"`
	Options          []Option  `json:"options"`
	Declined         []string  `json:"declined,omitempty"`
	StockUnavailable bool      `json:"stockUnavailable,omitempty"`
	Booking          *Option   `json:"booking,omitempty"`
	Revision         *Revision `json:"revision,omitempty"`
	Agreement        *Revision `json:"agreement,omitempty"`
	Report           *Report   `json:"report,omitempty"`
	Payments         []Payment `json:"payments,omitempty"`
	LogID            int64     `json:"logId,omitempty"`
}

type Confirm struct {
	Revision      *Revision          `json:"revision,omitempty"` // agree only
	AcceptChanges bool               `json:"acceptChanges,omitempty"`
	Payments      []Payment          `json:"payments,omitempty"`
	OdometerKm    *int64             `json:"odometerKm,omitempty"`
	Supplies      []domain.SupplyUse `json:"supplies"`
	Report        Report             `json:"report"` // must match current report
}

type Board struct {
	Partners []Partner `json:"partners"`
	Requests []Request `json:"requests"`
	WashDay  string    `json:"washDay,omitempty"`
}
