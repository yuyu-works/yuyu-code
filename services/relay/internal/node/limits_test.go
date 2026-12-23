package node

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

func TestLimitsStayInTheirBounds(t *testing.T) {
	const gib = 1 << 30
	all := relay.Limits{
		MaxConnections: 2000, MaxConnectionsPerAddress: 100, QueuedMessages: 8, Keepalive: 45 * time.Second, WriteTimeout: 20 * time.Second, InOrder: true,
	}
	own := relay.Limits{MaxConnections: defaultConnections}
	for _, c := range []struct {
		name, tuning string
		owner        relay.Options
		memory       int64
		want         relay.Limits
	}{
		{"nothing", ``, relay.Options{}, 8 * gib, own},
		{"null", `null`, relay.Options{}, 8 * gib, own},
		{"another kind", `[1]`, relay.Options{}, 8 * gib, own},
		{"everything", `{"maxConnections":2000,"maxConnectionsPerAddress":100,"queuedMessages":8,"keepaliveSeconds":45,"writeTimeoutSeconds":20,"fairShare":false}`, relay.Options{}, 8 * gib, all},
		{"the least", `{"maxConnections":100,"maxConnectionsPerAddress":16,"queuedMessages":2,"keepaliveSeconds":15,"writeTimeoutSeconds":5,"fairShare":true}`, relay.Options{}, 8 * gib,
			relay.Limits{MaxConnections: 100, MaxConnectionsPerAddress: 16, QueuedMessages: 2, Keepalive: 15 * time.Second, WriteTimeout: 5 * time.Second}},
		{"too little", `{"maxConnections":99,"maxConnectionsPerAddress":15,"queuedMessages":1,"keepaliveSeconds":14,"writeTimeoutSeconds":4,"fairShare":0}`, relay.Options{}, 8 * gib, own},
		{"the most", `{"maxConnections":4000,"maxConnectionsPerAddress":1000,"queuedMessages":8,"keepaliveSeconds":120,"writeTimeoutSeconds":60}`, relay.Options{}, 8 * gib,
			relay.Limits{MaxConnections: 4000, MaxConnectionsPerAddress: 1000, QueuedMessages: 8, Keepalive: 2 * time.Minute, WriteTimeout: time.Minute}},
		{"too much", `{"maxConnections":4001,"maxConnectionsPerAddress":1001,"queuedMessages":9,"keepaliveSeconds":121,"writeTimeoutSeconds":61,"fairShare":"false"}`, relay.Options{}, 8 * gib, own},
		{"other kinds", `{"maxConnections":"2000","maxConnectionsPerAddress":100.5,"queuedMessages":null,"keepaliveSeconds":[45],"writeTimeoutSeconds":2e1,"fairShare":null}`, relay.Options{}, 8 * gib, own},
		{"one good among bad ones", `{"maxConnections":-1,"keepaliveSeconds":45,"unknown":{}}`, relay.Options{}, 8 * gib, relay.Limits{MaxConnections: defaultConnections, Keepalive: 45 * time.Second}},
		{"a small computer", `{"maxConnections":4000}`, relay.Options{}, gib, relay.Limits{MaxConnections: 2048}},
		{"a longer queue on it", `{"maxConnections":4000,"queuedMessages":8}`, relay.Options{}, gib, relay.Limits{MaxConnections: 1024, QueuedMessages: 8}},
		{"a tiny computer", `{"maxConnections":4000}`, relay.Options{}, gib / 4, own},
		{"a longer queue on that", `{"queuedMessages":8}`, relay.Options{}, gib / 4, relay.Limits{MaxConnections: defaultConnections, QueuedMessages: 4}},
		{"a shorter one", `{"queuedMessages":3}`, relay.Options{}, gib / 4, relay.Limits{MaxConnections: defaultConnections, QueuedMessages: 3}},
		{"a computer that does not say", `{"maxConnections":4000}`, relay.Options{}, 0, own},
		{"what the owner set", `{"maxConnections":2000,"maxConnectionsPerAddress":100,"queuedMessages":8}`, relay.Options{MaxConnections: 50, MaxConnectionsPerAddress: 3}, 8 * gib,
			relay.Limits{MaxConnections: 50, MaxConnectionsPerAddress: 3, QueuedMessages: 8}},
	} {
		if got := limits(json.RawMessage(c.tuning), c.owner, c.memory); got != c.want {
			t.Errorf("%s: %+v, not %+v", c.name, got, c.want)
		}
	}
}
