//go:build linux

// Command reach prints what the limits it runs in let a program use, for
// scripts/test-install-node.sh: "inet" for the network, "unix" for the sockets that lead to the
// system's own services, and "io_uring", which opens sockets of any kind without a call that shows.
package main

import (
	"fmt"
	"syscall"
	"unsafe"
)

func main() {
	for name, family := range map[string]int{"inet": syscall.AF_INET, "unix": syscall.AF_UNIX} {
		if _, err := syscall.Socket(family, syscall.SOCK_STREAM, 0); err == nil {
			fmt.Println(name)
		}
	}
	const setup, entries = 425, 1
	var params [120]byte
	if _, _, errno := syscall.Syscall(setup, entries, uintptr(unsafe.Pointer(&params)), 0); errno == 0 {
		fmt.Println("io_uring")
	}
}
