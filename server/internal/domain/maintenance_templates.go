package domain

import "strings"

// MaintenanceTemplateItem is one scheduled service operation with factory
// normal and severe-service intervals.
type MaintenanceTemplateItem struct {
	Kind                 MaintenanceKind `json:"kind"`
	Title                string          `json:"title"`
	Notes                string          `json:"notes"`
	NormalIntervalMonths int64           `json:"normalIntervalMonths"`
	NormalIntervalKm     int64           `json:"normalIntervalKm"`
	SevereIntervalMonths int64           `json:"severeIntervalMonths"`
	SevereIntervalKm     int64           `json:"severeIntervalKm"`
}

// MaintenanceTemplateCatalog groups maintenance templates for one make and its
// accepted aliases.
type MaintenanceTemplateCatalog struct {
	Make      string                    `json:"make"`
	Aliases   []string                  `json:"aliases"`
	Templates []MaintenanceTemplateItem `json:"templates"`
}

type maintenanceTemplateSpec struct {
	kind                   MaintenanceKind
	title, notes           string
	normalMonths, normalKm int64
	severeMonths, severeKm int64
}

func maintenanceTemplateSet(specs []maintenanceTemplateSpec) []MaintenanceTemplateItem {
	items := make([]MaintenanceTemplateItem, 0, len(specs))
	for _, s := range specs {
		kind := s.kind
		if kind == "" {
			kind = MaintenanceService
		}
		items = append(items, MaintenanceTemplateItem{
			Kind: kind, Title: s.title, Notes: s.notes,
			NormalIntervalMonths: s.normalMonths, NormalIntervalKm: s.normalKm,
			SevereIntervalMonths: s.severeMonths, SevereIntervalKm: s.severeKm,
		})
	}
	return items
}

func standardServiceSpecs(oilMonths, oilKm, oilSevereMonths, oilSevereKm int64, sparkMonths, sparkKm int64) []maintenanceTemplateSpec {
	return []maintenanceTemplateSpec{
		{title: "Замена моторного масла и фильтра", notes: "Масло и масляный фильтр по допуску производителя.", normalMonths: oilMonths, normalKm: oilKm, severeMonths: oilSevereMonths, severeKm: oilSevereKm},
		{title: "Замена воздушного фильтра", notes: "Проверять чаще в пыльных условиях.", normalMonths: 24, normalKm: 30000, severeMonths: 12, severeKm: 15000},
		{title: "Замена салонного фильтра", notes: "Угольный фильтр при городской эксплуатации.", normalMonths: 12, normalKm: 30000, severeMonths: 12, severeKm: 15000},
		{title: "Замена тормозной жидкости", notes: "Проверка влажности и прокачка контура.", normalMonths: 24, normalKm: 30000, severeMonths: 12, severeKm: 30000},
		{title: "Замена охлаждающей жидкости", notes: "Промывка системы и проверка помпы.", normalMonths: 48, normalKm: 60000, severeMonths: 24, severeKm: 40000},
		{title: "Замена свечей зажигания", notes: "Зазор и состояние катушек.", normalMonths: sparkMonths, normalKm: sparkKm, severeMonths: 24, severeKm: 30000},
		{title: "Замена жидкости АКПП", notes: "Частичная или аппаратная замена по регламенту.", normalMonths: 48, normalKm: 60000, severeMonths: 24, severeKm: 40000},
	}
}

