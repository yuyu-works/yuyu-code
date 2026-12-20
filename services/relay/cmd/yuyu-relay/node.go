package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/config"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/node"
	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

// nodeStopped is the exit status of a node that should not be started again; the service file
// names it in RestartPreventExitStatus.
const nodeStopped = 78

func runNode(logf func(string, ...any)) error {
	cfg, err := config.FromEnv()
	if err != nil {
		return err
	}
	n, err := node.New(node.Options{
		Account: cfg.Node, Dir: cfg.DataDir, Listen: cfg.Listen, Port: cfg.NodePort, Version: version, Logf: logf,
		STUNListen: cfg.STUNListen,
		Relay: relay.Options{
			ConnectionsPerMinute:     cfg.ConnectionsPerMinute,
			DevicesPerMinute:         cfg.DevicesPerMinute,
			MaxConnections:           cfg.MaxConnections,
			MaxConnectionsPerAddress: cfg.MaxConnectionsPerAddress,
			MaxPendingDevices:        cfg.MaxPendingDevices,
		},
	})
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return n.Run(ctx)
}
