// Command yuyu-relay is a Yuyu Code relay for your own server: Yuyu Code computers sign in to it with its
// access key, and devices reach them through it. It passes only the end-to-end encrypted channel
// between them.
package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"golang.org/x/crypto/acme"
	"golang.org/x/crypto/acme/autocert"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/accesskey"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/certs"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/config"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/node"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/private"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/stunserver"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/web"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/webhooks"
	"github.com/yuyu-works/yuyu-code/services/relay/link"
	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

// version is set at build time with -ldflags "-X main.version=...".
var version = "dev"

const usage = `yuyu-relay: a Yuyu Code relay for your own server.

Usage:
  yuyu-relay             run the relay
  yuyu-relay link        print the link to paste into Yuyu Code again
  yuyu-relay key reset   make a new access key; computers signed in with the old one are cut off
  yuyu-relay web update  check for a newer web client and switch to it without restarting
  yuyu-relay version     print the version

The relay is set up with environment variables; see the README.
`

func main() {
	args := os.Args[1:]
	var err error
	switch {
	case len(args) == 0 || (len(args) == 1 && args[0] == "run"):
		err = run()
	case len(args) == 1 && args[0] == "link":
		err = printLink()
	case len(args) == 2 && args[0] == "key" && args[1] == "reset":
		err = resetKey()
	case len(args) == 2 && args[0] == "web" && args[1] == "update":
		err = updateWeb()
	case len(args) == 1 && (args[0] == "version" || args[0] == "--version"):
		fmt.Println(version)
	case len(args) == 1 && (args[0] == "help" || args[0] == "-h" || args[0] == "--help"):
		fmt.Print(usage)
	default:
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	if errors.Is(err, node.ErrStopped) {
		os.Exit(nodeStopped)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "yuyu-relay:", err)
		os.Exit(1)
	}
}

// setup is what every command reads: the settings, the key and, at an IP address, the pin.
type setup struct {
	cfg     config.Config
	store   *accesskey.Store
	created bool
	pin     string
	cert    *tls.Certificate
}

func load(logf func(string, ...any)) (setup, error) {
	cfg, err := config.FromEnv()
	if err != nil {
		return setup{}, err
	}
	if cfg.Node != "" {
		return setup{}, errors.New("this relay is a node (KETTU_RELAY_NODE), which has no link and no access key")
	}
	tightened, err := private.Dir(cfg.DataDir)
	if err != nil {
		return setup{}, err
	}
	if tightened && logf != nil {
		logf("narrowed %s to mode 0700, readable by the relay's user alone", cfg.DataDir)
	}
	var store *accesskey.Store
	var created bool
	if !cfg.AccountMode() {
		store, created, err = accesskey.Load(cfg.DataDir, cfg.AccessKey)
		if err != nil {
			return setup{}, err
		}
		if created && logf != nil {
			logf("made a new access key in %s", filepath.Join(cfg.DataDir, accesskey.FileName))
		}
	}
	if err := private.Tree(filepath.Join(cfg.DataDir, "acme")); err != nil {
		return setup{}, err
	}
	s := setup{cfg: cfg, store: store, created: created}
	if cfg.Mode == config.IP {
		cert, pin, err := certs.SelfSigned(filepath.Join(cfg.DataDir, "tls"), cfg.IP)
		if err != nil {
			return setup{}, fmt.Errorf("self-signed certificate: %w", err)
		}
		s.cert, s.pin = &cert, pin
	}
	return s, nil
}

func (s setup) link() link.Link {
	return link.Link{Origin: s.cfg.LinkOrigin(), Key: s.store.Key(), Pin: s.pin}
}

func printLink() error {
	s, err := load(nil)
	if err != nil {
		return err
	}
	if s.cfg.AccountMode() {
		fmt.Println("This relay runs in account token mode (KETTU_RELAY_TOKEN_KEYS / KETTU_RELAY_VERIFY_URL) and has no access key link.")
		fmt.Printf("Set KETTU_RELAY_URL=%s on clients pointing to your account service.\n", s.cfg.LinkOrigin())
		return nil
	}
	if s.cfg.AccessKey != "" {
		// A key from the environment is the operator's to keep; it is never printed whole.
		fmt.Println(s.link().Masked())
		fmt.Println("The key is the one in KETTU_RELAY_ACCESS_KEY; put it after key= in place of the shortened one.")
		return nil
	}
	fmt.Println(s.link())
	return nil
}

func resetKey() error {
	s, err := load(nil)
	if err != nil {
		return err
	}
	if s.cfg.AccountMode() {
		return errors.New("this relay runs in account token mode and does not use an access key")
	}
	if _, err := s.store.Reset(); err != nil {
		return err
	}
	fmt.Println("Made a new access key. A running relay cuts off computers signed in with the old one within a few seconds.")
	fmt.Println("Paste the new link into Yuyu Code on each computer:")
	fmt.Println(s.link())
	return nil
}

func updateWeb() error {
	cfg, err := config.FromEnv()
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	updater := &web.Updater{Dir: filepath.Join(cfg.DataDir, "web")}
	return runWebUpdate(ctx, cfg, updater, os.Stdout)
}

