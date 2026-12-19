package menu

import (
	"log"
	"net/url"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// Labels and links of the Help menu.
const (
	HelpLabel        = "Help"
	ReportIssueLabel = "Report an Issue…"
	IssuesLabel      = "Issues"
	// NewIssueURL is the page for a new issue on GitHub, which asks to sign in first.
	NewIssueURL = "https://github.com/vaclovas2020/matrix/issues/new"
	// BugReportTemplate is the issue form in .github/ISSUE_TEMPLATE for bug reports.
	BugReportTemplate = "bug-report.yml"
	// IssuesURL lists the issues, and needs no sign-in.
	IssuesURL = "https://github.com/vaclovas2020/matrix/issues"
)

// ReportIssueURL is the page for a new bug report on GitHub, with the form's version
// field filled in with version. GitHub fills a field of an issue form from the query
// parameter named after the field's id.
func ReportIssueURL(version string) string {
	q := url.Values{"template": {BugReportTemplate}, "version": {version}}
	return NewIssueURL + "?" + q.Encode()
}

// AddHelp adds the Help menu to root. Report an Issue… opens ReportIssueURL for version
// and Issues opens IssuesURL, both with openURL, which shows them in the browser the
// system uses by default.
func AddHelp(root *application.Menu, version string, openURL func(url string) error) *application.Menu {
	help := root.AddSubmenu(HelpLabel)
	report := ReportIssueURL(version)
	help.Add(ReportIssueLabel).OnClick(func(*application.Context) { openPage(openURL, report) })
	help.Add(IssuesLabel).OnClick(func(*application.Context) { openPage(openURL, IssuesURL) })
	return help
}

// openPage opens url with openURL. A failure is only logged.
func openPage(openURL func(url string) error, url string) {
	if err := openURL(url); err != nil {
		log.Printf("opening %s: %v", url, err)
	}
}
