package domain

type RecallCheckStatus string

const (
	RecallNotAffected RecallCheckStatus = "not_affected"
	RecallCompleted   RecallCheckStatus = "completed"
	RecallPlanned     RecallCheckStatus = "planned"
)

func (status RecallCheckStatus) Valid() bool {
	switch status {
	case RecallNotAffected, RecallCompleted, RecallPlanned:
		return true
	default:
		return false
	}
}

type CarRecallCheck struct {
	CampaignID string            `json:"campaignId"`
	Status     RecallCheckStatus `json:"status"`
	CheckedAt  string            `json:"checkedAt"`
	CreatedBy  *RecordAuthor     `json:"createdBy"`
}
