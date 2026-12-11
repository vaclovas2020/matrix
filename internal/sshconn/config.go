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

// systemConfigPath is OpenSSH's system-wide client config, which applies after the user's.
var systemConfigPath = "/etc/ssh/ssh_config"

func loadConfig(path string) *ssh_config.Config {
	f, err := os.Open(path)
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

func loadUserConfig() *ssh_config.Config {
	return loadConfig(filepath.Join(homeDir(), ".ssh", "config"))
}

// sshConfig is the user's ~/.ssh/config followed by the system config. The
// first file that sets a key wins, as in OpenSSH.
type sshConfig []*ssh_config.Config

// loadSSHConfig reads the config files afresh, so edits apply without a restart.
func loadSSHConfig() sshConfig {
	return sshConfig{loadUserConfig(), loadConfig(systemConfigPath)}
}

func (c sshConfig) get(host, key string) string {
	for _, cfg := range c {
		if cfg == nil {
			continue
		}
		if v, err := cfg.Get(host, key); err == nil && strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func (c sshConfig) getAll(host, key string) []string {
	for _, cfg := range c {
		if cfg == nil {
			continue
		}
		if v, err := cfg.GetAll(host, key); err == nil && len(v) > 0 {
			return v
		}
	}
	return nil
}

// listHosts returns concrete (non-wildcard) Host aliases from ~/.ssh/config.
func listHosts() []Host {
	all := loadSSHConfig()
	cfg := all[0]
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
			r := all.resolve(alias, "", 0)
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
	return loadSSHConfig().resolve(host, userOverride, portOverride)
}

func (c sshConfig) resolve(host, userOverride string, portOverride int) resolved {
	get := func(key string) string { return c.get(host, key) }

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

	// Explicit IdentityFile entries first, then the standard default key names.
	var files []string
	for _, f := range c.getAll(host, "IdentityFile") {
		f = strings.ReplaceAll(f, "%d", homeDir())
		f = strings.ReplaceAll(f, "%h", r.hostName)
		f = strings.ReplaceAll(f, "%r", r.user)
		files = append(files, expandHome(f))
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
