package pilot

import (
	"cmp"
	"slices"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

const slotLayout = "2006-01-02T15:04"

var kazan = time.FixedZone("MSK", 3*60*60)

func Now() string {
	return time.Now().In(kazan).Format(slotLayout)
}

func ValidateOffer(r Request, o Offer, now string) error {
	slot, err := time.Parse(slotLayout, o.Slot)
	if err != nil || slot.Format(slotLayout) != o.Slot || o.Slot <= now {
		return &domain.ValidationError{Field: "slot", Message: "Выберите будущее время по Казани."}
	}
	if err := domain.ValidateLength("details", o.Details, 500); err != nil {
		return err
	}
	const max = int64(domain.MaxExpectedAmountKopecks)
	if o.Labor < 0 || o.Labor > max || o.Turnkey < 0 || o.Turnkey > max || o.Delivery < 0 || o.Delivery > max {
		return &domain.ValidationError{Field: "price", Message: "Проверьте цены работы, полного обслуживания и доставки."}
	}
	repair := r.Kind == "maintenance" || r.Kind == "issue"
	if o.TurnkeyLabor < 0 || o.TurnkeyLabor > o.Turnkey || o.Partner.Kind != "service" && o.TurnkeyLabor != 0 {
		return &domain.ValidationError{Field: "turnkeyLaborKopecks", Message: "Работа в составе цены под ключ не может превышать эту цену."}
	}
	if o.Partner.Kind != "shop" && (len(o.Parts) > 0 || o.Delivery != 0) {
		return &domain.ValidationError{Field: "parts", Message: "Детали и доставку указывает магазин."}
	}
	if o.Partner.Kind != "care" && (o.Discount != 0 || o.Visits != 0) {
		return &domain.ValidationError{Field: "visits", Message: "Абонементы и скидки доступны только для ухода."}
	}
	switch {
	case repair && o.Partner.Kind == "service":
		if o.Labor == 0 && o.Turnkey == 0 {
			return &domain.ValidationError{Field: "price", Message: "Укажите цену работы или обслуживания под ключ."}
		}
	case repair && o.Partner.Kind == "shop":
		if o.Labor != 0 || o.Turnkey != 0 || len(o.Parts) == 0 || len(o.Parts) > 24 {
			return &domain.ValidationError{Field: "parts", Message: "Укажите от 1 до 24 запчастей и стоимость доставки."}
		}
		for _, part := range o.Parts {
			if part.Index < 0 || part.Index >= len(r.Needs) || r.Needs[part.Index].Quantity <= r.Needs[part.Index].FromStock {
				return &domain.ValidationError{Field: "index", Message: "Выберите недостающую позицию из заявки."}
			}
			if !part.Compatible || strings.TrimSpace(part.SKU) == "" || part.Price <= 0 || part.Price > max {
				return &domain.ValidationError{Field: "parts", Message: "Подтвердите совместимость, укажите артикул и цену за весь недостающий объём."}
			}
			if err := domain.ValidateLength("sku", part.SKU, 120); err != nil {
				return err
			}
		}
	case (r.Kind == "wash" || r.Kind == "detailing") && o.Partner.Kind == "care":
		if o.Labor != 0 || o.Discount < 0 || o.Discount > 99 {
			return &domain.ValidationError{Field: "discount", Message: "Укажите итоговую цену услуги и скидку от 0 до 99%."}
		}
		if o.Visits != 0 && o.Visits != 1 && !(o.Visits == 4 && r.Kind == "wash" && r.PassID == 0) {
			return &domain.ValidationError{Field: "visits", Message: "Предложите один визит или абонемент на четыре мойки."}
		}
		if r.PassID != 0 && (o.Turnkey != 0 || o.Discount != 0) {
			return &domain.ValidationError{Field: "price", Message: "Визит по абонементу уже оплачен."}
		}
		if r.PassID == 0 && o.Turnkey == 0 {
			return &domain.ValidationError{Field: "price", Message: "Укажите цену для класса автомобиля с учётом скидки."}
		}
	default:
		return &domain.ValidationError{Field: "partner", Message: "Заявка не соответствует специализации партнёра."}
	}
	return nil
}

func Options(r Request, now string) []Option {
	options := []Option{}
	if r.State != "open" {
		return options
	}
	var shops []Offer
	for _, o := range r.Offers {
		if o.Partner.Kind == "shop" && o.Slot > now && o.Unavailable == "" {
			shops = append(shops, o)
		}
	}
	for _, o := range r.Offers {
		if o.Partner.Kind == "shop" || o.Slot <= now || o.Unavailable != "" {
			continue
		}
		if r.PassID != 0 {
			options = append(options, Option{OfferID: o.ID, Mode: "pass"})
			continue
		}
		if o.Turnkey > 0 {
			options = append(options, Option{OfferID: o.ID, Mode: "turnkey", Total: o.Turnkey})
		}
		if o.Labor <= 0 || r.StockUnavailable {
			continue
		}
		best, ok := basket(r.Needs, shops, o, "basket")
		if !ok {
			continue
		}
		options = append(options, best)
		if original, ok := basket(r.Needs, shops, o, "original"); ok && !slices.Equal(best.Purchases, original.Purchases) {
			options = append(options, original)
		}
	}
	slices.SortStableFunc(options, func(a, b Option) int { return cmp.Compare(a.Total, b.Total) })
	return options
}

func basket(needs []Need, shops []Offer, service Offer, mode string) (Option, bool) {
	var best Option
	if len(shops) > 3 {
		return best, false
	}
	for mask := 0; mask < 1<<len(shops); mask++ {
		candidate := Option{OfferID: service.ID, Mode: mode, Total: service.Labor}
		lines := make([]Purchase, len(needs))
		for i, shop := range shops {
			if mask&(1<<i) == 0 || shop.Slot > service.Slot {
				continue
			}
			candidate.Total += shop.Delivery
			for _, part := range shop.Parts {
				if !part.Compatible || part.Price <= 0 || mode == "original" && !part.Original {
					continue
				}
				line := &lines[part.Index]
				if line.Price == 0 || part.Price < line.Price {
					*line = Purchase{OfferID: shop.ID, Part: part}
				}
			}
		}
		complete := true
		for i, need := range needs {
			if need.FromStock == need.Quantity {
				continue
			}
			if lines[i].Price == 0 {
				complete = false
				break
			}
			candidate.Purchases = append(candidate.Purchases, lines[i])
			candidate.Total += lines[i].Price
		}
		if complete && (best.Total == 0 || candidate.Total < best.Total) {
			best = candidate
		}
	}
	return best, best.Total != 0
}
