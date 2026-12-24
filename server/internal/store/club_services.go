package store

import (
	"context"
	"slices"

	"checkin/server/internal/domain"
	"checkin/server/internal/pilot"
)

// ClubService is an operator-approved, publishable location. No pilot account
// or Telegram data is needed to list a service or review it.
type ClubService struct {
	ID       string         `json:"id"`
	Name     string         `json:"name"`
	Address  string         `json:"address"`
	Location pilot.Location `json:"location"`
}

type ServiceReview struct {
	Stars     int    `json:"stars"`
	Highlight string `json:"highlight"`
}

type RatedService struct {
	ClubService
	Reviews    int            `json:"reviews"`
	StarsTotal int            `json:"starsTotal"`
	Highlights map[string]int `json:"highlights"`
	Mine       *ServiceReview `json:"mine"`
}

// An empty serviceID lists the directory. A nil review with a serviceID
// withdraws only the caller's own review.
func (s *IntegrationRepo) ClubServices(ctx context.Context, userID domain.UserID, directory []ClubService, serviceID string, review *ServiceReview) ([]RatedService, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	user, err := s.queryUser(ctx, tx, userID)
	if err != nil {
		return nil, err
	}
	if user.Access.Status != domain.AccessClubMember {
		return nil, ErrClubRequired
	}

	items := make([]RatedService, len(directory))
	index := make(map[string]*RatedService, len(items))
	for i, service := range directory {
		items[i] = RatedService{ClubService: service, Highlights: make(map[string]int)}
		index[service.ID] = &items[i]
	}
	if serviceID != "" {
		if index[serviceID] == nil {
			return nil, ErrNotFound
		}
		if review == nil {
			_, err = tx.ExecContext(ctx, "DELETE FROM club_service_reviews WHERE service_id = ? AND user_id = ?", serviceID, userID)
		} else {
			if review.Stars < 1 || review.Stars > 5 {
				return nil, &domain.ValidationError{Field: "stars", Message: "Оцените сервис от 1 до 5."}
			}
			if !slices.Contains([]string{"", "solved", "unresolved", "on_time", "late", "as_quoted", "over_budget"}, review.Highlight) {
				return nil, &domain.ValidationError{Field: "highlight", Message: "Выберите впечатление из списка."}
			}
			_, err = tx.ExecContext(ctx, `
				INSERT INTO club_service_reviews (service_id, user_id, stars, highlight) VALUES (?, ?, ?, ?)
				ON CONFLICT (service_id, user_id) DO UPDATE SET stars = excluded.stars, highlight = excluded.highlight`,
				serviceID, userID, review.Stars, review.Highlight)
		}
		if err != nil {
			return nil, err
		}
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT service_id, highlight, COUNT(*), SUM(stars), MAX(CASE WHEN user_id = ? THEN stars ELSE 0 END)
		FROM club_service_reviews GROUP BY service_id, highlight`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, highlight string
		var reviews, total, mine int
		if err := rows.Scan(&id, &highlight, &reviews, &total, &mine); err != nil {
			return nil, err
		}
		item := index[id]
		if item == nil {
			continue // Unpublished services are not exposed.
		}
		item.Reviews += reviews
		item.StarsTotal += total
		if highlight != "" {
			item.Highlights[highlight] = reviews
		}
		if mine > 0 {
			item.Mine = &ServiceReview{Stars: mine, Highlight: highlight}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, tx.Commit()
}
