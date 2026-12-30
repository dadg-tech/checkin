package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"unicode"

	"checkin/server/internal/domain"
)

var (
	ErrRetrofitConflict     = errors.New("retrofit project changed")
	ErrRetrofitExpenseTaken = errors.New("expense belongs to another retrofit project")
)

type RetrofitItem struct {
	Kind           string          `json:"kind"`
	Title          string          `json:"title"`
	SKU            string          `json:"sku"`
	PlannedKopecks *domain.Kopecks `json:"plannedKopecks"`
	Done           bool            `json:"done"`
}

type RetrofitProjectInput struct {
	Title         string          `json:"title"`
	Status        string          `json:"status"`
	BudgetKopecks *domain.Kopecks `json:"budgetKopecks"`
	Notes         string          `json:"notes"`
	Items         []RetrofitItem  `json:"items"`
	ExpenseIDs    []int64         `json:"expenseIds"`
}

type RetrofitProject struct {
	ID            int64                `json:"id"`
	Version       int64                `json:"version"`
	CreatedBy     *domain.RecordAuthor `json:"createdBy,omitempty"`
	Title         string               `json:"title"`
	Status        string               `json:"status"`
	BudgetKopecks *domain.Kopecks      `json:"budgetKopecks"`
	Notes         string               `json:"notes"`
	Items         []RetrofitItem       `json:"items"`
	Expenses      []domain.Expense     `json:"expenses"`
}

func (p *RetrofitProjectInput) validate() error {
	p.Title = strings.TrimSpace(p.Title)
	p.Notes = strings.TrimSpace(p.Notes)
	if p.Title == "" || strings.IndexFunc(p.Title, unicode.IsControl) >= 0 {
		return &domain.ValidationError{Field: "title", Message: "Укажите название проекта в одну строку."}
	}
	if err := domain.ValidateLength("title", p.Title, 120); err != nil {
		return err
	}
	if p.Status != "planned" && p.Status != "in_progress" && p.Status != "completed" {
		return &domain.ValidationError{Field: "status", Message: "Выберите статус проекта."}
	}
	if p.BudgetKopecks != nil && (*p.BudgetKopecks <= 0 || *p.BudgetKopecks > domain.MaxExpectedAmountKopecks) {
		return &domain.ValidationError{Field: "budgetKopecks", Message: "Проверьте бюджет проекта."}
	}
	if strings.ContainsRune(p.Notes, 0) {
		return &domain.ValidationError{Field: "notes", Message: "Проверьте текст заметки."}
	}
	if err := domain.ValidateLength("notes", p.Notes, 2000); err != nil {
		return err
	}
	if p.Items == nil || len(p.Items) > 50 {
		return &domain.ValidationError{Field: "items", Message: "Укажите до 50 деталей и работ."}
	}
	p.Items = slices.Clone(p.Items)
	for i := range p.Items {
		item := &p.Items[i]
		item.Title, item.SKU = strings.TrimSpace(item.Title), strings.TrimSpace(item.SKU)
		if item.Kind != "part" && item.Kind != "work" {
			return &domain.ValidationError{Field: "items", Message: "Выберите деталь или работу."}
		}
		if item.Title == "" || strings.IndexFunc(item.Title, unicode.IsControl) >= 0 {
			return &domain.ValidationError{Field: "items", Message: "Укажите название детали или работы в одну строку."}
		}
		if err := domain.ValidateLength("items", item.Title, 120); err != nil {
			return err
		}
		if (item.Kind == "work" && item.SKU != "") || strings.IndexFunc(item.SKU, unicode.IsControl) >= 0 {
			return &domain.ValidationError{Field: "items", Message: "Артикул можно указать только у детали, в одну строку."}
		}
		if err := domain.ValidateLength("items", item.SKU, 80); err != nil {
			return err
		}
		if item.PlannedKopecks != nil && (*item.PlannedKopecks <= 0 || *item.PlannedKopecks > domain.MaxExpectedAmountKopecks) {
			return &domain.ValidationError{Field: "items", Message: "Проверьте стоимость детали или работы."}
		}
	}
	if p.ExpenseIDs == nil || len(p.ExpenseIDs) > 100 {
		return &domain.ValidationError{Field: "expenseIds", Message: "Выберите до 100 расходов."}
	}
	seen := make(map[int64]bool)
	for _, id := range p.ExpenseIDs {
		if id <= 0 || seen[id] {
			return &domain.ValidationError{Field: "expenseIds", Message: "Выберите расходы без повторов."}
		}
		seen[id] = true
	}
	return nil
}

