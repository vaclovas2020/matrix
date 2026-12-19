package menu

import (
	"errors"
	"net/url"
	"os"
	"path/filepath"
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
	if got, want := labels(help), []string{BugReportLabel, ListPluginLabel, IssuesLabel}; !slices.Equal(got, want) {
		t.Errorf("Help menu = %v, want %v", got, want)
	}
}

func TestBugReportURL(t *testing.T) {
	for _, version := range []string{"1.2.3", "dev", "1.2.3 beta&x=y"} {
		u, err := url.Parse(BugReportURL(version))
		if err != nil {
			t.Fatalf("BugReportURL(%q): %v", version, err)
		}
		if got := u.Scheme + "://" + u.Host + u.Path; got != NewIssueURL {
			t.Errorf("BugReportURL(%q) opens %s, want %s", version, got, NewIssueURL)
		}
		q := u.Query()
		if got := q.Get("template"); got != BugReportTemplate {
			t.Errorf("BugReportURL(%q) template = %q, want %q", version, got, BugReportTemplate)
		}
		if got := q.Get("version"); got != version {
			t.Errorf("BugReportURL(%q) version = %q", version, got)
		}
		if len(q) != 2 {
			t.Errorf("BugReportURL(%q) has query %v, want only template and version", version, q)
		}
	}
}

// TestIssueFormsExist checks that the forms the Help menu opens are in the repository,
// since GitHub shows a blank issue for a template it doesn't have.
func TestIssueFormsExist(t *testing.T) {
	for _, page := range []string{BugReportURL("1.2.3"), ListPluginURL} {
		u, err := url.Parse(page)
		if err != nil {
			t.Fatalf("%s: %v", page, err)
		}
		template := u.Query().Get("template")
		if template == "" {
			t.Errorf("%s names no template", page)
			continue
		}
		if _, err := os.Stat(filepath.Join("..", "..", ".github", "ISSUE_TEMPLATE", template)); err != nil {
			t.Errorf("%s opens a form that isn't in the repository: %v", page, err)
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
	report := BugReportURL("1.2.3")
	openPage(open, report)
	openPage(open, ListPluginURL)
	openPage(open, IssuesURL)
	if want := []string{report, ListPluginURL, IssuesURL}; !slices.Equal(opened, want) {
		t.Errorf("opened %v, want %v", opened, want)
	}
}
