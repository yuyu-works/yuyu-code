// Command yuyu-push is Yuyu Code's push gateway. Hosts post the notifications they seal to a
// paired iPhone to /v1/push; the gateway checks the host's signature and clock and the account
// behind its access token, keeps each address, host and account to a rate, and hands the push to
// Apple's push service. It never sees what a notification says. The protocol is the hosts'
// src/shared/remote/push.ts, and its test vectors are this package's tests.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"regexp"
	"strings"
	"syscall"
	"time"
)

const (
	defaultListen    = ":8080"
	defaultOrigin    = "https://yuyu-code-push.anzhiyu.com"
	defaultVerifyURL = "https://code.anzhiyu.com/api/v1/me"
	defaultTopic     = "com.anzhiyu.yuyucode.ios"
)

const usage = `yuyu-push: Yuyu Code's push gateway. It takes no arguments; set these instead:

  PUSH_LISTEN            address to listen on, plain HTTP behind a TLS proxy (default :8080)
  PUSH_ORIGIN            the origin hosts post to, which they sign; several with commas
                         (default https://yuyu-code-push.anzhiyu.com)
  PUSH_VERIFY_URL        the account service's token check (default https://code.anzhiyu.com/api/v1/me)
  PUSH_VERIFY_SECRET     sent as X-Push-Verify-Secret, for a check that asks for one
  PUSH_APNS_KEY_FILE     the .p8 key Apple gives for the team
  PUSH_APNS_KEY_ID       its key id
  PUSH_APNS_TEAM_ID      the team id
  PUSH_APNS_TOPIC        the iOS app's bundle id (default com.anzhiyu.yuyucode.ios)
  PUSH_CLIENT_IP_HEADER  the header the TLS proxy puts the client's address in, as X-Real-IP
  PUSH_DRY_RUN=1         check and log each push, send none: no key needed
`

type config struct {
	listen         string
	origins        []string
	verifyURL      string
	verifySecret   string
	clientIPHeader string
	dryRun         bool
	apnsKeyFile    string
	apns           apnsConfig // all but the key, which main reads from apnsKeyFile
}

// Apple's key ids and team ids are ten letters and digits.
var appleID = regexp.MustCompile(`^[A-Z0-9]{10}$`)

func loadConfig(getenv func(string) string) (config, error) {
	c := config{
		listen:         or(getenv("PUSH_LISTEN"), defaultListen),
		verifySecret:   getenv("PUSH_VERIFY_SECRET"),
		clientIPHeader: http.CanonicalHeaderKey(strings.TrimSpace(getenv("PUSH_CLIENT_IP_HEADER"))),
		apnsKeyFile:    getenv("PUSH_APNS_KEY_FILE"),
		apns: apnsConfig{
			keyID:  getenv("PUSH_APNS_KEY_ID"),
			teamID: getenv("PUSH_APNS_TEAM_ID"),
			topic:  or(getenv("PUSH_APNS_TOPIC"), defaultTopic),
		},
	}
	for _, raw := range strings.Split(or(getenv("PUSH_ORIGIN"), defaultOrigin), ",") {
		origin, err := parseOrigin(raw)
		if err != nil {
			return config{}, err
		}
		c.origins = append(c.origins, origin)
	}
	verifyURL, err := parseVerifyURL(or(getenv("PUSH_VERIFY_URL"), defaultVerifyURL))
	if err != nil {
		return config{}, err
	}
	c.verifyURL = verifyURL
	switch getenv("PUSH_DRY_RUN") {
	case "", "0", "false":
	case "1", "true":
		c.dryRun = true
	default:
		return config{}, errors.New("PUSH_DRY_RUN must be 1 or 0")
	}
	if c.dryRun {
		return c, nil
	}
	if c.apnsKeyFile == "" || c.apns.keyID == "" || c.apns.teamID == "" {
		return config{}, errors.New("PUSH_APNS_KEY_FILE, PUSH_APNS_KEY_ID and PUSH_APNS_TEAM_ID are needed to send, or PUSH_DRY_RUN=1")
	}
	if !appleID.MatchString(c.apns.keyID) || !appleID.MatchString(c.apns.teamID) {
		return config{}, errors.New("PUSH_APNS_KEY_ID and PUSH_APNS_TEAM_ID are ten capital letters and digits")
	}
	return c, nil
}

func or(value, fallback string) string {
	if value = strings.TrimSpace(value); value != "" {
		return value
	}
	return fallback
}

// parseOrigin reads an origin the way a host writes the one it signs: scheme and host, lowercase,
// without the scheme's default port.
func parseOrigin(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil ||
		u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return "", fmt.Errorf("PUSH_ORIGIN: %q is not an origin like https://push.example.com", raw)
	}
	host := strings.ToLower(u.Host)
	if port := u.Port(); (u.Scheme == "https" && port == "443") || (u.Scheme == "http" && port == "80") {
		host = strings.ToLower(u.Hostname())
		if strings.Contains(host, ":") {
			host = "[" + host + "]"
		}
	}
	return u.Scheme + "://" + host, nil
}

// parseVerifyURL takes https, or http on a loopback address, since the request carries the token.
func parseVerifyURL(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.User != nil || u.Fragment != "" {
		return "", errors.New("PUSH_VERIFY_URL must be an https URL (or http on loopback)")
	}
	switch u.Scheme {
	case "https":
	case "http":
		host := u.Hostname()
		if ip := net.ParseIP(host); host != "localhost" && (ip == nil || !ip.IsLoopback()) {
			return "", errors.New("PUSH_VERIFY_URL must use https unless on a loopback address")
		}
	default:
		return "", errors.New("PUSH_VERIFY_URL must be an https URL (or http on loopback)")
	}
	return u.String(), nil
}

func main() {
	if len(os.Args) > 1 {
		fmt.Fprint(os.Stderr, usage)
		if os.Args[1] == "-h" || os.Args[1] == "--help" || os.Args[1] == "help" {
			os.Exit(0)
		}
		os.Exit(2)
	}
	log := slog.New(slog.NewTextHandler(os.Stdout, nil))
	cfg, err := loadConfig(os.Getenv)
	if err != nil {
		fmt.Fprintln(os.Stderr, "yuyu-push:", err)
		os.Exit(2)
	}
	var apple sender = dryRun{}
	if !cfg.dryRun {
		if cfg.apns.key, err = readAPNsKey(cfg.apnsKeyFile); err != nil {
			fmt.Fprintln(os.Stderr, "yuyu-push: PUSH_APNS_KEY_FILE:", err)
			os.Exit(2)
		}
		apple = newAPNs(cfg.apns, time.Now)
	}
	g := newGateway(cfg, newAccounts(cfg.verifyURL, cfg.verifySecret, time.Now), apple, time.Now, log)
	server := &http.Server{
		Addr:              cfg.listen,
		Handler:           g,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdown)
	}()
	log.Info("listening", "address", cfg.listen, "origins", strings.Join(cfg.origins, ","),
		"verify", cfg.verifyURL, "topic", cfg.apns.topic, "dryRun", cfg.dryRun)
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Error("serve", "err", err)
		os.Exit(1)
	}
}
