package main

import (
	"context"
	"crypto/ed25519"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/node/fakeapi"
	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

const drain = `{"type":"drain"}`

// pair is a computer and a device that the node joined.
type pair struct{ host, device, accept *websocket.Conn }

func connect(ctx context.Context, api *fakeapi.Server, id string) (p *pair, err error) {
	node := api.Update(id, nil)
	origin := fmt.Sprintf("https://%s:%d", node.Address, node.Port)
	client := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}
	p = &pair{}
	defer func() {
		if err != nil {
			p.close()
		}
	}()
	dial := func(path string) (*websocket.Conn, error) {
		conn, _, err := websocket.Dial(ctx, origin+path, &websocket.DialOptions{HTTPClient: client})
		if err == nil {
			conn.SetReadLimit(relay.MaxMessage)
		}
		return conn, err
	}
	say := func(conn *websocket.Conn, message map[string]any) error {
		data, _ := json.Marshal(message)
		return conn.Write(ctx, websocket.MessageText, data)
	}
	hear := func(conn *websocket.Conn, kind string) (heard struct{ Type, Nonce, Token string }, err error) {
		_, data, err := conn.Read(ctx)
		if err == nil {
			err = json.Unmarshal(data, &heard)
		}
		if err == nil && kind != "" && heard.Type != kind {
			err = fmt.Errorf("got %s, not %s", data, kind)
		}
		return heard, err
	}

	_, key, err := ed25519.GenerateKey(nil)
	if err != nil {
		return p, err
	}
	public := key.Public().(ed25519.PublicKey)
	computer := relay.HostID(public)
	if p.host, err = dial("/v1/hosts/" + computer); err != nil {
		return p, err
	}
	challenge, err := hear(p.host, "")
	if err != nil {
		return p, err
	}
	if err = say(p.host, map[string]any{
		"type": "sign-in", "publicKey": relay.Encode(public), "token": api.Token(node.Region, "alice"),
		"signature": relay.Encode(ed25519.Sign(key, relay.SignInText(origin, computer, challenge.Nonce))),
	}); err != nil {
		return p, err
	}
	if _, err = hear(p.host, "ready"); err != nil {
		return p, err
	}
	if p.device, err = dial("/v1/hosts/" + computer + "/connect"); err != nil {
		return p, err
	}
	if err = say(p.device, map[string]any{"type": "connect", "token": api.Token(node.Region, "alice"), "features": []string{"drain"}}); err != nil {
		return p, err
	}
	incoming, err := hear(p.host, "incoming")
	if err != nil {
		return p, err
	}
	if p.accept, err = dial("/v1/hosts/" + computer + "/accept/" + incoming.Token); err != nil {
		return p, err
	}
	_, err = hear(p.device, "joined")
	return p, err
}

func (p *pair) close() {
	for _, conn := range []*websocket.Conn{p.device, p.accept, p.host} {
		if conn != nil {
			conn.Close(websocket.StatusNormalClosure, "")
		}
	}
}

var errDrain = errors.New("the node asks its clients to leave")

// pass has a message go each way. errDrain is for one that went, with word to leave before it.
func (p *pair) pass(ctx context.Context) error {
	var told error
	for _, way := range [][2]*websocket.Conn{{p.accept, p.device}, {p.device, p.accept}} {
		if err := way[0].Write(ctx, websocket.MessageBinary, make([]byte, 1000)); err != nil {
			return err
		}
		for {
			kind, data, err := way[1].Read(ctx)
			if err != nil {
				return err
			}
			if kind == websocket.MessageBinary && len(data) == 1000 {
				break
			}
			if string(data) != drain {
				return fmt.Errorf("got %d bytes that nobody sent", len(data))
			}
			told = errDrain
		}
	}
	return told
}

// holding is a pair that goes on passing messages.
type holding struct {
	mu     sync.Mutex
	passed int
	told   bool
	err    error
	over   bool
}

// hold starts one. With leave it goes a while after it was told to, as devices do.
func hold(p *pair, leave bool) *holding {
	h := &holding{}
	go func() {
		// Pings are only answered while somebody reads.
		for {
			if _, _, err := p.host.Read(context.Background()); err != nil {
				return
			}
		}
	}()
	go func() {
		defer p.close()
		var going time.Time
		for {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			err := p.pass(ctx)
			cancel()
			h.mu.Lock()
			if errors.Is(err, errDrain) {
				h.told, err, going = true, nil, time.Now().Add(2*time.Second)
			}
			if err != nil {
				h.err = err
			} else {
				h.passed++
			}
			h.over = err != nil || (leave && h.told && time.Now().After(going))
			over := h.over
			h.mu.Unlock()
			if over {
				return
			}
			time.Sleep(20 * time.Millisecond)
		}
	}()
	return h
}

// String is "going", "left" or "broken", "told" once the node asked to leave, and the count of what
// passed.
func (h *holding) String() string {
	if h == nil {
		return "none"
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	state := "going"
	if h.err != nil {
		state = "broken"
	} else if h.over {
		state = "left"
	}
	if h.told {
		state += " told"
	}
	return fmt.Sprintf("%s %d %v", state, h.passed, h.err)
}