var maintenanceTemplateCatalogs = []MaintenanceTemplateCatalog{
	{
		Make:    "BMW",
		Aliases: []string{"БМВ", "Bayerische Motoren Werke"},
		Templates: maintenanceTemplateSet([]maintenanceTemplateSpec{
			{title: "Замена моторного масла и фильтра", notes: "Longlife-04/LL-01, 5–6.5 л по двигателю.", normalMonths: 12, normalKm: 15000, severeMonths: 6, severeKm: 7500},
			{title: "Замена воздушного фильтра", notes: "Проверять после зимней эксплуатации.", normalMonths: 24, normalKm: 30000, severeMonths: 12, severeKm: 15000},
			{title: "Замена салонного фильтра", notes: "Угольный фильтр, 2 шт. на части моделей.", normalMonths: 12, normalKm: 20000, severeMonths: 12, severeKm: 10000},
			{title: "Замена тормозной жидкости", notes: "DOT 4, интервал по CBS.", normalMonths: 24, normalKm: 30000, severeMonths: 12, severeKm: 30000},
			{title: "Замена свечей зажигания", notes: "N20/N55/B48 — по допуску и пробегу.", normalMonths: 48, normalKm: 60000, severeMonths: 24, severeKm: 40000},
			{title: "Замена охлаждающей жидкости", notes: "G48/HT-12, проверка расширительного бачка.", normalMonths: 48, normalKm: 60000, severeMonths: 24, severeKm: 40000},
			{title: "Замена жидкости АКПП ZF", notes: "Поддон с фильтром и масло ZF Lifeguard.", normalMonths: 60, normalKm: 80000, severeMonths: 36, severeKm: 60000},
		}),
	},
	{
		Make:    "Volkswagen",
		Aliases: []string{"VW", "VAG", "Фольксваген"},
		Templates: maintenanceTemplateSet([]maintenanceTemplateSpec{
			{title: "Замена моторного масла и фильтра", notes: "Допуск VW 502 00 / 504 00.", normalMonths: 12, normalKm: 15000, severeMonths: 6, severeKm: 7500},
			{title: "Замена воздушного фильтра", notes: "Фильтр двигателя, проверка корпуса.", normalMonths: 24, normalKm: 30000, severeMonths: 12, severeKm: 15000},
			{title: "Замена салонного фильтра", notes: "Угольный фильтр, 2 шт. на MQB.", normalMonths: 12, normalKm: 30000, severeMonths: 12, severeKm: 15000},
			{title: "Замена тормозной жидкости", notes: "DOT 4, проверка влажности.", normalMonths: 24, normalKm: 30000, severeMonths: 12, severeKm: 30000},
			{title: "Замена свечей зажигания", notes: "TSI/TFSI, момент затяжки по регламенту.", normalMonths: 48, normalKm: 60000, severeMonths: 24, severeKm: 30000},
			{title: "Замена охлаждающей жидкости", notes: "G12++/G13.", normalMonths: 48, normalKm: 60000, severeMonths: 24, severeKm: 40000},
			{title: "Замена масла и фильтра DSG", notes: "DQ250/DQ381 — строго по регламенту.", normalMonths: 48, normalKm: 60000, severeMonths: 24, severeKm: 40000},
		}),
	},
	{
		Make:      "Audi",
		Aliases:   []string{"Ауди"},
		Templates: maintenanceTemplateSet(standardServiceSpecs(12, 15000, 6, 7500, 48, 60000)),
	},
	{
		Make:      "Skoda",
		Aliases:   []string{"Škoda", "Шкода"},
		Templates: maintenanceTemplateSet(standardServiceSpecs(12, 15000, 6, 7500, 48, 60000)),
	},
	{
		Make:      "Toyota",
		Aliases:   []string{"Тойота", "Toyota/Lexus"},
		Templates: maintenanceTemplateSet(standardServiceSpecs(12, 10000, 6, 5000, 48, 60000)),
	},
	{
		Make:      "Lexus",
		Aliases:   []string{"Лексус"},
		Templates: maintenanceTemplateSet(standardServiceSpecs(12, 10000, 6, 5000, 48, 60000)),
	},
	{
		Make:      "Hyundai",
		Aliases:   []string{"Хёндай", "Хендай", "Hyundai/Kia"},
		Templates: maintenanceTemplateSet(standardServiceSpecs(12, 15000, 6, 7500, 48, 60000)),
	},
	{
		Make:      "Kia",
		Aliases:   []string{"Киа", "KIA"},
		Templates: maintenanceTemplateSet(standardServiceSpecs(12, 15000, 6, 7500, 48, 60000)),
	},
	{
		Make:      "Mercedes",
		Aliases:   []string{"Mercedes-Benz", "Merc", "Мерседес", "Мерседес-Бенц"},
		Templates: maintenanceTemplateSet(standardServiceSpecs(12, 15000, 6, 7500, 48, 60000)),
	},
	{
		Make:      "Geely",
		Aliases:   []string{"Джили"},
		Templates: maintenanceTemplateSet(standardServiceSpecs(12, 10000, 6, 5000, 36, 45000)),
	},
	{
		Make:      "Chery",
		Aliases:   []string{"Чери", "Chery Automobile"},
		Templates: maintenanceTemplateSet(standardServiceSpecs(12, 10000, 6, 5000, 36, 45000)),
	},
	{
		Make:      "Haval",
		Aliases:   []string{"Хавейл", "Great Wall", "GWM", "Haval/Great Wall"},
		Templates: maintenanceTemplateSet(standardServiceSpecs(12, 10000, 6, 5000, 36, 45000)),
	},
	{
		Make:      "Mazda",
		Aliases:   []string{"Мазда"},
		Templates: maintenanceTemplateSet(standardServiceSpecs(12, 15000, 6, 7500, 48, 60000)),
	},
	{
		Make:      "Nissan",
		Aliases:   []string{"Ниссан"},
		Templates: maintenanceTemplateSet(standardServiceSpecs(12, 15000, 6, 7500, 48, 60000)),
	},
	{
		Make:      "Honda",
		Aliases:   []string{"Хонда"},
		Templates: maintenanceTemplateSet(standardServiceSpecs(12, 15000, 6, 7500, 48, 60000)),
	},
	{
		Make:    "Subaru",
		Aliases: []string{"Субару"},
		Templates: maintenanceTemplateSet([]maintenanceTemplateSpec{
			{title: "Замена моторного масла и фильтра", notes: "Boxer, допуск 0W-20/5W-30.", normalMonths: 12, normalKm: 15000, severeMonths: 6, severeKm: 7500},
			{title: "Замена воздушного фильтра", notes: "Проверка после пыльных дорог.", normalMonths: 24, normalKm: 30000, severeMonths: 12, severeKm: 15000},
			{title: "Замена салонного фильтра", notes: "Фильтр климатической установки.", normalMonths: 12, normalKm: 30000, severeMonths: 12, severeKm: 15000},
			{title: "Замена тормозной жидкости", notes: "DOT 4.", normalMonths: 24, normalKm: 30000, severeMonths: 12, severeKm: 30000},
			{title: "Замена охлаждающей жидкости", notes: "Subaru Super Coolant.", normalMonths: 48, normalKm: 60000, severeMonths: 24, severeKm: 40000},
			{title: "Замена свечей зажигания", notes: "Boxer, доступ с двух сторон.", normalMonths: 48, normalKm: 60000, severeMonths: 24, severeKm: 30000},
			{title: "Замена жидкости CVT/АКПП", notes: "Линейтроник/гидроавтомат.", normalMonths: 48, normalKm: 60000, severeMonths: 24, severeKm: 40000},
		}),
	},
	{
		Make:      "Volvo",
		Aliases:   []string{"Вольво"},
		Templates: maintenanceTemplateSet(standardServiceSpecs(12, 15000, 6, 7500, 48, 60000)),
	},
	{
		Make:    "Lada",
		Aliases: []string{"ВАЗ", "AvtoVAZ", "VAZ"},
		Templates: maintenanceTemplateSet([]maintenanceTemplateSpec{
			{title: "Замена моторного масла и фильтра", notes: "Допуск производителя, 3.5–4.5 л.", normalMonths: 12, normalKm: 15000, severeMonths: 6, severeKm: 7500},
			{title: "Замена воздушного фильтра", notes: "Проверять чаще в пыльных условиях.", normalMonths: 24, normalKm: 30000, severeMonths: 12, severeKm: 15000},
			{title: "Замена салонного фильтра", notes: "Фильтр отопителя.", normalMonths: 12, normalKm: 30000, severeMonths: 12, severeKm: 15000},
			{title: "Замена тормозной жидкости", notes: "DOT 4.", normalMonths: 24, normalKm: 30000, severeMonths: 12, severeKm: 30000},
			{title: "Замена охлаждающей жидкости", notes: "Антифриз G12+.", normalMonths: 48, normalKm: 60000, severeMonths: 24, severeKm: 40000},
			{title: "Замена ремня ГРМ", notes: "Ремень и ролики, проверка помпы.", normalMonths: 48, normalKm: 60000, severeMonths: 36, severeKm: 45000},
			{title: "Замена свечей зажигания", notes: "Зазор и состояние высоковольтных проводов.", normalMonths: 36, normalKm: 45000, severeMonths: 24, severeKm: 30000},
		}),
	},
}

