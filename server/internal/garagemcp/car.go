package garagemcp

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"checkin/server/internal/app/garage"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type carEditTarget struct {
	CarID          domain.CarID `json:"carId" jsonschema:"Explicit ID of an active car owned by the user."`
	IdempotencyKey string       `json:"idempotencyKey" jsonschema:"A unique key for this edit. Reuse only for the same file or changes."`
}

func (in carEditTarget) request() actionRequest {
	return actionRequest{CarID: &in.CarID, IdempotencyKey: in.IdempotencyKey}
}

type carEdit struct {
	carEditTarget
	Name  *string                  `json:"name,omitempty" jsonschema:"Make and model or display name, up to 80 characters."`
	Spec  *string                  `json:"spec,omitempty" jsonschema:"Version, year and trim, up to 80 characters."`
	Plate *string                  `json:"plate,omitempty" jsonschema:"Confirmed registration plate, up to 24 characters."`
	VIN   *string                  `json:"vin,omitempty" jsonschema:"Exact user-provided 17-character VIN. Never infer it."`
	Items []domain.CarPassportItem `json:"items,omitempty" jsonschema:"Only confirmed passport rows to add or update by key. At most 12 rows in total."`
}

func updateCar(ctx context.Context, car mcpCarWriteStore, in carEdit, key string) (int64, bool, error) {
	if !carGrant(ctx).AllowsPassportEdit() && (in.Plate != nil || in.VIN != nil || len(in.Items) != 0) {
		return 0, false, errors.New("passport consent required")
	}
	return car.MCPUpdateCar(ctx, store.MCPCarChanges{Name: in.Name, Spec: in.Spec, Plate: in.Plate, VIN: in.VIN, Items: in.Items}, key)
}

const studioPrompt = `Отредактируй приложенные фото автомобиля пользователя с помощью генератора изображений. Если их нет, попроси фото спереди в три четверти. Образец Чек-ина используй только для ракурса, освещения и кадрирования. Машину бери исключительно с фотографий пользователя. Сохрани точные пропорции и длину кузова, цвет и фактуру краски, оптику, решётку, бамперы, обвес, наклейки, тонировку, зеркала, посадку, рисунок и цвет дисков, шины и суппорты. Не переноси детали BMW с образца. Если важная деталь не видна, попроси ещё один ракурс. Номер оставь пустым.
Фотореалистичный студийный кадр спереди в три четверти, нос влево, виден левый борт. Камера на высоте фар, прямые колёса, длинные мягкие белые блики софтбоксов, холодный контровой свет. Весь автомобиль в кадре, включая колёса и зеркала. Горизонтальный кадр около 2.2:1, машина по центру почти во всю ширину. Прозрачный фон (alpha), слабая контактная тень, без окружения, текста и интерфейса.
Сверь результат с исходником. Подготовь оптимизированный WebP или PNG до 8 МиБ и 16 Мп с прозрачным фоном. Покажи в чате готовый файл и название машины. Дождись явного согласия заменить текущую обложку именно этим файлом. Только после этого передай согласованный файл инструменту установки обложки. Если нужен SHA-256, вычисли его по этому файлу. Не загружай исходное фото.`

type coverStyle struct {
	ReferenceURL string `json:"referenceUrl"`
	Instructions string `json:"instructions"`
}

type coverInput struct {
	carEditTarget
	SHA256 string `json:"sha256" jsonschema:"Hex SHA-256 of the exact transparent PNG/WebP shown to and approved by the user."`
}

type coverTicket struct {
	UploadURL   string `json:"uploadUrl"`
	UploadToken string `json:"uploadToken"`
}

