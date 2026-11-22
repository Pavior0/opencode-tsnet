package main

import (
	"context"
	"io"
	"net"
	"net/netip"
	"sync"
	"time"
)

type forwarder struct {
	target string
	stop   context.CancelFunc
	done   chan struct{}
}

func validTarget(target string) bool {
	addr, err := netip.ParseAddrPort(target)
	return err == nil && addr.Port() != 0 && addr.Addr().IsLoopback()
}

func startForwarder(listener net.Listener, target string) *forwarder {
	ctx, cancel := context.WithCancel(context.Background())
	f := &forwarder{target: target, stop: cancel, done: make(chan struct{})}
	context.AfterFunc(ctx, func() { listener.Close() })
	go func() {
		defer close(f.done)
		var active sync.WaitGroup
		defer active.Wait()
		defer cancel()
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			active.Go(func() { forwardConn(ctx, conn, target) })
		}
	}()
	return f
}

func (f *forwarder) alive() bool {
	select {
	case <-f.done:
		return false
	default:
		return true
	}
}

func (f *forwarder) close() {
	f.stop()
	<-f.done
}

func forwardConn(ctx context.Context, peer net.Conn, target string) {
	defer peer.Close()
	dialer := net.Dialer{Timeout: 5 * time.Second}
	upstream, err := dialer.DialContext(ctx, "tcp", target)
	if err != nil {
		return
	}
	defer upstream.Close()
	stop := context.AfterFunc(ctx, func() {
		peer.Close()
		upstream.Close()
	})
	defer stop()
	var active sync.WaitGroup
	active.Go(func() { copyHalf(upstream, peer) })
	copyHalf(peer, upstream)
	active.Wait()
}

func copyHalf(dst, src net.Conn) {
	if _, err := io.Copy(dst, src); err == nil {
		if tcp, ok := dst.(interface{ CloseWrite() error }); ok {
			tcp.CloseWrite()
			return
		}
	}
	dst.Close()
	src.Close()
}
