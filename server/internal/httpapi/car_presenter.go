package httpapi

import (
	"context"
	"net/url"

	"checkin/server/internal/domain"
	"checkin/server/internal/pilot"
)

// carPresenter renders vehicle responses consistently for every handler
// module that returns a car. It depends only on the presentation settings it
// needs, not on the whole API container.
type carPresenter struct {
	partners   []pilot.Partner
	assetsBase string
}

func (p carPresenter) carJSON(ctx context.Context, car domain.Car) carResponse {
	out := carResponse{Car: car, PilotEnabled: len(p.partners) > 0}
	var photoURL string
	if car.PhotoPath != nil && car.PhotoUpdatedAt != nil {
		photoURL = carURL(domain.CarID(car.ID)) + "/photo?v=" + url.QueryEscape(*car.PhotoUpdatedAt)
		out.StudioCover = isStudioPhoto(*car.PhotoPath)
		out.PhotoURL = &photoURL
		previewURL := photoURL + "&preview=1"
		out.PhotoPreviewURL = &previewURL
	}
	out.BodyCode, out.CoverCatalogID, out.CoverSource, out.CoverURL, out.CoverShareURL = presentCover(car, photoURL, p.assetsBase)
	if scope, ok := ctx.Value(carRequestKey{}).(carRequestScope); ok {
		out.AccessRole = scope.Role
		out.WritesAllowed = scope.WritesAllowed
		if scope.Role == string(domain.RoleEditor) {
			out.PilotEnabled = false
			out.OwnerDisplayName = scope.OwnerName
		}
	}
	return out
}
