package garagemcp

import (
	"context"

	"checkin/server/internal/domain"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func passportConsent(ctx context.Context) error {
	if !carGrant(ctx).AllowsPassportEdit() {
		return &domain.ValidationError{Field: "passport", Message: "passport consent required"}
	}
	return nil
}

type updateCarPassportInput struct {
	carEditTarget
	VIN            *string `json:"vin,omitempty" jsonschema:"Exact user-provided 17-character VIN. Never infer it. Empty string clears it."`
	Plate          *string `json:"plate,omitempty" jsonschema:"Registration plate up to 24 characters. Empty string clears it."`
	Engine         *string `json:"engine,omitempty" jsonschema:"Engine model or designation up to 80 characters. Empty string clears it."`
	EngineNumber   *string `json:"engineNumber,omitempty" jsonschema:"Engine serial number up to 80 characters. Empty string clears it."`
	Trim           *string `json:"trim,omitempty" jsonschema:"Trim or equipment level up to 120 characters. Empty string clears it."`
	Color          *string `json:"color,omitempty" jsonschema:"Body color up to 60 characters. Empty string clears it."`
	ProductionDate *string `json:"productionDate,omitempty" jsonschema:"Production date in YYYY-MM-DD format, no later than today. Empty string clears it."`
	Country        *string `json:"country,omitempty" jsonschema:"Country of origin up to 80 characters. Empty string clears it."`
}

type setOwnershipDetailsInput struct {
	carEditTarget
	PurchaseDate         string          `json:"purchaseDate,omitempty" jsonschema:"Date the car was purchased in YYYY-MM-DD format, no later than today. Omit or use empty string to clear."`
	PurchasePriceKopecks *domain.Kopecks `json:"purchasePriceKopecks,omitempty" jsonschema:"Purchase price as a positive integer in kopecks. Omit to clear."`
	InitialOdometerKm    *int64          `json:"initialOdometerKm,omitempty" jsonschema:"Odometer reading at purchase or receipt in kilometers (0 to 9999999). Omit to clear."`
	ReceivedDate         string          `json:"receivedDate,omitempty" jsonschema:"Date the car was received in YYYY-MM-DD format, no later than today and not before purchaseDate. Omit or use empty string to clear."`
}

type addInsurancePolicyInput struct {
	carEditTarget
	Company        string                     `json:"company" jsonschema:"Insurance company name, up to 120 characters."`
	PolicyNumber   string                     `json:"policyNumber" jsonschema:"Policy number, up to 80 characters."`
	Kind           domain.InsurancePolicyKind `json:"kind" jsonschema:"Policy type: osago, kasko or other."`
	StartDate      string                     `json:"startDate" jsonschema:"Policy start date in YYYY-MM-DD format."`
	EndDate        string                     `json:"endDate" jsonschema:"Policy end date in YYYY-MM-DD format, not earlier than startDate."`
	PremiumKopecks *domain.Kopecks            `json:"premiumKopecks,omitempty" jsonschema:"Optional policy premium as a positive integer in kopecks."`
	Notes          string                     `json:"notes,omitempty" jsonschema:"Optional plain-text notes up to 500 characters."`
}

type updateInsurancePolicyInput struct {
	carEditTarget
	PolicyID       int64                       `json:"policyId" jsonschema:"ID of the insurance policy on the active car, from get_car_passport."`
	Company        *string                     `json:"company,omitempty" jsonschema:"Insurance company name, up to 120 characters."`
	PolicyNumber   *string                     `json:"policyNumber,omitempty" jsonschema:"Policy number, up to 80 characters."`
	Kind           *domain.InsurancePolicyKind `json:"kind,omitempty" jsonschema:"Policy type: osago, kasko or other."`
	StartDate      *string                     `json:"startDate,omitempty" jsonschema:"Policy start date in YYYY-MM-DD format."`
	EndDate        *string                     `json:"endDate,omitempty" jsonschema:"Policy end date in YYYY-MM-DD format, not earlier than startDate."`
	PremiumKopecks *domain.Kopecks             `json:"premiumKopecks,omitempty" jsonschema:"New premium in kopecks as a positive integer."`
	ClearPremium   bool                        `json:"clearPremium,omitempty" jsonschema:"Remove the stored premium. Do not combine with premiumKopecks."`
	Notes          *string                     `json:"notes,omitempty" jsonschema:"Plain-text notes up to 500 characters. Empty string clears notes."`
}

func (a *adapter) registerPassportEdits(server *mcp.Server) {
	addAction(server, a, passportWritePort, "update_car_passport", "Update vehicle passport",
		"Update only the supplied structured passport fields such as VIN, plate, engine, trim, color, production date or country. Empty strings clear optional fields. Show the car and proposed changes and get owner confirmation first. Never infer VIN or engine numbers.", updateCarPassport)
	addAction(server, a, passportWritePort, "set_ownership_details", "Set vehicle ownership details",
		"Replace the car's ownership details: purchase date, purchase price, initial odometer and received date. Omitted fields and numbers are cleared, so read get_car_passport first and send every value to keep. Show the car and details and get owner confirmation first.", setOwnershipDetails)
	addAction(server, a, passportWritePort, "add_insurance_policy", "Add insurance policy",
		"Create an insurance policy (osago, kasko or other) for the car and return its ID. Confirm the car, company, policy number, dates and premium with the owner first. Retrying the same key and data returns the same ID with created=false.", addInsurancePolicy)
	addAction(server, a, passportWritePort, "update_insurance_policy", "Update insurance policy",
		"Change only supplied fields of an existing insurance policy on an active car. Confirm the car, policy ID and changes with the owner first. Set clearPremium to true to clear the premium.", updateInsurancePolicy)
}

func updateCarPassport(ctx context.Context, car mcpPassportWriteStore, in updateCarPassportInput, key string) (int64, bool, error) {
	if err := passportConsent(ctx); err != nil {
		return 0, false, err
	}
	return car.MCPUpdateCarPassport(ctx, domain.CarPassportDetailsChanges{
		VIN: in.VIN, Plate: in.Plate, Engine: in.Engine, EngineNumber: in.EngineNumber,
		Trim: in.Trim, Color: in.Color, ProductionDate: in.ProductionDate, Country: in.Country,
	}, key)
}

func setOwnershipDetails(ctx context.Context, car mcpPassportWriteStore, in setOwnershipDetailsInput, key string) (int64, bool, error) {
	if err := passportConsent(ctx); err != nil {
		return 0, false, err
	}
	return car.MCPSetOwnershipDetails(ctx, domain.CarOwnership{
		PurchaseDate: in.PurchaseDate, PurchasePriceKopecks: in.PurchasePriceKopecks,
		InitialOdometerKm: in.InitialOdometerKm, ReceivedDate: in.ReceivedDate,
	}, key)
}

func addInsurancePolicy(ctx context.Context, car mcpPassportWriteStore, in addInsurancePolicyInput, key string) (int64, bool, error) {
	if err := passportConsent(ctx); err != nil {
		return 0, false, err
	}
	return car.MCPAddInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: in.Company, PolicyNumber: in.PolicyNumber, Kind: in.Kind,
		StartDate: in.StartDate, EndDate: in.EndDate, PremiumKopecks: in.PremiumKopecks, Notes: in.Notes,
	}, key)
}

