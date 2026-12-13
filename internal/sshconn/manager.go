// Package sshconn manages SSH connections (and their SFTP sub-clients) for the editor.
package sshconn

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
	"github.com/vaclovas2020/matrix/internal/window"
	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
	"golang.org/x/crypto/ssh/knownhosts"
)

// Events emitted to the frontend.
const (
	EventHostKey      = "ssh:hostkey"
	EventDisconnected = "ssh:disconnected"
)

// HostKeyPrompt asks the user to trust an unknown host key.
type HostKeyPrompt struct {
	RequestID   string `json:"requestId"`
	Host        string `json:"host"`
	KeyType     string `json:"keyType"`
	Fingerprint string `json:"fingerprint"`
}

func init() {
	application.RegisterEvent[HostKeyPrompt](EventHostKey)
	application.RegisterEvent[string](EventDisconnected)
}

// ConnectRequest describes a connection attempt. Host may be an alias from ~/.ssh/config.
type ConnectRequest struct {
	Host       string `json:"host"`
	User       string `json:"user"`
	Port       int    `json:"port"`
	Password   string `json:"password"`
	KeyPath    string `json:"keyPath"`
	Passphrase string `json:"passphrase"`
	// RememberPassphrase hands the keys Passphrase unlocks to ssh-agent once the connection
	// is made, so they aren't asked for again while the agent runs: until logout on macOS.
	RememberPassphrase bool `json:"rememberPassphrase"`
}

// ConnectionInfo describes an established connection.
type ConnectionInfo struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Host  string `json:"host"`
	User  string `json:"user"`
	Port  int    `json:"port"`
	Home  string `json:"home"`
}

// ConnectResult is returned by Connect. When authentication needs more input,
// NeedPassword or NeedPassphrase is set instead of Connection.
type ConnectResult struct {
	Connection     *ConnectionInfo `json:"connection"`
	NeedPassword   bool            `json:"needPassword"`
	NeedPassphrase string          `json:"needPassphrase"` // path of the encrypted key
	Error          string          `json:"error"`
}

// Conn is a live SSH connection with its SFTP client.
type Conn struct {
	Info   ConnectionInfo
	Client *ssh.Client
	SFTP   *sftp.Client

	jump *ssh.Client
	// owner is the window that opened the connection: it alone hears about it, and
	// closing it closes the connection.
	owner     window.Target
	closeOnce sync.Once
	done      chan struct{}
}

// Close tears down the connection. Safe to call more than once.
func (c *Conn) Close() {
	c.closeOnce.Do(func() {
		close(c.done)
		if c.SFTP != nil {
			_ = c.SFTP.Close()
		}
		_ = c.Client.Close()
		if c.jump != nil {
			_ = c.jump.Close()
		}
	})
}

// Registry holds live connections. It is shared by the services that need SSH/SFTP access
// and is deliberately not a Wails service, so raw clients are never exposed to the frontend.
type Registry struct {
	mu    sync.Mutex
	conns map[string]*Conn
}

// NewRegistry creates an empty connection registry.
func NewRegistry() *Registry { return &Registry{conns: map[string]*Conn{}} }

// Get returns a live connection by ID.
func (r *Registry) Get(id string) (*Conn, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	c, ok := r.conns[id]
	if !ok {
		return nil, fmt.Errorf("not connected (connection %q is closed)", id)
	}
	return c, nil
}

func (r *Registry) add(c *Conn) {
	r.mu.Lock()
	r.conns[c.Info.ID] = c
	r.mu.Unlock()
}

// remove deletes a connection and reports whether it was present.
func (r *Registry) remove(id string) (*Conn, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	c, ok := r.conns[id]
	delete(r.conns, id)
	return c, ok
}

func (r *Registry) list() []*Conn {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]*Conn, 0, len(r.conns))
	for _, c := range r.conns {
		out = append(out, c)
	}
	return out
}

// Service is the Wails-bound SSH connection manager.
type Service struct {
	reg     *Registry
	mu      sync.Mutex
	pending map[string]chan bool
}

// NewService creates an SSH service backed by reg.
func NewService(reg *Registry) *Service {
	return &Service{reg: reg, pending: map[string]chan bool{}}
}

// ServiceShutdown closes all connections when the app exits.
func (s *Service) ServiceShutdown() error {
	for _, c := range s.reg.list() {
		s.reg.remove(c.Info.ID)
		c.Close()
	}
	return nil
}

