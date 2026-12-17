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
