package httpapi_test

import (
	"bytes"
	"fmt"
	"image"
	"image/png"
	"testing"

	"checkin/server/internal/domain"
)

func TestParkingHTTPPhotoAndExpense(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner, outsider := loginAs(t, api, 101), loginAs(t, api, 202)
	path := fmt.Sprintf("%s/%d/parking", carsPath, listCars(t, api, owner)[0].ID)
	var photo bytes.Buffer
	if err := png.Encode(&photo, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	p := response[domain.ParkingSession](t, multipartRequest(t, api, path, owner, "file", "spot.txt", photo.Bytes(),
		map[string]string{"payload": `{"spotNote":"P2","latitude":55,"longitude":37,"hourlyRateKopecks":9000}`}), 201)
	if !p.HasPhoto || p.PhotoURL == "" || p.CreatedBy == nil {
		t.Fatalf("created session: %+v", p)
	}
	requireStatus(t, request(api, "GET", p.PhotoURL, "", outsider), 404)
	for _, suffix := range []string{"", "?download=1"} {
		file := request(api, "GET", p.PhotoURL+suffix, "", owner)
		requireStatus(t, file, 200)
		if file.Header().Get("ETag") == "" || file.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatalf("photo headers: %v", file.Header())
		}
	}
	item := fmt.Sprintf("%s/%d", path, p.ID)
	p = response[domain.ParkingSession](t, request(api, "PATCH", item,
		`{"latitude":null,"longitude":null,"hourlyRateKopecks":null,"durationMinutes":30}`, owner), 200)
	if p.Latitude != nil || p.Longitude != nil || p.HourlyRateKopecks != nil || p.ExpiresAt == nil {
		t.Fatalf("updated session: %+v", p)
	}
	requireStatus(t, request(api, "POST", item+"/expense", `{"amountKopecks":12000,"finish":true}`, owner), 201)
	requireStatus(t, request(api, "POST", item+"/expense", `{"amountKopecks":15000}`, owner), 200)
	state := response[struct {
		Active *domain.ParkingSession
	}](t, request(api, "GET", path, "", owner), 200)
	if state.Active != nil {
		t.Fatalf("active after expense and finish: %+v", state.Active)
	}
}
