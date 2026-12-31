// Package resources reads how much CPU and memory is in use on this Mac and on SSH hosts, for
// the Resource Monitor plugin. The windows that show the same machine share its readings, so
// they all show the same.
package resources

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/vaclovas2020/matrix/internal/remotefs"
	"github.com/vaclovas2020/matrix/internal/shell"
	"github.com/vaclovas2020/matrix/internal/sshconn"
	"github.com/vaclovas2020/matrix/internal/window"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// EventUsage is sent to every window when a machine was read, with its Usage.
const EventUsage = "resources:usage"

func init() {
	application.RegisterEvent[Usage](EventUsage)
}

const (
	// keepFor is how far back the readings of a machine go.
	keepFor = 5 * time.Minute
	// freshFor is how long a reading answers for the machine. It is a little less than the
	// windows wait between two readings, so that the first to ask gets a new one and the
	// others get the same.
	freshFor = 2 * time.Second
	// timeout is how long a machine may take to answer.
	timeout = 10 * time.Second
)

// Sample is a reading and when it was taken.
type Sample struct {
	// Time is in Unix milliseconds.
	Time int64 `json:"time"`
	Reading
}

// Usage is what is known of a machine.
type Usage struct {
	// Machine tells the machine from others, whichever window's connection it was read over.
	Machine string `json:"machine"`
	// Samples are the readings of the last minutes, oldest first.
	Samples []Sample `json:"samples"`
	// Unsupported says why the machine can't ever be read, if so.
	Unsupported string `json:"unsupported"`
}

// machine has the readings of one machine. Its lock is held while it is read.
type machine struct {
	mu      sync.Mutex
	last    time.Time
	samples []Sample
}

// Service is the Wails-bound service that reads machines.
type Service struct {
	reg *sshconn.Registry

	mu       sync.Mutex
	machines map[string]*machine

	// Hooks for tests.
	run  func(ctx context.Context, connID string, opts shell.RunOptions) (shell.Result, error)
	emit func(Usage)
	now  func() time.Time
}

// NewService creates the service, which runs its commands with commands.
func NewService(reg *sshconn.Registry, commands *shell.Service) *Service {
	return &Service{
		reg:      reg,
		machines: map[string]*machine{},
		run:      commands.Run,
		emit:     func(u Usage) { window.Emit(nil, EventUsage, u) },
		now:      time.Now,
	}
}

// Read returns the readings of the machine of connID ("local" for this Mac) with a new one,
// and sends them to every window. When another window just had it read, it returns the same
// readings instead; while one is having it read, it waits for that.
func (s *Service) Read(ctx context.Context, connID string) (Usage, error) {
	key, err := s.key(connID)
	if err != nil {
		return Usage{}, err
	}
	m := s.machine(key)
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.last.IsZero() && s.now().Sub(m.last) < freshFor {
		return Usage{Machine: key, Samples: m.samples}, nil
	}
	res, err := s.run(ctx, connID, shell.RunOptions{Command: "sh", Args: []string{"-c", script}, TimeoutMs: int(timeout.Milliseconds())})
	if err != nil {
		return Usage{}, err
	}
	r, err := parse(res.Stdout)
	var unsupported unsupportedError
	if errors.As(err, &unsupported) {
		return Usage{Machine: key, Samples: []Sample{}, Unsupported: unsupported.Error()}, nil
	}
	if err != nil {
		return Usage{}, err
	}
	m.last = s.now()
	// A new slice, as the windows may still be sent the one before.
	oldest := m.last.Add(-keepFor).UnixMilli()
	samples := make([]Sample, 0, len(m.samples)+1)
	for _, old := range m.samples {
		if old.Time > oldest {
			samples = append(samples, old)
		}
	}
	m.samples = append(samples, Sample{Time: m.last.UnixMilli(), Reading: r})
	u := Usage{Machine: key, Samples: m.samples}
	s.emit(u)
	return u, nil
}

// key is the same for every connection to a machine. The label is part of it, as the same
// address can be another machine behind another jump host.
func (s *Service) key(connID string) (string, error) {
	if connID == remotefs.LocalID {
		return remotefs.LocalID, nil
	}
	c, err := s.reg.Get(connID)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%s %s@%s:%d", c.Info.Label, c.Info.User, c.Info.Host, c.Info.Port), nil
}

func (s *Service) machine(key string) *machine {
	s.mu.Lock()
	defer s.mu.Unlock()
	m := s.machines[key]
	if m == nil {
		m = &machine{}
		s.machines[key] = m
	}
	return m
}