func (a *adapter) registerCarEdits(server *mcp.Server) {
	addAction(server, a, carDetailsWritePort, "update_car", "Заполнить карточку автомобиля",
		"Show the proposed fields and car to the owner and obtain confirmation first. Update supplied nonempty fields only. Never infer VIN or hidden details. Cannot archive or delete a car.", updateCar)
	mcp.AddTool(server, readTool("get_car_cover_style", "Образец обложки Чек-ина",
		"Before generating a car cover from user photos, fetch the reference image at referenceUrl and use it as a style reference with the attached photos in your image generator. No upload or changes."),
		func(context.Context, *mcp.CallToolRequest, struct{}) (*mcp.CallToolResult, coverStyle, error) {
			return nil, coverStyle{a.issuer + "/bmw-g30-studio.webp", studioPrompt}, nil
		})
	tool := writeTool("prepare_car_cover_upload", "Заменить обложку автомобиля",
		"Only after the owner approves the generated preview. Within 5 minutes POST the exact PNG/WebP bytes (max 8 MiB, transparent background) to uploadUrl on this MCP server with Authorization: Bearer <uploadToken>. No multipart or redirects. Never display the token. A new ticket supersedes the previous one for this car and connection.")
	*tool.Annotations.DestructiveHint = true
	tool.Annotations.IdempotentHint = false
	mcp.AddTool(server, tool, a.prepareCover)
}

func (a *adapter) prepareCover(ctx context.Context, _ *mcp.CallToolRequest, in coverInput) (*mcp.CallToolResult, coverTicket, error) {
	const tool = "prepare_car_cover_upload"
	key, err := mcpIdempotencyKey(tool, in.IdempotencyKey)
	if err != nil {
		return nil, coverTicket{}, err
	}
	hash, err := hex.DecodeString(in.SHA256)
	if err != nil || len(hash) != sha256.Size {
		return nil, coverTicket{}, errors.New("expected a 64-digit hex SHA-256")
	}
	car, err := a.attachmentStore(ctx, &in.CarID, tool)
	if err != nil {
		return nil, coverTicket{}, err
	}
	token, ok := ctx.Value(tokenDigestKey{}).([sha256.Size]byte)
	if !ok {
		return nil, coverTicket{}, errors.New("authentication required")
	}
	secret := "cku_" + rand.Text() + rand.Text()
	ticket := sha256.Sum256([]byte(secret))
	if err := car.PrepareMCPCover(ctx, token[:], ticket[:], hash, key, time.Now()); err != nil {
		return nil, coverTicket{}, mapWriteError(tool, err)
	}
	return nil, coverTicket{a.issuer + "/api/v1/mcp/cover", secret}, nil
}

type addCarInput struct {
	Currency       string  `json:"currency,omitempty" jsonschema:"Ledger currency code confirmed by the owner, such as EUR. Defaults to RUB. The ledger currency cannot be changed after setup."`
	IdempotencyKey string  `json:"idempotencyKey" jsonschema:"Required non-blank client key (up to 128 characters) to safely deduplicate retries. Use a new key for each distinct car."`
	Name           string  `json:"name" jsonschema:"Make and model or display name, 1 to 80 characters."`
	Spec           *string `json:"spec,omitempty" jsonschema:"Optional version, year and trim, up to 80 characters."`
	VIN            *string `json:"vin,omitempty" jsonschema:"Optional exact user-provided 17-character VIN. Never infer it."`
}

type carLifecycleTarget struct {
	CarID domain.CarID `json:"carId" jsonschema:"Explicit positive ID of a car owned by the user."`
}

type carArchiveState struct {
	ID       domain.CarID `json:"id"`
	Archived bool         `json:"archived"`
}

type initializeLastService struct {
	Date       string `json:"date" jsonschema:"Date of the last scheduled service in YYYY-MM-DD format, no later than today."`
	OdometerKm *int64 `json:"odometerKm,omitempty" jsonschema:"Optional odometer reading at the last service (1 to 9999999 km)."`
}

