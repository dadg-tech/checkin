package botchat

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"html"
	"log/slog"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/photopreview"
	"checkin/server/internal/store"
	"checkin/server/internal/uploads"
	"github.com/go-telegram/bot/models"
)

var parkingPhrase = regexp.MustCompile(`(?i)^(?:(?:я\s+)?припарковал(?:ся|ась)|парковка|/parking(?:@[a-z0-9_]+)?|/park(?:@[a-z0-9_]+)?)(?:\s+|[:!.,?]\s*|$)`)
var parkingDuration = regexp.MustCompile(`(?i)(^|\s)([0-9]+(?:[.,][0-9]+)?)\s*(час(?:а|ов)?|мин(?:ут[аы]?)?|ч|м)(?:\s|$|[,;.!])`)
var parkingCaption = regexp.MustCompile(`(?i)парковк|припарковал|/park(?:ing)?\b`)
var parkingExpensePrefix = regexp.MustCompile(`(?i)^парковка[\s\p{Zs}\p{P}]+`)

func parkingExpenseText(text string) (string, bool) {
	prefix := parkingExpensePrefix.FindStringIndex(text)
	if prefix == nil || parkingDuration.MatchString(text) {
		return text, false
	}
	amount := text[prefix[1]:]
	if _, err := domain.ParseRublesToKopecks(amount); err == nil || reExplicitRub.MatchString(amount) {
		return "парковка " + amount, true
	}
	return text, false
}

func parseParkingNote(note string) (domain.StartParkingInput, error) {
	in := domain.StartParkingInput{SpotNote: strings.TrimSpace(note)}
	match := parkingDuration.FindStringSubmatchIndex(note)
	if match == nil {
		return in, in.Validate()
	}
	number := strings.ReplaceAll(note[match[4]:match[5]], ",", ".")
	parts := strings.SplitN(number, ".", 2)
	whole, err := strconv.ParseInt(parts[0], 10, 32)
	if err != nil {
		return in, &domain.ValidationError{Field: "durationMinutes", Message: "Укажите время парковки от 5 до 1440 минут."}
	}
	minutes := whole
	unit := strings.ToLower(note[match[6]:match[7]])
	if strings.HasPrefix(unit, "ч") {
		minutes *= 60
		if len(parts) == 2 {
			fraction := parts[1]
			if len(fraction) > 9 {
				fraction = fraction[:9]
			}
			digits, _ := strconv.ParseInt(fraction, 10, 64)
			denominator := int64(1)
			for range fraction {
				denominator *= 10
			}
			minutes += (digits*60 + denominator/2) / denominator
		}
	} else if len(parts) == 2 {
		return in, &domain.ValidationError{Field: "durationMinutes", Message: "Укажите целое число минут."}
	}
	in.DurationMinutes = new(int(minutes))
	in.SpotNote = strings.Trim(strings.TrimSpace(note[:match[0]]+" "+note[match[1]:]), " ,;.")
	return in, in.Validate()
}

func (s *chatSession) parkingRepo(ctx context.Context, id domain.CarID, perm store.CarPerm) (botchatParkingRepo, domain.CarScope, error) {
	if perm == store.PermRecord && s.access != nil {
		scope, err := s.store.AuthorizeCar(ctx, s.user.ID, id, store.PermRead)
		if err != nil {
			return nil, scope, err
		}
		if err := s.access.EnsureFresh(ctx, scope.UserID); err != nil {
			return nil, scope, err
		}
	}
	scope, err := s.store.AuthorizeCar(ctx, s.user.ID, id, perm)
	if err != nil {
		return nil, scope, err
	}
	return s.forCar(scope), scope, nil
}

func (s *chatSession) handleParkingMessage(ctx context.Context, msg *models.Message, text string) bool {
	phrase := chatPhrase(text)
	lookup := phrase == "где машина" || phrase == "где я припарковался" || phrase == "где я припарковалась"
	prefix := parkingPhrase.FindStringIndex(text)
	photo := len(msg.Photo) > 0 && parkingCaption.MatchString(msg.Caption)
	if !lookup && prefix == nil && msg.Location == nil && !photo {
		return false
	}
	if !s.requireCar(ctx, msg.ID) {
		return true
	}
	if err := s.parkingMessage(ctx, msg, text, prefix, lookup, photo); err != nil {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: parkingBotError(err)})
	}
	return true
}

