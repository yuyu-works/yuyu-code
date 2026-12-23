package node

import (
	"cmp"
	"encoding/json"
	"strconv"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

const (
	// defaultConnections is a node's cap when neither its owner nor the account service sets one.
	defaultConnections = 1000
	// connectionMemory is what the Go runtime may use for each connection that the cap allows, and
	// for defaultConnections at least.
	connectionMemory = 200 << 20 / defaultConnections
)

// parseLimits reads a heartbeat's tuning. A value that is missing, of another kind or out of its
// bounds is 0, which stands for the node's own; the others count all the same.
func parseLimits(raw json.RawMessage) relay.Limits {
	var given map[string]json.RawMessage
	if json.Unmarshal(raw, &given) != nil {
		return relay.Limits{}
	}
	number := func(name string, least, most int) int {
		n, err := strconv.Atoi(string(given[name]))
		if err != nil || n < least || n > most {
			return 0
		}
		return n
	}
	return relay.Limits{
		MaxConnections:           number("maxConnections", 100, 4000),
		MaxConnectionsPerAddress: number("maxConnectionsPerAddress", 16, 1000),
		QueuedMessages:           number("queuedMessages", 2, 8),
		Keepalive:                time.Duration(number("keepaliveSeconds", 15, 120)) * time.Second,
		WriteTimeout:             time.Duration(number("writeTimeoutSeconds", 5, 60)) * time.Second,
		InOrder:                  string(given["fairShare"]) == "false",
	}
}

// limits are what the account service asks for, as far as the owner left it open and a computer
// with this much memory can hold.
func limits(raw json.RawMessage, own relay.Options, memory int64) relay.Limits {
	l := parseLimits(raw)
	// Four tenths of the memory for all connections; the service file ends the node at six.
	room := int(min(memory*4/10/connectionMemory, 1<<20))
	l.MaxConnections = min(cmp.Or(l.MaxConnections, defaultConnections), max(room, defaultConnections))
	l.MaxConnections = cmp.Or(own.MaxConnections, l.MaxConnections)
	l.MaxConnectionsPerAddress = cmp.Or(own.MaxConnectionsPerAddress, l.MaxConnectionsPerAddress)
	return l
}

func (n *Node) applyLimits(raw json.RawMessage) {
	if n.updates == nil {
		return
	}
	l := limits(raw, n.opts.Relay, memoryBytes("/proc/meminfo"))
	n.relay.SetLimits(l)
	if n.opts.MemoryLimit != nil {
		n.opts.MemoryLimit(connectionMemory * int64(max(l.MaxConnections, defaultConnections)))
	}
}
