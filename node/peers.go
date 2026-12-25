package main

import (
	"cmp"
	"context"
	"fmt"
	"net/netip"
	"slices"
	"strings"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
)

type peer struct {
	Name string `json:"name"`
	IP   string `json:"ip"`
	Path string `json:"path"`
	Rx   int64  `json:"rx"`
	Tx   int64  `json:"tx"`
}

func route(direct, relay, region string) string {
	switch {
	case direct != "":
		return "Direct"
	case relay != "":
		return "Peer relay"
	case region != "":
		return "DERP " + region
	default:
		return "Unknown"
	}
}

func peers(info *ipnstate.Status) []peer {
	list := make([]peer, 0, len(info.Peer))
	for _, p := range info.Peer {
		if len(p.TailscaleIPs) == 0 {
			continue
		}
		ip := p.TailscaleIPs[0].String()
		name := cmp.Or(strings.SplitN(p.DNSName, ".", 2)[0], p.HostName, ip)
		path := "Idle"
		if p.Active {
			path = route(p.CurAddr, p.PeerRelay, p.Relay)
		} else if !p.Online {
			path = "Offline"
		}
		list = append(list, peer{name, ip, path, p.RxBytes, p.TxBytes})
	}
	slices.SortFunc(list, func(a, b peer) int { return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.IP, b.IP)) })
	return list
}

func pingPeer(ctx context.Context, client *local.Client, target string) response {
	ip, err := netip.ParseAddr(target)
	if err != nil {
		return response{Error: "Invalid peer address."}
	}
	info, err := client.Status(ctx)
	if err != nil {
		return response{Error: "Could not read Tailscale status."}
	}
	for _, p := range info.Peer {
		if !slices.Contains(p.TailscaleIPs, ip) {
			continue
		}
		var sample string
		for attempt := 0; attempt < 3; attempt++ {
			if attempt > 0 {
				select {
				case <-ctx.Done():
					return response{Ping: sample}
				case <-time.After(500 * time.Millisecond):
				}
			}
			r, err := client.Ping(ctx, ip, tailcfg.PingDisco)
			if err != nil || r.Err != "" {
				break
			}
			region := r.DERPRegionCode
			if region == "" && r.DERPRegionID != 0 {
				region = fmt.Sprint(r.DERPRegionID)
			}
			sample = fmt.Sprintf("%s · %.1f ms", route(r.Endpoint, r.PeerRelay, region), 1000*r.LatencySeconds)
			if r.Endpoint != "" {
				break
			}
		}
		if sample != "" {
			return response{Ping: sample}
		}
		return response{Error: "No ping reply from this device."}
	}
	return response{Error: "This device is no longer in the tailnet."}
}
