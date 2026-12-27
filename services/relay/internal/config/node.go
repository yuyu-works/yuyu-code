package config

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/yuyu-works/yuyu-code/services/relay/link"
)

// minNodePort keeps a node off the ports other services use.
const minNodePort = 1024

// parseNode reads the settings of a node: a relay that joins an account service, which tells it
// the rest. It has no domain, key, web client, host listing, webhooks or sync store.
func parseNode(get func(string) string) (Config, error) {
	for _, name := range []string{
		"KETTU_RELAY_DOMAIN", "KETTU_RELAY_URL", "KETTU_RELAY_IP", "KETTU_RELAY_ACCESS_KEY",
		"KETTU_RELAY_TOKEN_KEYS", "KETTU_RELAY_TOKEN_KEYS_FILE", "KETTU_RELAY_VERIFY_URL",
	} {
		if get(name) != "" {
			return Config{}, errors.New("KETTU_RELAY_NODE cannot be combined with " + name)
		}
	}
	u, err := url.Parse(get("KETTU_RELAY_NODE"))
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") ||
		(u.Scheme != "https" && (u.Scheme != "http" || !link.Loopback(u.Hostname()))) {
		return Config{}, errors.New("KETTU_RELAY_NODE is the account service's https origin, as https://account.example.com")
	}
	c := Config{
		Mode:       IP,
		Node:       u.Scheme + "://" + u.Host,
		Listen:     get("KETTU_RELAY_LISTEN"),
		STUNListen: get("KETTU_RELAY_STUN_LISTEN"),
		RDUDP:      get("KETTU_RELAY_RD_UDP") == "on",
		DataDir:    get("KETTU_RELAY_DATA"),
	}
	if peers := get("KETTU_RELAY_NODE_PROXY_IPS"); peers != "" {
		if c.STUNListen != "" || c.RDUDP {
			return Config{}, errors.New("KETTU_RELAY_NODE_PROXY_IPS requires STUN and desktop UDP to be off")
		}
		for part := range strings.SplitSeq(peers, ",") {
			ip, err := netip.ParseAddr(strings.TrimSpace(part))
			if err != nil || ip.Zone() != "" || !(ip.Unmap().IsGlobalUnicast() || ip.Unmap().IsLoopback()) {
				return Config{}, errors.New("KETTU_RELAY_NODE_PROXY_IPS needs individual unicast IP addresses")
			}
			c.NodeProxyIPs = append(c.NodeProxyIPs, ip.Unmap())
		}
	}
	if !filepath.IsAbs(c.DataDir) {
		return Config{}, errors.New("KETTU_RELAY_NODE needs KETTU_RELAY_DATA, an absolute path")
	}
	host, port, err := net.SplitHostPort(c.Listen)
	if err != nil {
		return Config{}, errors.New("KETTU_RELAY_NODE needs KETTU_RELAY_LISTEN, as 0.0.0.0:24443")
	}
	if host != "" {
		if _, err := netip.ParseAddr(host); err != nil {
			return Config{}, errors.New("KETTU_RELAY_LISTEN is an address and a port, as 0.0.0.0:24443")
		}
	}
	if c.NodePort, err = strconv.Atoi(port); err != nil || c.NodePort < minNodePort || c.NodePort > 65535 {
		return Config{}, errors.New("a node listens on a port from 1024 to 65535")
	}
	for name, value := range map[string]*int{
		"KETTU_RELAY_CONNECTIONS_PER_MINUTE":      &c.ConnectionsPerMinute,
		"KETTU_RELAY_DEVICES_PER_MINUTE":          &c.DevicesPerMinute,
		"KETTU_RELAY_MAX_CONNECTIONS":             &c.MaxConnections,
		"KETTU_RELAY_MAX_CONNECTIONS_PER_ADDRESS": &c.MaxConnectionsPerAddress,
		"KETTU_RELAY_MAX_PENDING_DEVICES":         &c.MaxPendingDevices,
	} {
		if *value, err = number(get, name); err != nil {
			return Config{}, err
		}
	}
	switch v := get("KETTU_RELAY_AUTO_UPDATE"); v {
	case "", "on":
		c.AutoUpdate = true
	case "off":
	default:
		// Whoever wrote something there did not want things left as they were.
		c.Warnings = append(c.Warnings, fmt.Sprintf("KETTU_RELAY_AUTO_UPDATE is on or off, not %q; taking it for off", v))
	}
	return c, nil
}
