package domain

import "testing"

func TestFormatParkingSMS(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		city                ParkingCityCode
		number, zone, plate string
		hours               int
		start, extend, stop string
	}{
		{"msk", "7757", " 1004 ", "а 123 аа 777", 2, "1004*А123АА777*2", "Х1", "С"},
		{"spb", "3065", "1518", "А123АА78", 1, "1518*А123АА78*1*B", "X*1*0", "S"},
		{"kzn", "3116", "439", "А000АА116", 4, "Р16*439*А000АА116*4", "Р16*Х*1", "Р16*С"},
	} {
		t.Run(string(tc.city), func(t *testing.T) {
			for _, action := range []struct {
				name, body string
				hours      int
			}{
				{"start", tc.start, tc.hours},
				{"extend", tc.extend, 1},
				{"stop", tc.stop, 0},
			} {
				number, body := FormatParkingSMS(tc.city, tc.zone, tc.plate, action.hours, action.name)
				if number != tc.number || body != action.body {
					t.Errorf("%s: got %s %q, want %s %q", action.name, number, body, tc.number, action.body)
				}
			}
		})
	}
}
