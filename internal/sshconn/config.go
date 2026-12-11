package sshconn

import (
	"os"
	"os/user"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"github.com/kevinburke/ssh_config"
)

// Host is an entry from ~/.ssh/config that the UI can offer as a quick connect target.
type Host struct {
	Alias    string `json:"alias"`
	HostName string `json:"hostName"`
	User     string `json:"user"`
	Port     int    `json:"port"`
}

// resolved holds the effective connection parameters for a host after applying ~/.ssh/config.
type resolved struct {
	alias         string
	hostName      string
	user          string
	port          int
	identityFiles []string
	proxyJump     string
}

func homeDir() string {
	if h, err := os.UserHomeDir(); err == nil {
		return h
	}
	return "/"
}

func expandHome(p string) string {
	if p == "~" {
		return homeDir()
	}
	if strings.HasPrefix(p, "~/") {
		return filepath.Join(homeDir(), p[2:])
	}
	return p
}

func loadUserConfig() *ssh_config.Config {
	f, err := os.Open(filepath.Join(homeDir(), ".ssh", "config"))
	if err != nil {
		return nil
	}
	defer f.Close()
	cfg, err := ssh_config.Decode(f)
	if err != nil {
		return nil
	}
	return cfg
}

// listHosts returns concrete (non-wildcard) Host aliases from ~/.ssh/config.
func listHosts() []Host {
	cfg := loadUserConfig()
	if cfg == nil {
		return []Host{}
	}
	seen := map[string]bool{}
	var hosts []Host
	for _, h := range cfg.Hosts {
		for _, pat := range h.Patterns {
			alias := pat.String()
			if alias == "" || seen[alias] || strings.ContainsAny(alias, "*?!") {
				continue
			}
			seen[alias] = true
			r := resolve(alias, "", 0)
			hosts = append(hosts, Host{Alias: alias, HostName: r.hostName, User: r.user, Port: r.port})
		}
	}
	sort.Slice(hosts, func(i, j int) bool { return hosts[i].Alias < hosts[j].Alias })
	if hosts == nil {
		hosts = []Host{}
	}
	return hosts
}

// resolve applies ~/.ssh/config to the given host; explicit user/port override config values.
func resolve(host, userOverride string, portOverride int) resolved {
	get := func(key string) string { return strings.TrimSpace(ssh_config.Get(host, key)) }

	r := resolved{alias: host, hostName: host, port: 22}
	if hn := get("HostName"); hn != "" {
		r.hostName = strings.ReplaceAll(hn, "%h", host)
	}
	r.user = userOverride
	if r.user == "" {
		r.user = get("User")
	}
	if r.user == "" {
		if u, err := user.Current(); err == nil {
			r.user = u.Username
		}
	}
	r.port = portOverride
	if r.port == 0 {
		if p, err := strconv.Atoi(get("Port")); err == nil && p > 0 {
			r.port = p
		} else {
			r.port = 22
		}
	}
	if pj := get("ProxyJump"); pj != "" && !strings.EqualFold(pj, "none") {
		r.proxyJump = pj
	}

	// Explicit IdentityFile entries first (ssh_config returns a default when none are set),
	// then the standard default key names.
	var files []string
	if all, err := ssh_config.GetAllStrict(host, "IdentityFile"); err == nil {
		for _, f := range all {
			f = strings.ReplaceAll(f, "%d", homeDir())
			f = strings.ReplaceAll(f, "%h", r.hostName)
			f = strings.ReplaceAll(f, "%r", r.user)
			files = append(files, expandHome(f))
		}
	}
	for _, name := range []string{"id_ed25519", "id_ecdsa", "id_rsa"} {
		files = append(files, filepath.Join(homeDir(), ".ssh", name))
	}
	seen := map[string]bool{}
	for _, f := range files {
		if seen[f] {
			continue
		}
		seen[f] = true
		if st, err := os.Stat(f); err == nil && !st.IsDir() {
			r.identityFiles = append(r.identityFiles, f)
		}
	}
	return r
}
