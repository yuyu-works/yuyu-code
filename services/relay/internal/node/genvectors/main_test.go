package main

import (
	"bytes"
	"os"
	"testing"
)

func TestVectorsAreCurrent(t *testing.T) {
	kept, err := os.ReadFile("../testdata/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(kept, vectors()) {
		t.Fatal("testdata/vectors.json is not what genvectors makes; run it again")
	}
}

func TestRDVectorsAreCurrent(t *testing.T) {
	const file = "../testdata/rd.json"
	current := rdVectors()
	if os.Getenv("UPDATE_RD_VECTORS") == "1" {
		if err := os.WriteFile(file, current, 0644); err != nil {
			t.Fatal(err)
		}
	}
	kept, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(kept, current) {
		t.Fatal("regenerate with UPDATE_RD_VECTORS=1 go test -race ./internal/node/genvectors")
	}
}
