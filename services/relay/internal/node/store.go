package node

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/private"
)

const (
	identityFile = "identity.pem"
	stateFile    = "node.json"
	// CodeFile holds the one-time code the install script left; it is deleted once used.
	CodeFile = "join-code"
	// StatusFile tells the install script how the join went.
	StatusFile = "status"
)

var codePattern = regexp.MustCompile(`^yn1_[A-Za-z0-9_-]{43}$`)

// State is what a node remembers between runs.
type State struct {
	// Node is "" for a node that never joined.
	Node      string            `json:"node"`
	Region    string            `json:"region"`
	Operator  string            `json:"operator"`
	Address   string            `json:"address"`
	TokenKeys map[string]string `json:"tokenKeys"`
	LimitMbps int64             `json:"limitMbps"`
	Heartbeat int64             `json:"heartbeatSeconds"`
	// Removed is set once the account service said the node is no longer one.
	Removed bool `json:"removed"`
	// ClockOffset, in milliseconds, makes the account service's time of this computer's.
	ClockOffset int64 `json:"clockOffset"`
	// LastTime is the newest heartbeat time sent, which the next one goes above.
	LastTime int64 `json:"lastTime"`
	// LastContact is when it last answered, by its own clock.
	LastContact int64 `json:"lastContact"`
	Usage       Usage `json:"usage"`
}

// store is a node's data directory.
type store struct{ dir string }

func openStore(dir string) (store, error) {
	if _, err := private.Dir(dir); err != nil {
		return store{}, err
	}
	for _, name := range []string{identityFile, stateFile, CodeFile} {
		if err := private.File(filepath.Join(dir, name)); err != nil {
			return store{}, err
		}
	}
	return store{dir}, nil
}

// identity loads the node's key, or makes it on the first run. It never leaves this computer.
func (s store) identity() (ed25519.PrivateKey, error) {
	path := filepath.Join(s.dir, identityFile)
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		_, key, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return nil, err
		}
		der, err := x509.MarshalPKCS8PrivateKey(key)
		if err != nil {
			return nil, err
		}
		return key, s.write(identityFile, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
	}
	if err != nil {
		return nil, err
	}
	if block, _ := pem.Decode(data); block != nil {
		if key, err := x509.ParsePKCS8PrivateKey(block.Bytes); err == nil {
			if key, ok := key.(ed25519.PrivateKey); ok {
				return key, nil
			}
		}
	}
	return nil, fmt.Errorf("%s is not a node's key", path)
}

func (s store) load() (State, error) {
	var state State
	data, err := os.ReadFile(filepath.Join(s.dir, stateFile))
	if errors.Is(err, fs.ErrNotExist) {
		return state, nil
	}
	if err != nil {
		return state, err
	}
	if err := json.Unmarshal(data, &state); err != nil {
		return State{}, fmt.Errorf("%s: %w", filepath.Join(s.dir, stateFile), err)
	}
	return state, nil
}

func (s store) save(state State) error {
	data, err := json.Marshal(state)
	if err != nil {
		return err
	}
	return s.write(stateFile, data)
}

// code is the one-time code waiting to be used, "" for none.
func (s store) code() (string, error) {
	data, err := os.ReadFile(filepath.Join(s.dir, CodeFile))
	if errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(data)), nil
}

func (s store) dropCode() error {
	err := os.Remove(filepath.Join(s.dir, CodeFile))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}

// status writes lines of name=value for the install script.
func (s store) status(lines ...string) error {
	return s.write(StatusFile, []byte(strings.Join(lines, "\n")+"\n"))
}

// write replaces a file whole, so a crash or a full disk leaves the one before.
func (s store) write(name string, data []byte) error {
	tmp, err := os.CreateTemp(s.dir, ".new-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	// CreateTemp makes it 0600.
	_, err = tmp.Write(data)
	if err == nil {
		err = tmp.Sync()
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), filepath.Join(s.dir, name))
}
