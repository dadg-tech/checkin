package botchat

import (
	"bytes"
	"context"
	"image"
	"image/jpeg"
	"strings"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

type scriptedOCR struct {
	mu    sync.Mutex
	texts []string
	seen  []string
	n     int
}

func (s *scriptedOCR) RecognizeText(_ context.Context, data []byte) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seen = append(s.seen, string(data))
	if s.n >= len(s.texts) {
		return "", nil
	}
	text := s.texts[s.n]
	s.n++
	return text, nil
}

func (s *scriptedOCR) calls() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.seen)
}

func (s *scriptedOCR) saw(data []byte) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	want := string(data)
	for _, got := range s.seen {
		if got == want {
			return true
		}
	}
	return false
}

func albumJPEG(n byte) []byte {
	var b bytes.Buffer
	if err := jpeg.Encode(&b, image.NewGray(image.Rect(0, 0, 8+int(n), 8)), nil); err != nil {
		panic(err)
	}
	return b.Bytes()
}

func albumPage(userID int64, id int, group, fileID, caption string) *models.Update {
	update := textUpdate(userID, userID, "")
	update.Message.ID = id
	update.Message.MediaGroupID = group
	update.Message.Caption = caption
	update.Message.Photo = []models.PhotoSize{{FileID: fileID}}
	return update
}

func waitAlbum(t *testing.T, msg *fakeMessenger, before int) []OutgoingMessage {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		got := msg.snapshot()
		if len(got) > before {
			return got
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("album was not recognized, still %d messages", len(msg.snapshot()))
	return nil
}

func expensesForTelegram(t *testing.T, db *store.Store, telegramID int64) []domain.Expense {
	t.Helper()
	user, err := db.UserByTelegram(t.Context(), telegramID)
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.ActiveCarScope(t.Context(), user.ID)
	if err != nil {
		t.Fatal(err)
	}
	return readBotExpenses(t, db.ForCar(scope))
}

func TestAlbumSinglePhotoStaysImmediate(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.albumWindow = time.Hour
	t.Cleanup(svc.Close)
	ocr := &scriptedOCR{texts: []string{"Мойка 900\nИтого 900"}}
	svc.SetIntake(intake.NewEngine(ocr, nil, nil))
	msg.mu.Lock()
	msg.files["one"] = albumJPEG(1)
	msg.mu.Unlock()
	update := textUpdate(777, 777, "")
	update.Message.ID = 41
	update.Message.Photo = []models.PhotoSize{{FileID: "one"}}
	svc.HandleUpdate(ctx, update)
	if ocr.calls() != 1 {
		t.Fatalf("single photo waited for an album window, ocr calls = %d", ocr.calls())
	}
	items := readBotExpenses(t, db.CarStore)
	if len(items) != 1 || items[0].Amount != 90000 || items[0].Category != domain.Wash {
		t.Fatalf("single photo expense = %+v", items)
	}
}

func TestAlbumMergesReceiptPages(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.albumWindow = 20 * time.Millisecond
	t.Cleanup(svc.Close)
	ocr := &scriptedOCR{texts: []string{
		"Дата 10.12.2026\nБензин АИ-95 40 л 2400,50\nКофе 150,00",
		"Омывайка 350,00\nИтого 2900,50",
	}}
	svc.SetIntake(intake.NewEngine(ocr, nil, nil))
	msg.mu.Lock()
	msg.files["a"] = albumJPEG(1)
	msg.files["b"] = albumJPEG(2)
	msg.mu.Unlock()
	before := len(msg.snapshot())
	svc.HandleUpdate(ctx, albumPage(777, 51, "receipt-1", "a", ""))
	svc.HandleUpdate(ctx, albumPage(777, 52, "receipt-1", "b", ""))
	if ocr.calls() != 0 {
		t.Fatal("receipt album recognized before the quiet period")
	}
	card := waitAlbum(t, msg, before)
	svc.Close()
	if ocr.calls() != 2 || len(card) != before+1 || !strings.Contains(card[len(card)-1].Text, "2 750,50") {
		t.Fatalf("merged receipt = %+v, ocr %d", card, ocr.calls())
	}
	items := readBotExpenses(t, db.CarStore)
	if len(items) != 2 {
		t.Fatalf("merged receipt expenses = %+v", items)
	}
	svc.HandleUpdate(ctx, albumPage(777, 51, "receipt-1", "a", ""))
	if len(readBotExpenses(t, db.CarStore)) != 2 {
		t.Fatal("redelivered album page created another expense")
	}
}

func TestAlbumCapsAtFourPages(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, _, msg, _ := setupBotTest(t)
	svc.albumWindow = time.Hour
	t.Cleanup(svc.Close)
	ocr := &scriptedOCR{texts: []string{"Мойка 900\nИтого 900"}}
	svc.SetIntake(intake.NewEngine(ocr, nil, nil))
	msg.mu.Lock()
	for n := byte(1); n <= 5; n++ {
		msg.files[string(rune('a'+n-1))] = albumJPEG(n)
	}
	msg.mu.Unlock()
	// Deliver the highest id first so the cap keeps the earliest pages.
	for id := 5; id >= 1; id-- {
		fileID := string(rune('a' + id - 1))
		svc.HandleUpdate(ctx, albumPage(777, 800+id, "long", fileID, ""))
	}
	if ocr.calls() != 0 {
		t.Fatal("capped album ran before shutdown")
	}
	svc.Close()
	if ocr.calls() != 4 || ocr.saw(albumJPEG(5)) || !ocr.saw(albumJPEG(1)) || !ocr.saw(albumJPEG(4)) {
		t.Fatalf("cap kept pages %+v", ocr.seenLocked())
	}
}

func (s *scriptedOCR) seenLocked() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]string, len(s.seen))
	copy(out, s.seen)
	return out
}

