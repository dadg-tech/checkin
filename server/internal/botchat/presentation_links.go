package botchat

import (
	"context"
	"strconv"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/outbound"
)

func (s *chatSession) appLink(tab, id string) string {
	return s.Service.appLink(s.active.ID, tab, id)
}

func (s *chatSession) appActionLink(tab, action string) string {
	return s.Service.appActionLink(s.active.ID, tab, action)
}

func (s *Service) appActionLink(carID domain.CarID, tab, action string) string {
	if s.publicURL == nil {
		return ""
	}
	link := *s.publicURL
	if link.Path == "" {
		link.Path = "/"
	}
	query := link.Query()
	if carID > 0 {
		query.Set("car", strconv.FormatInt(int64(carID), 10))
	}
	query.Del("item")
	query.Del("expense")
	query.Del("symptoms")
	query.Del("action")
	query.Del("bank")
	if action == "bank" {
		query.Set("tab", "expenses")
		query.Set("bank", "1")
	} else {
		if tab != "" {
			query.Set("tab", tab)
		}
		if action != "" {
			query.Set("action", action)
		}
	}
	link.RawQuery = query.Encode()
	return link.String()
}

func (s *Service) appLink(carID domain.CarID, tab, id string) string {
	if s.publicURL == nil {
		return ""
	}
	link := *s.publicURL
	if link.Path == "" {
		link.Path = "/"
	}
	query := link.Query()
	if carID > 0 {
		query.Set("car", strconv.FormatInt(int64(carID), 10))
	}
	if tab != "" {
		query.Del("item")
		query.Del("expense")
		query.Del("symptoms")
		if tab == "symptoms" {
			tab = "maintenance"
			query.Set("symptoms", "1")
		}
		query.Set("tab", tab)
		if id != "" {
			switch tab {
			case "journal":
				query.Set("expense", id)
			case "maintenance":
				query.Set("item", id)
			}
		}
	}
	link.RawQuery = query.Encode()
	return link.String()
}

func appButton(label, link, style string) InlineButton {
	button := InlineButton{Text: label, Style: style}
	if strings.HasPrefix(link, "https://") {
		button.WebAppURL = link
	} else {
		button.URL = link
	}
	return button
}

func (s *chatSession) sendPartsApp(ctx context.Context, chatID int64) {
	link := s.partsAppURL
	if link == "" && s.publicURL != nil {
		target := s.publicURL.JoinPath("parts/")
		target.RawQuery, target.Fragment, target.RawFragment = "", "", ""
		target.ForceQuery = false
		link = target.String()
	}
	target := outbound.ParseShopURL(link)
	if target == nil {
		s.reply(ctx, chatID, OutgoingMessage{Text: "Раздел «Запчасти и шины» пока недоступен."})
		return
	}

	link = target.String()
	button := appButton("Открыть запчасти и шины", link, "primary")
	if strings.EqualFold(target.Hostname(), "t.me") {
		button.URL, button.WebAppURL = link, ""
	}
	s.reply(ctx, chatID, OutgoingMessage{Text: "Запчасти и шины", Buttons: [][]InlineButton{{button}}})
}
