// SPDX-License-Identifier: Apache-2.0

// edition-server: the browser edition and a web server in one file (docs/nophp.md). Nothing to install, no PHP, no
// Node, no Python: run it, open the address it prints. Built by devshell/nophp/build-edition-server.mjs, which renders the
// edition into ./site and embeds it (go:embed); a binary for another system is the same command with --os / --arch.
//
//	cadcraft-edition                       http://127.0.0.1:8000/
//	cadcraft-edition --addr 0.0.0.0:8080   every address, port 8080 (others on the network can open it; ":8080" is the same)
//	cadcraft-edition --open                and open it in the browser
package main

import (
	"compress/gzip"
	"embed"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path"
	"runtime"
	"strings"
	"time"
)

//go:embed all:site
var site embed.FS

func main() {
	addr := flag.String("addr", "127.0.0.1:8000", "where to listen (host:port; :8000 = every address)")
	open := flag.Bool("open", false, "open the page in the browser")
	isolate := flag.String("isolate", "", "send Cross-Origin-Embedder-Policy: require-corp or credentialless (and COOP same-origin)")
	flag.Parse()

	root, _ := fs.Sub(site, "site")
	_, e1 := fs.Stat(root, "index.html")
	_, e2 := fs.Stat(root, "index.html.gz")
	if e1 != nil && e2 != nil {
		fmt.Fprintln(os.Stderr, "edition-server: built without an edition (use devshell/nophp/build-edition-server.mjs)")
		os.Exit(1)
	}
	name := "CadCraft"
	b, err := fs.ReadFile(root, "release.json")
	if err != nil {
		if z, zerr := fs.ReadFile(root, "release.json.gz"); zerr == nil {
			if zr, zerr := gzip.NewReader(strings.NewReader(string(z))); zerr == nil {
				b, err = io.ReadAll(zr)
			}
		}
	}
	if err == nil {
		var r struct{ Name, Release, Edition string }
		if json.Unmarshal(b, &r) == nil && r.Release != "" {
			name = strings.TrimSpace(r.Name + " " + r.Release + " (" + r.Edition + " edition)")
		}
	}
	// the types .htaccess / web.config set for Apache and IIS
	for ext, t := range map[string]string{".wasm": "application/wasm", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
		".json": "application/json", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".svg": "image/svg+xml", ".bcmap": "application/octet-stream",
		".pfb": "application/octet-stream", ".md": "text/markdown; charset=utf-8", ".txt": "text/plain; charset=utf-8"} {
		_ = mime.AddExtensionType(ext, t)
	}
	// build-edition-server.mjs stores a file that packs well as name.gz: sent as it is (Content-Encoding: gzip) to a
	// browser that takes gzip — every one does — and unpacked here for one that does not
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if *isolate != "" {
			w.Header().Set("Cross-Origin-Opener-Policy", "same-origin")
			w.Header().Set("Cross-Origin-Embedder-Policy", *isolate)
		}
		p := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if p == "." || p == "" || strings.HasSuffix(r.URL.Path, "/") {
			p = path.Join(p, "index.html")
		}
		if p == "sw.js" || p == "index.html" {
			w.Header().Set("Cache-Control", "no-cache") // a new binary's page and service worker are picked up at once
		}
		if st, err := fs.Stat(root, p); err == nil && !st.IsDir() {
			f, _ := root.Open(p)
			defer f.Close()
			http.ServeContent(w, r, p, time.Time{}, f.(io.ReadSeeker))
			return
		}
		f, err := root.Open(p + ".gz")
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		if t := mime.TypeByExtension(path.Ext(p)); t != "" {
			w.Header().Set("Content-Type", t)
		} else {
			w.Header().Set("Content-Type", "application/octet-stream")
		}
		w.Header().Set("Vary", "Accept-Encoding")
		if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			w.Header().Set("Content-Encoding", "gzip")
			http.ServeContent(w, r, p, time.Time{}, f.(io.ReadSeeker))
			return
		}
		zr, err := gzip.NewReader(f)
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		if r.Method != http.MethodHead {
			_, _ = io.Copy(w, zr)
		}
	})
	ln, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	urls := []string{"http://" + ln.Addr().String() + "/"}
	if ip := ln.Addr().(*net.TCPAddr).IP; ip.IsUnspecified() {
		// every address: name the ones others can open (0.0.0.0 itself is not an address to browse to)
		urls = []string{fmt.Sprintf("http://127.0.0.1:%d/", port)}
		ifs, _ := net.Interfaces()
		for _, in := range ifs {
			if in.Flags&net.FlagUp == 0 || in.Flags&net.FlagRunning == 0 || in.Flags&net.FlagLoopback != 0 {
				continue // a network that is down (an idle Docker bridge…) cannot be reached
			}
			addrs, _ := in.Addrs()
			for _, a := range addrs {
				if n, ok := a.(*net.IPNet); ok && n.IP.To4() != nil {
					urls = append(urls, fmt.Sprintf("http://%s:%d/", n.IP, port))
				}
			}
		}
		fmt.Printf("%s, on every address (Ctrl+C stops it):\n", name)
		for _, u := range urls {
			fmt.Println("  " + u)
		}
	} else {
		fmt.Printf("%s: %s  (Ctrl+C stops it)\n", name, urls[0])
	}
	url := urls[0]
	if *open {
		var c *exec.Cmd
		switch runtime.GOOS {
		case "windows":
			c = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
		case "darwin":
			c = exec.Command("open", url)
		default:
			c = exec.Command("xdg-open", url)
		}
		_ = c.Start()
	}
	log.Fatal(http.Serve(ln, h))
}