func TestAlbumChatsStayIsolated(t *testing.T) {
	t.Parallel()
	svc, db, msg, _ := setupBotTest(t)
	svc.albumWindow = 15 * time.Millisecond
	t.Cleanup(svc.Close)
	svc.SetIntake(intake.NewEngine(&mappedOCR{pages: map[string]string{
		string(albumJPEG(1)): "Мойка 900",
		string(albumJPEG(2)): "Итого 900",
		string(albumJPEG(3)): "Парковка 150",
		string(albumJPEG(4)): "Итого 150",
	}}, nil, nil))
	msg.mu.Lock()
	msg.files["w1"] = albumJPEG(1)
	msg.files["w2"] = albumJPEG(2)
	msg.files["p1"] = albumJPEG(3)
	msg.files["p2"] = albumJPEG(4)
	msg.mu.Unlock()
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		ctx := context.Background()
		svc.HandleUpdate(ctx, albumPage(777, 11, "shared-group", "w1", ""))
		svc.HandleUpdate(ctx, albumPage(777, 12, "shared-group", "w2", ""))
	}()
	go func() {
		defer wg.Done()
		ctx := context.Background()
		svc.HandleUpdate(ctx, albumPage(888, 21, "shared-group", "p1", ""))
		svc.HandleUpdate(ctx, albumPage(888, 22, "shared-group", "p2", ""))
	}()
	wg.Wait()
	svc.Close()
	wash := expensesForTelegram(t, db.account, 777)
	park := expensesForTelegram(t, db.account, 888)
	if len(wash) != 1 || wash[0].Amount != 90000 || wash[0].Category != domain.Wash {
		t.Fatalf("chat 777 album = %+v", wash)
	}
	if len(park) != 1 || park[0].Amount != 15000 || park[0].Category != domain.Parking {
		t.Fatalf("chat 888 album = %+v", park)
	}
}

type mappedOCR struct {
	mu    sync.Mutex
	pages map[string]string
}

func (m *mappedOCR) RecognizeText(_ context.Context, data []byte) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.pages[string(data)], nil
}
