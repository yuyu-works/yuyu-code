// Command yuyu-node-launcher is what a node's service file starts. It starts the node's program,
// yuyu-relay: the newest version that is signed and works on this computer. The program downloads
// new versions when the account service tells it to; the launcher checks them on every start and
// goes back when one does not work. See package launch.
package main

import (
	"fmt"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/launch"
)

// version is set at build time with -ldflags "-X main.version=...", to that of the program beside
// the launcher.
var version = "dev"

func main() {
	if len(os.Args) == 2 && os.Args[1] == "version" {
		fmt.Println(version)
		return
	}
	logger := log.New(os.Stderr, "yuyu-node-launcher: ", log.LstdFlags|log.Lmsgprefix)
	if len(os.Args) > 1 {
		logger.Fatal("takes no arguments but version; the service file yuyu-node starts it")
	}
	self, err := os.Executable()
	if err != nil {
		logger.Fatal(err)
	}
	key, err := launch.Official()
	if err != nil {
		logger.Fatal(err)
	}
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	os.Exit(launch.Launcher{
		Bundled: filepath.Join(filepath.Dir(self), launch.Program), Version: version,
		Data: os.Getenv("KETTU_RELAY_DATA"), Key: key, Stop: stop, Logf: logger.Printf,
	}.Run())
}
