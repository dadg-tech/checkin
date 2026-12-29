package domain

import (
	"fmt"
	"strings"
)

// DTCSystem identifies the vehicle subsystem encoded by the first character of
// an OBD-II diagnostic trouble code (P/C/B/U).
type DTCSystem string

const (
	DTCSystemPowertrain DTCSystem = "powertrain"
	DTCSystemChassis    DTCSystem = "chassis"
	DTCSystemBody       DTCSystem = "body"
	DTCSystemNetwork    DTCSystem = "network"
)

// DTCInfo is a localized dictionary entry for one diagnostic trouble code.
type DTCInfo struct {
	Code          string        `json:"code"`
	System        DTCSystem     `json:"system"`
	Severity      IssueSeverity `json:"severity"`
	DescriptionRU string        `json:"descriptionRu"`
	DescriptionEN string        `json:"descriptionEn"`
}

// Description returns the code description for a BCP-47-ish language tag.
// Russian is the default; any other language receives English.
func (i DTCInfo) Description(language string) string {
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(language)), "ru") {
		return i.DescriptionRU
	}
	return i.DescriptionEN
}

type dtcEntry struct {
	system   DTCSystem
	severity IssueSeverity
	ru       string
	en       string
}

var dtcEntries = map[string]dtcEntry{
	// Powertrain (P)
	"P0100": {DTCSystemPowertrain, SeverityMedium, "Неисправность цепи датчика массового расхода воздуха", "Mass air flow sensor circuit malfunction"},
	"P0101": {DTCSystemPowertrain, SeverityMedium, "Датчик массового расхода воздуха вне диапазона", "Mass air flow sensor range or performance problem"},
	"P0102": {DTCSystemPowertrain, SeverityMedium, "Низкий уровень сигнала датчика массового расхода воздуха", "Mass air flow sensor low input"},
	"P0103": {DTCSystemPowertrain, SeverityMedium, "Высокий уровень сигнала датчика массового расхода воздуха", "Mass air flow sensor high input"},
	"P0106": {DTCSystemPowertrain, SeverityMedium, "Датчик абсолютного давления во впуске вне диапазона", "Manifold absolute pressure sensor range or performance problem"},
	"P0110": {DTCSystemPowertrain, SeverityMedium, "Неисправность цепи датчика температуры воздуха на впуске", "Intake air temperature sensor circuit malfunction"},
	"P0113": {DTCSystemPowertrain, SeverityMedium, "Высокий уровень сигнала датчика температуры воздуха на впуске", "Intake air temperature sensor high input"},
	"P0115": {DTCSystemPowertrain, SeverityMedium, "Неисправность цепи датчика температуры охлаждающей жидкости", "Engine coolant temperature sensor circuit malfunction"},
	"P0117": {DTCSystemPowertrain, SeverityHigh, "Низкий уровень сигнала датчика температуры охлаждающей жидкости", "Engine coolant temperature sensor low input"},
	"P0118": {DTCSystemPowertrain, SeverityMedium, "Высокий уровень сигнала датчика температуры охлаждающей жидкости", "Engine coolant temperature sensor high input"},
	"P0120": {DTCSystemPowertrain, SeverityMedium, "Неисправность цепи датчика положения дроссельной заслонки", "Throttle position sensor circuit malfunction"},
	"P0121": {DTCSystemPowertrain, SeverityMedium, "Датчик положения дроссельной заслонки вне диапазона", "Throttle position sensor range or performance problem"},
	"P0122": {DTCSystemPowertrain, SeverityMedium, "Низкий уровень сигнала датчика положения дроссельной заслонки", "Throttle position sensor low input"},
	"P0123": {DTCSystemPowertrain, SeverityMedium, "Высокий уровень сигнала датчика положения дроссельной заслонки", "Throttle position sensor high input"},
	"P0130": {DTCSystemPowertrain, SeverityMedium, "Неисправность цепи датчика кислорода (банк 1, датчик 1)", "Oxygen sensor circuit malfunction, bank 1 sensor 1"},
	"P0131": {DTCSystemPowertrain, SeverityMedium, "Низкое напряжение датчика кислорода (банк 1, датчик 1)", "Oxygen sensor low voltage, bank 1 sensor 1"},
	"P0133": {DTCSystemPowertrain, SeverityMedium, "Медленный отклик датчика кислорода (банк 1, датчик 1)", "Oxygen sensor slow response, bank 1 sensor 1"},
	"P0134": {DTCSystemPowertrain, SeverityMedium, "Нет активности датчика кислорода (банк 1, датчик 1)", "Oxygen sensor no activity, bank 1 sensor 1"},
	"P0135": {DTCSystemPowertrain, SeverityMedium, "Неисправность цепи нагрева датчика кислорода (банк 1, датчик 1)", "Oxygen sensor heater circuit malfunction, bank 1 sensor 1"},
	"P0136": {DTCSystemPowertrain, SeverityMedium, "Неисправность цепи датчика кислорода (банк 1, датчик 2)", "Oxygen sensor circuit malfunction, bank 1 sensor 2"},
	"P0138": {DTCSystemPowertrain, SeverityMedium, "Высокое напряжение датчика кислорода (банк 1, датчик 2)", "Oxygen sensor high voltage, bank 1 sensor 2"},
	"P0140": {DTCSystemPowertrain, SeverityMedium, "Нет активности датчика кислорода (банк 1, датчик 2)", "Oxygen sensor no activity, bank 1 sensor 2"},
	"P0141": {DTCSystemPowertrain, SeverityMedium, "Неисправность цепи нагрева датчика кислорода (банк 1, датчик 2)", "Oxygen sensor heater circuit malfunction, bank 1 sensor 2"},
	"P0150": {DTCSystemPowertrain, SeverityMedium, "Неисправность цепи датчика кислорода (банк 2, датчик 1)", "Oxygen sensor circuit malfunction, bank 2 sensor 1"},
	"P0151": {DTCSystemPowertrain, SeverityMedium, "Низкое напряжение датчика кислорода (банк 2, датчик 1)", "Oxygen sensor low voltage, bank 2 sensor 1"},
	"P0153": {DTCSystemPowertrain, SeverityMedium, "Медленный отклик датчика кислорода (банк 2, датчик 1)", "Oxygen sensor slow response, bank 2 sensor 1"},
	"P0155": {DTCSystemPowertrain, SeverityMedium, "Неисправность цепи нагрева датчика кислорода (банк 2, датчик 1)", "Oxygen sensor heater circuit malfunction, bank 2 sensor 1"},
	"P0170": {DTCSystemPowertrain, SeverityMedium, "Коррекция топливной смеси вне нормы (банк 1)", "Fuel trim malfunction, bank 1"},
	"P0171": {DTCSystemPowertrain, SeverityHigh, "Слишком бедная топливная смесь (банк 1)", "System too lean, bank 1"},
	"P0172": {DTCSystemPowertrain, SeverityHigh, "Слишком богатая топливная смесь (банк 1)", "System too rich, bank 1"},
	"P0173": {DTCSystemPowertrain, SeverityMedium, "Коррекция топливной смеси вне нормы (банк 2)", "Fuel trim malfunction, bank 2"},
	"P0174": {DTCSystemPowertrain, SeverityHigh, "Слишком бедная топливная смесь (банк 2)", "System too lean, bank 2"},
	"P0175": {DTCSystemPowertrain, SeverityHigh, "Слишком богатая топливная смесь (банк 2)", "System too rich, bank 2"},
	"P0201": {DTCSystemPowertrain, SeverityHigh, "Неисправность цепи форсунки цилиндра 1", "Fuel injector circuit malfunction, cylinder 1"},
	"P0217": {DTCSystemPowertrain, SeverityHigh, "Перегрев двигателя", "Engine over temperature condition"},
	"P0230": {DTCSystemPowertrain, SeverityHigh, "Неисправность первичной цепи топливного насоса", "Fuel pump primary circuit malfunction"},
	"P0300": {DTCSystemPowertrain, SeverityHigh, "Случайные пропуски зажигания в нескольких цилиндрах", "Random or multiple cylinder misfire detected"},
	"P0301": {DTCSystemPowertrain, SeverityHigh, "Пропуски зажигания в цилиндре 1", "Cylinder 1 misfire detected"},
	"P0302": {DTCSystemPowertrain, SeverityHigh, "Пропуски зажигания в цилиндре 2", "Cylinder 2 misfire detected"},
	"P0303": {DTCSystemPowertrain, SeverityHigh, "Пропуски зажигания в цилиндре 3", "Cylinder 3 misfire detected"},
	"P0304": {DTCSystemPowertrain, SeverityHigh, "Пропуски зажигания в цилиндре 4", "Cylinder 4 misfire detected"},
	"P0305": {DTCSystemPowertrain, SeverityHigh, "Пропуски зажигания в цилиндре 5", "Cylinder 5 misfire detected"},
	"P0306": {DTCSystemPowertrain, SeverityHigh, "Пропуски зажигания в цилиндре 6", "Cylinder 6 misfire detected"},
	"P0307": {DTCSystemPowertrain, SeverityHigh, "Пропуски зажигания в цилиндре 7", "Cylinder 7 misfire detected"},
	"P0308": {DTCSystemPowertrain, SeverityHigh, "Пропуски зажигания в цилиндре 8", "Cylinder 8 misfire detected"},
	"P0325": {DTCSystemPowertrain, SeverityMedium, "Неисправность цепи датчика детонации 1", "Knock sensor 1 circuit malfunction"},
	"P0335": {DTCSystemPowertrain, SeverityHigh, "Неисправность цепи датчика положения коленвала A", "Crankshaft position sensor A circuit malfunction"},
	"P0340": {DTCSystemPowertrain, SeverityHigh, "Неисправность цепи датчика положения распредвала", "Camshaft position sensor circuit malfunction"},
	"P0350": {DTCSystemPowertrain, SeverityMedium, "Неисправность цепи катушки зажигания", "Ignition coil primary or secondary circuit malfunction"},
	"P0400": {DTCSystemPowertrain, SeverityMedium, "Нарушение потока рециркуляции отработавших газов", "Exhaust gas recirculation flow malfunction"},
	"P0401": {DTCSystemPowertrain, SeverityMedium, "Недостаточный поток рециркуляции отработавших газов", "Exhaust gas recirculation flow insufficient"},
	"P0402": {DTCSystemPowertrain, SeverityMedium, "Чрезмерный поток рециркуляции отработавших газов", "Exhaust gas recirculation flow excessive"},
	"P0404": {DTCSystemPowertrain, SeverityMedium, "Клапан рециркуляции отработавших газов вне диапазона", "Exhaust gas recirculation circuit range or performance problem"},
	"P0420": {DTCSystemPowertrain, SeverityHigh, "Эффективность катализатора ниже порога (банк 1)", "Catalyst system efficiency below threshold, bank 1"},
	"P0430": {DTCSystemPowertrain, SeverityHigh, "Эффективность катализатора ниже порога (банк 2)", "Catalyst system efficiency below threshold, bank 2"},
	"P0440": {DTCSystemPowertrain, SeverityMedium, "Неисправность системы улавливания паров топлива", "Evaporative emission system malfunction"},
	"P0441": {DTCSystemPowertrain, SeverityMedium, "Неверный поток продувки системы улавливания паров", "Evaporative emission system incorrect purge flow"},
	"P0442": {DTCSystemPowertrain, SeverityLow, "Небольшая утечка в системе улавливания паров топлива", "Evaporative emission system small leak detected"},
	"P0443": {DTCSystemPowertrain, SeverityMedium, "Неисправность цепи клапана продувки системы улавливания паров", "Evaporative emission purge valve circuit malfunction"},
	"P0446": {DTCSystemPowertrain, SeverityMedium, "Неисправность цепи клапана вентиляции системы улавливания паров", "Evaporative emission vent control circuit malfunction"},
	"P0455": {DTCSystemPowertrain, SeverityMedium, "Большая утечка в системе улавливания паров топлива", "Evaporative emission system large leak detected"},
	"P0456": {DTCSystemPowertrain, SeverityLow, "Очень небольшая утечка в системе улавливания паров топлива", "Evaporative emission system very small leak detected"},
	"P0480": {DTCSystemPowertrain, SeverityMedium, "Неисправность цепи управления вентилятором охлаждения 1", "Cooling fan 1 control circuit malfunction"},
	"P0500": {DTCSystemPowertrain, SeverityMedium, "Неисправность датчика скорости автомобиля", "Vehicle speed sensor malfunction"},
	"P0505": {DTCSystemPowertrain, SeverityMedium, "Неисправность системы регулирования холостого хода", "Idle control system malfunction"},
	"P0506": {DTCSystemPowertrain, SeverityMedium, "Обороты холостого хода ниже ожидаемых", "Idle control system RPM lower than expected"},
	"P0507": {DTCSystemPowertrain, SeverityMedium, "Обороты холостого хода выше ожидаемых", "Idle control system RPM higher than expected"},
	"P0560": {DTCSystemPowertrain, SeverityMedium, "Неисправность напряжения бортовой сети", "System voltage malfunction"},
	"P0562": {DTCSystemPowertrain, SeverityMedium, "Низкое напряжение бортовой сети", "System voltage low"},
	"P0563": {DTCSystemPowertrain, SeverityMedium, "Высокое напряжение бортовой сети", "System voltage high"},
	"P0600": {DTCSystemPowertrain, SeverityMedium, "Неисправность последовательной линии связи", "Serial communication link malfunction"},
	"P0620": {DTCSystemPowertrain, SeverityMedium, "Неисправность цепи управления генератором", "Generator control circuit malfunction"},
	"P0700": {DTCSystemPowertrain, SeverityHigh, "Неисправность системы управления коробкой передач", "Transmission control system malfunction"},
	"P0706": {DTCSystemPowertrain, SeverityMedium, "Неисправность датчика диапазона коробки передач", "Transmission range sensor circuit range or performance problem"},
	"P0715": {DTCSystemPowertrain, SeverityMedium, "Неисправность датчика частоты вращения турбины", "Input or turbine speed sensor circuit malfunction"},
	"P0720": {DTCSystemPowertrain, SeverityMedium, "Неисправность датчика скорости выходного вала", "Output speed sensor circuit malfunction"},
	"P0740": {DTCSystemPowertrain, SeverityMedium, "Неисправность муфты блокировки гидротрансформатора", "Torque converter clutch circuit malfunction"},
	"P0741": {DTCSystemPowertrain, SeverityMedium, "Муфта блокировки гидротрансформатора не выключается", "Torque converter clutch circuit stuck off"},
	"P0750": {DTCSystemPowertrain, SeverityHigh, "Неисправность соленоида переключения A", "Shift solenoid A malfunction"},
	"P0755": {DTCSystemPowertrain, SeverityHigh, "Неисправность соленоида переключения B", "Shift solenoid B malfunction"},
	"P0760": {DTCSystemPowertrain, SeverityHigh, "Неисправность соленоида переключения C", "Shift solenoid C malfunction"},
	"P0770": {DTCSystemPowertrain, SeverityMedium, "Неисправность соленоида переключения E", "Shift solenoid E malfunction"},
	"P1101": {DTCSystemPowertrain, SeverityMedium, "Датчик массового расхода воздуха вне диапазона", "Mass air flow sensor out of range"},

	// Chassis (C)
	"C0035": {DTCSystemChassis, SeverityHigh, "Неисправность цепи датчика скорости переднего левого колеса", "Left front wheel speed sensor circuit malfunction"},
	"C0040": {DTCSystemChassis, SeverityHigh, "Неисправность цепи датчика скорости переднего правого колеса", "Right front wheel speed sensor circuit malfunction"},
	"C0045": {DTCSystemChassis, SeverityHigh, "Неисправность цепи датчика скорости заднего левого колеса", "Left rear wheel speed sensor circuit malfunction"},
	"C0050": {DTCSystemChassis, SeverityHigh, "Неисправность цепи датчика скорости заднего правого колеса", "Right rear wheel speed sensor circuit malfunction"},
	"C0110": {DTCSystemChassis, SeverityHigh, "Неисправность цепи электродвигателя насоса ABS", "ABS pump motor circuit malfunction"},
	"C0121": {DTCSystemChassis, SeverityMedium, "Неисправность цепи реле клапанов ABS", "ABS valve relay circuit malfunction"},
	"C0161": {DTCSystemChassis, SeverityLow, "Неисправность цепи выключателя ABS/TCS", "ABS/TCS switch circuit malfunction"},
	"C0265": {DTCSystemChassis, SeverityMedium, "Неисправность цепи реле электродвигателя ABS", "ABS motor relay circuit malfunction"},
	"C0300": {DTCSystemChassis, SeverityMedium, "Неисправность датчика скорости заднего колеса", "Rear wheel speed sensor malfunction"},
	"C0327": {DTCSystemChassis, SeverityMedium, "Неисправность цепи датчика положения рулевого управления", "Encoder circuit malfunction"},
	"C0550": {DTCSystemChassis, SeverityHigh, "Неисправность электронного блока управления", "Electronic control unit malfunction"},
	"C0561": {DTCSystemChassis, SeverityMedium, "Система стабилизации отключена из-за неисправности", "System disabled information stored"},

	// Body (B)
	"B0001": {DTCSystemBody, SeverityHigh, "Неисправность цепи передней подушки безопасности водителя", "Driver frontal stage 1 deployment control"},
	"B0010": {DTCSystemBody, SeverityHigh, "Неисправность цепи передней подушки безопасности пассажира", "Passenger frontal stage 1 deployment control"},
	"B0020": {DTCSystemBody, SeverityHigh, "Неисправность цепи боковой подушки безопасности слева", "Left side airbag deployment control"},
	"B0051": {DTCSystemBody, SeverityHigh, "Неисправность цепи пиропатрона подушки безопасности", "Squib deployment command"},
	"B0090": {DTCSystemBody, SeverityMedium, "Неисправность датчика удара слева", "Left frontal restraint sensor"},
	"B1000": {DTCSystemBody, SeverityHigh, "Неисправность электронного блока управления кузова", "Body control module malfunction"},
	"B1200": {DTCSystemBody, SeverityLow, "Низкий уровень сигнала цепи управления климатом", "Climate control circuit low"},
	"B1300": {DTCSystemBody, SeverityMedium, "Неисправность цепи блокировки дверей", "Power door lock circuit malfunction"},
	"B1318": {DTCSystemBody, SeverityMedium, "Низкое напряжение бортовой сети блока кузова", "Battery voltage low"},
	"B1342": {DTCSystemBody, SeverityHigh, "Внутренняя неисправность электронного блока управления", "Electronic control unit internal fault"},
	"B1600": {DTCSystemBody, SeverityMedium, "Неисправность транспондера ключа зажигания", "Ignition key transponder malfunction"},
	"B2575": {DTCSystemBody, SeverityLow, "Низкий уровень сигнала цепи управления фарой", "Headlamp control circuit low"},
	"B2610": {DTCSystemBody, SeverityMedium, "Неисправность заслонки отопителя пассажира", "Passenger side HVAC actuator malfunction"},

	// Network (U)
	"U0001": {DTCSystemNetwork, SeverityMedium, "Неисправность шины CAN High Speed", "High speed CAN communication bus malfunction"},
	"U0002": {DTCSystemNetwork, SeverityMedium, "Неисправность шины CAN High Speed 2", "High speed CAN communication bus 2 malfunction"},
	"U0073": {DTCSystemNetwork, SeverityHigh, "Отключена шина связи модулей управления A", "Control module communication bus A off"},
	"U0100": {DTCSystemNetwork, SeverityHigh, "Потеря связи с блоком управления двигателем", "Lost communication with engine or powertrain control module"},
	"U0101": {DTCSystemNetwork, SeverityHigh, "Потеря связи с блоком управления коробкой передач", "Lost communication with transmission control module"},
	"U0102": {DTCSystemNetwork, SeverityMedium, "Потеря связи с блоком управления раздаточной коробкой", "Lost communication with transfer case control module"},
	"U0106": {DTCSystemNetwork, SeverityMedium, "Потеря связи с блоком управления свечами накала", "Lost communication with glow plug control module"},
	"U0114": {DTCSystemNetwork, SeverityMedium, "Потеря связи с блоком управления полным приводом", "Lost communication with four wheel drive clutch control module"},
	"U0121": {DTCSystemNetwork, SeverityHigh, "Потеря связи с блоком управления ABS", "Lost communication with anti-lock brake system control module"},
	"U0122": {DTCSystemNetwork, SeverityMedium, "Потеря связи с блоком управления стабилизацией", "Lost communication with vehicle dynamics control module"},
	"U0126": {DTCSystemNetwork, SeverityMedium, "Потеря связи с датчиком положения рулевого колеса", "Lost communication with steering angle sensor module"},
	"U0131": {DTCSystemNetwork, SeverityMedium, "Потеря связи с блоком управления усилителем руля", "Lost communication with power steering control module"},
	"U0140": {DTCSystemNetwork, SeverityMedium, "Потеря связи с блоком управления кузова", "Lost communication with body control module"},
	"U0141": {DTCSystemNetwork, SeverityMedium, "Потеря связи с блоком управления кузова B", "Lost communication with body control module B"},
	"U0151": {DTCSystemNetwork, SeverityHigh, "Потеря связи с блоком управления подушками безопасности", "Lost communication with restraints control module"},
	"U0155": {DTCSystemNetwork, SeverityMedium, "Потеря связи с приборной панелью", "Lost communication with instrument cluster"},
	"U0164": {DTCSystemNetwork, SeverityMedium, "Потеря связи с блоком управления климатом", "Lost communication with HVAC control module"},
	"U0184": {DTCSystemNetwork, SeverityMedium, "Потеря связи с головным устройством", "Lost communication with radio"},
	"U0199": {DTCSystemNetwork, SeverityMedium, "Потеря связи с блоком управления дверьми A", "Lost communication with door control module A"},
	"U0200": {DTCSystemNetwork, SeverityMedium, "Потеря связи с блоком управления дверьми B", "Lost communication with door control module B"},
	"U0212": {DTCSystemNetwork, SeverityMedium, "Потеря связи с блоком рулевой колонки", "Lost communication with steering column control module"},
	"U0415": {DTCSystemNetwork, SeverityMedium, "Недостоверные данные от блока ABS", "Invalid data received from anti-lock brake system control module"},
	"U0422": {DTCSystemNetwork, SeverityMedium, "Недостоверные данные от блока управления кузова", "Invalid data received from body control module"},
	"U0431": {DTCSystemNetwork, SeverityMedium, "Недостоверные данные от блока управления кузова A", "Invalid data received from body control module A"},
	"U0452": {DTCSystemNetwork, SeverityMedium, "Недостоверные данные от блока подушек безопасности", "Invalid data received from restraints control module"},
	"U1000": {DTCSystemNetwork, SeverityHigh, "Отключение шины CAN", "CAN communication bus off"},
}