var maintenanceTemplateByKey = func() map[string]int {
	index := make(map[string]int, len(maintenanceTemplateCatalogs)*3)
	for i, catalog := range maintenanceTemplateCatalogs {
		keys := append([]string{catalog.Make}, catalog.Aliases...)
		for _, key := range keys {
			index[normalizeMaintenanceMake(key)] = i
		}
	}
	return index
}()

func normalizeMaintenanceMake(makeName string) string {
	return strings.ToLower(strings.TrimSpace(strings.Join(strings.Fields(makeName), " ")))
}

// MaintenanceTemplateCatalogs returns every catalog in stable order.
func MaintenanceTemplateCatalogs() []MaintenanceTemplateCatalog {
	out := make([]MaintenanceTemplateCatalog, len(maintenanceTemplateCatalogs))
	copy(out, maintenanceTemplateCatalogs)
	return out
}

// MaintenanceTemplateCatalogForMake resolves a make or alias case-insensitively.
func MaintenanceTemplateCatalogForMake(makeName string) (MaintenanceTemplateCatalog, bool) {
	index, ok := maintenanceTemplateByKey[normalizeMaintenanceMake(makeName)]
	if !ok {
		return MaintenanceTemplateCatalog{}, false
	}
	return maintenanceTemplateCatalogs[index], true
}

