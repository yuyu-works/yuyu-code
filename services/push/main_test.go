package main

import (
	"strings"
	"testing"
)

func env(values map[string]string) func(string) string {
	return func(name string) string { return values[name] }
}

func TestLoadConfigDefaults(t *testing.T) {
	c, err := loadConfig(env(map[string]string{"PUSH_DRY_RUN": "1"}))
	if err != nil {
		t.Fatal(err)
	}
	if c.listen != ":8080" || len(c.origins) != 1 || c.origins[0] != defaultOrigin || c.verifyURL != defaultVerifyURL ||
		c.apns.topic != defaultTopic || !c.dryRun || c.clientIPHeader != "" {
		t.Fatalf("config %+v", c)
	}
}

func TestLoadConfigSending(t *testing.T) {
	values := map[string]string{
		"PUSH_APNS_KEY_FILE":    "/run/secrets/AuthKey.p8",
		"PUSH_APNS_KEY_ID":      "ABC123DEFG",
		"PUSH_APNS_TEAM_ID":     "DEF123GHIJ",
		"PUSH_ORIGIN":           "HTTPS://Push.Example.com:443/, http://127.0.0.1:18461",
		"PUSH_VERIFY_URL":       "http://127.0.0.1:18420/api/v1/me",
		"PUSH_CLIENT_IP_HEADER": "x-real-ip",
	}
	c, err := loadConfig(env(values))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(c.origins, " ") != "https://push.example.com http://127.0.0.1:18461" {
		t.Errorf("origins %q", c.origins)
	}
	if c.clientIPHeader != "X-Real-Ip" || c.dryRun || c.apns.keyID != "ABC123DEFG" || c.apnsKeyFile != "/run/secrets/AuthKey.p8" {
		t.Errorf("config %+v", c)
	}
	for name, bad := range map[string]string{
		"PUSH_APNS_KEY_ID":  "abc",
		"PUSH_APNS_TEAM_ID": "",
		"PUSH_DRY_RUN":      "yes",
	} {
		changed := map[string]string{}
		for k, v := range values {
			changed[k] = v
		}
		changed[name] = bad
		if _, err := loadConfig(env(changed)); err == nil {
			t.Errorf("%s=%q taken", name, bad)
		}
	}
}

func TestParseOrigin(t *testing.T) {
	good := map[string]string{
		"https://yuyu-code-push.anzhiyu.com": "https://yuyu-code-push.anzhiyu.com",
		"https://push.example.com/":     "https://push.example.com",
		"https://push.example.com:8443": "https://push.example.com:8443",
		"http://Example.com:80":         "http://example.com",
		"http://[::1]:80":               "http://[::1]",
		" http://127.0.0.1:18461 ":      "http://127.0.0.1:18461",
		"https://push.example.com:443/": "https://push.example.com",
	}
	for raw, want := range good {
		if got, err := parseOrigin(raw); err != nil || got != want {
			t.Errorf("%q: %q, %v; want %q", raw, got, err, want)
		}
	}
	for _, raw := range []string{"", "push.example.com", "ftp://push.example.com", "https://push.example.com/v1",
		"https://user@push.example.com", "https://push.example.com?x=1", "https://push.example.com#x"} {
		if got, err := parseOrigin(raw); err == nil {
			t.Errorf("%q taken as %q", raw, got)
		}
	}
}

func TestParseVerifyURL(t *testing.T) {
	for _, raw := range []string{"https://code.anzhiyu.com/api/v1/me", "http://127.0.0.1:18420/api/v1/me",
		"http://localhost:18420/api/v1/me", "http://[::1]:18420/api/v1/me"} {
		if _, err := parseVerifyURL(raw); err != nil {
			t.Errorf("%q: %v", raw, err)
		}
	}
	for _, raw := range []string{"http://code.anzhiyu.com/api/v1/me", "ftp://code.anzhiyu.com", "https:///me",
		"https://user:pass@code.anzhiyu.com/me"} {
		if _, err := parseVerifyURL(raw); err == nil {
			t.Errorf("%q taken", raw)
		}
	}
}
