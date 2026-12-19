package domain

import (
	"slices"
	"strings"
	"unicode/utf8"
)

type Checklist struct {
	Name  string   `json:"name"`
	Items []string `json:"items"`
}

type InspectionTemplate struct {
	ID int64 `json:"id"`
	Checklist
}

type InspectionReport struct {
	Checklist
	FailedIndexes   []int   `json:"failedIndexes"`
	CreatedIssueIDs []int64 `json:"createdIssueIds"`
}

type Inspection struct {
	ID         int64  `json:"id"`
	Date       string `json:"date"`
	OdometerKm *int64 `json:"odometerKm"`
	InspectionReport
}

func (c Checklist) Equal(other Checklist) bool {
	return c.Name == other.Name && slices.Equal(c.Items, other.Items)
}

func (c *Checklist) Validate() error {
	c.Name = strings.TrimSpace(c.Name)
	if c.Name == "" || utf8.RuneCountInString(c.Name) > 60 {
		return &ValidationError{"name", "Название шаблона должно содержать от 1 до 60 символов."}
	}
	if len(c.Items) < 1 || len(c.Items) > 50 {
		return &ValidationError{"items", "В чек-листе должно быть от 1 до 50 пунктов."}
	}
	c.Items = slices.Clone(c.Items)
	seen := make(map[string]bool, len(c.Items))
	for i, item := range c.Items {
		item = strings.TrimSpace(item)
		if item == "" || utf8.RuneCountInString(item) > 120 {
			return &ValidationError{"items", "В каждом пункте должно быть от 1 до 120 символов."}
		}
		key := strings.ToLower(item)
		if seen[key] {
			return &ValidationError{"items", "Пункты чек-листа не должны повторяться."}
		}
		seen[key] = true
		c.Items[i] = item
	}
	return nil
}

func (t *InspectionTemplate) ValidateInspection(failed []int) error {
	if t.ID <= 0 {
		return &ValidationError{"templateId", "Выберите шаблон осмотра."}
	}
	if err := t.Checklist.Validate(); err != nil {
		return err
	}
	if failed == nil {
		return &ValidationError{"failedIndexes", "Передайте список пунктов с отметкой «Не ОК»."}
	}
	slices.Sort(failed)
	for i, index := range failed {
		if index < 0 || index >= len(t.Items) || (i > 0 && index == failed[i-1]) {
			return &ValidationError{"failedIndexes", "Проверьте номера пунктов с отметкой «Не ОК»."}
		}
	}
	return nil
}
