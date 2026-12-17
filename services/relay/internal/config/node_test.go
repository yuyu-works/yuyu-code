package config

import (
	"maps"
	"testing"
)

func TestNodeMode(t *testing.T) {
	base := map[string]string{
		"KETTU_RELAY_NODE": "https://account.example.com", "KETTU_RELAY_LISTEN": "0.0.0.0:24443", "KETTU_RELAY_DATA": "/var/lib/yuyu-node",
	}
	parse := func(name, value string) (Config, error) {
		env := maps.Clone(base)
		env[name] = value
		return Parse(func(name string) string { return env[name] })
	}
	c, err := parse("", "")
	if err != nil {
		t.Fatal(err)
	}
	if c.Node != "https://account.example.com" || c.NodePort != 24443 || c.MaxConnections != DefaultNodeConnections {
		t.Errorf("got %+v", c)
	}
	if c.Web || c.Discovery || c.Webhooks || c.Sync || c.Regions {
		t.Errorf("a node offers more than the relay: %+v", c)
	}
	for name, values := range map[string][]string{
		"KETTU_RELAY_NODE":       {"http://account.example.com", "account.example.com", "https://u:p@account.example.com", "https://account.example.com/x"},
		"KETTU_RELAY_LISTEN":     {"", "24443", "0.0.0.0:443", "0.0.0.0:65536", "example.com:24443"},
		"KETTU_RELAY_DATA":       {"", "data"},
		"KETTU_RELAY_DOMAIN":     {"relay.example.com"},
		"KETTU_RELAY_IP":         {"203.0.113.7"},
		"KETTU_RELAY_ACCESS_KEY": {"krk_x"},
		"KETTU_RELAY_TOKEN_KEYS": {"{}"},
		"KETTU_RELAY_VERIFY_URL": {"https://account.example.com/verify"},
	} {
		for _, value := range values {
			if _, err := parse(name, value); err == nil {
				t.Errorf("%s=%q is taken", name, value)
			}
		}
	}
}
