package garagemcp

import (
	"context"
	_ "embed"
	"errors"
	"html"
	"strings"

	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const appURI = "ui://drivein/garage-v1.html"
const appMIME = "text/html;profile=mcp-app"

//go:embed garage.html
var appHTML string

//go:generate python3 ../../../integrations/chatgpt/catalog.py
//go:embed bmw.tsv
var catalog string

func oauthMeta(scopes ...string) mcp.Meta {
	return mcp.Meta{"securitySchemes": []any{map[string]any{"type": "oauth2", "scopes": scopes}}}
}

func toolScopes(name string) store.MCPScopes {
	switch name {
	case "update_car", "get_car_cover_style", "prepare_car_cover_upload":
		return store.MCPEditCar
	case "get_car_passport":
		return store.MCPPassport
	case "update_car_passport", "set_ownership_details", "add_insurance_policy", "update_insurance_policy":
		return store.MCPPassport | store.MCPEditPassport
	case "update_expense", "delete_expense":
		return store.MCPEditExpenses
	case "complete_maintenance", "postpone_maintenance", "resolve_issue", "create_reminder":
		return store.MCPManage
	case "add_expense", "add_open_issue", "add_service_log", "add_odometer_reading", "add_tire_changeover":
		return store.MCPWrite
	case "preview_import_expenses", "commit_import_expenses", "get_import_status", "rollback_import":
		return store.MCPImportExpenses
	case "upload_attachment", "attach_file", "get_attachments", "delete_attachment", "restore_attachment":
		return store.MCPAttachments
	case "update_service_log", "delete_service_log", "update_odometer_reading", "restore_record", "get_record_history":
		return store.MCPEditRecords
	case "update_tire_set", "add_reminder", "update_reminder", "delete_reminder", "add_maintenance", "update_maintenance",
		"update_issue", "reopen_issue", "add_part", "update_part", "mark_part_purchased", "add_warranty", "update_warranty",
		"create_inspection", "complete_inspection", "add_symptom", "update_symptom":
		return store.MCPManageRecords
	}
	if isGarageManagementTool(name) {
		return store.MCPManageCars
	}
	return store.MCPRead
}

func appMeta(name string) mcp.Meta {
	meta := oauthMeta(toolScopes(name).Names()...)
	switch name {
	case "get_car", "get_summary", "get_period_analytics", "get_maintenance", "get_service_history", "prepare_service_visit", "search_bmw",
		"get_car_passport", "get_attachments", "get_expenses", "get_odometer_history", "preview_import_expenses", "get_import_status",
		"get_ownership_cost", "get_cost_per_km", "get_expense_forecast", "get_maintenance_forecast", "get_vehicle_health",
		"get_car_timeline", "get_ownership_report", "compare_ownership", "get_depreciation":
		meta["ui"] = map[string]any{"resourceUri": appURI}
		meta["openai/outputTemplate"] = appURI
	}
	return meta
}

func registerApp(server *mcp.Server, origin string) {
	resourceDomains := []string{}
	imageSource := "'self'"
	if origin != "" {
		resourceDomains = append(resourceDomains, origin)
		imageSource = origin + "/api/v1/mcp/attachments/preview/"
	}
	ui := map[string]any{
		"csp": map[string]any{"connectDomains": []string{}, "resourceDomains": resourceDomains},
	}
	if origin != "" {
		ui["domain"] = origin
	}
	widget := strings.NewReplacer("__ATTACHMENT_CSP__", html.EscapeString(imageSource),
		"__ATTACHMENT_ORIGIN__", html.EscapeString(origin)).Replace(appHTML)
	server.AddResource(&mcp.Resource{URI: appURI, Name: "Check-in", MIMEType: appMIME},
		func(context.Context, *mcp.ReadResourceRequest) (*mcp.ReadResourceResult, error) {
			meta := mcp.Meta{"ui": ui, "openai/widgetDescription": "Interactive Check-in garage view. Summarize only the key finding."}
			return &mcp.ReadResourceResult{Contents: []*mcp.ResourceContents{{
				URI: appURI, MIMEType: appMIME, Text: widget, Meta: meta,
			}}}, nil
		})
}

func registerBMW(server *mcp.Server) {
	mcp.AddTool(server, readTool("search_bmw", "Справочник BMW",
		"Search Check-in BMW examples by chassis, model or engine (e.g. G28 320Li). Narrow the query if hasMore. Never infer an exact VIN configuration."), searchBMW)
}

type catalogQuery struct {
	Query string `json:"query" jsonschema:"BMW chassis, model or engine, 2 to 80 characters."`
}

type variant struct {
	Chassis string `json:"chassis"`
	Model   string `json:"model"`
	Engine  string `json:"engine"`
	Drive   string `json:"drive"`
	Market  string `json:"market"`
	Gearbox string `json:"gearbox"`
}

func searchBMW(_ context.Context, _ *mcp.CallToolRequest, in catalogQuery) (*mcp.CallToolResult, readPage[variant], error) {
	out := readPage[variant]{Items: []variant{}}
	query := strings.ToLower(strings.TrimSpace(in.Query))
	if n := len([]rune(query)); n < 2 || n > 80 {
		return nil, out, errors.New("enter 2–80 characters")
	}
	terms := strings.Fields(query)
rows:
	for row := range strings.SplitSeq(strings.TrimSuffix(catalog, "\n"), "\n") {
		key := strings.ToLower("BMW " + row)
		for _, term := range terms {
			if !strings.Contains(key, term) {
				continue rows
			}
		}
		if len(out.Items) == 20 {
			out.HasMore = true
			break
		}
		f := strings.Split(row, "\t")
		if len(f) == 6 {
			out.Items = append(out.Items, variant{f[0], f[1], f[2], f[3], f[4], f[5]})
		}
	}
	return nil, out, nil
}
