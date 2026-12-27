package main

import (
	"context"
	"os"
	"os/signal"
	"runtime/debug"
	"syscall"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/config"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/launch"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/node"
	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

// nodeStopped is the exit status of a node that should not be started again; the service file
// names it in RestartPreventExitStatus.
const nodeStopped = launch.StoppedForGood

func runNode(logf func(string, ...any)) error {
	var updates node.Updates
	var memoryLimit func(int64)
	if generation, heartbeat := launch.Attach(); generation > 0 {
		key, err := launch.Official()
		if err != nil {
			return err
		}
		updates = node.Updates{Launcher: generation, Heartbeat: heartbeat, Key: key, Program: "/proc/self/exe"}
		if os.Getenv("GOMEMLIMIT") == "" {
			memoryLimit = func(bytes int64) { debug.SetMemoryLimit(bytes) }
		}
	}
	cfg, err := config.FromEnv()
	if err != nil {
		return err
	}
	for _, warning := range cfg.Warnings {
		logf("warning: %s", warning)
	}
	updates.Off = !cfg.AutoUpdate
	n, err := node.New(node.Options{
		Account: cfg.Node, Dir: cfg.DataDir, Listen: cfg.Listen, Port: cfg.NodePort, Version: version, Logf: logf,
		STUNListen: cfg.STUNListen, RDUDP: cfg.RDUDP, ProxyIPs: cfg.NodeProxyIPs, Updates: updates, MemoryLimit: memoryLimit,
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
