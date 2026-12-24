package backup

import (
	"context"
	"database/sql"
)

// backupSource is the snapshot capability needed to create a backup.
type backupSource interface {
	Backup(ctx context.Context, outPath string) error
}

type databaseTableStore interface {
	Database() *sql.DB
	TableExists(ctx context.Context, name string) (bool, error)
}

// referenceStore verifies that every upload referenced by the database is
// present in the archive.
type referenceStore interface {
	databaseTableStore
	AllAttachmentFilePaths(ctx context.Context) ([]string, error)
	AllCarPhotoPaths(ctx context.Context) ([]string, error)
	CheckForeignKeys(ctx context.Context) error
}

// credentialStore is the snapshot database port used to discard secrets.
type credentialStore interface {
	databaseTableStore
	IsPostgres() bool
}
