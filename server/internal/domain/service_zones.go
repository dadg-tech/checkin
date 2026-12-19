package domain

type ServiceZone string

var AllServiceZones = []ServiceZone{
	"engine", "transmission", "front", "rear", "brakes", "wheels", "body", "electrical",
}

type SubsystemStatus string

const (
	SubsystemNoData SubsystemStatus = "no_data"
	SubsystemOK     SubsystemStatus = "ok"
	SubsystemSoon   SubsystemStatus = "soon"
	SubsystemUrgent SubsystemStatus = "urgent"
)

type SubsystemSummaryItem struct {
	Zone        ServiceZone     `json:"zone"`
	Status      SubsystemStatus `json:"status"`
	RecordCount int             `json:"recordCount"`
	UrgentCount int             `json:"urgentCount"`
	SoonCount   int             `json:"soonCount"`
}

type VehicleSubsystemSummary struct {
	Items           []SubsystemSummaryItem `json:"items"`
	UnassignedCount int                    `json:"unassignedCount"`
}

func ValidateServiceZones(zones []ServiceZone) error {
	seen := make(map[ServiceZone]bool)
	for _, zone := range zones {
		switch zone {
		case "engine", "transmission", "front", "rear", "brakes", "wheels", "body", "electrical":
		default:
			return &ValidationError{"zones", "Выберите узел автомобиля из списка."}
		}
		if seen[zone] {
			return &ValidationError{"zones", "Укажите каждый узел только один раз."}
		}
		seen[zone] = true
	}
	return nil
}
