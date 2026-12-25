package main

import (
	"bufio"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
	"tailscale.com/client/local"
	"tailscale.com/tsnet"
)

var hostnamePattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)

type request struct {
	Method string `json:"method"`
	Target string `json:"target"`
}

type status struct {
	Peers   []peer   `json:"peers"`
	State   string   `json:"state"`
	Account string   `json:"account,omitempty"`
	DNSName string   `json:"dnsName,omitempty"`
	IP      string   `json:"ip,omitempty"`
	Tags    []string `json:"tags,omitempty"`
	AuthURL string   `json:"authUrl,omitempty"`
}

type response struct {
	Ping   string  `json:"ping,omitempty"`
	Status *status `json:"status,omitempty"`
	Error  string  `json:"error,omitempty"`
}

func main() {
	dir := flag.String("state-dir", "", "absolute path to a private tsnet state directory")
	hostname := flag.String("hostname", "opencode", "preferred tailnet hostname")
	flag.Parse()
	if !filepath.IsAbs(*dir) || !hostnamePattern.MatchString(*hostname) {
		fmt.Fprintln(os.Stderr, "invalid state directory or hostname")
		os.Exit(2)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := run(ctx, *dir, *hostname); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(ctx context.Context, dir, hostname string) error {
	go func() {
		<-ctx.Done()
		os.Stdin.Close()
	}()
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 4096), 4096)
	output := json.NewEncoder(os.Stdout)
	var node *tsnet.Server
	var client *local.Client
	var stateLock *os.File
	var forward *forwarder
	stopForward := func() {
		if forward != nil {
			forward.close()
			forward = nil
		}
	}
	defer func() {
		stopForward()
		if node != nil {
			node.Close()
		}
		if stateLock != nil {
			stateLock.Close()
		}
	}()
	for scanner.Scan() && ctx.Err() == nil {
		var req request
		if err := json.Unmarshal(scanner.Bytes(), &req); err != nil {
			return fmt.Errorf("invalid command")
		}
		command := func() response {
			// Wait for the parent to issue a command before bringing up the node.
			if node == nil {
				if stateLock == nil {
					lock, err := lockState(dir)
					if err != nil {
						return response{Error: err.Error()}
					}
					stateLock = lock
				}
				start := &tsnet.Server{
					Dir: dir, Hostname: hostname, ControlURL: "https://controlplane.tailscale.com",
					UserLogf: func(string, ...any) {}, Logf: func(string, ...any) {},
				}
				lc, err := start.LocalClient()
				if err != nil {
					return response{Error: "Could not start the Tailscale node."}
				}
				node, client = start, lc
			}
			deadline, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			switch req.Method {
			case "ping":
				return pingPeer(deadline, client, req.Target)
			case "status":
				info, err := readStatus(deadline, client)
				if err != nil {
					return response{Error: "Could not read Tailscale status."}
				}
				return response{Status: info}
			case "serve":
				if forward != nil && forward.target == req.Target && forward.alive() {
					return response{}
				}
				stopForward()
				if req.Target == "" {
					return response{}
				}
				if !validTarget(req.Target) {
					return response{Error: "The OpenCode server is not on a loopback address."}
				}
				ln, err := node.Listen("tcp", ":41680")
				if err != nil {
					return response{Error: "Could not open the tailnet listener."}
				}
				forward = startForwarder(ln, req.Target)
			case "logout":
				stopForward()
				if err := client.Logout(deadline); err != nil {
					return response{Error: "Could not sign out of Tailscale. Try again."}
				}
			default:
				return response{Error: "Unknown Tailscale node command."}
			}
			return response{}
		}
		if err := output.Encode(command()); err != nil {
			return fmt.Errorf("could not send node response")
		}
	}
	if ctx.Err() != nil || scanner.Err() == nil {
		return nil
	}
	return fmt.Errorf("could not read node command")
}

func lockState(dir string) (*os.File, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, fmt.Errorf("could not create the Tailscale state directory")
	}
	var stat unix.Stat_t
	if err := unix.Lstat(dir, &stat); err != nil || stat.Mode&unix.S_IFMT != unix.S_IFDIR || stat.Mode&0077 != 0 || int(stat.Uid) != os.Getuid() {
		return nil, fmt.Errorf("the Tailscale state directory must be private to this user")
	}
	path := filepath.Join(dir, "owner.lock")
	fd, err := unix.Open(path, unix.O_CREAT|unix.O_RDWR|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, fmt.Errorf("could not lock the Tailscale state directory")
	}
	if err := unix.Flock(fd, unix.LOCK_EX|unix.LOCK_NB); err != nil {
		unix.Close(fd)
		return nil, fmt.Errorf("another OpenCode Tailscale node owns this state directory")
	}
	return os.NewFile(uintptr(fd), path), nil
}

func readStatus(ctx context.Context, client *local.Client) (*status, error) {
	info, err := client.Status(ctx)
	if err != nil {
		return nil, err
	}
	value := &status{Peers: peers(info), State: info.BackendState, AuthURL: info.AuthURL}
	if info.Self != nil {
		if info.CurrentTailnet != nil && info.CurrentTailnet.MagicDNSEnabled {
			value.DNSName = strings.TrimSuffix(info.Self.DNSName, ".")
		}
		if info.Self.Tags != nil {
			value.Tags = info.Self.Tags.AsSlice()
		}
		value.Account = info.User[info.Self.UserID].LoginName
	}
	if len(info.TailscaleIPs) > 0 {
		value.IP = info.TailscaleIPs[0].String()
	}
	return value, nil
}
