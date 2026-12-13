package menu

import (
	"errors"
	"slices"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestAddHelpFollowsWindow(t *testing.T) {
	root := application.NewMenu()
	root.AddSubmenu("Window")
	help := AddHelp(root, func(string) error { t.Error("opened a page while building the menu"); return nil })
	if got := root.ItemAt(1); got == nil || got.Label() != HelpLabel || got.GetSubmenu() != help {
		t.Fatalf("Help is not the menu after Window: %v", labels(root))
	}
	if got, want := labels(help), []string{ReportIssueLabel, IssuesLabel}; !slices.Equal(got, want) {
		t.Errorf("Help menu = %v, want %v", got, want)
	}
}

func TestOpenPage(t *testing.T) {
	var opened []string
	open := func(url string) error {
		opened = append(opened, url)
		return errors.New("no browser")
	}
	// An error is only logged.
	openPage(open, IssueURL)
	openPage(open, IssuesURL)
	if want := []string{IssueURL, IssuesURL}; !slices.Equal(opened, want) {
		t.Errorf("opened %v, want %v", opened, want)
	}
}
