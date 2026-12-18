package plugins

import (
	"context"
	"errors"
	"fmt"
	"log"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// UpdateAll installs the marketplace's newer versions of the installed plugins. It goes on
// past a plugin that fails, and returns the plugins it updated and why the others failed.
func (s *Service) UpdateAll() ([]Plugin, error) {
	s.installMu.Lock()
	defer s.installMu.Unlock()
	list, err := s.fetchCatalogue()
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	for i := range list {
		s.markInstalled(&list[i])
	}
	s.mu.Unlock()
	var updated []Plugin
	var errs []error
	for _, l := range list {
		if !l.Newer {
			continue
		}
		p, err := s.installListing(l)
		if err != nil {
			errs = append(errs, fmt.Errorf("updating %s: %w", l.Name, err))
			continue
		}
		updated = append(updated, p)
	}
	return updated, errors.Join(errs...)
}

// ServiceStartup starts checking the marketplace for updates in the background.
func (s *Service) ServiceStartup(ctx context.Context, _ application.ServiceOptions) error {
	ctx, s.stop = context.WithCancel(ctx)
	go s.autoUpdateLoop(ctx)
	return nil
}

// ServiceShutdown stops the background checks.
func (s *Service) ServiceShutdown() error {
	if s.stop != nil {
		s.stop()
	}
	return nil
}

// autoUpdateLoop updates the installed plugins after firstCheck, then every checkEvery,
// while auto-update is on, until ctx ends.
func (s *Service) autoUpdateLoop(ctx context.Context) {
	wait := s.firstCheck
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		wait = s.checkEvery
		if s.dir == "" || !s.AutoUpdate() {
			continue
		}
		updated, err := s.UpdateAll()
		if err != nil {
			log.Printf("plugins: %v", err)
		}
		if len(updated) > 0 {
			names := make([]string, len(updated))
			for i, p := range updated {
				names[i] = p.Name + " " + p.Version
			}
			s.updated(names)
		}
	}
}
