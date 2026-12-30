package domain

import "strings"

type UserID int64
type CarID int64

const FamilyMemberLimit = 3

type AccessRole string

const (
	RoleOwner    AccessRole = "owner"
	RoleEditor   AccessRole = "editor"
	RoleFuelOnly AccessRole = "fuel_only"
	RoleViewer   AccessRole = "viewer"
)

// CanRecord reports whether the role may add any records at all.
func (r AccessRole) CanRecord() bool {
	return r == RoleOwner || r == RoleEditor || r == RoleFuelOnly
}

// RecordAuthor is the person who added a garage record.
// Older rows use the car owner when created_by_user_id is null.
type RecordAuthor struct {
	ID          UserID `json:"id"`
	DisplayName string `json:"displayName"`
}

type CarScope struct {
	UserID        UserID
	CarID         CarID
	ActorID       UserID
	Role          string
	OwnerName     string
	WritesAllowed bool
}

// IsMember reports whether the actor is a granted family member rather than
// the car owner. Empty roles are legacy owner scopes.
func (s CarScope) IsMember() bool {
	return ValidMemberRole(s.Role)
}

func (s CarScope) IsFuelOnly() bool {
	return s.Role == string(RoleFuelOnly)
}

func (s CarScope) IsViewer() bool {
	return s.Role == string(RoleViewer)
}

// IsOwner requires the owner role and, when the actor is known, the owner's account.
func (s CarScope) IsOwner() bool {
	return (s.Role == "" || s.Role == string(RoleOwner)) && (s.ActorID == 0 || s.ActorID == s.UserID)
}

func (s CarScope) IsEditor() bool {
	return s.Role == string(RoleEditor)
}

// CanMutateBy reports whether the actor may change a record authored by createdBy.
func (s CarScope) CanMutateBy(createdBy *RecordAuthor) bool {
	if s.IsOwner() {
		return true
	}
	if s.IsEditor() || s.IsFuelOnly() {
		return createdBy != nil && createdBy.ID == s.ActorID
	}
	return false
}

type User struct {
	ID                   UserID               `json:"id"`
	TelegramID           int64                `json:"telegramId"`
	DisplayName          string               `json:"displayName"`
	AvatarURL            string               `json:"avatarUrl,omitempty"`
	InterfaceTourVersion string               `json:"interfaceTourVersion"`
	PayAnalytics         bool                 `json:"-"`
	CarLimit             int                  `json:"carLimit"`
	ActiveCarCount       int                  `json:"activeCarCount"`
	CityCode             string               `json:"cityCode,omitempty"`
	SuggestedCityCode    string               `json:"suggestedCityCode,omitempty"`
	Notifications        NotificationSettings `json:"notifications"`
	Access               Access               `json:"-"`
	InvitesLeft          *int                 `json:"-"`
	Whitelisted          bool                 `json:"-"`
	ChannelMember        bool                 `json:"-"`
	WhitelistNote        string               `json:"-"`
}

func (u User) AllowsAnalyticsInsights() bool {
	return u.Access.Tier == TierClub || (u.PayAnalytics && u.Access.AllowsWrite())
}

func (u User) AllowsCarCount(active int) bool {
	return u.CarLimit == UnlimitedCarLimit || active <= u.CarLimit
}

type NotificationSettings struct {
	DueSoon         bool `json:"dueSoon"`
	Overdue         bool `json:"overdue"`
	MonthlyReport   bool `json:"monthlyReport"`
	AIInsights      bool `json:"aiInsights"`
	WeeklyDigest    bool `json:"weeklyDigest"`
	MissedFuel      bool `json:"missedFuel"`
	WeatherAlerts   bool `json:"weatherAlerts"`
	Recommendations bool `json:"recommendations"`
}

func (n NotificationSettings) Allows(status MaintenanceStatus) bool {
	return status == MaintenanceDueSoon && n.DueSoon || status == MaintenanceOverdue && n.Overdue
}

type NotificationSettingsPatch struct {
	DueSoon         *bool
	Overdue         *bool
	MonthlyReport   *bool
	AIInsights      *bool
	WeeklyDigest    *bool
	MissedFuel      *bool
	WeatherAlerts   *bool
	CityCode        *string
	Recommendations *bool
}

type CarOption struct {
	Currency          string     `json:"currency,omitempty"`
	OnboardingPending bool       `json:"onboardingPending"`
	ID                CarID      `json:"id"`
	Name              string     `json:"name"`
	ArchivedAt        *string    `json:"archivedAt"`
	AccessRole        AccessRole `json:"accessRole"`
	OwnerDisplayName  string     `json:"ownerDisplayName,omitempty"`
	OwnerUserID       UserID     `json:"-"`
	WritesAllowed     bool       `json:"writesAllowed"`
}

func (c CarOption) IsOwner() bool {
	return c.AccessRole == RoleOwner
}

func (c CarOption) IsMember() bool {
	return ValidMemberRole(string(c.AccessRole))
}

func (c CarOption) IsFuelOnly() bool {
	return c.AccessRole == RoleFuelOnly
}

func (c CarOption) IsViewer() bool {
	return c.AccessRole == RoleViewer
}

type CarProfileInput struct {
	Name string  `json:"name"`
	Spec *string `json:"spec,omitempty"`
}

func (in *CarProfileInput) Trim() {
	in.Name = strings.TrimSpace(in.Name)
	if in.Spec != nil {
		in.Spec = new(strings.TrimSpace(*in.Spec))
	}
}

func (in CarProfileInput) Validate() error {
	return in.validateWithPlate(nil)
}

func (in CarProfileInput) validateWithPlate(plate *string) error {
	car := Car{Name: in.Name, PhotoStyle: Cover}
	if in.Spec != nil {
		car.Spec = *in.Spec
	}
	if plate != nil {
		car.Plate = *plate
	}
	return ValidateCar(car)
}

type CarSetup struct {
	Currency string `json:"currency,omitempty"`
	CarProfileInput
	VIN                *string    `json:"vin,omitempty"`
	CoverCatalogID     *string    `json:"coverCatalogId,omitempty"`
	Plate              *string    `json:"plate,omitempty"`
	Powertrain         Powertrain `json:"powertrain,omitempty"`
	BatteryCapacityKwh *float64   `json:"batteryCapacityKwh,omitempty"`
}

func (in *CarSetup) Normalize() error {
	in.Trim()
	if in.Plate != nil {
		in.Plate = new(strings.TrimSpace(*in.Plate))
	}
	if in.VIN != nil {
		vin, err := normalizeVIN(*in.VIN)
		if err != nil {
			return err
		}
		in.VIN = &vin
	}
	if in.Powertrain != "" {
		powertrain, err := NormalizePowertrain(Powertrain(strings.ToLower(strings.TrimSpace(string(in.Powertrain)))))
		if err != nil {
			return err
		}
		in.Powertrain = powertrain
	}
	return ValidateBatteryCapacityKwh(in.BatteryCapacityKwh)
}

func (in CarSetup) Validate() error {
	if !SupportedCurrency(LedgerCurrency(in.Currency)) {
		return &ValidationError{"currency", "Выберите поддерживаемую валюту."}
	}
	return in.CarProfileInput.validateWithPlate(in.Plate)
}
