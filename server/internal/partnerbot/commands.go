package partnerbot

import (
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/pilot"
)

func rubles(raw string) (int64, bool) {
	if raw == "0" {
		return 0, true
	}
	value, err := domain.ParseRublesToKopecks(raw)
	return int64(value), err == nil
}

func parseReport(f []string) (pilot.Report, bool) {
	if len(f) < 6 || domain.ValidateDate("date", f[2]) != nil {
		return pilot.Report{}, false
	}
	amount, ok := rubles(f[3])
	months, err := strconv.Atoi(f[4])
	return pilot.Report{Date: f[2], Amount: amount, WarrantyMonths: months, Details: strings.Join(f[5:], " ")}, ok && err == nil && months >= 0 && months <= 120
}

func parseOffer(p pilot.Partner, text string, f []string) (pilot.Offer, bool) {
	if len(f) < 5 {
		return pilot.Offer{}, false
	}
	o := pilot.Offer{Partner: p, Slot: f[2]}
	if _, err := time.Parse("2006-01-02T15:04", o.Slot); err != nil {
		return o, false
	}
	var ok bool
	switch {
	case p.Kind == "service" && f[0] == "/offer":
		if o.Labor, ok = rubles(f[3]); !ok {
			return o, false
		}
		if o.Turnkey, ok = rubles(f[4]); !ok {
			return o, false
		}
		details := f[5:]
		if len(details) > 0 {
			if raw, found := strings.CutPrefix(strings.ToLower(details[0]), "работа="); found {
				if o.TurnkeyLabor, ok = rubles(raw); !ok || o.TurnkeyLabor <= 0 || o.TurnkeyLabor > o.Turnkey {
					return o, false
				}
				details = details[1:]
			}
		}
		o.Details = strings.Join(details, " ")
	case p.Kind == "care" && f[0] == "/care" && len(f) >= 6:
		o.Turnkey, ok = rubles(f[3])
		var err error
		if o.Discount, err = strconv.Atoi(f[4]); err != nil {
			return o, false
		}
		if o.Visits, err = strconv.Atoi(f[5]); err != nil || o.Visits != 1 && o.Visits != 4 {
			return o, false
		}
		o.Details = strings.Join(f[6:], " ")
	case p.Kind == "shop" && f[0] == "/parts":
		header, body, found := strings.Cut(strings.TrimSpace(text), "\n")
		if !found || len(strings.Fields(header)) != 5 || !strings.EqualFold(f[4], "проверено") {
			return o, false
		}
		o.Delivery, ok = rubles(f[3])
		for line := range strings.SplitSeq(body, "\n") {
			part := strings.Fields(line)
			if len(part) != 4 {
				return o, false
			}
			position, err := strconv.Atoi(part[0])
			kind := strings.ToLower(part[1])
			price, valid := rubles(part[3])
			if err != nil || position < 1 || kind != "оригинал" && kind != "аналог" || !valid || price == 0 {
				return o, false
			}
			o.Parts = append(o.Parts, pilot.Part{Index: position - 1, Original: kind == "оригинал", SKU: part[2], Price: price, Compatible: true})
		}
	default:
		return o, false
	}
	return o, ok
}
