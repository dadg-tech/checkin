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

func TestChatSessionUsesNarrowPorts(t *testing.T) {
	t.Parallel()
	session := reflect.TypeFor[chatSession]()
	wide := reflect.TypeFor[botchatCar]()
	for i := range session.NumField() {
		field := session.Field(i)
		if count := field.Type.NumMethod(); field.Type == wide || count > 25 {
			t.Errorf("chatSession.%s has type %s with %d methods, want a narrow port with at most 25 methods", field.Name, field.Type, count)
		}
	}
}
