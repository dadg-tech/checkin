package store

import "testing"

func TestDADGLinkMetadataDoesNotDowngradeGeneration(t *testing.T) {
	ctx := t.Context()
	db := openStoreForCarTest(t)
	user, err := db.EnsureUserWithDefaultCar(ctx, 777888, "DADG")
	if err != nil {
		t.Fatal(err)
	}
	const issuer, subject = "https://id.example", "sub_dadg_gen"
	if err := db.LinkDADGIdentityWithLink(ctx, user.ID, issuer, subject, "link-1", 5); err != nil {
		t.Fatal(err)
	}
	if err := db.LinkDADGIdentityWithLink(ctx, user.ID, issuer, subject, "link-1", 2); err != nil {
		t.Fatal(err)
	}
	if err := db.UpdateDADGLinkMetadata(ctx, issuer, subject, "link-1", 1); err != nil {
		t.Fatal(err)
	}
	linkID, gen, err := db.DADGIdentityLink(ctx, issuer, subject)
	if err != nil {
		t.Fatal(err)
	}
	if linkID != "link-1" || gen != 5 {
		t.Fatalf("stored link = (%q, %d), want (link-1, 5)", linkID, gen)
	}
	if err := db.LinkDADGIdentityWithLink(ctx, user.ID, issuer, subject, "", 0); err != nil {
		t.Fatal(err)
	}
	linkID, gen, err = db.DADGIdentityLink(ctx, issuer, subject)
	if err != nil {
		t.Fatal(err)
	}
	if linkID != "link-1" || gen != 5 {
		t.Fatalf("empty metadata cleared link = (%q, %d)", linkID, gen)
	}
	if err := db.UpdateDADGLinkMetadata(ctx, issuer, subject, "link-1", 6); err != nil {
		t.Fatal(err)
	}
	if linkID, gen, err = db.DADGIdentityLink(ctx, issuer, subject); err != nil || linkID != "link-1" || gen != 6 {
		t.Fatalf("metadata upgrade = (%q, %d), %v", linkID, gen, err)
	}
	if err := db.UpdateDADGLinkMetadata(ctx, issuer, subject, "link-2", 1); err != nil {
		t.Fatal(err)
	}
	if linkID, gen, err = db.DADGIdentityLink(ctx, issuer, subject); err != nil || linkID != "link-2" || gen != 1 {
		t.Fatalf("new link id metadata = (%q, %d), %v", linkID, gen, err)
	}
}