func runWebUpdate(ctx context.Context, cfg config.Config, updater *web.Updater, out io.Writer) error {
	if !cfg.Web {
		if cfg.Mode == config.IP {
			fmt.Fprintln(out, "Web client is not served at an IP address, since browsers cannot pin a certificate.")
		} else {
			fmt.Fprintln(out, "Web client is off (KETTU_RELAY_WEB=off).")
		}
		return nil
	}
	if _, err := private.Dir(cfg.DataDir); err != nil {
		return err
	}
	res, err := updater.TriggerUpdate(ctx)
	if err != nil {
		return err
	}
	switch {
	case res.Updated && res.From != "":
		fmt.Fprintf(out, "Updated web client from %s to %s.\n", res.From, res.To)
	case res.Updated:
		fmt.Fprintf(out, "Updated web client to %s.\n", res.To)
	case res.To != "":
		fmt.Fprintf(out, "Web client is already up to date (%s).\n", res.To)
	default:
		fmt.Fprintln(out, "Web client is already up to date.")
	}
	if res.Updated && !res.ViaRelay {
		fmt.Fprintln(out, "No running relay answered; the new copy is saved for the next start.")
	}
	return nil
}

func run() error {
	logger := log.New(os.Stderr, "", log.LstdFlags)
	logf := logger.Printf
	if os.Getenv("KETTU_RELAY_NODE") != "" {
		return runNode(logf)
	}
	s, err := load(logf)
	if err != nil {
		return err
	}
	cfg := s.cfg

	updater := &web.Updater{Dir: filepath.Join(cfg.DataDir, "web")}
	if cfg.Web {
		updater.Load()
	}
	rt, err := newRelayRuntime(cfg, s.store, updater, version)
	if err != nil {
		return err
	}
	r := rt.core
	handler := rt.handler

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// net/http's own error log names client addresses, which the relay does not keep.
	quiet := log.New(io.Discard, "", 0)
	var protocols http.Protocols
	protocols.SetHTTP1(true)
	server := &http.Server{
		Addr:              cfg.Listen,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
		ErrorLog:          quiet,
		Protocols:         &protocols,
	}
	var challenges *http.Server
	switch cfg.Mode {
	case config.Domain:
		manager := &autocert.Manager{
			Prompt:     autocert.AcceptTOS,
			HostPolicy: autocert.HostWhitelist(cfg.Domain),
			Cache:      autocert.DirCache(filepath.Join(cfg.DataDir, "acme")),
			Email:      cfg.ACMEEmail,
		}
		tlsConfig := manager.TLSConfig()
		// WebSockets here need HTTP/1.1; acme-tls/1 answers Let's Encrypt's TLS-ALPN challenge.
		tlsConfig.NextProtos = []string{"http/1.1", acme.ALPNProto}
		tlsConfig.MinVersion = tls.VersionTLS12
		server.TLSConfig = tlsConfig
		if cfg.HTTPListen != "" {
			challenges = &http.Server{
				Addr:              cfg.HTTPListen,
				Handler:           manager.HTTPHandler(nil),
				ReadHeaderTimeout: 10 * time.Second,
				ErrorLog:          quiet,
			}
		}
	case config.IP:
		server.TLSConfig = &tls.Config{
			Certificates: []tls.Certificate{*s.cert},
			MinVersion:   tls.VersionTLS12,
			NextProtos:   []string{"http/1.1"},
		}
	}

	stun, err := stunserver.Start(cfg.STUNListen, logf)
	if err != nil {
		return fmt.Errorf("KETTU_RELAY_STUN_LISTEN: %w", err)
	}
	defer stun.Close()
	listener, err := net.Listen("tcp", cfg.Listen)
	if err != nil {
		return err
	}
	serveErr := make(chan error, 2)
	var vaults *http.Server
	if rt.vault != nil {
		socket, err := listenSyncSocket(cfg.SyncSocket)
		if err != nil {
			listener.Close()
			return err
		}
		vaults = syncServer(rt.vault, quiet)
		go func() { serveErr <- vaults.Serve(socket) }()
		go maintainVaults(ctx, rt.vault)
	}
	go func() {
		if server.TLSConfig != nil {
			serveErr <- server.ServeTLS(listener, "", "")
		} else {
			serveErr <- server.Serve(listener)
		}
	}()
	if challenges != nil {
		go func() {
			if err := challenges.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				logf("ACME http-01 challenges are not served on %s (%v); the TLS-ALPN challenge on %s still works", cfg.HTTPListen, err, cfg.Listen)
			}
		}()
	}

	logf("yuyu-relay %s serving %s mode on %s", version, cfg.Mode, cfg.Listen)
	for _, warning := range cfg.Warnings {
		logf("warning: %s", warning)
	}
	switch cfg.Mode {
	case config.Domain:
		logf("certificate for %s comes from Let's Encrypt on the first https request", cfg.Domain)
	case config.IP:
		logf("self-signed certificate for %s, pin %s", cfg.IP, s.pin)
	case config.Loopback:
		logf("plain http on this computer only; set KETTU_RELAY_DOMAIN, KETTU_RELAY_URL or KETTU_RELAY_IP to serve other computers")
	}
	switch {
	case !cfg.Web && cfg.Mode == config.IP:
		logf("web client: not served at an IP address, since browsers cannot pin a certificate")
	case !cfg.Web:
		logf("web client: off")
	default:
		if _, tag := updater.Current(); tag != "" {
			logf("web client: serving %s, kept from before", tag)
		}
		go updater.Run(ctx, 24*time.Hour, logf)
	}
	if cfg.VerifySecret != "" && len(cfg.TokenKeys) > 0 {
		go watchRevocations(ctx, rt.fetchRevocations, logf)
	}
	if s.store != nil && rt.access != nil {
		go s.store.Watch(ctx, 2*time.Second, func() {
			logf("the access key changed; computers signed in with the old one are cut off")
			r.Revoke(rt.access.Stale)
			if rt.webhooks != nil {
				rt.webhooks.RevokeStale()
			}
		})
	}

	if cfg.Discovery {
		logf("host discovery: on (GET /v1/hosts)")
	} else {
		logf("host discovery: off (KETTU_RELAY_DISCOVERY=off)")
	}
	if cfg.Webhooks {
		logf("bot webhooks: on (/v1/host, /hooks/<entryId>)")
	} else if cfg.Mode == config.IP {
		logf("bot webhooks: off in IP mode (set KETTU_RELAY_WEBHOOKS=on to force)")
	} else {
		logf("bot webhooks: off (KETTU_RELAY_WEBHOOKS=off)")
	}
	switch {
	case cfg.SyncSocket != "":
		logf("e2ee sync store: on a private socket only (KETTU_RELAY_SYNC_SOCKET)")
	case cfg.Sync:
		logf("e2ee sync store: on (/v1/sync/*)")
	default:
		logf("e2ee sync store: off (KETTU_RELAY_SYNC=off)")
	}

	switch {
	case cfg.AccountMode():
		logf("relay at %s, serving account token mode", cfg.LinkOrigin())
	case s.created:
		// Shown once, when the key is new; later starts keep it out of the logs.
		fmt.Printf("\nPaste this link into Yuyu Code, in Settings > Remote access > Your own relay:\n\n  %s\n\n"+
			"It holds the relay's access key and is shown only now. Run `yuyu-relay link` to print it again.\n\n", s.link())
	case cfg.AccessKey != "":
		logf("relay at %s, with the access key from KETTU_RELAY_ACCESS_KEY", s.link().Masked())
	default:
		logf("relay at %s; run `yuyu-relay link` to print the full link with its access key", s.link().Masked())
	}

	select {
	case err := <-serveErr:
		return err
	case <-ctx.Done():
	}
	logf("stopping: telling computers and devices to move")
	shutdownServers(r, rt.webhooks, server, challenges, vaults, shutdownTimeouts{
		relay: relayDrainTimeout,
		http:  httpShutdownTimeout,
	}, logf)
	return nil
}

