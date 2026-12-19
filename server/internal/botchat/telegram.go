package botchat

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
)

const garageMenuButtonText = "Гараж"

var errTelegramFileTooLarge = errors.New("file exceeds maximum allowed size")

type TelegramMessenger struct {
	bot        *bot.Bot
	httpClient *http.Client
}

var _ Messenger = (*TelegramMessenger)(nil)

func NewTelegramMessenger(client *bot.Bot) *TelegramMessenger {
	return &TelegramMessenger{
		bot:        client,
		httpClient: &http.Client{Timeout: 20 * time.Second},
	}
}

func (t *TelegramMessenger) Send(ctx context.Context, chatID int64, msg OutgoingMessage) (int, error) {
	params := &bot.SendMessageParams{
		ChatID: chatID,
		Text:   msg.Text,
	}
	if msg.DisablePreview {
		params.LinkPreviewOptions = &models.LinkPreviewOptions{IsDisabled: bot.True()}
	}
	if msg.ReplyTo > 0 {
		params.ReplyParameters = &models.ReplyParameters{MessageID: msg.ReplyTo}
	}
	if msg.HTML {
		params.ParseMode = models.ParseModeHTML
	}
	if markup := buildInlineKeyboard(msg.Buttons); markup != nil {
		params.ReplyMarkup = markup
	}

	sent, err := t.bot.SendMessage(ctx, params)
	if err != nil {
		return 0, redactURLError("telegram sendMessage", err)
	}
	if sent == nil {
		return 0, nil
	}
	return sent.ID, nil
}

func (t *TelegramMessenger) SendDocument(ctx context.Context, chatID int64, name string, data io.Reader, caption OutgoingMessage) error {
	params := &bot.SendDocumentParams{
		ChatID:   chatID,
		Document: &models.InputFileUpload{Filename: name, Data: data},
		Caption:  caption.Text,
	}
	if caption.HTML {
		params.ParseMode = models.ParseModeHTML
	}
	if markup := buildInlineKeyboard(caption.Buttons); markup != nil {
		params.ReplyMarkup = markup
	}
	_, err := t.bot.SendDocument(ctx, params)
	return redactURLError("telegram sendDocument", err)
}

func (t *TelegramMessenger) Edit(ctx context.Context, chatID int64, messageID int, msg OutgoingMessage) error {
	params := &bot.EditMessageTextParams{
		ChatID:    chatID,
		MessageID: messageID,
		Text:      msg.Text,
	}
	if msg.HTML {
		params.ParseMode = models.ParseModeHTML
	}
	if markup := buildInlineKeyboard(msg.Buttons); markup != nil {
		params.ReplyMarkup = markup
	} else {
		params.ReplyMarkup = emptyInlineKeyboard()
	}

	_, err := t.bot.EditMessageText(ctx, params)
	if isMessageNotModified(err) {
		return nil
	}
	return redactURLError("telegram editMessageText", err)
}

func (t *TelegramMessenger) ConfigureChat(ctx context.Context, chatID int64, publicURL string, commands []models.BotCommand) error {
	if chatID <= 0 {
		return errors.New("telegram chat id must be positive")
	}
	if commands == nil {
		commands = []models.BotCommand{}
	}
	if _, err := t.bot.SetMyCommands(ctx, &bot.SetMyCommandsParams{
		Commands: commands,
		Scope:    &models.BotCommandScopeChat{ChatID: chatID},
	}); err != nil {
		return redactURLError("telegram setMyCommands", err)
	}

	menuURL, ok := webAppMenuURL(publicURL)
	if !ok {
		return nil
	}
	if _, err := t.bot.SetChatMenuButton(ctx, &bot.SetChatMenuButtonParams{
		ChatID: chatID,
		MenuButton: models.MenuButtonWebApp{
			Type:   models.MenuButtonTypeWebApp,
			Text:   garageMenuButtonText,
			WebApp: models.WebAppInfo{URL: menuURL},
		},
	}); err != nil {
		return redactURLError("telegram setChatMenuButton", err)
	}
	return nil
}

func (t *TelegramMessenger) AnswerCallback(ctx context.Context, callbackID, text string) error {
	_, err := t.bot.AnswerCallbackQuery(ctx, &bot.AnswerCallbackQueryParams{
		CallbackQueryID: callbackID,
		Text:            text,
	})
	return redactURLError("telegram answerCallbackQuery", err)
}

func (t *TelegramMessenger) DownloadFile(ctx context.Context, fileID string, maxBytes int64) ([]byte, string, error) {
	file, err := t.bot.GetFile(ctx, &bot.GetFileParams{FileID: fileID})
	if err != nil {
		return nil, "", redactURLError("telegram getFile", err)
	}
	if file.FileSize > 0 && int64(file.FileSize) > maxBytes {
		return nil, "", errTelegramFileTooLarge
	}

	downloadURL := t.bot.FileDownloadLink(file)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, downloadURL, nil)
	if err != nil {
		return nil, "", errors.New("build telegram file request")
	}
	resp, err := t.httpClient.Do(req)
	if err != nil {
		return nil, "", redactURLError("telegram download file", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, "", fmt.Errorf("telegram file download returned status %d", resp.StatusCode)
	}

	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, "", err
	}
	if int64(len(data)) > maxBytes {
		return nil, "", errTelegramFileTooLarge
	}
	return data, path.Base(file.FilePath), nil
}

func buildInlineKeyboard(buttons [][]InlineButton) *models.InlineKeyboardMarkup {
	rows := make([][]models.InlineKeyboardButton, 0, len(buttons))
	for _, row := range buttons {
		if len(row) == 0 {
			continue
		}
		kbRow := make([]models.InlineKeyboardButton, 0, len(row))
		for _, btn := range row {
			kbBtn := models.InlineKeyboardButton{
				Text:  btn.Text,
				Style: btn.Style,
			}
			switch {
			case btn.WebAppURL != "":
				kbBtn.WebApp = &models.WebAppInfo{URL: btn.WebAppURL}
			case btn.URL != "":
				kbBtn.URL = btn.URL
			case btn.CopyText != "":
				kbBtn.CopyText = &models.CopyTextButton{Text: btn.CopyText}
			default:
				kbBtn.CallbackData = btn.CallbackData
			}
			kbRow = append(kbRow, kbBtn)
		}
		rows = append(rows, kbRow)
	}
	if len(rows) == 0 {
		return nil
	}
	return &models.InlineKeyboardMarkup{InlineKeyboard: rows}
}

func emptyInlineKeyboard() *models.InlineKeyboardMarkup {
	return &models.InlineKeyboardMarkup{
		InlineKeyboard: [][]models.InlineKeyboardButton{},
	}
}

func webAppMenuURL(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", false
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || !strings.EqualFold(parsed.Scheme, "https") || parsed.Hostname() == "" || parsed.User != nil {
		return "", false
	}
	parsed.Scheme = "https"
	if parsed.Path == "" {
		parsed.Path = "/"
	}
	return parsed.String(), true
}

func isMessageNotModified(err error) bool {
	return errors.Is(err, bot.ErrorBadRequest) && strings.Contains(strings.ToLower(err.Error()), "message is not modified")
}

func redactURLError(op string, err error) error {
	if err == nil {
		return nil
	}
	var transportErr *url.Error
	if errors.As(err, &transportErr) {
		// Telegram API URLs contain the bot token.
		return fmt.Errorf("%s transport: %w", op, transportErr.Err)
	}
	return err
}
