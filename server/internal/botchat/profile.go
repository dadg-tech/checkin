package botchat

import (
	"bytes"
	"context"
	_ "embed"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
)

//go:embed assets/bot-avatar.jpg
var defaultBotAvatarJPEG []byte

const (
	MaxBotNameRunes             = 64
	MaxBotShortDescriptionRunes = 120
	MaxBotDescriptionRunes      = 512
)

// BotProfile describes the Telegram profile metadata and defaults for Check-in.
type BotProfile struct {
	Name             string
	ShortDescription string
	Description      string
	MenuButtonText   string
	MenuButtonURL    string
	DisableGroups    bool
	AvatarJPEG       []byte
}

// SyncProfileOptions controls which optional profile fields are pushed to Telegram.
type SyncProfileOptions struct {
	SkipPhoto bool
}

// SyncProfileReport summarizes what was updated in Telegram.
type SyncProfileReport struct {
	NameSynced             bool
	ShortDescriptionSynced bool
	DescriptionSynced      bool
	PhotoSynced            bool
	MenuButtonSynced       bool
	SettingsSynced         bool
	Warnings               []string
}

// ProfileAPI is the subset of github.com/go-telegram/bot.Bot needed to sync a bot profile.
type ProfileAPI interface {
	SetMyName(ctx context.Context, params *bot.SetMyNameParams) (bool, error)
	SetMyShortDescription(ctx context.Context, params *bot.SetMyShortDescriptionParams) (bool, error)
	SetMyDescription(ctx context.Context, params *bot.SetMyDescriptionParams) (bool, error)
	SetMyProfilePhoto(ctx context.Context, params *bot.SetMyProfilePhotoParams) (bool, error)
	SetChatMenuButton(ctx context.Context, params *bot.SetChatMenuButtonParams) (bool, error)
	SetMySettings(ctx context.Context, params *bot.SetMySettingsParams) (bool, error)
}

// DefaultBotProfile returns the minimalist Telegram profile for the personal garage bot.
func DefaultBotProfile(appPublicURL string) (BotProfile, error) {
	menuURL, err := normalizeWebAppURL(appPublicURL)
	if err != nil {
		return BotProfile{}, err
	}
	return BotProfile{
		Name:             "Чек-ин",
		ShortDescription: "Расходы, пробег и напоминания по машине прямо в переписке.",
		Description: strings.Join([]string{
			"Спросите «Что по машине?» — получите расходы за месяц, пробег и ближайшие дела.",
			"",
			"Чтобы записать расход, напишите «мойка 900» или пришлите фото чека.",
			"",
			"Чтобы не забыть про машину, напишите «Напомни через неделю проверить масло».",
			"",
			"Уведомления включаются и отключаются командой /notifications.",
		}, "\n"),
		MenuButtonText: garageMenuButtonText,
		MenuButtonURL:  menuURL,
		DisableGroups:  true,
		AvatarJPEG:     defaultBotAvatarJPEG,
	}, nil
}

// Validate checks Telegram Bot API length limits and URL constraints.
func (p BotProfile) Validate() error {
	if strings.TrimSpace(p.Name) == "" {
		return errors.New("bot name must not be empty")
	}
	if utf8.RuneCountInString(p.Name) > MaxBotNameRunes {
		return fmt.Errorf("bot name exceeds %d characters", MaxBotNameRunes)
	}
	if utf8.RuneCountInString(p.ShortDescription) > MaxBotShortDescriptionRunes {
		return fmt.Errorf("bot short description exceeds %d characters", MaxBotShortDescriptionRunes)
	}
	if utf8.RuneCountInString(p.Description) > MaxBotDescriptionRunes {
		return fmt.Errorf("bot description exceeds %d characters", MaxBotDescriptionRunes)
	}
	if p.MenuButtonURL != "" {
		parsed, err := url.Parse(p.MenuButtonURL)
		if err != nil || parsed.Scheme != "https" || parsed.Hostname() == "" || parsed.User != nil {
			return errors.New("menu button WebApp URL must be an absolute HTTPS URL")
		}
		if strings.TrimSpace(p.MenuButtonText) == "" {
			return errors.New("menu button text must not be empty when URL is set")
		}
	}
	return nil
}

// SyncProfile pushes name, descriptions, avatar, menu button, and group restriction to Telegram.
func SyncProfile(ctx context.Context, api ProfileAPI, profile BotProfile, opts SyncProfileOptions) (SyncProfileReport, error) {
	if api == nil {
		return SyncProfileReport{}, errors.New("telegram profile API client is required")
	}
	if err := profile.Validate(); err != nil {
		return SyncProfileReport{}, err
	}

	var report SyncProfileReport

	if _, err := api.SetMyName(ctx, &bot.SetMyNameParams{Name: profile.Name}); err != nil {
		return report, fmt.Errorf("setMyName: %w", redactURLError("telegram setMyName", err))
	}
	report.NameSynced = true

	if _, err := api.SetMyShortDescription(ctx, &bot.SetMyShortDescriptionParams{
		ShortDescription: profile.ShortDescription,
	}); err != nil {
		return report, fmt.Errorf("setMyShortDescription: %w", redactURLError("telegram setMyShortDescription", err))
	}
	report.ShortDescriptionSynced = true

	if _, err := api.SetMyDescription(ctx, &bot.SetMyDescriptionParams{
		Description: profile.Description,
	}); err != nil {
		return report, fmt.Errorf("setMyDescription: %w", redactURLError("telegram setMyDescription", err))
	}
	report.DescriptionSynced = true

	if !opts.SkipPhoto && len(profile.AvatarJPEG) > 0 {
		if _, err := api.SetMyProfilePhoto(ctx, &bot.SetMyProfilePhotoParams{
			Photo: models.InputProfilePhotoStatic{
				Photo:           "attach://avatar.jpg",
				MediaAttachment: bytes.NewReader(profile.AvatarJPEG),
			},
		}); err != nil {
			return report, fmt.Errorf("setMyProfilePhoto: %w", redactURLError("telegram setMyProfilePhoto", err))
		}
		report.PhotoSynced = true
	}

	if profile.MenuButtonURL != "" {
		if _, err := api.SetChatMenuButton(ctx, &bot.SetChatMenuButtonParams{
			MenuButton: &models.MenuButtonWebApp{
				Type:   models.MenuButtonTypeWebApp,
				Text:   profile.MenuButtonText,
				WebApp: models.WebAppInfo{URL: profile.MenuButtonURL},
			},
		}); err != nil {
			return report, fmt.Errorf("setChatMenuButton: %w", redactURLError("telegram setChatMenuButton", err))
		}
		report.MenuButtonSynced = true
	} else {
		report.Warnings = append(report.Warnings, "APP_PUBLIC_URL не задан или не HTTPS — кнопка меню Mini App не обновлялась")
	}

	if profile.DisableGroups {
		canJoin := false
		if _, err := api.SetMySettings(ctx, &bot.SetMySettingsParams{
			CanJoinGroups: &canJoin,
		}); err != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("setMySettings пропущен: %v", redactURLError("telegram setMySettings", err)))
		} else {
			report.SettingsSynced = true
		}
	}

	return report, nil
}

func normalizeWebAppURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Hostname() == "" || parsed.User != nil {
		return "", errors.New("APP_PUBLIC_URL must be an absolute HTTP or HTTPS URL")
	}
	if parsed.Scheme != "https" {
		return "", nil
	}
	if parsed.Path == "" {
		parsed.Path = "/"
	}
	return parsed.String(), nil
}
