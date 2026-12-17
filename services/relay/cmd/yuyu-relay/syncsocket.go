package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/config"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/syncstore"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/tokencheck"
)

// newVault makes the sync store an account service reaches through a socket. Its folders differ
// from the public store's, so neither ever reads the other's data.
func newVault(cfg config.Config) (*syncstore.Vault, error) {
	keys, err := tokencheck.ParsePublicKeys(cfg.TokenKeys)
	if err != nil {
		return nil, err
	}
	return syncstore.NewVault(syncstore.VaultOptions{
		Dir:       filepath.Join(cfg.DataDir, "sync-gateway"),
		LedgerDir: filepath.Join(cfg.DataDir, "sync-ledger"),
		Verify: func(credential string) (syncstore.VaultGrant, bool) {
			grant, ok := tokencheck.VerifySyncToken(credential, keys, time.Now())
			if !ok {
				return syncstore.VaultGrant{}, false
			}
			if grant.Purge {
				return syncstore.VaultGrant{Name: syncstore.VaultNameFromDigest(grant.Account), Purge: true}, true
			}
			return syncstore.VaultGrant{Name: syncstore.VaultName(grant.Account), QuotaBytes: grant.QuotaBytes}, true
		},
		MaxItems:     cfg.SyncMaxItems,
		MinFreeBytes: cfg.SyncMinFreeBytes,
		Logf:         log.New(os.Stderr, "", log.LstdFlags).Printf,
	})
}

// listenSyncSocket takes over a socket file that nobody answers on. One that answers belongs to a
// relay that still runs, and two must not write the same vaults.
func listenSyncSocket(path string) (net.Listener, error) {
	info, err := os.Lstat(path)
	switch {
	case errors.Is(err, os.ErrNotExist):
	case err != nil:
		return nil, err
	case info.Mode()&os.ModeSocket == 0:
		return nil, fmt.Errorf("%s exists and is not a socket", path)
	default:
		conn, err := net.DialTimeout("unix", path, 2*time.Second)
		if err == nil {
			conn.Close()
			return nil, fmt.Errorf("another relay serves %s", path)
		}
		if !errors.Is(err, syscall.ECONNREFUSED) {
			return nil, err
		}
		if err := os.Remove(path); err != nil {
			return nil, err
		}
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0o600); err != nil {
		listener.Close()
		return nil, err
	}
	return listener, nil
}

func syncServer(vault *syncstore.Vault, quiet *log.Logger) *http.Server {
	return &http.Server{
		Handler:           vault,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       60 * time.Second,
		ErrorLog:          quiet,
	}
}

func maintainVaults(ctx context.Context, vault *syncstore.Vault) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		vault.Maintain()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
