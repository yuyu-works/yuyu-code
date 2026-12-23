// Command serve runs the account service in memory, and a folder of downloads beside it, for
// scripts/test-install-node.sh. It knows one node.
//
//	serve <address> <folder>
//
// It takes orders under /control/:
//
//	code                                       answers a new code
//	node?status=removed                        answers the node's row, after changing its status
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
	"fmt"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/node/fakeapi"
)

func main() {
	const id = "nd_0123456789abcdef"
	api := fakeapi.New()
	// The programs the script builds take a heartbeat every second, others make it ten.
	api.Add(fakeapi.Node{ID: id, Region: "s-1a2b3c4d", Operator: "sponsor", LimitMbps: 200, HeartbeatSeconds: 1})
	files := &downloads{folder: os.Args[2]}
	var held atomic.Pointer[holding]

	mux := http.NewServeMux()
	mux.Handle("/api/", api)
	mux.Handle("/relay/", http.StripPrefix("/relay/", files))
	mux.HandleFunc("/control/code", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, api.Code(id)) })
	mux.HandleFunc("/control/fail", func(_ http.ResponseWriter, req *http.Request) {
		status, _ := strconv.Atoi(req.FormValue("status"))
		api.Fail(req.FormValue("call"), fakeapi.Failure{Status: status, Code: req.FormValue("error")})
	})
	mux.HandleFunc("/control/node", func(w http.ResponseWriter, req *http.Request) {
		row := api.Update(id, func(n *fakeapi.Node) {
			if status := req.FormValue("status"); status != "" {
				n.Status = status
			}
		})
		json.NewEncoder(w).Encode(map[string]any{
			"status": row.Status, "beats": row.Beats, "port": row.Port, "pin": row.Pin, "version": row.Version, "updater": row.Updater,
		})
	})
	mux.HandleFunc("/control/order", func(_ http.ResponseWriter, req *http.Request) {
		api.Update(id, func(n *fakeapi.Node) {
			n.Update = nil
			if version := req.FormValue("version"); version != "" {
				n.Update = map[string]any{"version": version, "switch": req.FormValue("switch") == "true"}
			}
		})
	})
	mux.HandleFunc("/control/refuse", func(_ http.ResponseWriter, req *http.Request) {
		api.Update(id, func(n *fakeapi.Node) { n.Refused = req.FormValue("version") })
	})
	mux.HandleFunc("/control/archives", func(_ http.ResponseWriter, req *http.Request) { files.end.Store(req.FormValue("end")) })
	mux.HandleFunc("/control/pass", func(w http.ResponseWriter, req *http.Request) {
		ctx, cancel := context.WithTimeout(req.Context(), 10*time.Second)
		defer cancel()
		p, err := connect(ctx, api, id)
		if err == nil {
			defer p.close()
			err = p.pass(ctx)
		}
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
		}
	})
	mux.HandleFunc("/control/hold", func(w http.ResponseWriter, req *http.Request) {
		p, err := connect(context.Background(), api, id)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		held.Store(hold(p, req.FormValue("leave") == "true"))
	})
	mux.HandleFunc("/control/held", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprintln(w, held.Load()) })
	log.Fatal(http.ListenAndServe(os.Args[1], mux))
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
