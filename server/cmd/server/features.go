package main

import (
	"fmt"
	"strconv"
	"strings"

	"checkin/server/internal/httpapi"
)

func moduleFlag(getenv func(string) string, name string, fallback bool) (bool, error) {
	raw := strings.TrimSpace(getenv(name))
	if raw == "" {
		return fallback, nil
	}
	enabled, err := strconv.ParseBool(raw)
	if err != nil {
		return false, fmt.Errorf("%s must be true or false", name)
	}
	return enabled, nil
}

func moduleFeatures(getenv func(string) string) (httpapi.ModuleFeatures, error) {
	configured := func(key string) bool { return strings.TrimSpace(getenv(key)) != "" }
	bmw, err := moduleFlag(getenv, "ENABLE_BMW_PACK", true)
	if err != nil {
		return httpapi.ModuleFeatures{}, err
	}
	club, err := moduleFlag(getenv, "ENABLE_CLUB", false)
	if err != nil {
		return httpapi.ModuleFeatures{}, err
	}
	pilot, err := moduleFlag(getenv, "ENABLE_PILOT", configured("PILOT_PARTNERS"))
	if err != nil {
		return httpapi.ModuleFeatures{}, err
	}
	fuelCheckout, err := moduleFlag(getenv, "FUEL_CHECKOUT_SANDBOX", false)
	if err != nil {
		return httpapi.ModuleFeatures{}, err
	}
	return httpapi.ModuleFeatures{BMW: bmw, Club: club, Pilot: pilot, FuelCheckout: fuelCheckout}, nil
}