// ApplyMaintenanceTemplate plans items for a make, skipping titles already on
// the car. A severe-service plan uses the shorter severe intervals.
func ApplyMaintenanceTemplate(makeName string, severe bool, existingTitles []string) ([]MaintenanceItem, []string, error) {
	catalog, ok := MaintenanceTemplateCatalogForMake(makeName)
	if !ok {
		return nil, nil, &ValidationError{Field: "make", Message: "Выберите марку из каталога шаблонов ТО."}
	}
	existing := make(map[string]bool, len(existingTitles))
	for _, title := range existingTitles {
		existing[strings.ToLower(strings.TrimSpace(title))] = true
	}
	created := make([]MaintenanceItem, 0, len(catalog.Templates))
	skipped := make([]string, 0)
	for _, template := range catalog.Templates {
		key := strings.ToLower(strings.TrimSpace(template.Title))
		if existing[key] {
			skipped = append(skipped, template.Title)
			continue
		}
		existing[key] = true
		item := NewMaintenance(template.Kind)
		item.Title = template.Title
		item.Notes = template.Notes
		months, km := template.NormalIntervalMonths, template.NormalIntervalKm
		if severe {
			months, km = template.SevereIntervalMonths, template.SevereIntervalKm
		}
		item.IntervalMonths = &months
		item.IntervalKm = &km
		created = append(created, item)
	}
	return created, skipped, nil
}