func (s *MaintenanceRepo) RetrofitProjects(ctx context.Context) ([]RetrofitProject, error) {
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	return s.retrofitProjectsTx(ctx, tx, nil)
}

// Read all the matching projects and their current journal entries in two queries.
func (s *MaintenanceRepo) retrofitProjectsTx(ctx context.Context, tx *sql.Tx, id *int64) ([]RetrofitProject, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT id, version, title, status, budget_kopecks, notes, items`+authorColumn+`
		FROM retrofit_projects WHERE car_id = ?1 AND (CAST(?2 AS BIGINT) IS NULL OR id = ?2)
		ORDER BY id DESC`, s.scope.CarID, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	projects := make([]RetrofitProject, 0)
	index := make(map[int64]int)
	for rows.Next() {
		var p RetrofitProject
		var author sql.NullString
		var items []byte
		if err := rows.Scan(&p.ID, &p.Version, &p.Title, &p.Status, &p.BudgetKopecks, &p.Notes, &items, &author); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(items, &p.Items); err != nil {
			return nil, err
		}
		p.CreatedBy = decodeAuthor(author)
		p.Expenses = []domain.Expense{}
		index[p.ID] = len(projects)
		projects = append(projects, p)
	}
	if err := rows.Err(); err != nil || len(projects) == 0 {
		return projects, err
	}
	linked, err := scanAll[retrofitExpenseRow](ctx, tx, `
		SELECT `+expenseSelectCols(s.isPG())+`, l.project_id
		FROM retrofit_project_expenses l
		JOIN expenses e ON e.car_id = l.car_id AND e.id = l.expense_id
		WHERE l.car_id = ?1 AND (CAST(?2 AS BIGINT) IS NULL OR l.project_id = ?2)
		ORDER BY e.entry_date DESC, e.id DESC`, s.scope.CarID, id)
	if err != nil {
		return nil, err
	}
	for i := range linked {
		expense, err := linked[i].toDomain()
		if err != nil {
			return nil, err
		}
		p := &projects[index[linked[i].ProjectID]]
		p.Expenses = append(p.Expenses, expense)
	}
	return projects, nil
}

type retrofitExpenseRow struct {
	expenseRow
	ProjectID int64 `db:"project_id"`
}

func (r retrofitExpenseRow) toDomain() (domain.Expense, error) {
	return r.expenseRow.toDomain()
}

func (s *MaintenanceRepo) retrofitProjectTx(ctx context.Context, tx *sql.Tx, id int64) (RetrofitProject, error) {
	projects, err := s.retrofitProjectsTx(ctx, tx, &id)
	if err != nil {
		return RetrofitProject{}, err
	}
	if len(projects) == 0 {
		return RetrofitProject{}, ErrNotFound
	}
	return projects[0], nil
}

func (s *MaintenanceRepo) CreateRetrofitProject(ctx context.Context, input RetrofitProjectInput, key string) (RetrofitProject, bool, error) {
	var project RetrofitProject
	if strings.TrimSpace(key) == "" {
		return project, false, &domain.ValidationError{Field: "Idempotency-Key", Message: "Укажите ключ записи."}
	}
	if err := domain.ValidateIdempotencyKey(key); err != nil {
		return project, false, err
	}
	if err := input.validate(); err != nil {
		return project, false, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return project, false, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return project, false, err
	}
	actor := actorArg(ctx)
	id, created, err := s.recordActionTx(ctx, tx, "http:retrofit:"+key, []any{actor, input}, func(tx *sql.Tx) (int64, error) {
		items, err := json.Marshal(input.Items)
		if err != nil {
			return 0, err
		}
		var id int64
		err = tx.QueryRowContext(ctx, `
			INSERT INTO retrofit_projects (car_id, created_by_user_id, title, status, budget_kopecks, notes, items)
			VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`, s.scope.CarID, actor, input.Title, input.Status,
			input.BudgetKopecks, input.Notes, string(items)).Scan(&id)
		if err != nil {
			return 0, err
		}
		return id, s.setRetrofitExpenses(ctx, tx, id, input.ExpenseIDs)
	})
	if err != nil {
		return project, false, err
	}
	project, err = s.retrofitProjectTx(ctx, tx, id)
	if !created && errors.Is(err, ErrNotFound) {
		return project, false, ErrIdempotencyConflict
	}
	if err != nil {
		return project, false, err
	}
	err = tx.Commit()
	return project, created && err == nil, err
}

func (s *MaintenanceRepo) UpdateRetrofitProject(ctx context.Context, id int64, input RetrofitProjectInput, version int64) (RetrofitProject, error) {
	var project RetrofitProject
	if version < 1 {
		return project, &domain.ValidationError{Field: "version", Message: "Укажите версию проекта."}
	}
	if err := input.validate(); err != nil {
		return project, err
	}
	items, err := json.Marshal(input.Items)
	if err != nil {
		return project, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return project, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return project, err
	}
	if err := s.requireAuthor(ctx, tx, "retrofit_projects", id); err != nil {
		return project, err
	}
	var current int64
	err = tx.QueryRowContext(ctx, `SELECT version FROM retrofit_projects WHERE car_id = ? AND id = ?`, s.scope.CarID, id).Scan(&current)
	if errors.Is(err, sql.ErrNoRows) {
		return project, ErrNotFound
	}
	if err != nil {
		return project, err
	}
	if current != version {
		return project, ErrRetrofitConflict
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE retrofit_projects SET title = ?, status = ?, budget_kopecks = ?, notes = ?, items = ?, version = version + 1
		WHERE car_id = ? AND id = ?`, input.Title, input.Status, input.BudgetKopecks, input.Notes, string(items), s.scope.CarID, id)
	if err != nil {
		return project, err
	}
	if err := s.setRetrofitExpenses(ctx, tx, id, input.ExpenseIDs); err != nil {
		return project, err
	}
	project, err = s.retrofitProjectTx(ctx, tx, id)
	if err != nil {
		return project, err
	}
	return project, tx.Commit()
}

