// Package testsshd is a minimal in-process SSH server for integration tests:
// password auth, PTY shells/exec via /bin/sh, window-change, and the sftp subsystem.
package testsshd

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"sync"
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
}

// Start launches a server on 127.0.0.1 accepting user/password. Stopped on test cleanup.
func Start(t testing.TB, user, password string) *Server {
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
		PasswordCallback: func(c ssh.ConnMetadata, pw []byte) (*ssh.Permissions, error) {
			if c.User() == user && string(pw) == password {
				return nil, nil
			}
			return nil, os.ErrPermission
		},
	}
	cfg.AddHostKey(signer)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	t.Cleanup(func() {
		ln.Close()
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
				serveConn(nc, cfg)
			}()
		}
	}()
	return &Server{Addr: ln.Addr().String(), Port: ln.Addr().(*net.TCPAddr).Port, HostKey: signer.PublicKey()}
}

func serveConn(nc net.Conn, cfg *ssh.ServerConfig) {
	defer nc.Close()
	sc, chans, reqs, err := ssh.NewServerConn(nc, cfg)
	if err != nil {
		return
	}
	defer sc.Close()
	go func() {
		for r := range reqs {
			if r.WantReply {
				_ = r.Reply(r.Type == "keepalive@openssh.com", nil)
			}
		}
	}()
	for nch := range chans {
		if nch.ChannelType() != "session" {
			_ = nch.Reject(ssh.UnknownChannelType, "only sessions")
			continue
		}
		ch, creqs, err := nch.Accept()
		if err != nil {
			continue
		}
		go serveSession(ch, creqs)
	}
}

type session struct {
	ch   ssh.Channel
	mu   sync.Mutex
	ptmx *os.File
	cols uint16
	rows uint16
	term string
	env  []string
}

func serveSession(ch ssh.Channel, reqs <-chan *ssh.Request) {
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
			ok = ssh.Unmarshal(r.Payload, &sub) == nil && sub.Name == "sftp"
			if ok {
				go func() {
					srv, err := sftp.NewServer(ch)
					if err == nil {
						_ = srv.Serve()
					}
					ch.Close()
				}()
			}
		case "signal":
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
		ptmx.Close()
	} else {
		cmd.Stdin, cmd.Stdout, cmd.Stderr = s.ch, s.ch, s.ch.Stderr()
		status = exitStatus(cmd.Run())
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

func (s *session) exit(status uint32) {
	b := make([]byte, 4)
	binary.BigEndian.PutUint32(b, status)
	_, _ = s.ch.SendRequest("exit-status", false, b)
	s.ch.Close()
}