func (s *chatSession) parkingMessage(ctx context.Context, msg *models.Message, text string, prefix []int, lookup, photo bool) error {
	id := s.active.ID
	repo, scope, err := s.parkingRepo(ctx, id, store.PermRead)
	if err != nil {
		return err
	}
	p, err := repo.ActiveParking(ctx)
	if err != nil {
		return err
	}
	note := ""
	if prefix != nil {
		note = strings.TrimSpace(text[prefix[1]:])
	}
	if lookup || p != nil && note == "" && msg.Location == nil && !photo {
		s.showParking(ctx, repo, scope, p, false)
		return nil
	}
	if s.readOnly {
		return domain.ErrAccessReadOnly
	}
	repo, scope, err = s.parkingRepo(ctx, id, store.PermRecord)
	if err != nil {
		return err
	}
	if p != nil && scope.Role == string(domain.RoleEditor) && (p.CreatedBy == nil || p.CreatedBy.ID != s.user.ID) {
		return store.ErrRecordForbidden
	}
	now := s.clock()
	switch {
	case msg.Location != nil:
		location := msg.Location
		if p == nil {
			var saved domain.ParkingSession
			saved, _, err = repo.StartParking(ctx, domain.StartParkingInput{Latitude: &location.Latitude, Longitude: &location.Longitude}, nil, now)
			p = &saved
		} else {
			var saved domain.ParkingSession
			saved, err = repo.UpdateParking(ctx, p.ID, domain.UpdateParkingInput{Latitude: &location.Latitude, Longitude: &location.Longitude}, now)
			p = &saved
		}
	case photo:
		p, err = s.saveTelegramParkingPhoto(ctx, repo, scope, p, msg, now)
	default:
		in, parseErr := parseParkingNote(note)
		if parseErr != nil {
			return parseErr
		}
		var saved domain.ParkingSession
		saved, _, err = repo.StartParking(ctx, in, nil, now)
		p = &saved
	}
	if err != nil {
		return err
	}
	if err := s.store.SkipTelegramMessage(ctx, s.state.ChatID, msg.ID); err != nil {
		slog.Warn("record processed parking message", "error", err)
	}
	s.showParking(ctx, repo, scope, p, msg.Location != nil)
	return nil
}