const (
	// relayDrainTimeout plus Relay.closeAll's 5s bound stays within Docker's default 10s stop timeout.
	relayDrainTimeout   = 4 * time.Second
	httpShutdownTimeout = 5 * time.Second
)

type shutdownTimeouts struct {
	relay time.Duration
	http  time.Duration
}

// shutdownServers drains relay sockets and shuts down the HTTP servers concurrently, each with its
// own deadline, so a full relay drain cannot exhaust the HTTP server shutdown budget and total
// shutdown time stays bounded.
func shutdownServers(
	r *relay.Relay,
	wh *webhooks.Gateway,
	server, challenges, vaults *http.Server,
	timeouts shutdownTimeouts,
	logf func(string, ...any),
) {
	if timeouts.relay <= 0 {
		timeouts.relay = relayDrainTimeout
	}
	if timeouts.http <= 0 {
		timeouts.http = httpShutdownTimeout
	}
	if wh != nil {
		// Wake offline callers but let connected hosts finish acknowledgments.
		wh.Drain()
	}

	var wg sync.WaitGroup
	if r != nil {
		wg.Go(func() {
			ctx, cancel := context.WithTimeout(context.Background(), timeouts.relay)
			defer cancel()
			r.Shutdown(ctx)
		})
	}
	shutdownHTTP := func(name string, srv *http.Server) {
		if srv == nil {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), timeouts.http)
		defer cancel()
		if err := srv.Shutdown(ctx); err != nil && logf != nil {
			// Listener errors may include an address or the private socket path.
			if ctx.Err() != nil {
				logf("%s server shutdown: %v", name, ctx.Err())
			} else {
				logf("%s server shutdown failed", name)
			}
		}
	}
	wg.Go(func() {
		shutdownHTTP("http", server)
		if wh != nil {
			wh.Close()
		}
	})
	wg.Go(func() { shutdownHTTP("http challenge", challenges) })
	wg.Go(func() { shutdownHTTP("sync", vaults) })
	wg.Wait()
}
