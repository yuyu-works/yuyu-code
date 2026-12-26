package config

import (
	"maps"
	"strings"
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
	if c.Node != "https://account.example.com" || c.NodePort != 24443 || c.MaxConnections != 0 || !c.AutoUpdate {
		t.Errorf("got %+v", c)
	}
	if c.Web || c.Discovery || c.Webhooks || c.Sync || c.Regions {
		t.Errorf("a node offers more than the relay: %+v", c)
	}
	for value, on := range map[string]bool{"on": true, "off": false, "no": false, "0": false, "OFF": false, "On": false} {
		if c, err := parse("KETTU_RELAY_AUTO_UPDATE", value); err != nil || c.AutoUpdate != on || (len(c.Warnings) == 0) != (value == "on" || value == "off") {
			t.Errorf("updates set to %q: %v, warnings %q, %v", value, c.AutoUpdate, c.Warnings, err)
		}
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

func TestNodeProxyIPs(t *testing.T) {
	env := map[string]string{"KETTU_RELAY_NODE": "https://account.example.com", "KETTU_RELAY_LISTEN": ":24443"}
	for _, value := range []string{"*", "0.0.0.0", "::", "ff02::1", "fe80::1%en0", "192.0.2.0/24", "proxy.example.com", "192.0.2.1,"} {
		env["KETTU_RELAY_NODE_PROXY_IPS"] = value
		if _, err := parse(env); err == nil {
			t.Errorf("accepted proxy %q", value)
		}
	}
	env["KETTU_RELAY_NODE_PROXY_IPS"] = "192.0.2.4, 2001:db8::2"
	c, err := parse(env)
	if err != nil || len(c.NodeProxyIPs) != 2 || c.NodeProxyIPs[0].String() != "192.0.2.4" || c.NodeProxyIPs[1].String() != "2001:db8::2" {
		t.Fatalf("node proxy IPs %v, %v", c.NodeProxyIPs, err)
	}
	env["KETTU_RELAY_STUN_LISTEN"] = ":3478"
	if _, err := parse(env); err == nil {
		t.Fatal("proxy node accepted STUN")
	}
	delete(env, "KETTU_RELAY_STUN_LISTEN")
	delete(env, "KETTU_RELAY_NODE")
	delete(env, "KETTU_RELAY_LISTEN")
	if _, err := parse(env); err == nil {
		t.Fatal("standalone relay accepted node proxy IPs")
	}
}

func TestRDUDP(t *testing.T) {
	env := map[string]string{"KETTU_RELAY_NODE": "http://127.0.0.1", "KETTU_RELAY_LISTEN": "127.0.0.1:24443"}
	env["KETTU_RELAY_RD_UDP"] = "on"
	if _, err := parse(env); err == nil || !strings.Contains(err.Error(), "KETTU_RELAY_STUN_LISTEN") {
		t.Fatalf("missing STUN address: %v", err)
	}
	env["KETTU_RELAY_STUN_LISTEN"] = "127.0.0.1:0"
	for _, v := range []string{"", "off", "on", "ON", "yes"} {
		env["KETTU_RELAY_RD_UDP"] = v
		c, err := parse(env)
		if (err != nil) != (v == "ON" || v == "yes") || c.RDUDP != (v == "on") {
			t.Fatalf("setting %q: enabled=%v err=%v", v, c.RDUDP, err)
		}
	}
	delete(env, "KETTU_RELAY_NODE")
	env["KETTU_RELAY_RD_UDP"] = "on"
	if c, err := parse(env); err != nil || c.RDUDP {
		t.Fatalf("standalone relay: enabled=%v err=%v", c.RDUDP, err)
	}
}
