package ai

import (
	"github.com/openai/openai-go"
	"github.com/openai/openai-go/shared"
)

func strictSchema(name string, schema map[string]any) *shared.ResponseFormatJSONSchemaJSONSchemaParam {
	return &shared.ResponseFormatJSONSchemaJSONSchemaParam{
		Name:   name,
		Strict: openai.Bool(true),
		Schema: schema,
	}
}

func objectSchema(properties map[string]any, required ...string) map[string]any {
	return map[string]any{
		"type":                 "object",
		"additionalProperties": false,
		"properties":           properties,
		"required":             required,
	}
}

func arraySchema(items map[string]any) map[string]any {
	return map[string]any{"type": "array", "items": items}
}

var (
	nullableInteger = map[string]any{"type": []string{"integer", "null"}}
	nullableNumber  = map[string]any{"type": []string{"number", "null"}}
	nullableString  = map[string]any{"type": []string{"string", "null"}}
	stringType      = map[string]any{"type": "string"}
	stringArray     = arraySchema(stringType)
)

var voiceExpensesSchema = strictSchema("voice_expenses", objectSchema(map[string]any{
	"items": arraySchema(objectSchema(map[string]any{
		"category":      stringType,
		"amountKopecks": nullableInteger,
		"litersMl":      nullableInteger,
		"odometerKm":    nullableInteger,
		"fullTank":      map[string]any{"type": "boolean"},
		"date":          stringType,
		"place":         stringType,
		"comment":       stringType,
	}, "category", "amountKopecks", "litersMl", "odometerKm", "fullTank", "date", "place", "comment")),
}, "items"))

var receiptParseSchema = strictSchema("receipt_parse", objectSchema(map[string]any{
	"category":      stringType,
	"amountKopecks": nullableInteger,
	"litersMl":      nullableInteger,
	"odometerKm":    nullableInteger,
	"date":          nullableString,
	"comment":       stringType,
	"warnings":      stringArray,
}, "category", "amountKopecks", "litersMl", "odometerKm", "date", "comment", "warnings"))

var estimateParseSchema = strictSchema("estimate_parse", objectSchema(map[string]any{
	"date":         stringType,
	"odometerKm":   nullableInteger,
	"totalKopecks": nullableInteger,
	"items": arraySchema(objectSchema(map[string]any{
		"kind":          stringType,
		"name":          stringType,
		"sku":           stringType,
		"quantity":      nullableNumber,
		"amountKopecks": nullableInteger,
		"operationCode": stringType,
		"zone":          stringType,
	}, "kind", "name", "sku", "quantity", "amountKopecks", "operationCode", "zone")),
	"warnings": stringArray,
}, "date", "odometerKm", "totalKopecks", "items", "warnings"))

var odometerVisionSchema = strictSchema("odometer_vision", objectSchema(map[string]any{
	"odometerKm": nullableInteger,
	"unit":       stringType,
	"confidence": stringType,
	"warning":    stringType,
}, "odometerKm", "unit", "confidence", "warning"))
