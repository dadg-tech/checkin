package intake

import "testing"

func TestParseDashboard(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		text     string
		explicit bool
		want     int64
		panel    bool
	}{
		{"ODO 84\u202f720 km\nTRIP A 106.2 km\n0 km/h", false, 84720, true},
		{"Одометр:\n\n012345 км", false, 12345, true},
		{"0\nОбщий пробег 8 913 км\nЗапас хода 420 км", false, 8913, true},
		{"084720 km", false, 84720, true},
		{"84720", true, 84720, true},
		{"84720", false, 0, true},
		{"15:15\n0 км/ч\nЗапас хода 520 км 6.1 л/100 км\n84 720 км", false, 84720, true},
		{"TRIP A\n11234 км", false, 0, true},
		{"ODO 456", false, 456, true},
		{"TRIP 12000 km", false, 0, true},
		{"Запас хода 1000 км", false, 0, true},
		{"110 км/ч", false, 0, true},
		{"ODO 52000 mi", false, 0, true},
		{"ODO 054321.8 км", false, 0, true},
		{"ODO 0 км", false, 0, true},
		{"ODO 12345678 km", false, 0, true},
		{"10023 км\n12003 км", false, 0, true},
		{"ODO 84000\nODO 84001", false, 0, true},
		{"", true, 0, true},
		{"", false, 0, false},
		{"Заказ-наряд\nПробег 84 720 км\nМасло 5000", false, 0, false},
		{"АЗС\nИТОГО 2500 ₽", false, 0, false},
		{"ИТОГО 2500 ₽", true, 0, true},
	} {
		km, ok := ParseDashboard(tc.text, tc.explicit)
		if km != tc.want || ok != tc.panel {
			t.Errorf("ParseDashboard(%q, %t) = %d, %t; want %d, %t", tc.text, tc.explicit, km, ok, tc.want, tc.panel)
		}
	}
}
