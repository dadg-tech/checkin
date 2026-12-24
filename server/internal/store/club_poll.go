package store

import (
	"context"
	"errors"
	"slices"

	"checkin/server/internal/domain"
)

var ErrClubRequired = errors.New("club membership required")

// Change the key when starting a new round, even if some options repeat.
const clubPollID = "roadmap-1"

type ClubPollOption struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Votes int    `json:"votes"`
}

type ClubPoll struct {
	Options    []ClubPollOption `json:"options"`
	SelectedID *string          `json:"selectedId"`
}

// ClubPoll reads the current round, optionally replacing the account's vote.
// Membership, the write and the totals share a single transaction.
func (s *IntegrationRepo) ClubPoll(ctx context.Context, userID domain.UserID, vote *string) (ClubPoll, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return ClubPoll{}, err
	}
	defer tx.Rollback()
	user, err := s.queryUser(ctx, tx, userID)
	if err != nil {
		return ClubPoll{}, err
	}
	if user.Access.Status != domain.AccessClubMember {
		return ClubPoll{}, ErrClubRequired
	}

	poll := ClubPoll{Options: []ClubPollOption{
		{ID: "services", Title: "Карта сервисов по отзывам клуба"},
		{ID: "maintenance", Title: "Сравнение цен на ТО по городам"},
		{ID: "shared_trip", Title: "Режим поездки с общими расходами"},
	}}
	if vote != nil {
		if !slices.ContainsFunc(poll.Options, func(o ClubPollOption) bool { return o.ID == *vote }) {
			return ClubPoll{}, &domain.ValidationError{Field: "optionId", Message: "Выберите один из вариантов голосования."}
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO club_votes (poll_id, user_id, option_id) VALUES (?, ?, ?)
			ON CONFLICT (poll_id, user_id) DO UPDATE SET option_id = excluded.option_id`,
			clubPollID, userID, *vote); err != nil {
			return ClubPoll{}, err
		}
	}

	for i := range poll.Options {
		option := &poll.Options[i]
		var selected bool
		err := tx.QueryRowContext(ctx, `
			SELECT COUNT(*), COALESCE(MAX(CASE WHEN user_id = ? THEN 1 ELSE 0 END), 0)
			FROM club_votes WHERE poll_id = ? AND option_id = ?`,
			userID, clubPollID, option.ID).Scan(&option.Votes, &selected)
		if err != nil {
			return ClubPoll{}, err
		}
		if selected {
			poll.SelectedID = &option.ID
		}
	}
	return poll, tx.Commit()
}
