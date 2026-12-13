package menu

import (
	"slices"
	"testing"

	"github.com/vaclovas2020/matrix/internal/window"
	"github.com/wailsapp/wails/v3/pkg/application"
)

type fakeWindow struct{ id uint }

func (w *fakeWindow) ID() uint                                    { return w.id }
func (w *fakeWindow) DispatchWailsEvent(*application.CustomEvent) {}

type sent struct {
	to         uint
	name, data string
}

// newMenu returns a service attached to a File menu, and the events it sends.
func newMenu(t *testing.T, front window.Target) (*Service, *application.Menu, *[]sent) {
	t.Helper()
	root := application.NewMenu()
	file := root.AddSubmenu("File")
	file.Add("New Window")
	s := NewService(func() []string { return nil })
	var got []sent
	s.emit = func(to window.Target, name string, data any) {
		got = append(got, sent{to.ID(), name, data.(string)})
	}
	s.Attach(root, file, func() window.Target { return front })
	return s, file, &got
}

// labels lists the labels of m's items; separators are "-", disabled items end with "!".
func labels(m *application.Menu) []string {
	var out []string
	for i := 0; ; i++ {
		item := m.ItemAt(i)
		if item == nil {
			return out
		}
		switch {
		case item.IsSeparator():
			out = append(out, "-")
		case !item.Enabled():
			out = append(out, item.Label()+"!")
		default:
			out = append(out, item.Label())
		}
	}
}

func recentMenu(t *testing.T, file *application.Menu) *application.Menu {
	t.Helper()
	item := file.FindByLabel(RecentLabel)
	if item == nil || !item.IsSubmenu() {
		t.Fatalf("no %s submenu in %v", RecentLabel, labels(file))
	}
	return item.GetSubmenu()
}

func hostsMenu(t *testing.T, file *application.Menu) *application.Menu {
	t.Helper()
	item := file.FindByLabel(HostsLabel)
	if item == nil || !item.IsSubmenu() {
		t.Fatalf("no %s submenu in %v", HostsLabel, labels(file))
	}
	return item.GetSubmenu()
}

func TestAttachAddsItemsToFile(t *testing.T) {
	_, file, _ := newMenu(t, nil)
	want := []string{"New Window", "-", OpenLocalLabel, HostsLabel, "-", RecentLabel, "-", CloseWorkspaceLabel}
	if got := labels(file); !slices.Equal(got, want) {
		t.Errorf("File menu = %v, want %v", got, want)
	}
	if got, want := labels(recentMenu(t, file)), []string{NoRecentLabel + "!"}; !slices.Equal(got, want) {
		t.Errorf("empty Recent Workspaces = %v, want %v", got, want)
	}
	if got, want := labels(hostsMenu(t, file)), []string{NoHostsLabel + "!"}; !slices.Equal(got, want) {
		t.Errorf("empty SSH Hosts = %v, want %v", got, want)
	}
	// Wails spells the shortcut its own way on each platform.
	accel := application.NewMenuItem("").SetAccelerator("CmdOrCtrl+O").GetAccelerator()
	if got := file.FindByLabel(OpenLocalLabel).GetAccelerator(); got != accel {
		t.Errorf("%s accelerator = %q, want %q", OpenLocalLabel, got, accel)
	}
}

func TestRefreshHostsRebuildsTheSubmenu(t *testing.T) {
	hosts := []string{"box", "prod"}
	calls := 0
	s := NewService(func() []string { calls++; return slices.Clone(hosts) })
	root := application.NewMenu()
	file := root.AddSubmenu("File")
	s.Attach(root, file, func() window.Target { return nil })
	if got := labels(hostsMenu(t, file)); !slices.Equal(got, hosts) {
		t.Errorf("SSH Hosts = %v, want %v", got, hosts)
	}

	// Unchanged: the submenu keeps its items.
	first := hostsMenu(t, file).ItemAt(0)
	s.RefreshHosts()
	if calls != 2 || hostsMenu(t, file).ItemAt(0) != first {
		t.Errorf("an unchanged list rebuilt the submenu (calls = %d)", calls)
	}

	hosts = []string{"dev"}
	s.RefreshHosts()
	if got := labels(hostsMenu(t, file)); !slices.Equal(got, hosts) {
		t.Errorf("after a change = %v, want %v", got, hosts)
	}

	hosts = nil
	s.RefreshHosts()
	if got, want := labels(hostsMenu(t, file)), []string{NoHostsLabel + "!"}; !slices.Equal(got, want) {
		t.Errorf("after removing every host = %v, want %v", got, want)
	}
}

func TestRefreshHostsBeforeAttachDoesNothing(t *testing.T) {
	called := false
	s := NewService(func() []string { called = true; return nil })
	s.RefreshHosts()
	if called {
		t.Error("read ~/.ssh/config before the menu was attached")
	}
}