// ListHosts returns host aliases from ~/.ssh/config.
func (s *Service) ListHosts() []Host { return listHosts() }

// Connections lists live connections.
func (s *Service) Connections() []ConnectionInfo {
	conns := s.reg.list()
	out := make([]ConnectionInfo, 0, len(conns))
	for _, c := range conns {
		out = append(out, c.Info)
	}
	return out
}

// WindowClosed closes the connections the window opened. Called by the app, not the frontend.
//
//wails:ignore
func (s *Service) WindowClosed(windowID uint) {
	for _, c := range s.reg.list() {
		if window.ID(c.owner) == windowID {
			s.Disconnect(c.Info.ID)
		}
	}
}

// Disconnect closes a connection.
func (s *Service) Disconnect(id string) {
	if c, ok := s.reg.remove(id); ok {
		c.Close()
	}
}

// ConfirmHostKey answers a pending host key prompt.
func (s *Service) ConfirmHostKey(requestID string, accept bool) {
	s.mu.Lock()
	ch, ok := s.pending[requestID]
	delete(s.pending, requestID)
	s.mu.Unlock()
	if ok {
		ch <- accept
	}
}

// Connect opens an SSH connection plus an SFTP session for the window that asks.
func (s *Service) Connect(ctx context.Context, req ConnectRequest) ConnectResult {
	return s.connect(window.From(ctx), req)
}

func (s *Service) connect(owner window.Target, req ConnectRequest) ConnectResult {
	host := strings.TrimSpace(req.Host)
	if host == "" {
		return ConnectResult{Error: "host is required"}
	}
	// Allow "user@host:port" in the host field.
	if at := strings.LastIndex(host, "@"); at > 0 && req.User == "" {
		req.User, host = host[:at], host[at+1:]
	}
	if h, p, err := net.SplitHostPort(host); err == nil && req.Port == 0 {
		if pn, err := strconv.Atoi(p); err == nil {
			host, req.Port = h, pn
		}
	}

	r := resolve(host, strings.TrimSpace(req.User), req.Port)

	var jump *ssh.Client
	var conn net.Conn
	var err error
	addr := net.JoinHostPort(r.hostName, strconv.Itoa(r.port))

	if r.proxyJump != "" {
		jump, err = s.dialJump(r.proxyJump, owner)
		if err != nil {
			return ConnectResult{Error: fmt.Sprintf("proxy jump %s: %v", r.proxyJump, err)}
		}
		conn, err = jump.Dial("tcp", addr)
	} else {
		conn, err = net.DialTimeout("tcp", addr, 15*time.Second)
	}
	if err != nil {
		if jump != nil {
			jump.Close()
		}
		return ConnectResult{Error: err.Error()}
	}

	auth := buildAuth(r, req)
	defer auth.close()

	cfg := &ssh.ClientConfig{
		User:            r.user,
		Auth:            auth.methods,
		HostKeyCallback: s.hostKeyCallback(owner),
		Timeout:         15 * time.Second,
	}
	_ = conn.SetDeadline(time.Now().Add(3 * time.Minute)) // covers a host key prompt
	sc, chans, reqs, err := ssh.NewClientConn(conn, addr, cfg)
	if err != nil {
		conn.Close()
		if jump != nil {
			jump.Close()
		}
		msg := err.Error()
		if strings.Contains(msg, "unable to authenticate") {
			if auth.needPassphrase != "" && req.Passphrase == "" {
				return ConnectResult{NeedPassphrase: auth.needPassphrase}
			}
			if req.Password == "" {
				return ConnectResult{NeedPassword: true}
			}
			return ConnectResult{NeedPassword: true, Error: "authentication failed"}
		}
		return ConnectResult{Error: msg}
	}
	_ = conn.SetDeadline(time.Time{})
	client := ssh.NewClient(sc, chans, reqs)
	if req.RememberPassphrase {
		rememberKeys(auth.unlocked)
	}

	sftpClient, err := sftp.NewClient(client, sftp.UseConcurrentWrites(true))
	if err != nil {
		client.Close()
		if jump != nil {
			jump.Close()
		}
		return ConnectResult{Error: "sftp subsystem unavailable: " + err.Error()}
	}
	home, err := sftpClient.Getwd()
	if err != nil || home == "" {
		home = "/"
	}

	label := r.user + "@" + host
	if r.port != 22 {
		label += ":" + strconv.Itoa(r.port)
	}
	c := &Conn{
		Info: ConnectionInfo{
			ID: newID(), Label: label, Host: r.hostName, User: r.user, Port: r.port, Home: home,
		},
		Client: client,
		SFTP:   sftpClient,
		jump:   jump,
		owner:  owner,
		done:   make(chan struct{}),
	}
	s.reg.add(c)

	go s.watch(c)
	info := c.Info
	return ConnectResult{Connection: &info}
}

