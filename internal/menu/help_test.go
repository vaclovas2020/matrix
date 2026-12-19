package menu

import (
	"errors"
	"net/url"
	"slices"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestAddHelpFollowsWindow(t *testing.T) {
	root := application.NewMenu()
	root.AddSubmenu("Window")
	help := AddHelp(root, "1.2.3", func(string) error { t.Error("opened a page while building the menu"); return nil })
	if got := root.ItemAt(1); got == nil || got.Label() != HelpLabel || got.GetSubmenu() != help {
		t.Fatalf("Help is not the menu after Window: %v", labels(root))
	}
	if got, want := labels(help), []string{ReportIssueLabel, IssuesLabel}; !slices.Equal(got, want) {
		t.Errorf("Help menu = %v, want %v", got, want)
	}
}

func TestReportIssueURL(t *testing.T) {
	for _, version := range []string{"1.2.3", "dev", "1.2.3 beta&x=y"} {
		u, err := url.Parse(ReportIssueURL(version))
		if err != nil {
			t.Fatalf("ReportIssueURL(%q): %v", version, err)
		}
		if got := u.Scheme + "://" + u.Host + u.Path; got != NewIssueURL {
			t.Errorf("ReportIssueURL(%q) opens %s, want %s", version, got, NewIssueURL)
		}
		q := u.Query()
		if got := q.Get("template"); got != BugReportTemplate {
			t.Errorf("ReportIssueURL(%q) template = %q, want %q", version, got, BugReportTemplate)
		}
		if got := q.Get("version"); got != version {
			t.Errorf("ReportIssueURL(%q) version = %q", version, got)
		}
		if len(q) != 2 {
			t.Errorf("ReportIssueURL(%q) has query %v, want only template and version", version, q)
		}
	}
}

func TestOpenPage(t *testing.T) {
	var opened []string
	open := func(url string) error {
		opened = append(opened, url)
		return errors.New("no browser")
	}
	// An error is only logged.
	report := ReportIssueURL("1.2.3")
	openPage(open, report)
	openPage(open, IssuesURL)
	if want := []string{report, IssuesURL}; !slices.Equal(opened, want) {
		t.Errorf("opened %v, want %v", opened, want)
	}
}