func (s *chatSession) saveTelegramParkingPhoto(ctx context.Context, repo botchatParkingRepo, scope domain.CarScope, active *domain.ParkingSession, msg *models.Message, now time.Time) (*domain.ParkingSession, error) {
	note := strings.TrimSpace(msg.Caption)
	if prefix := parkingPhrase.FindStringIndex(note); prefix != nil {
		note = strings.TrimSpace(note[prefix[1]:])
	}
	in := domain.StartParkingInput{SpotNote: note}
	if err := in.Validate(); err != nil {
		return nil, err
	}
	file := msg.Photo[len(msg.Photo)-1]
	data, _, err := s.messenger.DownloadFile(ctx, file.FileID, domain.MaxParkingPhotoBytes)
	if err != nil {
		return nil, err
	}
	data, mime, err := photopreview.PrepareParkingPhoto(ctx, bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	path := filepath.ToSlash(filepath.Join("users", fmt.Sprint(scope.UserID), "cars", fmt.Sprint(scope.CarID),
		"parking", rand.Text()+uploads.ExtensionForContentType(mime)))
	size, err := s.files.Put(path, bytes.NewReader(data), domain.MaxParkingPhotoBytes)
	if err != nil {
		return nil, err
	}
	photo := store.ParkingPhotoFile{Path: path, MIME: mime, Size: size}
	var saved domain.ParkingSession
	var old string
	if active == nil {
		saved, old, err = repo.StartParking(ctx, in, &photo, now)
	} else if in.SpotNote == "" {
		saved, old, err = repo.SetParkingPhoto(ctx, active.ID, photo, now)
	} else {
		saved, old, err = repo.SetParkingPhotoWithNote(ctx, active.ID, photo, in.SpotNote, now)
	}
	if err != nil {
		old = path
	}
	if old != "" {
		if deleteErr := s.files.Delete(old); deleteErr != nil {
			slog.Warn("remove parking photo", "error", deleteErr)
		}
	}
	return &saved, err
}

func parkingBotError(err error) string {
	var validation *domain.ValidationError
	switch {
	case errors.As(err, &validation):
		return validation.Message
	case errors.Is(err, domain.ErrAccessReadOnly):
		return "Машина доступна только для просмотра."
	case errors.Is(err, store.ErrRecordForbidden):
		return "Эту парковку может изменить её автор или владелец машины."
	case errors.Is(err, store.ErrNotFound):
		return "Эта парковка больше недоступна."
	case errors.Is(err, uploads.ErrTooLarge), errors.Is(err, photopreview.ErrUnavailable):
		return "Пришлите корректное фото JPEG, PNG или WebP до 10 МБ."
	default:
		slog.Warn("telegram parking", "error", err)
		return "Не удалось сохранить парковку. Попробуйте снова."
	}
}

func (s *chatSession) parkingLink(id domain.CarID) []InlineButton {
	link := domain.ParkingAppURL(s.publicURL, id)
	switch {
	case strings.HasPrefix(link, "https://"):
		return []InlineButton{{Text: "Открыть в приложении", WebAppURL: link}}
	case link != "":
		return []InlineButton{{Text: "Открыть в приложении", URL: link}}
	default:
		return nil
	}
}

func (s *chatSession) showParking(ctx context.Context, repo interface {
	Car(context.Context) (domain.Car, error)
}, scope domain.CarScope, p *domain.ParkingSession, location bool) {
	msg := OutgoingMessage{Text: "Активной парковки нет. Напишите /park или пришлите геопозицию.", HTML: true, DisablePreview: true}
	if p != nil {
		car, err := repo.Car(ctx)
		msg.Text = "🅿️ <b>Машина припаркована</b>"
		if err == nil {
			msg.Text += "\n" + html.EscapeString(car.Name)
		}
		if p.SpotNote != "" {
			msg.Text += "\n" + html.EscapeString(p.SpotNote)
		}
		if p.ZoneCode != "" {
			msg.Text += "\nЗона " + html.EscapeString(p.ZoneCode)
		}
		now := s.clock()
		start, _ := time.Parse(time.RFC3339, p.StartedAt)
		msg.Text += fmt.Sprintf("\nНа парковке %d мин", max(0, int(now.Sub(start)/time.Minute)))
		if p.ExpiresAt != nil {
			expires, _ := time.Parse(time.RFC3339, *p.ExpiresAt)
			remaining := expires.Sub(now)
			if remaining <= 0 {
				msg.Text += "\nВремя парковки истекло"
			} else {
				msg.Text += fmt.Sprintf("\nОсталось ~%d мин", (remaining+time.Minute-1)/time.Minute)
			}
		}
		if p.Latitude != nil && p.Longitude != nil {
			mapURL := fmt.Sprintf("https://yandex.ru/maps/?pt=%g%%2C%g&amp;z=17", *p.Longitude, *p.Latitude)
			msg.Text += "\n<a href=\"" + mapURL + "\">Яндекс Карты</a>"
		}
		if scope.WritesAllowed && (scope.Role != string(domain.RoleEditor) || p.CreatedBy != nil && p.CreatedBy.ID == s.user.ID) {
			key := fmt.Sprintf("%d:%d", p.CarID, p.ID)
			row := []InlineButton{
				{Text: "30 мин", CallbackData: "pk_dur:" + key + ":30"},
				{Text: "1 ч", CallbackData: "pk_dur:" + key + ":60"},
				{Text: "2 ч", CallbackData: "pk_dur:" + key + ":120"},
			}
			if !location {
				row = append(row, InlineButton{Text: "3 ч", CallbackData: "pk_dur:" + key + ":180"})
			}
			actions := []InlineButton{{Text: "Уехал", CallbackData: "pk_end:" + key}}
			if err == nil && domain.LedgerCurrency(car.Currency) == "RUB" {
				actions = append([]InlineButton{{Text: "Записать в расходы", CallbackData: "pk_exp:" + key}}, actions...)
			}
			msg.Buttons = [][]InlineButton{row, actions}
		}
		if err == nil && p.ZoneCode != "" && strings.TrimSpace(car.Plate) != "" {
			hours := 1
			if p.ExpiresAt != nil {
				expiry, _ := time.Parse(time.RFC3339, *p.ExpiresAt)
				hours = max(1, int((expiry.Sub(start)+time.Hour-1)/time.Hour))
			}
			number, startSMS := domain.FormatParkingSMS(p.CityCode, p.ZoneCode, car.Plate, hours, "start")
			if number != "" {
				_, extend := domain.FormatParkingSMS(p.CityCode, "", "", 1, "extend")
				_, stop := domain.FormatParkingSMS(p.CityCode, "", "", 0, "stop")
				msg.Buttons = append(msg.Buttons, []InlineButton{
					{Text: "SMS на " + number, CopyText: startSMS},
					{Text: "SMS продлить (" + extend + ")", CopyText: extend},
					{Text: "SMS стоп (" + stop + ")", CopyText: stop},
				})
			}
		}
	}
	if link := s.parkingLink(scope.CarID); link != nil {
		msg.Buttons = append(msg.Buttons, link)
	}
	s.reply(ctx, s.state.ChatID, msg)
}

func (s *chatSession) handleParkingCallback(ctx context.Context, cb *models.CallbackQuery) {
	parts := strings.Split(cb.Data, ":")
	if len(parts) < 3 || len(parts) > 4 ||
		(len(parts) == 4) != (parts[0] == "pk_dur" || parts[0] == "pk_ext") {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка недоступна.")
		return
	}
	car, carErr := strconv.ParseInt(parts[1], 10, 64)
	id, idErr := strconv.ParseInt(parts[2], 10, 64)
	if carErr != nil || idErr != nil || car <= 0 || id <= 0 {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка недоступна.")
		return
	}
	repo, scope, err := s.parkingRepo(ctx, domain.CarID(car), store.PermRecord)
	if err == nil {
		err = s.applyParkingCallback(ctx, repo, scope, id, parts)
	}
	answer := ""
	if err != nil {
		answer = parkingBotError(err)
	}
	_ = s.messenger.AnswerCallback(ctx, cb.ID, answer)
}

func (s *chatSession) applyParkingCallback(ctx context.Context, repo botchatParkingRepo, scope domain.CarScope, id int64, parts []string) error {
	now := s.clock()
	switch parts[0] {
	case "pk_dur", "pk_ext":
		if len(parts) != 4 {
			return store.ErrNotFound
		}
		minutes, err := strconv.Atoi(parts[3])
		if err != nil {
			return store.ErrNotFound
		}
		var in domain.UpdateParkingInput
		if parts[0] == "pk_dur" {
			in.DurationMinutes = &minutes
		} else {
			in.ExtendMinutes = &minutes
		}
		p, err := repo.UpdateParking(ctx, id, in, now)
		if err == nil {
			s.showParking(ctx, repo, scope, &p, false)
		}
		return err
	case "pk_end":
		_, err := repo.FinishParking(ctx, id, now)
		if err == nil {
			s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Парковка завершена."})
		}
		return err
	case "pk_exp":
		if err := rubleInputError(ctx, repo); err != nil {
			return err
		}
		p, err := repo.ParkingByID(ctx, id)
		if err != nil {
			return err
		}
		if scope.Role == string(domain.RoleEditor) && (p.CreatedBy == nil || p.CreatedBy.ID != s.user.ID) {
			return store.ErrRecordForbidden
		}
		var amount int64
		if p.HourlyRateKopecks != nil && p.EndedAt == nil {
			start, _ := time.Parse(time.RFC3339, p.StartedAt)
			amount = domain.EstimateParkingCostKopecks(start, now, *p.HourlyRateKopecks)
		}
		if amount <= 0 && p.ExpenseID == nil {
			msg := OutgoingMessage{Text: "Чтобы записать расход, напишите в чат, например «парковка 150», или откройте парковку в приложении."}
			if link := s.parkingLink(scope.CarID); link != nil {
				msg.Buttons = [][]InlineButton{link}
			}
			s.reply(ctx, s.state.ChatID, msg)
			return nil
		}
		_, e, created, err := repo.RecordParkingExpense(ctx, id, amount, "", p.SpotNote, "", now)
		if err == nil {
			text := "Расход уже записан"
			if created {
				text = "Парковка записана в расходы"
			}
			s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: fmt.Sprintf("%s — %d,%02d ₽.", text, e.Amount/100, e.Amount%100)})
		}
		return err
	default:
		return store.ErrNotFound
	}
}