// keepAliveEvery is how often watch checks that a connection still answers.
var keepAliveEvery = 30 * time.Second

// watch keeps the connection alive and reports when it drops.
func (s *Service) watch(c *Conn) {
	closed := make(chan struct{})
	go func() {
		_ = c.Client.Wait()
		close(closed)
	}()
	t := time.NewTicker(keepAliveEvery)
	defer t.Stop()
loop:
	for {
		select {
		case <-c.done:
			break loop
		case <-closed:
			break loop
		case <-t.C:
			errc := make(chan error, 1)
			go func() {
				_, _, err := c.Client.SendRequest("keepalive@openssh.com", true, nil)
				errc <- err
			}()
			select {
			case err := <-errc:
				if err != nil {
					break loop
				}
			case <-time.After(15 * time.Second):
				break loop
			}
		}
	}
	_, stillListed := s.reg.remove(c.Info.ID)
	c.Close()
	if stillListed {
		emit(c.owner, EventDisconnected, c.Info.ID)
	}
}

// dialJump connects to a ProxyJump host using agent/key auth only.
func (s *Service) dialJump(spec string, owner window.Target) (*ssh.Client, error) {
	first := strings.Split(spec, ",")[0] // single hop supported
	u := ""
	if at := strings.LastIndex(first, "@"); at > 0 {
		u, first = first[:at], first[at+1:]
	}
	port := 0
	if h, p, err := net.SplitHostPort(first); err == nil {
		first = h
		port, _ = strconv.Atoi(p)
	}
	r := resolve(first, u, port)
	auth := buildAuth(r, ConnectRequest{})
	defer auth.close()
	return ssh.Dial("tcp", net.JoinHostPort(r.hostName, strconv.Itoa(r.port)), &ssh.ClientConfig{
		User:            r.user,
		Auth:            auth.methods,
		HostKeyCallback: s.hostKeyCallback(owner),
		Timeout:         15 * time.Second,
	})
}

// authSetup is how a connection authenticates.
type authSetup struct {
	methods []ssh.AuthMethod
	// needPassphrase is the path of an encrypted key that couldn't be unlocked, if any.
	needPassphrase string
	// unlocked are the keys the request's passphrase unlocked, for ssh-agent.
	unlocked []agent.AddedKey
	// close ends the connection to ssh-agent.
	close func()
}

// buildAuth assembles auth methods: agent + key files, then password/keyboard-interactive.
func buildAuth(r resolved, req ConnectRequest) authSetup {
	var signers []ssh.Signer
	auth := authSetup{close: func() {}}
	if sock := os.Getenv("SSH_AUTH_SOCK"); sock != "" {
		if ac, err := net.Dial("unix", sock); err == nil {
			auth.close = func() { ac.Close() }
			if ss, err := agent.NewClient(ac).Signers(); err == nil {
				signers = append(signers, ss...)
			}
		}
	}

	files := r.identityFiles
	if req.KeyPath != "" {
		files = append([]string{expandHome(req.KeyPath)}, files...)
	}
	for _, f := range files {
		data, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		signer, err := ssh.ParsePrivateKey(data)
		var missing *ssh.PassphraseMissingError
		if errors.As(err, &missing) {
			var key any
			signer, key, err = unlockKey(data, req.Passphrase)
			if err != nil {
				if auth.needPassphrase == "" {
					auth.needPassphrase = f
				}
				continue
			}
			// ssh-add names a key by its file too.
			auth.unlocked = append(auth.unlocked, agent.AddedKey{PrivateKey: key, Comment: f})
		} else if err != nil {
			continue
		}
		signers = append(signers, signer)
	}

	var methods []ssh.AuthMethod
	if len(signers) > 0 {
		methods = append(methods, ssh.PublicKeys(signers...))
	}
	if req.Password != "" {
		pw := req.Password
		methods = append(methods,
			ssh.Password(pw),
			ssh.KeyboardInteractive(func(_, _ string, questions []string, _ []bool) ([]string, error) {
				answers := make([]string, len(questions))
				for i := range questions {
					answers[i] = pw
				}
				return answers, nil
			}),
		)
	}
	auth.methods = methods
	return auth
}

