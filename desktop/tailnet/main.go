// super-agent-tailnet: the desktop app's own Tailscale node (tsnet), so the phone can reach the computer from anywhere without
// installing anything (the user's choice, 2026-11-24; docs/mobile.md "在外面也能用").
//
// It joins the user's tailnet as its own small device, turns on Funnel (a fixed public https address,
// https://<name>.<tailnet>.ts.net) and passes every request on to the phone link on this computer (127.0.0.1:<port>, phone.js).
// Nothing else is reachable through it. The phone link still checks the one-time pairing code and every phone's token.
//
// It talks to the app with one JSON object per line on stdout:
//
//	{"state":"starting"}
//	{"state":"login","url":"https://login.tailscale.com/a/..."}   the user signs in once, in the browser
//	{"state":"no-funnel","error":"..."}                          Funnel is not allowed on the tailnet yet (the app explains)
//	{"state":"public","url":"https://name.tailnet.ts.net"}        ready
//	{"state":"error","error":"..."}
//
// It stops when stdin closes (the app quit or turned it off). "logout" on stdin signs this device out of Tailscale.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"tailscale.com/tsnet"
)

var outMu sync.Mutex

var funnelPage = regexp.MustCompile(`https://login\.tailscale\.com/f/funnel\?node=[A-Za-z0-9]+`)

func say(v map[string]string) {
	outMu.Lock()
	defer outMu.Unlock()
	b, _ := json.Marshal(v)
	fmt.Fprintln(os.Stdout, string(b))
}

func main() {
	dir := flag.String("dir", "", "where this device keeps its Tailscale state")
	port := flag.Int("port", 0, "the phone link's port on 127.0.0.1")
	hostname := flag.String("hostname", "super-agent", "the device name on the tailnet")
	flag.Parse()
	log.SetOutput(io.Discard) // Tailscale's own log lines are not for the app (only the JSON lines on stdout are)
	if *dir == "" || *port <= 0 || *port > 65535 {
		say(map[string]string{"state": "error", "error": "bad arguments"})
		os.Exit(2)
	}
	ctx, cancel := context.WithCancel(context.Background())
	s := &tsnet.Server{Dir: *dir, Hostname: *hostname, Logf: func(string, ...any) {}, UserLogf: func(string, ...any) {}}
	defer s.Close()

	go func() { // stdin: "logout", or closed = stop
		in := bufio.NewScanner(os.Stdin)
		for in.Scan() {
			if strings.TrimSpace(in.Text()) == "logout" {
				if lc, err := s.LocalClient(); err == nil {
					_ = lc.Logout(context.Background())
				}
			}
		}
		cancel()
	}()

	say(map[string]string{"state": "starting"})
	if err := s.Start(); err != nil {
		say(map[string]string{"state": "error", "error": err.Error()})
		os.Exit(1)
	}
	lc, err := s.LocalClient()
	if err != nil {
		say(map[string]string{"state": "error", "error": err.Error()})
		os.Exit(1)
	}

	// wait until the user has signed in (show the sign-in link whenever it changes)
	var dnsName, lastLogin string
	for dnsName == "" {
		select {
		case <-ctx.Done():
			return
		case <-time.After(700 * time.Millisecond):
		}
		st, err := lc.StatusWithoutPeers(ctx)
		if err != nil {
			continue
		}
		if st.BackendState == "Running" && st.Self != nil {
			dnsName = strings.TrimSuffix(st.Self.DNSName, ".")
		} else if st.AuthURL != "" && st.AuthURL != lastLogin {
			lastLogin = st.AuthURL
			say(map[string]string{"state": "login", "url": st.AuthURL})
		}
	}

	target, _ := url.Parse(fmt.Sprintf("http://127.0.0.1:%d", *port))
	proxy := httputil.NewSingleHostReverseProxy(target) // keeps the Host header: the phone link lets in exactly this name
	proxy.FlushInterval = -1                            // live updates (server-sent events) go out at once
	proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) { w.WriteHeader(http.StatusBadGateway) }

	// Funnel, on 443; retried while the tailnet does not allow it yet
	for {
		ln, err := s.ListenFunnel("tcp", ":443")
		if err == nil {
			say(map[string]string{"state": "public", "url": "https://" + dnsName})
			srv := &http.Server{Handler: proxy, ReadHeaderTimeout: 10 * time.Second}
			go func() { <-ctx.Done(); _ = srv.Close() }()
			_ = srv.Serve(ln)
			return
		}
		// Tailscale's message usually carries the one-click page that allows Funnel for this device
		msg := map[string]string{"state": "no-funnel", "error": err.Error()}
		if m := funnelPage.FindString(err.Error()); m != "" {
			msg["url"] = m
		}
		say(msg)
		select {
		case <-ctx.Done():
			return
		case <-time.After(15 * time.Second):
		}
	}
}