type initializeCalendar struct {
	IntervalMonths int64   `json:"intervalMonths" jsonschema:"Scheduled service interval in months (1 to 120)."`
	IntervalKm     *int64  `json:"intervalKm,omitempty" jsonschema:"Optional service interval in kilometers (100 to 500000). Requires lastService.odometerKm."`
	FirstDueDate   *string `json:"firstDueDate,omitempty" jsonschema:"Next due date in YYYY-MM-DD format when lastService is omitted. Omit when lastService is provided."`
}

type initializeGarageInput struct {
	Currency    string                 `json:"currency,omitempty" jsonschema:"Ledger currency code confirmed by the owner, such as EUR. Defaults to RUB. The ledger currency cannot be changed after setup."`
	CarID       domain.CarID           `json:"carId" jsonschema:"Explicit ID of the owned pending car returned by list_cars with onboardingPending=true."`
	Name        string                 `json:"name" jsonschema:"Make and model or display name, 1 to 80 characters."`
	Spec        *string                `json:"spec,omitempty" jsonschema:"Optional version, year and trim, up to 80 characters."`
	VIN         *string                `json:"vin,omitempty" jsonschema:"Optional exact user-provided 17-character VIN. Never infer it."`
	OdometerKm  *int64                 `json:"odometerKm,omitempty" jsonschema:"Optional current odometer reading in kilometers (1 to 9999999)."`
	LastService *initializeLastService `json:"lastService,omitempty" jsonschema:"Optional last scheduled service details."`
	Calendar    *initializeCalendar    `json:"calendar,omitempty" jsonschema:"Optional scheduled maintenance interval configuration."`
}

type initializeGarageReceipt struct {
	ID        domain.CarID `json:"id"`
	Completed bool         `json:"completed"`
}

func isGarageManagementTool(name string) bool {
	switch name {
	case "initialize_garage", "add_car", "archive_car", "restore_car":
		return true
	default:
		return false
	}
}

func (a *adapter) registerCarLifecycle(server *mcp.Server) {
	mcp.AddTool(server, writeTool("initialize_garage", "Настроить новый гараж",
		"Complete initial setup for an owned pending car (onboardingPending=true in list_cars). Show the proposed details to the owner and obtain confirmation first. Never call add_car for initial setup when a pending car exists. Retrying the exact same normalized data is safe."), a.initializeGarage)
	mcp.AddTool(server, writeTool("add_car", "Добавить автомобиль",
		"Add an additional car to the owner's garage. Check list_cars first: if an owned car has onboardingPending=true, use initialize_garage instead. Show the proposed details to the owner and obtain confirmation first. Retrying the same key and data returns the same ID with created=false."), a.addCar)
	archive := writeTool("archive_car", "Перенести машину в архив",
		"Archive a car owned by the user to free an active slot and revoke pending share links. Show the target car to the owner and obtain confirmation first. Repeatable. Cannot delete a car.")
	*archive.Annotations.DestructiveHint = true
	mcp.AddTool(server, archive, a.archiveCar)
	mcp.AddTool(server, writeTool("restore_car", "Вернуть машину из архива",
		"Restore an archived car owned by the user back to active slots if the garage limit allows. Show the target car to the owner and obtain confirmation first. Repeatable."), a.restoreCar)
}

