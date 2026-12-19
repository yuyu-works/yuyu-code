package main

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestRevocationPollRecovery(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		var logs []string
		logf := func(format string, args ...any) { logs = append(logs, fmt.Sprintf(format, args...)) }
		last := time.Now()
		delays := []time.Duration{0, 1, 2, 4, 5, 5, 1, 1}
		calls := 0
		watchRevocations(ctx, func(context.Context) bool {
			if got := time.Since(last); got != delays[calls]*time.Minute {
				t.Fatalf("call %d after %v", calls, got)
			}
			last = time.Now()
			calls++
			if calls == len(delays) {
				cancel()
			}
			return calls == 6
		}, logf)
		if calls != len(delays) || len(logs) != 3 || !strings.Contains(logs[1], "recovered") {
			t.Fatalf("expected one log per transition, got %d calls and %v", calls, logs)
		}
	})
}
