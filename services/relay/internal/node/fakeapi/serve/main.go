// Command serve runs the account service in memory, and a folder of downloads beside it, for
// scripts/test-install-node.sh and relay integration tests. Without flags it knows one node.
//
//	serve [-nodes N] <address> <folder>
//
// It takes orders under /control/ (each per-node call accepts an optional node=<id|region|1|2|a|b>,
// defaulting to the first node):
//
//	code                                       answers a new code
//	node?status=removed                        answers the node's row, after changing its status
//	nodes                                      lists every configured node
//	token?account=alice&region=s-1a2b3c4d&family=f1
//	                                           signs a relay token (kr2. with region/node, kr1. without)
//	revoke?family=f1                           adds a login family to revocations (all nodes unless node= is set)
//	fail?call=join&status=424&error=unreachable
//	                                           makes a call fail until status=0
//	order?version=0.4.0&switch=true            names a version to update to, none without version
//	refuse?version=0.4.0                       takes no heartbeats from a version
//	archives?end=cut                           ends the download of an archive halfway; end=stall
//	                                           leaves it open there, and nothing sends it whole
//	pass                                       passes messages from a computer to a device and back
//	hold?leave=true                            has both go on with that, until they are told to leave
//	held                                       answers how that went
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/node/fakeapi"
)

type nodeEntry struct {
	id      string
	region  string
	aliases []string
}

func defaultNodes(count int) []nodeEntry {
	if count < 1 {
		count = 1
	}
	entries := []nodeEntry{
		{id: "nd_0123456789abcdef", region: "s-1a2b3c4d", aliases: []string{"1", "a"}},
	}
	if count >= 2 {
		entries = append(entries, nodeEntry{
			id:      "nd_0123456789abcde2",
			region:  "s-2b3c4d5e",
			aliases: []string{"2", "b"},
		})
	}
	for i := 3; i <= count; i++ {
		aliases := []string{strconv.Itoa(i)}
		if i <= 26 {
			aliases = append(aliases, string(rune('a'+i-1)))
		}
		entries = append(entries, nodeEntry{
			id:      fmt.Sprintf("nd_0123456789abcd%02x", i),
			region:  fmt.Sprintf("s-%08x", i),
			aliases: aliases,
		})
	}
	return entries
}

func setupServer(count int, folder string) (*fakeapi.Server, []nodeEntry, http.Handler) {
	api := fakeapi.New()
	entries := defaultNodes(count)
	if len(entries) > 1 {
		api.SetAllowSameAddress(true)
	}
	for _, entry := range entries {
		// The programs the script builds take a heartbeat every second, others make it ten.
		api.Add(fakeapi.Node{
			ID:               entry.id,
			Region:           entry.region,
			Operator:         "sponsor",
			LimitMbps:        200,
			HeartbeatSeconds: 1,
		})
	}
	files := &downloads{folder: folder}
	return api, entries, newHandler(api, entries, files)
}

