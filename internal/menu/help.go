package menu

import (
	"log"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// Labels and links of the Help menu.
const (
	HelpLabel        = "Help"
	ReportIssueLabel = "Report an Issue…"
	IssuesLabel      = "Issues"
	// IssueURL is the page for a new issue on GitHub, which asks to sign in first.
	IssueURL = "https://github.com/vaclovas2020/matrix/issues/new"
	// IssuesURL lists the issues, and needs no sign-in.
	IssuesURL = "https://github.com/vaclovas2020/matrix/issues"
)

// AddHelp adds the Help menu to root. Report an Issue… opens IssueURL and Issues opens
// IssuesURL, both with openURL, which shows them in the browser the system uses by
// default.
func AddHelp(root *application.Menu, openURL func(url string) error) *application.Menu {
	help := root.AddSubmenu(HelpLabel)
	help.Add(ReportIssueLabel).OnClick(func(*application.Context) { openPage(openURL, IssueURL) })
	help.Add(IssuesLabel).OnClick(func(*application.Context) { openPage(openURL, IssuesURL) })
	return help
}

// openPage opens url with openURL. A failure is only logged.
func openPage(openURL func(url string) error, url string) {
	if err := openURL(url); err != nil {
		log.Printf("opening %s: %v", url, err)
	}
}
