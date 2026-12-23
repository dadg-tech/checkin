package store

import "fmt"

func (s *CarStore) isPG() bool {
	return s != nil && s.account != nil && s.account.IsPostgres()
}

// sqlJSONEachInts returns a table expression yielding column `value` (int64/bigint)
// from a JSON array text expression.
func sqlJSONEachInts(pg bool, expr, alias string) string {
	if pg {
		return fmt.Sprintf("LATERAL (SELECT (elem)::BIGINT AS value FROM jsonb_array_elements_text((%s)::jsonb) AS elem) %s", expr, alias)
	}
	return fmt.Sprintf("json_each(%s) %s", expr, alias)
}

// sqlJSONEachTexts returns a table expression yielding column `value` (text)
// from a JSON array text expression.
func sqlJSONEachTexts(pg bool, expr, alias string) string {
	if pg {
		return fmt.Sprintf("LATERAL (SELECT elem AS value FROM jsonb_array_elements_text((%s)::jsonb) AS elem) %s", expr, alias)
	}
	return fmt.Sprintf("json_each(%s) %s", expr, alias)
}

// sqlJSONInInts returns a subquery `SELECT value ...` of bigint elements from a JSON array.
func sqlJSONInInts(pg bool, expr string) string {
	if pg {
		return fmt.Sprintf("SELECT (value)::BIGINT FROM jsonb_array_elements_text((%s)::jsonb) AS _j(value)", expr)
	}
	return fmt.Sprintf("SELECT value FROM json_each(%s)", expr)
}

// sqlJSONInTexts returns a subquery `SELECT value ...` of text elements from a JSON array.
func sqlJSONInTexts(pg bool, expr string) string {
	if pg {
		return fmt.Sprintf("SELECT value FROM jsonb_array_elements_text((%s)::jsonb) AS _j(value)", expr)
	}
	return fmt.Sprintf("SELECT value FROM json_each(%s)", expr)
}

// sqlJSONPathInTexts returns a subquery `SELECT value ...` of text elements at JSON object key.
func sqlJSONPathInTexts(pg bool, expr, key string) string {
	if pg {
		return fmt.Sprintf("SELECT value FROM jsonb_array_elements_text(COALESCE((%s)::jsonb -> '%s', '[]'::jsonb)) AS _j(value)", expr, key)
	}
	return fmt.Sprintf("SELECT value FROM json_each(%s, '$.%s')", expr, key)
}

// sqlJSONPathInInts returns a subquery `SELECT value ...` of bigint elements at JSON object key.
func sqlJSONPathInInts(pg bool, expr, key string) string {
	if pg {
		return fmt.Sprintf("SELECT (value)::BIGINT FROM jsonb_array_elements_text(COALESCE((%s)::jsonb -> '%s', '[]'::jsonb)) AS _j(value)", expr, key)
	}
	return fmt.Sprintf("SELECT value FROM json_each(%s, '$.%s')", expr, key)
}

// sqlJSONArrayLen returns an expression evaluating the length of a JSON array stored as text.
func sqlJSONArrayLen(pg bool, expr string) string {
	if pg {
		return fmt.Sprintf("jsonb_array_length((%s)::jsonb)", expr)
	}
	return fmt.Sprintf("json_array_length(%s)", expr)
}

// sqlJSONExtractText returns an expression extracting a top-level string field from a JSON object.
func sqlJSONExtractText(pg bool, expr, key string) string {
	if pg {
		return fmt.Sprintf("((%s)::jsonb ->> '%s')", expr, key)
	}
	return fmt.Sprintf("json_extract(%s, '$.%s')", expr, key)
}

// sqlJSONExtractFirstInt returns the element at index 0 of a JSON integer array.
func sqlJSONExtractFirstInt(pg bool, expr string) string {
	if pg {
		return fmt.Sprintf("(((%s)::jsonb ->> 0)::BIGINT)", expr)
	}
	return fmt.Sprintf("json_extract(%s, '$[0]')", expr)
}

// sqlJSONAgg returns a JSON array text representation (never NULL, defaulting to '[]').
func sqlJSONAgg(pg bool, expr string) string {
	if pg {
		return fmt.Sprintf("COALESCE(json_agg(%s)::text, '[]')", expr)
	}
	return fmt.Sprintf("json_group_array(%s)", expr)
}

// sqlJSONObj constructs a JSON object expression from alternating key/value args.
func sqlJSONObj(pg bool, args string) string {
	if pg {
		return fmt.Sprintf("json_build_object(%s)", args)
	}
	return fmt.Sprintf("json_object(%s)", args)
}

// sqlJSONEachOrderedInts also exposes the zero-based array index as key.
func sqlJSONEachOrderedInts(pg bool, expr, alias string) string {
	if pg {
		return fmt.Sprintf("LATERAL (SELECT elem::bigint AS value, ord - 1 AS key FROM jsonb_array_elements_text((%s)::jsonb) WITH ORDINALITY AS items(elem, ord)) %s", expr, alias)
	}
	return sqlJSONEachInts(pg, expr, alias)
}

func sqlTimestamp(pg bool, expr string, minutes int) string {
	if pg {
		cast := "CAST(" + expr + " AS timestamptz)"
		if minutes == 0 {
			return cast
		}
		return fmt.Sprintf("(%s + INTERVAL '%d minutes')", cast, minutes)
	}
	if minutes == 0 {
		return "julianday(" + expr + ")"
	}
	return fmt.Sprintf("julianday(%s, '+%d minutes')", expr, minutes)
}

// sqlDatePlusDays yields ISO dates for comparisons with stored date text.
func sqlDatePlusDays(pg bool, date, days string) string {
	if pg {
		return fmt.Sprintf("to_char(CAST(%s AS date) + CAST(%s AS integer), 'YYYY-MM-DD')", date, days)
	}
	return fmt.Sprintf("date(%s, '+' || %s || ' days')", date, days)
}

func sqlDayDifference(pg bool, a, b string) string {
	if pg {
		return fmt.Sprintf("CAST(%s AS date) - CAST(%s AS date)", a, b)
	}
	return fmt.Sprintf("julianday(%s) - julianday(%s)", a, b)
}

func flagInt(flag bool) int {
	if flag {
		return 1
	}
	return 0
}

func optionalFlagInt(flag *bool) any {
	if flag == nil {
		return nil
	}
	return flagInt(*flag)
}

func sqlWearDistance(pg bool, end string) string {
	if pg {
		return fmt.Sprintf("CASE WHEN %[1]s IS NOT NULL THEN GREATEST(0, LEAST(%[1]s, COALESCE(s.next_km, %[1]s)) - s.km) END", end)
	}
	return fmt.Sprintf("MAX(0, MIN(%[1]s, COALESCE(s.next_km, %[1]s)) - s.km)", end)
}