func newHandler(api *fakeapi.Server, entries []nodeEntry, files *downloads) http.Handler {
	resolve := func(raw string) (nodeEntry, bool) {
		if raw == "" {
			return entries[0], true
		}
		for _, entry := range entries {
			if raw == entry.id || raw == entry.region || slices.Contains(entry.aliases, raw) {
				return entry, true
			}
		}
		return nodeEntry{}, false
	}

	var heldMu sync.Mutex
	held := map[string]*holding{}

	mux := http.NewServeMux()
	mux.Handle("/api/", api)
	mux.Handle("/relay/", http.StripPrefix("/relay/", files))
	mux.HandleFunc("/control/code", func(w http.ResponseWriter, req *http.Request) {
		entry, ok := resolve(req.FormValue("node"))
		if !ok {
			http.Error(w, "unknown node", http.StatusNotFound)
			return
		}
		fmt.Fprint(w, api.Code(entry.id))
	})
	mux.HandleFunc("/control/fail", func(_ http.ResponseWriter, req *http.Request) {
		status, _ := strconv.Atoi(req.FormValue("status"))
		api.Fail(req.FormValue("call"), fakeapi.Failure{Status: status, Code: req.FormValue("error")})
	})
	mux.HandleFunc("/control/node", func(w http.ResponseWriter, req *http.Request) {
		entry, ok := resolve(req.FormValue("node"))
		if !ok {
			http.Error(w, "unknown node", http.StatusNotFound)
			return
		}
		row := api.Update(entry.id, func(n *fakeapi.Node) {
			if status := req.FormValue("status"); status != "" {
				n.Status = status
			}
		})
		json.NewEncoder(w).Encode(map[string]any{
			"status": row.Status, "beats": row.Beats, "port": row.Port, "pin": row.Pin, "version": row.Version, "updater": row.Updater,
		})
	})
	mux.HandleFunc("/control/nodes", func(w http.ResponseWriter, _ *http.Request) {
		out := make([]map[string]any, 0, len(entries))
		for _, entry := range entries {
			row := api.Update(entry.id, nil)
			revoked := row.Revoked
			if revoked == nil {
				revoked = []string{}
			}
			out = append(out, map[string]any{
				"id":       row.ID,
				"region":   row.Region,
				"operator": row.Operator,
				"address":  row.Address,
				"port":     row.Port,
				"pin":      row.Pin,
				"status":   row.Status,
				"beats":    row.Beats,
				"version":  row.Version,
				"revoked":  revoked,
			})
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(out)
	})
	mux.HandleFunc("/control/token", func(w http.ResponseWriter, req *http.Request) {
		region := req.FormValue("region")
		if rawNode := req.FormValue("node"); rawNode != "" {
			entry, ok := resolve(rawNode)
			if !ok {
				http.Error(w, "unknown node", http.StatusNotFound)
				return
			}
			if region != "" && region != entry.region {
				http.Error(w, "node and region mismatch", http.StatusBadRequest)
				return
			}
			region = entry.region
		}
		account := req.FormValue("account")
		if account == "" {
			account = "alice"
		}
		family := req.FormValue("family")
		if family != "" {
			fmt.Fprint(w, api.FamilyToken(region, account, family))
			return
		}
		fmt.Fprint(w, api.Token(region, account))
	})
	mux.HandleFunc("/control/revoke", func(w http.ResponseWriter, req *http.Request) {
		targets := entries
		if rawNode := req.FormValue("node"); rawNode != "" {
			entry, ok := resolve(rawNode)
			if !ok {
				http.Error(w, "unknown node", http.StatusNotFound)
				return
			}
			targets = []nodeEntry{entry}
		}
		clearRevoked := req.FormValue("clear") == "true"
		family := req.FormValue("family")
		if !clearRevoked && family == "" {
			http.Error(w, "family is required", http.StatusBadRequest)
			return
		}
		byNode := make(map[string][]string, len(targets))
		for _, target := range targets {
			row := api.Update(target.id, func(n *fakeapi.Node) {
				if clearRevoked {
					n.Revoked = nil
					return
				}
				if !slices.Contains(n.Revoked, family) {
					n.Revoked = append(n.Revoked, family)
				}
			})
			revoked := append([]string(nil), row.Revoked...)
			if revoked == nil {
				revoked = []string{}
			}
			byNode[target.id] = revoked
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"nodes": byNode})
	})
	mux.HandleFunc("/control/order", func(w http.ResponseWriter, req *http.Request) {
		entry, ok := resolve(req.FormValue("node"))
		if !ok {
			http.Error(w, "unknown node", http.StatusNotFound)
			return
		}
		api.Update(entry.id, func(n *fakeapi.Node) {
			n.Update = nil
			if version := req.FormValue("version"); version != "" {
				n.Update = map[string]any{"version": version, "switch": req.FormValue("switch") == "true"}
			}
		})
	})
	mux.HandleFunc("/control/refuse", func(w http.ResponseWriter, req *http.Request) {
		entry, ok := resolve(req.FormValue("node"))
		if !ok {
			http.Error(w, "unknown node", http.StatusNotFound)
			return
		}
		api.Update(entry.id, func(n *fakeapi.Node) { n.Refused = req.FormValue("version") })
	})
	mux.HandleFunc("/control/archives", func(_ http.ResponseWriter, req *http.Request) { files.end.Store(req.FormValue("end")) })
	mux.HandleFunc("/control/pass", func(w http.ResponseWriter, req *http.Request) {
		entry, ok := resolve(req.FormValue("node"))
		if !ok {
			http.Error(w, "unknown node", http.StatusNotFound)
			return
		}
		ctx, cancel := context.WithTimeout(req.Context(), 10*time.Second)
		defer cancel()
		p, err := connect(ctx, api, entry.id)
		if err == nil {
			defer p.close()
			err = p.pass(ctx)
		}
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
		}
	})
	mux.HandleFunc("/control/hold", func(w http.ResponseWriter, req *http.Request) {
		entry, ok := resolve(req.FormValue("node"))
		if !ok {
			http.Error(w, "unknown node", http.StatusNotFound)
			return
		}
		p, err := connect(context.Background(), api, entry.id)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		h := hold(p, req.FormValue("leave") == "true")
		heldMu.Lock()
		held[entry.id] = h
		heldMu.Unlock()
	})
	mux.HandleFunc("/control/held", func(w http.ResponseWriter, req *http.Request) {
		entry, ok := resolve(req.FormValue("node"))
		if !ok {
			http.Error(w, "unknown node", http.StatusNotFound)
			return
		}
		heldMu.Lock()
		h := held[entry.id]
		heldMu.Unlock()
		fmt.Fprintln(w, h)
	})
	return mux
}

func main() {
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	nodes := fs.Int("nodes", 1, "number of nodes to register")
	_ = fs.Parse(os.Args[1:])
	if fs.NArg() != 2 {
		log.Fatal("usage: serve [-nodes N] <address> <folder>")
	}
	_, _, handler := setupServer(*nodes, fs.Arg(1))
	log.Fatal(http.ListenAndServe(fs.Arg(0), handler))
}

// downloads serves the folder's releases.
type downloads struct {
	folder string
	end    atomic.Value
}

func (d *downloads) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	end, _ := d.end.Load().(string)
	name := filepath.Join(d.folder, filepath.FromSlash(path.Clean("/"+req.URL.Path)))
	content, err := os.ReadFile(name)
	if err != nil {
		http.NotFound(w, req)
		return
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(content)))
	if end == "" || !strings.HasSuffix(name, ".tar.gz") {
		w.Write(content)
		return
	}
	w.Write(content[:len(content)/2])
	if end == "stall" {
		http.NewResponseController(w).Flush()
		<-req.Context().Done()
	}
	panic(http.ErrAbortHandler)
}
