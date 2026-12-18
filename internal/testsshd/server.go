// Package testsshd is a minimal in-process SSH server for integration tests:
// password and public key auth, PTY shells/exec via /bin/sh, window-change, signals,
// the sftp subsystem and direct-tcpip forwarding (for jump hosts).
package testsshd

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"sync"
	"syscall"
	"testing"

	"github.com/creack/pty"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// Server is a running test SSH server.
type Server struct {
	Addr    string
	Port    int
	HostKey ssh.PublicKey

	opts  Options
	mu    sync.Mutex
	conns map[*ssh.ServerConn]bool
}

// Options configures StartWith.
type Options struct {
	User     string
	Password string // "" turns password login off
	// AuthorizedKeys lets User log in with any of these keys.
	AuthorizedKeys []ssh.PublicKey
	// KeyboardInteractive asks for Password through keyboard-interactive
	// prompts instead of password login.
	KeyboardInteractive bool
	// NoSFTP refuses the sftp subsystem.
	NoSFTP bool
}

// Start launches a server on 127.0.0.1 accepting user/password. Stopped on test cleanup.
func Start(t testing.TB, user, password string) *Server {
	t.Helper()
	return StartWith(t, Options{User: user, Password: password})
}

// StartWith launches a server on 127.0.0.1 configured by o. Stopped on test cleanup.
func StartWith(t testing.TB, o Options) *Server {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	cfg := &ssh.ServerConfig{
		PublicKeyCallback: func(c ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			for _, k := range o.AuthorizedKeys {
				if c.User() == o.User && bytes.Equal(k.Marshal(), key.Marshal()) {
					return nil, nil
				}
			}
			return nil, os.ErrPermission
		},
	}
	if o.Password != "" && o.KeyboardInteractive {
		cfg.KeyboardInteractiveCallback = func(c ssh.ConnMetadata, ask ssh.KeyboardInteractiveChallenge) (*ssh.Permissions, error) {
			answers, err := ask(c.User(), "", []string{"Password: "}, []bool{false})
			if err == nil && c.User() == o.User && len(answers) == 1 && answers[0] == o.Password {
				return nil, nil
			}
			return nil, os.ErrPermission
		}
	} else if o.Password != "" {
		cfg.PasswordCallback = func(c ssh.ConnMetadata, pw []byte) (*ssh.Permissions, error) {
			if c.User() == o.User && string(pw) == o.Password {
				return nil, nil
			}
			return nil, os.ErrPermission
		}
	}
	cfg.AddHostKey(signer)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{
		Addr: ln.Addr().String(), Port: ln.Addr().(*net.TCPAddr).Port, HostKey: signer.PublicKey(),
		opts: o, conns: map[*ssh.ServerConn]bool{},
	}
	var wg sync.WaitGroup
	t.Cleanup(func() {
		ln.Close()
		s.DropConnections()
		wg.Wait()
	})
	go func() {
		for {
			nc, err := ln.Accept()
			if err != nil {
				return
			}
			wg.Add(1)
			go func() {
				defer wg.Done()
				s.serveConn(nc, cfg)
			}()
		}
	}()
	return s
}

// DropConnections closes every open connection, as when the network goes away.
func (s *Server) DropConnections() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for c := range s.conns {
		_ = c.Close()
	}
}

func (s *Server) serveConn(nc net.Conn, cfg *ssh.ServerConfig) {
	defer nc.Close()
	sc, chans, reqs, err := ssh.NewServerConn(nc, cfg)
	if err != nil {
		return
	}
	s.mu.Lock()
	s.conns[sc] = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.conns, sc)
		s.mu.Unlock()
		sc.Close()
	}()
	go func() {
		for r := range reqs {
			if r.WantReply {
				_ = r.Reply(r.Type == "keepalive@openssh.com", nil)
			}
		}
	}()
	for nch := range chans {
		switch nch.ChannelType() {
		case "session":
			ch, creqs, err := nch.Accept()
			if err != nil {
				continue
			}
			go s.serveSession(ch, creqs)
		case "direct-tcpip":
			go forward(nch)
		default:
			_ = nch.Reject(ssh.UnknownChannelType, "only sessions and direct-tcpip")
		}
	}
}

// forward connects a direct-tcpip channel to the address it asks for.
func forward(nch ssh.NewChannel) {
	var p struct {
		Host     string
		Port     uint32
		OrigHost string
		OrigPort uint32
	}
	if err := ssh.Unmarshal(nch.ExtraData(), &p); err != nil {
		_ = nch.Reject(ssh.ConnectionFailed, "bad payload")
		return
	}
	nc, err := net.Dial("tcp", net.JoinHostPort(p.Host, fmt.Sprint(p.Port)))
	if err != nil {
		_ = nch.Reject(ssh.ConnectionFailed, err.Error())
		return
	}
	ch, reqs, err := nch.Accept()
	if err != nil {
		nc.Close()
		return
	}
	go ssh.DiscardRequests(reqs)
	go func() {
		_, _ = io.Copy(nc, ch)
		_ = nc.(*net.TCPConn).CloseWrite()
	}()
	_, _ = io.Copy(ch, nc)
	_ = ch.Close()
	nc.Close()
}

