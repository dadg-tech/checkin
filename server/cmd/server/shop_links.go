package main

import (
	"log/slog"
	"net/url"
	"strings"

	"checkin/server/internal/httpapi"
	"checkin/server/internal/outbound"
)

func shopLinksConfig(getenv func(string) string) httpapi.ShopLinksConfig {
	var config httpapi.ShopLinksConfig
	if raw := getenv("SHOP_KD_CPA_TEMPLATE"); raw != "" {
		if value := strings.Trim(raw, " "); validShopTemplate(value) {
			config.KolesaDaromCPATemplate = value
		} else {
			slog.Warn("ignoring SHOP_KD_CPA_TEMPLATE: expected an HTTPS URL with a {url} placeholder")
		}
	}
	if raw := getenv("BOT_PARTS_APP_URL"); raw != "" {
		value := strings.Trim(raw, " ")
		if link := outbound.ParseShopURL(value); link != nil && !strings.ContainsAny(value, "{}") {
			config.PartsAppURL = link.String()
		} else {
			slog.Warn("ignoring BOT_PARTS_APP_URL: expected an HTTPS URL")
		}
	}
	return config
}

func validShopTemplate(template string) bool {
	if strings.Count(template, "{url}") != 1 {
		return false
	}
	_, authority, _ := strings.Cut(template, "://")
	if end := strings.IndexAny(authority, "/?#"); end >= 0 {
		authority = authority[:end]
	}
	if strings.Contains(authority, "{url}") {
		return false
	}
	const destination = "https://www.kolesa-darom.ru/"
	expanded := strings.Replace(template, "{url}", url.QueryEscape(destination), 1)
	return outbound.ParseShopURL(expanded) != nil
}