// unlockKey decrypts an encrypted key with passphrase. It returns the key's signer, and the
// private key itself for ssh-agent.
func unlockKey(data []byte, passphrase string) (ssh.Signer, any, error) {
	if passphrase == "" {
		return nil, nil, errors.New("no passphrase")
	}
	key, err := ssh.ParseRawPrivateKeyWithPassphrase(data, []byte(passphrase))
	if err != nil {
		return nil, nil, err
	}
	signer, err := ssh.NewSignerFromKey(key)
	if err != nil {
		return nil, nil, err
	}
	return signer, key, nil
}

// rememberKeys hands keys to ssh-agent, as ssh-add does, until the agent stops: on macOS,
// until logout. A failure is only logged: the connection is made all the same, and the
// passphrase is asked for again next time.
func rememberKeys(keys []agent.AddedKey) {
	if len(keys) == 0 {
		return
	}
	sock := os.Getenv("SSH_AUTH_SOCK")
	if sock == "" {
		log.Print("ssh-agent: SSH_AUTH_SOCK isn't set, so the passphrase isn't remembered")
		return
	}
	c, err := net.Dial("unix", sock)
	if err != nil {
		log.Printf("ssh-agent: %v", err)
		return
	}
	defer c.Close()
	ag := agent.NewClient(c)
	for _, k := range keys {
		if err := ag.Add(k); err != nil {
			log.Printf("ssh-agent: adding %s: %v", k.Comment, err)
		}
	}
}

func knownHostsPath() string { return filepath.Join(homeDir(), ".ssh", "known_hosts") }

// hostKeyCallback verifies against ~/.ssh/known_hosts and asks the user, in the window
// that is connecting, about unknown hosts.
func (s *Service) hostKeyCallback(owner window.Target) ssh.HostKeyCallback {
	return func(hostname string, remote net.Addr, key ssh.PublicKey) error {
		path := knownHostsPath()
		if _, err := os.Stat(path); os.IsNotExist(err) {
			_ = os.MkdirAll(filepath.Dir(path), 0o700)
			if f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY, 0o600); err == nil {
				f.Close()
			}
		}
		check, err := knownhosts.New(path)
		if err != nil {
			return fmt.Errorf("reading known_hosts: %w", err)
		}
		err = check(hostname, remote, key)
		if err == nil {
			return nil
		}
		var keyErr *knownhosts.KeyError
		if !errors.As(err, &keyErr) {
			return err
		}
		if len(keyErr.Want) > 0 {
			return fmt.Errorf("HOST KEY MISMATCH for %s (known_hosts line %d) — possible MITM attack; refusing to connect",
				hostname, keyErr.Want[0].Line)
		}

		// Unknown host: ask the user.
		reqID := newID()
		ch := make(chan bool, 1)
		s.mu.Lock()
		s.pending[reqID] = ch
		s.mu.Unlock()
		emit(owner, EventHostKey, HostKeyPrompt{
			RequestID:   reqID,
			Host:        hostname,
			KeyType:     key.Type(),
			Fingerprint: ssh.FingerprintSHA256(key),
		})
		var accepted bool
		select {
		case accepted = <-ch:
		case <-time.After(2 * time.Minute):
			s.mu.Lock()
			delete(s.pending, reqID)
			s.mu.Unlock()
		}
		if !accepted {
			return errors.New("host key not trusted")
		}
		f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600)
		if err != nil {
			return err
		}
		defer f.Close()
		addrs := []string{knownhosts.Normalize(hostname)}
		if remote != nil {
			if ra := knownhosts.Normalize(remote.String()); ra != addrs[0] {
				addrs = append(addrs, ra)
			}
		}
		_, err = fmt.Fprintln(f, knownhosts.Line(addrs, key))
		return err
	}
}

// ShellQuote quotes s as a single word for the remote host's shell.
func ShellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func newID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// emit sends an event to a window; replaced in tests.
var emit = window.Emit
