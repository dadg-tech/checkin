-- +goose Up
CREATE TABLE retrofit_projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    status TEXT NOT NULL CHECK (status IN ('planned', 'in_progress', 'completed')),
    budget_kopecks INTEGER CHECK (budget_kopecks BETWEEN 1 AND 10000000000),
    notes TEXT NOT NULL CHECK (length(notes) <= 2000),
    items TEXT NOT NULL CHECK (json_type(items) = 'array' AND json_array_length(items) <= 50),
    UNIQUE (car_id, id)
);

CREATE TABLE retrofit_project_expenses (
    car_id INTEGER NOT NULL,
    project_id INTEGER NOT NULL,
    expense_id INTEGER NOT NULL,
    PRIMARY KEY (car_id, expense_id),
    FOREIGN KEY (car_id, project_id) REFERENCES retrofit_projects(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE
);
CREATE INDEX retrofit_project_expenses_project ON retrofit_project_expenses(car_id, project_id);

-- A journal deletion changes the project's link set outside an explicit project edit.
-- +goose StatementBegin
CREATE TRIGGER retrofit_expense_removed BEFORE DELETE ON expenses
BEGIN
    UPDATE retrofit_projects SET version = version + 1
    WHERE car_id = OLD.car_id AND id = (
        SELECT project_id FROM retrofit_project_expenses WHERE car_id = OLD.car_id AND expense_id = OLD.id
    );
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER retrofit_expense_removed;
DROP TABLE retrofit_project_expenses;
DROP TABLE retrofit_projects;
DELETE FROM mcp_action_receipts WHERE request_key GLOB 'http:retrofit:*';