var dtcDictionary = func() map[string]DTCInfo {
	dictionary := make(map[string]DTCInfo, len(dtcEntries))
	for code, entry := range dtcEntries {
		dictionary[code] = DTCInfo{
			Code:          code,
			System:        entry.system,
			Severity:      entry.severity,
			DescriptionRU: entry.ru,
			DescriptionEN: entry.en,
		}
	}
	return dictionary
}()

func normalizeDTCCode(code string) string {
	return strings.ToUpper(strings.TrimSpace(code))
}

func dtcSystemFor(code string) DTCSystem {
	if code == "" {
		return DTCSystemPowertrain
	}
	switch code[0] {
	case 'C':
		return DTCSystemChassis
	case 'B':
		return DTCSystemBody
	case 'U':
		return DTCSystemNetwork
	default:
		return DTCSystemPowertrain
	}
}

// LookupDTC returns a known dictionary entry for a normalized OBD-II code.
func LookupDTC(code string) (DTCInfo, bool) {
	info, ok := dtcDictionary[normalizeDTCCode(code)]
	return info, ok
}

// DTCInfoFor always returns an entry. Unknown codes keep their normalized
// code, system inferred from the prefix and a conservative default severity.
func DTCInfoFor(code string) DTCInfo {
	normalized := normalizeDTCCode(code)
	if info, ok := dtcDictionary[normalized]; ok {
		return info
	}
	system := dtcSystemFor(normalized)
	severity := SeverityMedium
	if system == DTCSystemBody {
		severity = SeverityLow
	}
	return DTCInfo{
		Code:          normalized,
		System:        system,
		Severity:      severity,
		DescriptionRU: fmt.Sprintf("Код неисправности %s: описание отсутствует в справочнике.", normalized),
		DescriptionEN: fmt.Sprintf("Diagnostic trouble code %s: description is not available in the dictionary.", normalized),
	}
}

// DTCDescription returns a localized description for a code, including
// fallback text for unknown codes.
func DTCDescription(code, language string) string {
	return DTCInfoFor(code).Description(language)
}

// DTCDraftTitle formats the default symptom title created from a DTC code.
func DTCDraftTitle(code string) string {
	info := DTCInfoFor(code)
	return info.Code + " — " + info.DescriptionRU
}