func (a *adapter) initializeGarage(ctx context.Context, _ *mcp.CallToolRequest, in initializeGarageInput) (*mcp.CallToolResult, initializeGarageReceipt, error) {
	const tool = "initialize_garage"
	car, err := a.carStore(ctx, &in.CarID, tool)
	if err != nil {
		return nil, initializeGarageReceipt{}, err
	}
	if !carGrant(ctx).AllowsPassportEdit() && in.VIN != nil {
		return nil, initializeGarageReceipt{}, errors.New("passport consent required")
	}
	input := domain.OnboardingInput{
		CarSetup: domain.CarSetup{
			Currency:        in.Currency,
			CarProfileInput: domain.CarProfileInput{Name: in.Name, Spec: in.Spec},
			VIN:             in.VIN,
		},
		OdometerKm: in.OdometerKm,
	}
	if in.LastService != nil {
		input.LastService = &struct {
			Date       string `json:"date"`
			OdometerKm *int64 `json:"odometerKm"`
		}{
			Date:       strings.TrimSpace(in.LastService.Date),
			OdometerKm: in.LastService.OdometerKm,
		}
	}
	if in.Calendar != nil {
		var firstDue *string
		if in.Calendar.FirstDueDate != nil {
			trimmed := strings.TrimSpace(*in.Calendar.FirstDueDate)
			firstDue = &trimmed
		}
		input.Calendar = &struct {
			IntervalMonths int64   `json:"intervalMonths"`
			IntervalKm     *int64  `json:"intervalKm"`
			FirstDueDate   *string `json:"firstDueDate"`
		}{
			IntervalMonths: in.Calendar.IntervalMonths,
			IntervalKm:     in.Calendar.IntervalKm,
			FirstDueDate:   firstDue,
		}
	}
	if err := car.FinishOnboarding(ctx, input, domain.Today(), domain.MaxClientToday()); err != nil {
		return nil, initializeGarageReceipt{}, mapWriteError(tool, err)
	}
	return nil, initializeGarageReceipt{ID: in.CarID, Completed: true}, nil
}

func (a *adapter) addCar(ctx context.Context, _ *mcp.CallToolRequest, in addCarInput) (*mcp.CallToolResult, writeReceipt, error) {
	const tool = "add_car"
	key, err := mcpIdempotencyKey(tool, in.IdempotencyKey)
	if err != nil {
		return nil, writeReceipt{}, err
	}
	userID, ok := ctx.Value(authenticatedUserKey{}).(domain.UserID)
	if !ok {
		return nil, writeReceipt{}, errors.New("authentication required")
	}
	grant := carGrant(ctx)
	if !grant.AllowsPassportEdit() && in.VIN != nil {
		return nil, writeReceipt{}, errors.New("passport consent required")
	}
	input := domain.CarSetup{
		Currency:        in.Currency,
		CarProfileInput: domain.CarProfileInput{Name: in.Name, Spec: in.Spec},
		VIN:             in.VIN,
	}
	id, created, err := a.store.MCPCreateCar(ctx, userID, input, key, grant)
	if err != nil {
		return nil, writeReceipt{}, mapWriteError(tool, err)
	}
	return nil, writeReceipt{ID: int64(id), Created: created}, nil
}

func (a *adapter) archiveCar(ctx context.Context, _ *mcp.CallToolRequest, in carLifecycleTarget) (*mcp.CallToolResult, carArchiveState, error) {
	const tool = "archive_car"
	if _, err := a.carStore(ctx, &in.CarID, tool); err != nil {
		return nil, carArchiveState{}, err
	}
	userID, ok := ctx.Value(authenticatedUserKey{}).(domain.UserID)
	if !ok {
		return nil, carArchiveState{}, errors.New("authentication required")
	}
	if err := garage.SetArchived(ctx, a.store, userID, in.CarID, true); err != nil {
		return nil, carArchiveState{}, mapWriteError(tool, err)
	}
	return nil, carArchiveState{ID: in.CarID, Archived: true}, nil
}

func (a *adapter) restoreCar(ctx context.Context, _ *mcp.CallToolRequest, in carLifecycleTarget) (*mcp.CallToolResult, carArchiveState, error) {
	const tool = "restore_car"
	if _, err := a.carStore(ctx, &in.CarID, tool); err != nil {
		return nil, carArchiveState{}, err
	}
	userID, ok := ctx.Value(authenticatedUserKey{}).(domain.UserID)
	if !ok {
		return nil, carArchiveState{}, errors.New("authentication required")
	}
	if err := garage.SetArchived(ctx, a.store, userID, in.CarID, false); err != nil {
		return nil, carArchiveState{}, mapWriteError(tool, err)
	}
	return nil, carArchiveState{ID: in.CarID, Archived: false}, nil
}
