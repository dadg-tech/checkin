package botchat

import (
	"reflect"
	"testing"
)

func TestBotchatCarPortMethodLimits(t *testing.T) {
	t.Parallel()
	for _, port := range []reflect.Type{
		reflect.TypeFor[botchatParkingRepo](),
		reflect.TypeFor[botchatFinanceRepo](),
		reflect.TypeFor[botchatServiceRepo](),
		reflect.TypeFor[botchatIntakeRepo](),
		reflect.TypeFor[botchatTelegramRepo](),
	} {
		if count := port.NumMethod(); count > 25 {
			t.Errorf("%s has %d methods, want at most 25", port.Name(), count)
		}
	}
}