func (s *MaintenanceRepo) DeleteRetrofitProject(ctx context.Context, id int64) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return err
	}
	if err := s.requireAuthor(ctx, tx, "retrofit_projects", id); err != nil {
		return err
	}
	if err := s.setRetrofitExpenses(ctx, tx, id, nil); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM retrofit_projects WHERE car_id = ? AND id = ?`, s.scope.CarID, id)
	if err := checkDeleted(result, err); err != nil {
		return err
	}
	return tx.Commit()
}

// Only changed links require expense authorship. An editor may keep a payment
// the owner attached to their project, but cannot remove it by deleting the project.
func (s *MaintenanceRepo) setRetrofitExpenses(ctx context.Context, tx *sql.Tx, projectID int64, ids []int64) error {
	carID := s.scope.CarID
	rows, err := tx.QueryContext(ctx, `SELECT expense_id FROM retrofit_project_expenses WHERE car_id = ? AND project_id = ?`, carID, projectID)
	if err != nil {
		return err
	}
	defer rows.Close()
	removed := make(map[int64]bool)
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return err
		}
		removed[id] = true
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range ids {
		if removed[id] {
			delete(removed, id)
			continue
		}
		if err := s.requireAuthor(ctx, tx, "expenses", id); err != nil {
			return err
		}
		var taken bool
		err := tx.QueryRowContext(ctx, `
			SELECT EXISTS (SELECT 1 FROM retrofit_project_expenses WHERE car_id = ?1 AND expense_id = ?2)
			FROM expenses WHERE car_id = ?1 AND id = ?2`, carID, id).Scan(&taken)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if taken {
			return ErrRetrofitExpenseTaken
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO retrofit_project_expenses(car_id, project_id, expense_id) VALUES (?, ?, ?)`, carID, projectID, id); err != nil {
			return err
		}
	}
	for id := range removed {
		if err := s.requireAuthor(ctx, tx, "expenses", id); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM retrofit_project_expenses WHERE car_id = ? AND project_id = ? AND expense_id = ?`, carID, projectID, id); err != nil {
			return err
		}
	}
	return nil
}