type session struct {
	ch   ssh.Channel
	mu   sync.Mutex
	ptmx *os.File
	cols uint16
	rows uint16
	term string
	env  []string
	// cmd is the command running in the session, for signals to reach it.
	cmd *exec.Cmd
}

func (srv *Server) serveSession(ch ssh.Channel, reqs <-chan *ssh.Request) {
	s := &session{ch: ch}
	for r := range reqs {
		ok := true
		switch r.Type {
		case "pty-req":
			var p struct {
				Term       string
				Cols, Rows uint32
				W, H       uint32
				Modes      string
			}
			ok = ssh.Unmarshal(r.Payload, &p) == nil
			s.term, s.cols, s.rows = p.Term, uint16(p.Cols), uint16(p.Rows)
		case "window-change":
			if len(r.Payload) >= 8 {
				cols := binary.BigEndian.Uint32(r.Payload[0:4])
				rows := binary.BigEndian.Uint32(r.Payload[4:8])
				s.mu.Lock()
				if s.ptmx != nil {
					_ = pty.Setsize(s.ptmx, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)})
				}
				s.mu.Unlock()
			}
		case "env":
			var kv struct{ K, V string }
			if ssh.Unmarshal(r.Payload, &kv) == nil {
				s.env = append(s.env, kv.K+"="+kv.V)
			}
		case "shell":
			go s.run("")
		case "exec":
			var e struct{ Command string }
			ok = ssh.Unmarshal(r.Payload, &e) == nil
			if ok {
				go s.run(e.Command)
			}
		case "subsystem":
			var sub struct{ Name string }
			ok = ssh.Unmarshal(r.Payload, &sub) == nil && sub.Name == "sftp" && !srv.opts.NoSFTP
			if ok {
				go func() {
					ss, err := sftp.NewServer(ch)
					if err == nil {
						_ = ss.Serve()
					}
					ch.Close()
				}()
			}
		case "signal":
			var sig struct{ Name string }
			if ssh.Unmarshal(r.Payload, &sig) == nil {
				s.signal(sig.Name)
			}
		default:
			ok = false
		}
		if r.WantReply {
			_ = r.Reply(ok, nil)
		}
	}
}

func (s *session) run(command string) {
	var cmd *exec.Cmd
	if command == "" {
		cmd = exec.Command("/bin/sh", "-l")
	} else {
		cmd = exec.Command("/bin/sh", "-c", command)
	}
	cmd.Env = append([]string{"SHELL=/bin/sh", "HOME=" + os.Getenv("HOME"), "PATH=/usr/bin:/bin", "TERM=" + s.term}, s.env...)

	status := uint32(0)
	s.mu.Lock()
	s.cmd = cmd
	s.mu.Unlock()
	if s.term != "" {
		ptmx, err := pty.StartWithSize(cmd, &pty.Winsize{Cols: s.cols, Rows: s.rows})
		if err != nil {
			s.exit(127)
			return
		}
		s.mu.Lock()
		s.ptmx = ptmx
		s.mu.Unlock()
		go func() { _, _ = io.Copy(ptmx, s.ch) }()
		_, _ = io.Copy(s.ch, ptmx)
		status = exitStatus(cmd.Wait())
		// Under the lock, so that a window-change can't resize it while it closes.
		s.mu.Lock()
		s.ptmx = nil
		ptmx.Close()
		s.mu.Unlock()
	} else {
		// The command may end while the client still has its input open, which a real
		// server notices at once. exec would wait for its own copy of the input to end.
		in, feed, err := os.Pipe()
		if err != nil {
			s.exit(127)
			return
		}
		go func() {
			_, _ = io.Copy(feed, s.ch)
			feed.Close()
		}()
		cmd.Stdin, cmd.Stdout, cmd.Stderr = in, s.ch, s.ch.Stderr()
		status = exitStatus(cmd.Run())
		in.Close()
	}
	s.exit(status)
}

// exitStatus is the command's own exit status, as a real SSH server reports it.
func exitStatus(err error) uint32 {
	var exit *exec.ExitError
	switch {
	case err == nil:
		return 0
	case errors.As(err, &exit) && exit.ExitCode() > 0:
		return uint32(exit.ExitCode())
	}
	return 1
}

// signals are the signals a client may send, by their SSH names.
var signals = map[string]syscall.Signal{"HUP": syscall.SIGHUP, "INT": syscall.SIGINT, "KILL": syscall.SIGKILL, "TERM": syscall.SIGTERM}

// signal sends the signal named to the session's command, if it is running.
func (s *session) signal(name string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if sig, ok := signals[name]; ok && s.cmd != nil && s.cmd.Process != nil {
		_ = s.cmd.Process.Signal(sig)
	}
}

func (s *session) exit(status uint32) {
	b := make([]byte, 4)
	binary.BigEndian.PutUint32(b, status)
	_, _ = s.ch.SendRequest("exit-status", false, b)
	s.ch.Close()
}
