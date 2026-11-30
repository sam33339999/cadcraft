// SPDX-License-Identifier: Apache-2.0

// inc2go converts this repo's PHP page scripts and templates into Go (package tpl), by machine (docs/nophp.md).
//
//	go generate ./...                                  (tpl/gen.go runs it: every file in Files, into tpl/)
//	go run ./cmd/inc2go -root ../../.. -out tpl        the same by hand
//	go run ./cmd/inc2go -root ../../.. -check          convert only; list what package php lacks
//
// A file outside the PHP it understands stops the conversion with its name and line. After converting, build again
// (go build ./cmd/nophp): the binary carries the converted templates and refuses a PHP file that changed since.
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"cadcraft/nophp/conv"
	"cadcraft/nophp/php"
)

// Files: the PHP that render.php runs, by its path in the repo.
var Files = []string{
	"devshell/render.php",
	"app/ui.inc",
	"app/settings.inc",
	"devshell/site/core/components/app-settings.inc",
	"devshell/site/core/components/app-splash.inc",
	"devshell/nophp/fixtures/semantics.php", // compare.mjs --semantics
}

func main() {
	root := flag.String("root", "../../..", "the repo")
	out := flag.String("out", "tpl", "where the Go files go")
	check := flag.Bool("check", false, "convert only; list the functions, classes and constants package php does not have")
	flag.Parse()
	files := Files
	if flag.NArg() > 0 {
		files = flag.Args()
	}
	failed := false
	all := conv.Used{Fns: map[string]bool{}, Classes: map[string]bool{}, Consts: map[string]bool{}}
	declared := map[string]bool{}
	for _, rel := range files {
		src, err := os.ReadFile(filepath.Join(*root, rel))
		if err != nil {
			fmt.Fprintln(os.Stderr, "inc2go:", err)
			failed = true
			continue
		}
		code, used, err := conv.Convert(string(src), rel)
		if err != nil {
			fmt.Fprintln(os.Stderr, "inc2go:", err)
			failed = true
			continue
		}
		for _, m := range regexp.MustCompile(`DefFn\("([^"]+)"`).FindAllStringSubmatch(code, -1) {
			declared[strings.ToLower(m[1])] = true
		}
		for k := range used.Fns {
			all.Fns[k] = true
		}
		for k := range used.Classes {
			all.Classes[k] = true
		}
		for k := range used.Consts {
			all.Consts[k] = true
		}
		if *check {
			fmt.Fprintln(os.Stderr, "ok", rel)
			continue
		}
		name := regexp.MustCompile(`[^A-Za-z0-9]+`).ReplaceAllString(rel, "_") + ".go"
		if err := os.WriteFile(filepath.Join(*out, name), []byte(code), 0o644); err != nil {
			fmt.Fprintln(os.Stderr, "inc2go:", err)
			failed = true
			continue
		}
		fmt.Fprintln(os.Stderr, "wrote", filepath.Join(*out, name))
	}
	if *check && !failed {
		php.Natives["stubs.php"](filepath.Join(*root, "devshell/stubs.php"))
		php.Natives["Lang.php"](filepath.Join(*root, "devshell/site/core/classes/Lang.php"))
		var missing []string
		for _, n := range conv.Sorted(all.Fns) {
			if c, m, ok := strings.Cut(n, "::"); ok {
				if k, has := php.Classes[c]; !has || k.Methods[m] == nil {
					missing = append(missing, n+"()")
				}
			} else if _, has := php.Fns[strings.ToLower(n)]; !has && !declared[strings.ToLower(n)] {
				missing = append(missing, n+"()")
			}
		}
		for _, c := range conv.Sorted(all.Classes) {
			if _, has := php.Classes[c]; !has {
				missing = append(missing, "class "+c)
			}
		}
		for _, n := range conv.Sorted(all.Consts) {
			if c, k, ok := strings.Cut(n, "::"); ok {
				if cl, has := php.Classes[c]; has && k != "class" {
					if _, has := cl.Consts[k]; !has {
						missing = append(missing, n)
					}
				}
			} else if _, has := php.Consts[n]; !has {
				missing = append(missing, n)
			}
		}
		if len(missing) > 0 {
			fmt.Fprintln(os.Stderr, "not in package php (a call to one of these stops the page; some are behind a check that is false here):\n  "+strings.Join(missing, "\n  "))
		} else {
			fmt.Fprintln(os.Stderr, "every function, class and constant they use is there")
		}
	}
	if failed {
		os.Exit(1)
	}
}