func updateInsurancePolicy(ctx context.Context, car mcpPassportWriteStore, in updateInsurancePolicyInput, key string) (int64, bool, error) {
	if err := passportConsent(ctx); err != nil {
		return 0, false, err
	}
	return car.MCPUpdateInsurancePolicy(ctx, in.PolicyID, domain.InsurancePolicyChanges{
		Company: in.Company, PolicyNumber: in.PolicyNumber, Kind: in.Kind,
		StartDate: in.StartDate, EndDate: in.EndDate, PremiumKopecks: in.PremiumKopecks, ClearPremium: in.ClearPremium, Notes: in.Notes,
	}, key)
}

type mcpCarOwnership struct {
	PurchaseDate         string  `json:"purchaseDate"`
	PurchasePriceKopecks *string `json:"purchasePriceKopecks"`
	InitialOdometerKm    *int64  `json:"initialOdometerKm"`
	ReceivedDate         string  `json:"receivedDate"`
}

type mcpInsurancePolicy struct {
	ID             int64                      `json:"id"`
	Company        string                     `json:"company"`
	PolicyNumber   string                     `json:"policyNumber"`
	Kind           domain.InsurancePolicyKind `json:"kind"`
	StartDate      string                     `json:"startDate"`
	EndDate        string                     `json:"endDate"`
	PremiumKopecks *string                    `json:"premiumKopecks"`
	Notes          string                     `json:"notes"`
	CreatedAt      string                     `json:"createdAt"`
	UpdatedAt      string                     `json:"updatedAt"`
}

type mcpCarPassport struct {
	VIN               string                   `json:"vin"`
	Plate             string                   `json:"plate"`
	Engine            string                   `json:"engine"`
	EngineNumber      string                   `json:"engineNumber"`
	Trim              string                   `json:"trim"`
	Color             string                   `json:"color"`
	ProductionDate    string                   `json:"productionDate"`
	Country           string                   `json:"country"`
	Ownership         mcpCarOwnership          `json:"ownership"`
	InsurancePolicies []mcpInsurancePolicy     `json:"insurancePolicies"`
	Items             []domain.CarPassportItem `json:"items"`
}

func passportForMCP(p domain.CarPassport) mcpCarPassport {
	out := mcpCarPassport{
		VIN: p.VIN, Plate: p.Plate, Engine: p.Engine, EngineNumber: p.EngineNumber,
		Trim: p.Trim, Color: p.Color, ProductionDate: p.ProductionDate, Country: p.Country,
		Ownership: mcpCarOwnership{
			PurchaseDate:         p.Ownership.PurchaseDate,
			PurchasePriceKopecks: kopecks(p.Ownership.PurchasePriceKopecks),
			InitialOdometerKm:    p.Ownership.InitialOdometerKm,
			ReceivedDate:         p.Ownership.ReceivedDate,
		},
		InsurancePolicies: make([]mcpInsurancePolicy, 0, len(p.InsurancePolicies)),
		Items:             p.Items,
	}
	if out.Items == nil {
		out.Items = []domain.CarPassportItem{}
	}
	for _, policy := range p.InsurancePolicies {
		out.InsurancePolicies = append(out.InsurancePolicies, mcpInsurancePolicy{
			ID: policy.ID, Company: policy.Company, PolicyNumber: policy.PolicyNumber,
			Kind: policy.Kind, StartDate: policy.StartDate, EndDate: policy.EndDate,
			PremiumKopecks: kopecks(policy.PremiumKopecks), Notes: policy.Notes,
			CreatedAt: policy.CreatedAt, UpdatedAt: policy.UpdatedAt,
		})
	}
	return out
}
