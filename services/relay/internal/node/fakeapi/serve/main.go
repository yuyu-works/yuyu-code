// Command serve runs the account service in memory, and a folder of downloads beside it, for
// scripts/test-install-node.sh. It knows one node.
//
//	serve <address> <folder>
//
// GET /control/code answers a new code; /control/fail?call=join&status=424&error=unreachable makes
// a call fail until status=0; /control/node answers the node's row, after changing its status with
// ?status=.
package main

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"strconv"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/node/fakeapi"
)

func main() {
	const id = "nd_0123456789abcdef"
	api := fakeapi.New()
	api.Add(fakeapi.Node{ID: id, Region: "s-1a2b3c4d", Operator: "sponsor", LimitMbps: 200})
	mux := http.NewServeMux()
	mux.Handle("/api/", api)
	mux.Handle("/relay/", http.StripPrefix("/relay/", http.FileServer(http.Dir(os.Args[2]))))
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
		json.NewEncoder(w).Encode(map[string]any{"status": row.Status, "beats": row.Beats, "port": row.Port, "pin": row.Pin})
	})
	log.Fatal(http.ListenAndServe(os.Args[1], mux))
}
