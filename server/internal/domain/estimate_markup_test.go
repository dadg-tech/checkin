package domain

import (
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"testing"
)

func TestEstimateMarkupFlags(t *testing.T) {
	t.Parallel()
	data, err := os.ReadFile("../../../shared/estimate-markup.fixture.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name, Text string
		Flags      []string
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	for _, tc := range cases {
		t.Run(tc.Name, func(t *testing.T) {
			var got []string
			for _, flag := range EstimateMarkupFlags(ParseEstimate(tc.Text)) {
				got = append(got, fmt.Sprintf("%d:%s:%s", flag.Line, flag.Code, flag.Severity))
				if flag.Question == "" || flag.Message == "" {
					t.Fatalf("missing advice: %+v", flag)
				}
			}
			if !slices.Equal(got, tc.Flags) {
				t.Fatalf("flags = %v, want %v", got, tc.Flags)
			}
		})
	}
}
