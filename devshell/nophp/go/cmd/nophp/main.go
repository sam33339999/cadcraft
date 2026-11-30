// SPDX-License-Identifier: Apache-2.0

// nophp runs this repo's PHP page scripts without PHP (docs/nophp.md):
//
//	nophp devshell/render.php [--edition 0.12] [--lang ja] [--out f]   prints what `php devshell/render.php …` prints
//	nophp --list                                                       the converted files it carries
//
// The scripts are the ones converted into package tpl when it was built (go generate; cmd/inc2go); a PHP file that
// changed since stops it ("run go generate"). Exit status as PHP's (255 for a fatal error, printed to stderr).
package main

import (
	"fmt"
	"os"

	"cadcraft/nophp/php"
	_ "cadcraft/nophp/tpl"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: nophp <script.php> [args…]  |  nophp --list")
		os.Exit(2)
	}
	if os.Args[1] == "--list" {
		for _, n := range php.TemplateNames() {
			fmt.Println(n, php.Templates[n].Hash[:12])
		}
		return
	}
	stdout, stderr, status := php.Run(os.Args[1], os.Args[2:])
	os.Stdout.WriteString(stdout)
	os.Stderr.WriteString(stderr)
	os.Exit(status)
}
