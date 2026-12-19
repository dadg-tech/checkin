package httpapi

import "net/http"

type ModuleFeatures struct {
	BMW   bool `json:"bmw"`
	Club  bool `json:"club"`
	Pilot bool `json:"pilot"`
}

func moduleRoute(enabled bool, handler http.HandlerFunc) http.HandlerFunc {
	if enabled {
		return handler
	}
	return func(w http.ResponseWriter, r *http.Request) {
		sendError(w, http.StatusNotFound, "not_found", "Маршрут не найден.", "")
	}
}