func TestSetRecentRebuildsTheSubmenu(t *testing.T) {
	s, file, _ := newMenu(t, nil)
	s.SetRecent([]Workspace{{"a", "~/a — This Mac"}, {"b", "/srv/b — prod"}})
	want := []string{"~/a — This Mac", "/srv/b — prod", "-", ClearRecentLabel}
	if got := labels(recentMenu(t, file)); !slices.Equal(got, want) {
		t.Errorf("Recent Workspaces = %v, want %v", got, want)
	}

	s.SetRecent([]Workspace{{"b", "/srv/b — prod"}})
	want = []string{"/srv/b — prod", "-", ClearRecentLabel}
	if got := labels(recentMenu(t, file)); !slices.Equal(got, want) {
		t.Errorf("after a change = %v, want %v", got, want)
	}

	s.SetRecent(nil)
	want = []string{NoRecentLabel + "!"}
	if got := labels(recentMenu(t, file)); !slices.Equal(got, want) {
		t.Errorf("after clearing = %v, want %v", got, want)
	}
}

func TestSetRecentBeforeAttachIsKept(t *testing.T) {
	s := NewService(func() []string { return nil })
	s.SetRecent([]Workspace{{"a", "a"}})
	root := application.NewMenu()
	file := root.AddSubmenu("File")
	s.Attach(root, file, func() window.Target { return nil })
	if got, want := labels(recentMenu(t, file)), []string{"a", "-", ClearRecentLabel}; !slices.Equal(got, want) {
		t.Errorf("Recent Workspaces = %v, want %v", got, want)
	}
}

func TestSetRecentCopiesTheList(t *testing.T) {
	s, file, _ := newMenu(t, nil)
	items := []Workspace{{"a", "a"}}
	s.SetRecent(items)
	items[0].Label = "changed"
	s.SetRecent(s.items)
	if got := recentMenu(t, file).ItemAt(0).Label(); got != "a" {
		t.Errorf("label = %q, want %q", got, "a")
	}
}

func TestPickingTellsTheWindowInFront(t *testing.T) {
	s, _, got := newMenu(t, &fakeWindow{id: 7})
	s.openRecent("recent:prod:/srv")
	s.clearRecent()
	s.closeWorkspace()
	s.openLocal()
	s.connectHost("prod")
	want := []sent{
		{7, EventOpenRecent, "recent:prod:/srv"},
		{7, EventClearRecent, ""},
		{7, EventCloseWorkspace, ""},
		{7, EventOpenLocal, ""},
		{7, EventConnectHost, "prod"},
	}
	if !slices.Equal(*got, want) {
		t.Errorf("sent %v, want %v", *got, want)
	}
}

func TestPickingWithNoWindowInFrontTellsNobody(t *testing.T) {
	s, _, got := newMenu(t, nil)
	s.openRecent("a")
	s.closeWorkspace()
	if len(*got) != 0 {
		t.Errorf("sent %v, want nothing", *got)
	}
}

func TestNewServiceSendsNothingBeforeAttach(t *testing.T) {
	s := NewService(func() []string { return nil })
	called := false
	s.emit = func(window.Target, string, any) { called = true }
	s.closeWorkspace()
	if called {
		t.Error("sent an event with no window in front")
	}
}

func TestRecentReturnsACopy(t *testing.T) {
	s := NewService(func() []string { return nil })
	if got := s.Recent(); len(got) != 0 {
		t.Errorf("Recent() = %v, want none", got)
	}
	s.SetRecent([]Workspace{{"a", "A"}, {"b", "B"}})
	got := s.Recent()
	if want := []Workspace{{"a", "A"}, {"b", "B"}}; !slices.Equal(got, want) {
		t.Errorf("Recent() = %v, want %v", got, want)
	}
	got[0].Label = "changed"
	if s.Recent()[0].Label != "A" {
		t.Error("changing the result changed the service's list")
	}
}

func TestWindowURL(t *testing.T) {
	got := WindowURL("recent:me@box:/srv/my app&more")
	want := "/?new&open=recent%3Ame%40box%3A%2Fsrv%2Fmy+app%26more"
	if got != want {
		t.Errorf("WindowURL = %q, want %q", got, want)
	}
}

func TestHostWindowURL(t *testing.T) {
	if got, want := HostWindowURL("my box&co"), "/?new&host=my+box%26co"; got != want {
		t.Errorf("HostWindowURL = %q, want %q", got, want)
	}
}

func TestHostsReadsTheConfigAgain(t *testing.T) {
	hosts := []string{"a"}
	s := NewService(func() []string { return hosts })
	if got := s.Hosts(); !slices.Equal(got, []string{"a"}) {
		t.Fatalf("Hosts() = %v", got)
	}
	hosts = []string{"a", "b"}
	if got := s.Hosts(); !slices.Equal(got, []string{"a", "b"}) {
		t.Fatalf("after a change, Hosts() = %v", got)
	}
}
