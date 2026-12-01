// SPDX-License-Identifier: Apache-2.0

package php

// devshell/stubs.php and devshell/site/core/classes/Lang.php, ported by hand (docs/nophp.md). They are classes and
// helpers, not templates, so they are not converted: each is pinned to the sha256 of the PHP it was ported from, and
// loading a changed one stops with "port it again" (NOPHP_ALLOW_CHANGED=1 to go on anyway).

import (
	"crypto/sha256"
	"encoding/hex"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/feature/plural"
	"golang.org/x/text/language"
)

var Ported = map[string]string{
	"stubs.php": "f0b107bde3502de063999a80d34fc2aa1475b372e80f3793f6240702eb8e2bfd",
	"Lang.php":  "159595f3e7d57773b1161fdabb3d53f56e019e731dcd07648cc6a267a4550a8b",
}

func pin(file string) {
	src, _ := os.ReadFile(file)
	sum := sha256.Sum256(src)
	got, want := hex.EncodeToString(sum[:]), Ported[filepath.Base(file)]
	if got != want && !AllowChanged {
		Fatal("%s is not the file shell.go was ported from (sha256 %s…, ported from %s…): port the change to devshell/nophp/go/php/shell.go and devshell/nophp/node/shell.mjs, then update Ported (NOPHP_ALLOW_CHANGED=1 runs it anyway)", file, got[:12], want[:12])
	}
}

func init() {
	Natives["stubs.php"] = loadStubs
	Natives["Lang.php"] = loadLang
}

func get(a Value, k string) Value {
	if arr, ok := a.(*Array); ok {
		v, _ := arr.Get(k)
		return v
	}
	return nil
}
func getOr(a Value, k string, d Value) Value {
	if arr, ok := a.(*Array); ok {
		if v, ok := arr.Get(k); ok && v != nil {
			return v
		}
	}
	return d
}
func intersect(a, b *Array) *Array {
	want := map[string]bool{}
	for _, v := range b.vals {
		want[ToStr(v)] = true
	}
	r := NewArray()
	for i, k := range a.keys {
		if want[ToStr(a.vals[i])] {
			r.SetKey(k, a.vals[i])
		}
	}
	return List(r.vals...)
}
func listOf(ss ...string) *Array { return List(strs(ss)...) }

func fn0(f func() Value) Fn      { return func(a []Value) Value { return f() } }
func fn1(f func(Value) Value) Fn { return func(a []Value) Value { return f(arg(a, 0, nil)) } }
func fn2(f func(Value, Value) Value) Fn {
	return func(a []Value) Value { return f(arg(a, 0, nil), arg(a, 1, nil)) }
}
func pregOK(re, s string) bool         { return PCRE(re).MatchString(s) }
func fileText(p string) (string, bool) { b, err := os.ReadFile(p); return string(b), err == nil }

// ------------------------------------------------------------------ stubs.php

func loadStubs(file string) {
	pin(file)
	dir := filepath.Dir(file)
	Consts["DEVSHELL"] = true
	if _, ok := Consts["CC_PUBLIC"]; !ok {
		Consts["CC_PUBLIC"] = dir + "/site"
	}
	var app *Array
	devshellApp := func() *Array {
		if app == nil {
			t, _ := fileText(dir + "/app.json")
			a, ok := JSONDecode(t, true).(*Array)
			if !ok {
				StderrB.WriteString("devshell: app.json is missing or broken (run pack.php again)\n")
				panic(Exit{1})
			}
			app = a
		}
		return app
	}
	def := func(n string, f Fn) { Fns[strings.ToLower(n)] = f }
	def("devshell_app", fn0(func() Value { return devshellApp() }))
	if _, ok := Fns["e"]; !ok {
		def("e", fn1(func(s Value) Value { return HTMLSpecialChars(ToStr(s)) }))
		def("tm", fn1(func(s Value) Value { return HTMLSpecialChars(ToStr(s)) }))
		def("json_embed", fn1(func(d Value) Value {
			s, _ := JSONEncode(d, JSON_HEX_TAG|JSON_HEX_AMP|JSON_HEX_APOS|JSON_HEX_QUOT|JSON_UNESCAPED_SLASHES)
			return s
		}))
		def("url", func(a []Value) Value { return arg(a, 0, "/") })
		def("asset", fn1(func(p Value) Value { return "/" + strings.TrimLeft(ToStr(p), "/") }))
		def("current_path", fn0(func() Value { return "/" }))
		def("space_preference", fn0(func() Value { return nil }))
		def("can_lab", fn0(func() Value { return true }))
		def("is_admin", fn0(func() Value { return false }))
	}
	if _, ok := Fns["slugify"]; !ok {
		def("slugify", fn1(func(v Value) Value {
			s := regexp.MustCompile(`[^a-z0-9]+`).ReplaceAllString(asciiLower(strings.Trim(ToStr(v), " \n\r\t\v\x00")), "-")
			if len(s) > 120 {
				s = s[:120]
			}
			return strings.Trim(s, "-")
		}))
	}
	if _, ok := Fns["shot_mode"]; !ok {
		def("shot_mode", fn0(func() Value { return false }))
	}
	if _, ok := Fns["shot_version"]; !ok {
		def("shot_version", fn0(func() Value { return "0.9" }))
	}

	if _, ok := Classes["Catalog"]; !ok {
		var appRow func(slug Value) Value
		appRow = func(slug Value) Value {
			d := devshellApp()
			if StrictEq(slug, get(get(d, "app"), "slug")) {
				return get(d, "app")
			}
			if v := get(get(d, "mount_rows"), ToStr(slug)); v != nil {
				return v
			}
			if v := get(get(d, "others"), ToStr(slug)); v != nil {
				return Assoc("slug", slug, "name", v, "open_in", NewArray())
			}
			return nil
		}
		Classes["Catalog"] = &Class{
			Consts: map[string]Value{"TRADEMARKS": listOf("CadCraft")}, Props: map[string]Value{},
			Methods: map[string]Fn{
				"app":    fn1(appRow),
				"anyApp": fn1(appRow),
				"openIn": fn1(func(a Value) Value { return StrictEq(get(a, "slug"), get(get(devshellApp(), "app"), "slug")) }),
				"areas":  fn0(func() Value { return NewArray() }),
			},
		}
	}
	if _, ok := Classes["RoadmapCatalog"]; !ok {
		apps := Assoc("cad", int64(1), "bim", int64(1), "model", int64(1), "markup", int64(1), "takeoff", int64(1), "civil", int64(1), "detail", int64(1), "part", int64(1), "studio", int64(1), "super", int64(1))
		Classes["RoadmapCatalog"] = &Class{
			Consts: map[string]Value{"APPS": apps}, Props: map[string]Value{},
			Methods: map[string]Fn{"keyForSlug": fn1(func(s Value) Value {
				slug := ToStr(s)
				k := strings.TrimSuffix(slug, "craft")
				if k != slug && apps.Has(k) {
					return k
				}
				return nil
			})},
		}
	}
	if _, ok := Classes["AppBuilds"]; ok {
		return
	}
	C := map[string]Value{
		"PANEL_FEATURES": listOf("move", "window"), "PANELS_SCRIPT": "/assets/js/app-panels.js", "PHONE_SCRIPT": "/assets/js/app-phone.js",
		"INPUT_SCRIPT": "/assets/js/app-input-ui.js", "INPUT_ENGINE": "/assets/js/app-input.js", "INPUT_CSS": "/assets/css/app-input.css",
		"PROPGRID_SCRIPT": "/assets/js/app-propgrid.js", "PROPGRID_CSS": "/assets/css/app-propgrid.css", "HARDWARE_SCRIPT": "/assets/js/app-hardware.js",
		"PROBLEMS_SCRIPT":  "/assets/js/app-problems.js",
		"PROBLEMS_MODULES": listOf("/assets/js/problems.js", "/assets/js/problems-pdf.js", "/assets/js/app-problems.js", "/assets/js/app-workspace-popout.js", "/assets/js/app-windows.js"),
		"PROBLEMS_CSS":     "/assets/css/app-problems.css", "NODES_SCRIPT": "/assets/js/app-nodes.js", "NODES_CSS": "/assets/css/app-nodes.css",
		"DEVICES_SCRIPT":          "/assets/js/app-devices-ui.js",
		"EXTRA_KEYS":              listOf("calc", "reasons", "totals", "lessons", "ai-suggest", "ai-activity", "ai-ask", "access", "fields", "engines", "docinfo"),
		"EXTRA_CSS":               "/assets/css/app-tools.css",
		"WORKSPACE_BUILTINS":      listOf("docked", "toolbox", "autorev", "duncan", "vector", "sketch", "rhino", "pro-cad1", "pro-cad2", "pro-cad3", "pro-cad4", "drafting", "simple-cadcraft"),
		"WORKSPACE_MODULES":       listOf("/assets/js/app-workspace.js", "/assets/js/app-workspace-format.js", "/assets/js/app-workspace-popout.js", "/assets/js/app-windows.js", "/assets/js/app-workspace-input.js", "/assets/js/app-workspace-extras.js", "/assets/js/app-workspace-icons.js", "/assets/js/app-workspace-vector.js", "/assets/js/app-workspace-arrange.js", "/assets/js/app-state.js", "/assets/js/app-workspace-blocks.js", "/assets/js/app-workspace-overflow.js", "/assets/js/app-workspace-tools.js", "/assets/js/app-workspace-edit.js", "/assets/js/app-cmdline.js", "/assets/js/i18n.js"),
		"WORKSPACE_BLOCK_MODULES": listOf("/assets/js/app-dock.js", "/assets/js/app-block-core.js", "/assets/js/app-block-index.js", "/assets/js/app-block-titlebar.js", "/assets/js/app-block-craft.js", "/assets/js/app-block-commandline.js", "/assets/js/app-block-viewoverlays.js", "/assets/js/app-block-ribbonx.js", "/assets/js/app-block-statusx.js", "/assets/js/app-block-modeltabs.js", "/assets/js/app-block-tone.js", "/assets/js/app-block-theme.js", "/assets/js/app-block-density.js", "/assets/js/app-block-labels.js", "/assets/js/app-block-menuset-drafting.js"),
		"WORKSPACE_BLOCK_CSS":     listOf("/assets/css/app-block.css", "/assets/css/app-dock.css"),
	}
	man := func(b Value) Value { return get(b, "manifest") }
	flag := func(k string) Fn {
		return fn1(func(b Value) Value { return StrictEq(getOr(man(b), k, false), true) })
	}
	workspaces := func(b Value) *Array {
		w := getOr(man(b), "workspaces", NewArray())
		if l := get(w, "layouts"); l != nil {
			w = l
		}
		if arr, ok := w.(*Array); ok {
			return intersect(C["WORKSPACE_BUILTINS"].(*Array), arr)
		}
		return NewArray()
	}
	adapter := func(b Value) Value {
		f, ok := get(get(man(b), "workspaces"), "adapter").(string)
		if ok && pregOK(`/^workspace-[a-z0-9-]+\.js$/`, f) && isFile(ToStr(getOr(b, "dir", ""))+"/"+f) {
			return f
		}
		return nil
	}
	M := map[string]Fn{
		"panels": fn1(func(b Value) Value {
			if w, ok := getOr(man(b), "panels", NewArray()).(*Array); ok {
				return intersect(C["PANEL_FEATURES"].(*Array), w)
			}
			return NewArray()
		}),
		"phone": fn1(func(b Value) Value {
			p := get(man(b), "phone")
			if p == true {
				return NewArray()
			}
			if _, ok := p.(*Array); !ok {
				return nil
			}
			out := NewArray()
			for _, k := range []string{"stage", "toolbar", "options", "hint", "keep", "sheets"} {
				if v, ok := get(p, k).(string); ok && len(v) <= 400 {
					out.Set(k, v)
				}
			}
			return out
		}),
		"input": fn1(func(b Value) Value {
			f, ok := get(man(b), "input").(string)
			if !ok || !pregOK(`/^input-[a-z0-9-]+\.js$/`, f) || !isFile(ToStr(getOr(b, "dir", ""))+"/"+f) {
				return nil
			}
			return ToStr(get(b, "url")) + f
		}),
		"wideSettings": fn1(func(b Value) Value {
			v := ToStr(getOr(b, "version", ""))
			return ToBool(get(b, "is_dev")) || (pregOK(`/^\d{1,3}\.\d{1,3}(\.\d{1,3})?$/`, v) && VersionCompare(v, "0.5", ">=") == true)
		}),
		"propgrid": flag("propgrid"),
		"hardware": fn1(func(Value) Value { return false }), // stubs.php: a page this repo renders never runs the hardware probe nor sends its report
		"problems": flag("problems"), "nodes": flag("nodes"), "devices": flag("devices"),
		"extras": fn1(func(b Value) Value {
			r := NewArray()
			for _, k := range C["EXTRA_KEYS"].(*Array).vals {
				if StrictEq(getOr(man(b), ToStr(k), false), true) {
					r.Push(k)
				}
			}
			return r
		}),
		"extraScript":      fn1(func(k Value) Value { return "/assets/js/app-" + ToStr(k) + ".js" }),
		"workspaces":       fn1(func(b Value) Value { return workspaces(b) }),
		"workspaceAdapter": fn1(adapter),
		"hasWorkspaces":    fn1(func(b Value) Value { return workspaces(b).Len() > 0 || adapter(b) != nil }),
		"workspaceConfig": fn2(func(b, a Value) Value {
			builtins := NewArray()
			for _, id := range workspaces(b).vals {
				f := ToStr(Consts["CC_PUBLIC"]) + "/assets/workspaces/" + ToStr(id) + ".ccworkspace.json"
				if st, err := os.Stat(f); err == nil && st.Mode().IsRegular() && st.Size() <= 65536 {
					t, _ := fileText(f)
					builtins.Set(id, t)
				}
			}
			addons := NewArray()
			t, _ := fileText(ToStr(getOr(b, "dir", "")) + "/workspace/index.json")
			if ix, ok := JSONDecode(t, true).(*Array); ok && getOr(ix, "format", "") == "cadcraft-workspace-addons" && StrictEq(get(ix, "version"), int64(1)) {
				if list, ok := get(ix, "addons").(*Array); ok {
					for i, p := range list.vals {
						if i >= 50 {
							break
						}
						file := ToStr(getOr(p, "file", ""))
						fp := ToStr(get(b, "dir")) + "/workspace/" + file
						st, err := os.Stat(fp)
						if !pregOK(`/^[a-z0-9][a-z0-9.-]{0,80}\.ccworkspace\.json$/`, file) || err != nil || !st.Mode().IsRegular() || st.Size() > 65536 {
							continue
						}
						text, _ := fileText(fp)
						addons.Push(Assoc("id", ToStr(getOr(p, "id", "")), "file", file, "name", ToStr(getOr(p, "name", "")), "text", text))
					}
				}
			}
			return Assoc("app", get(a, "slug"), "appName", get(a, "name"), "layouts", List(keyValues(builtins)...), "builtins", &Obj{builtins}, "addons", addons)
		}),
		"resolve": fn1(func(s Value) Value {
			slug := ToStr(s)
			ver := get(get(devshellApp(), "mounts"), slug)
			if ver == nil || !isDir(dir+"/../mounts/"+slug) || !pregOK(`/^[a-z0-9-]+$/`, slug) {
				return nil
			}
			Fatal("AppBuilds::resolve for a mounted app (edition-super.php) is not ported")
			return nil
		}),
		"versions": fn0(func() Value { return NewArray() }),
		"hasDev":   fn0(func() Value { return false }),
	}
	Classes["AppBuilds"] = &Class{Consts: C, Props: map[string]Value{}, Methods: M}
}

func keyValues(a *Array) []Value {
	r := make([]Value, len(a.keys))
	for i, k := range a.keys {
		r[i] = k.Value()
	}
	return r
}

// ------------------------------------------------------------------ Lang.php

var pseudoMap = map[byte]string{
	'a': "á", 'b': "ƀ", 'c': "ç", 'd': "ð", 'e': "é", 'f': "ƒ", 'g': "ĝ", 'h': "ĥ", 'i': "î", 'j': "ĵ", 'k': "ķ", 'l': "ļ", 'm': "ɱ", 'n': "ñ", 'o': "ö", 'p': "þ", 'q': "ǫ", 'r': "ŕ", 's': "š", 't': "ţ",
	'u': "û", 'v': "ṽ", 'w': "ŵ", 'x': "ẋ", 'y': "ý", 'z': "ž",
	'A': "Å", 'B': "Ɓ", 'C': "Ç", 'D': "Ð", 'E': "É", 'F': "Ƒ", 'G': "Ĝ", 'H': "Ĥ", 'I': "Î", 'J': "Ĵ", 'K': "Ķ", 'L': "Ļ", 'M': "Ṁ", 'N': "Ñ", 'O': "Ö", 'P': "Þ", 'Q': "Ǫ", 'R': "Ŕ", 'S': "Š", 'T': "Ţ",
	'U': "Û", 'V': "Ṽ", 'W': "Ŵ", 'X': "Ẋ", 'Y': "Ý", 'Z': "Ž",
}

type langCur struct {
	app, dir, locale string
	chain            []string
	strings          *Array
	available        []string // nil for the pseudo-locale (Lang.php keeps none)
}

func contains(l []string, s string) bool {
	for _, x := range l {
		if x == s {
			return true
		}
	}
	return false
}
func uniq(l []string) []string {
	var r []string
	for _, x := range l {
		if !contains(r, x) {
			r = append(r, x)
		}
	}
	return r
}

func loadLang(file string) {
	pin(file)
	const DEFAULT, COOKIE, PSEUDO = "en", "cc_lang", "en-XA"
	props := map[string]Value{"shellDir": nil, "packs": nil}
	var cur *langCur
	booted := false
	var printed *Array
	fileCache := map[string]*Array{}
	localeRe := `/^[a-z]{2,3}(?:-(?:[A-Z]{2}|[0-9]{3}|[A-Z][a-z]{3}))?$/`
	validLocale := func(l string) bool { return pregOK(localeRe, l) }
	shellDir := func() string {
		if props["shellDir"] != nil {
			return ToStr(props["shellDir"])
		}
		if p, ok := Consts["CC_PUBLIC"]; ok {
			return ToStr(p) + "/assets/lang/shell"
		}
		return filepath.Dir(filepath.Dir(filepath.Dir(file))) + "/assets/lang/shell"
	}
	locales := func(buildDir string) []string {
		out := []string{DEFAULT}
		names, _ := filepath.Glob(strings.TrimRight(buildDir, "/") + "/lang/*.json")
		sort.Strings(names)
		for _, f := range names {
			if strings.HasPrefix(filepath.Base(f), ".") {
				continue
			}
			l := strings.TrimSuffix(filepath.Base(f), ".json")
			if validLocale(l) {
				out = append(out, l)
			}
		}
		out = uniq(out)
		sort.SliceStable(out, func(i, j int) bool { return Cmp(out[i], out[j]) < 0 })
		return out
	}
	normalise := func(tag string) string {
		p := regexp.MustCompile(`[-_]`).Split(strings.Trim(tag, " \n\r\t\v\x00"), -1)
		out := []string{asciiLower(p[0])}
		for _, s := range p[1:] {
			switch len(s) {
			case 2:
				out = append(out, asciiUpper(s))
			case 4:
				l := asciiLower(s)
				out = append(out, asciiUpper(l[:1])+l[1:])
			default:
				out = append(out, s)
			}
		}
		return strings.Join(out, "-")
	}
	parseAccept := func(h string) []string {
		type w struct {
			tag string
			q   float64
			i   int
		}
		var out []w
		for i, part := range strings.Split(h, ",") {
			bits := strings.Split(part, ";")
			for j := range bits {
				bits[j] = strings.Trim(bits[j], " \n\r\t\v\x00")
			}
			tag := bits[0]
			if tag == "" || tag == "*" {
				continue
			}
			q := 1.0
			for _, b := range bits[1:] {
				if strings.HasPrefix(b, "q=") {
					q = ToFloat(b[2:])
				}
			}
			if q <= 0 {
				continue
			}
			out = append(out, w{normalise(tag), q, i})
		}
		sort.SliceStable(out, func(a, b int) bool {
			if out[a].q != out[b].q {
				return out[a].q > out[b].q
			}
			return out[a].i < out[b].i
		})
		r := make([]string, len(out))
		for i, x := range out {
			r[i] = x.tag
		}
		return r
	}
	match := func(want string, available []string) (string, bool) {
		want = normalise(want)
		if !validLocale(want) {
			return "", false
		}
		if contains(available, want) {
			return want, true
		}
		lang := strings.SplitN(want, "-", 2)[0]
		if contains(available, lang) {
			return lang, true
		}
		for _, a := range available {
			if strings.SplitN(a, "-", 2)[0] == lang {
				return a, true
			}
		}
		return "", false
	}
	negotiate := func(available []string) string {
		cs, _ := SG.Get("_COOKIE")
		gs, _ := SG.Get("_GET")
		ss, _ := SG.Get("_SERVER")
		var wants []string
		if c := get(cs, COOKIE); c != nil && ToStr(c) != "" {
			wants = append(wants, ToStr(c))
		}
		if q, ok := get(gs, "lang").(string); ok && q != "" {
			wants = append(wants, q)
		}
		wants = append(wants, parseAccept(ToStr(get(ss, "HTTP_ACCEPT_LANGUAGE")))...)
		for _, w := range wants {
			if m, ok := match(w, available); ok {
				return m
			}
		}
		return DEFAULT
	}
	chain := func(loc string, available []string) []string {
		c := []string{loc}
		lang := strings.SplitN(loc, "-", 2)[0]
		if lang != loc && contains(available, lang) {
			c = append(c, lang)
		}
		return uniq(append(c, DEFAULT))
	}
	readFile := func(f string) *Array {
		if a, ok := fileCache[f]; ok {
			return a
		}
		out := NewArray()
		if t, ok := fileText(f); ok {
			if data, ok := JSONDecode(t, true).(*Array); ok {
				for i, k := range data.keys {
					if !k.Str || k.S == "" || k.S[0] == '@' {
						continue
					}
					v := data.vals[i]
					if _, ok := v.(string); ok {
						out.SetKey(k, v)
					} else if arr, ok := v.(*Array); ok {
						if _, ok := get(arr, "other").(string); ok {
							out.SetKey(k, v)
						}
					}
				}
			}
		}
		fileCache[f] = out
		return out
	}
	replaceInto := func(out, add *Array) {
		for i, k := range add.keys {
			out.SetKey(k, add.vals[i])
		}
	}
	merged := func(buildDir string, ch []string) *Array {
		out := NewArray()
		for i := len(ch) - 1; i >= 0; i-- {
			replaceInto(out, readFile(shellDir()+"/"+ch[i]+".json"))
			replaceInto(out, readFile(strings.TrimRight(buildDir, "/")+"/lang/"+ch[i]+".json"))
		}
		return out
	}
	splitFills := regexp.MustCompile(`\{\{|\}\}|\{[A-Za-z_][A-Za-z0-9_]*\}`)
	pseudo := func(text string) string {
		var parts []string
		last := 0
		for _, loc := range splitFills.FindAllStringIndex(text, -1) {
			parts = append(parts, text[last:loc[0]], text[loc[0]:loc[1]])
			last = loc[1]
		}
		parts = append(parts, text[last:])
		var out strings.Builder
		n := 0
		for _, p := range parts {
			if p == "" {
				continue
			}
			if p[0] == '{' || p == "}}" {
				out.WriteString(p)
				continue
			}
			for i := 0; i < len(p); i++ {
				if r, ok := pseudoMap[p[i]]; ok {
					out.WriteString(r)
				} else {
					out.WriteByte(p[i])
				}
			}
			n += utf8.RuneCountInString(p)
		}
		pad := int(math.Ceil(float64(n) * 0.4))
		s := "[" + out.String()
		if pad > 0 {
			s += " " + strings.Repeat("·", max(1, pad-1))
		}
		return s + "]"
	}
	pseudoValue := func(v Value) Value {
		if s, ok := v.(string); ok {
			return pseudo(s)
		}
		a := v.(*Array)
		r := NewArray()
		for i, k := range a.keys {
			r.SetKey(k, pseudo(ToStr(a.vals[i])))
		}
		return r
	}
	use := func(build Value, locale Value) {
		dir := ToStr(getOr(build, "dir", ""))
		slug := ToStr(getOr(build, "slug", filepath.Base(filepath.Dir(dir))))
		if cur != nil && cur.dir == dir && (locale == nil || cur.locale == ToStr(locale)) {
			return
		}
		available := locales(dir)
		if ToBool(get(build, "is_dev")) || filepath.Base(dir) == "dev" {
			available = append(available, PSEUDO)
		}
		var loc string
		if locale != nil && validLocale(ToStr(locale)) {
			loc = ToStr(locale)
		} else {
			loc = negotiate(available)
		}
		if loc == PSEUDO {
			en := merged(dir, []string{DEFAULT})
			s := NewArray()
			for i, k := range en.keys {
				s.SetKey(k, pseudoValue(en.vals[i]))
			}
			cur = &langCur{app: slug, dir: dir, locale: loc, chain: []string{PSEUDO, DEFAULT}, strings: s}
			return
		}
		ch := chain(loc, available)
		cur = &langCur{app: slug, dir: dir, locale: loc, chain: ch, strings: merged(dir, ch), available: available}
	}
	nameOf := func(f string) Value {
		if !isFile(f) {
			return nil
		}
		fh, err := os.Open(f)
		if err != nil {
			return nil
		}
		buf := make([]byte, 1024)
		n, _ := fh.Read(buf)
		fh.Close()
		head := string(buf[:n])
		if m := regexp.MustCompile(`"@name"\s*:\s*"((?:[^"\\]|\\.)*)"`).FindStringSubmatch(head); m != nil {
			if name, ok := JSONDecode(`"`+m[1]+`"`, true).(string); ok && name != "" {
				return name
			}
		}
		if n < 1024 {
			return nil
		}
		t, _ := fileText(f)
		if j, ok := JSONDecode(t, true).(*Array); ok {
			if s, ok := get(j, "@name").(string); ok && s != "" {
				return s
			}
		}
		return nil
	}
	fillRe := regexp.MustCompile(`\{\{|\}\}|\{([A-Za-z_][A-Za-z0-9_]*)\}`)
	fill := func(text string, vars *Array) string {
		return fillRe.ReplaceAllStringFunc(text, func(m string) string {
			if m == "{{" {
				return "{"
			}
			if m == "}}" {
				return "}"
			}
			name := m[1 : len(m)-1]
			if v, ok := vars.Get(name); ok && v != nil {
				return ToStr(v)
			}
			return m
		})
	}
	// Lang.php asks ICU (intl's MessageFormatter); x/text's plural rules are the same CLDR data. A PHP without intl answers "other".
	pluralCategory := func(n Value, locale string) string {
		tag, err := language.Parse(locale)
		if err != nil {
			return "other"
		}
		var i, v, w, f, t int
		switch x := n.(type) {
		case int64:
			i = int(x)
		case float64:
			s := strconv.FormatFloat(math.Abs(x), 'f', -1, 64)
			ip, fp, _ := strings.Cut(s, ".")
			i, _ = strconv.Atoi(ip)
			v, f = len(fp), 0
			if fp != "" {
				f, _ = strconv.Atoi(fp)
			}
			tp := strings.TrimRight(fp, "0")
			w = len(tp)
			if tp != "" {
				t, _ = strconv.Atoi(tp)
			}
		case string:
			if !IsNumericStr(x) {
				return "other"
			}
			return "other"
		default:
			return "other"
		}
		if i < 0 {
			i = -i
		}
		switch plural.Cardinal.MatchPlural(tag, i, v, w, f, t) {
		case plural.Zero:
			return "zero"
		case plural.One:
			return "one"
		case plural.Two:
			return "two"
		case plural.Few:
			return "few"
		case plural.Many:
			return "many"
		}
		return "other"
	}
	choosePlural := func(forms *Array, n Value, locale string) string {
		if n != nil {
			if s, ok := get(forms, "="+ToStr(n)).(string); ok {
				return s
			}
		}
		c := "other"
		if n != nil {
			c = pluralCategory(n, locale)
		}
		if s, ok := get(forms, c).(string); ok {
			return s
		}
		return ToStr(get(forms, "other"))
	}
	t := func(key string, vars *Array) string {
		var v Value
		if cur != nil {
			v, _ = cur.strings.Get(key)
		}
		if v == nil {
			return key
		}
		if printed != nil {
			fills := NewArray()
			for i, k := range vars.keys {
				switch vars.vals[i].(type) {
				case int64, float64, string, bool:
					fills.SetKey(k, vars.vals[i])
				}
			}
			if fills.Len() > 0 {
				printed.Push(List(key, fills))
			} else {
				printed.Push(List(key))
			}
		}
		var text string
		if s, ok := v.(string); ok {
			text = s
		} else {
			loc := DEFAULT
			if cur != nil {
				loc = cur.locale
			}
			n, _ := vars.Get("n")
			text = choosePlural(v.(*Array), n, loc)
		}
		return fill(text, vars)
	}
	varsArg := func(a []Value, i int) *Array {
		if v, ok := arg(a, i, nil).(*Array); ok {
			return v
		}
		return NewArray()
	}
	serverKeys := func() map[Key]bool {
		out := map[Key]bool{}
		if cur == nil {
			return out
		}
		for _, f := range []string{shellDir() + "/en.json", strings.TrimRight(cur.dir, "/") + "/lang/en.json"} {
			tx, ok := fileText(f)
			if !ok {
				continue
			}
			if l, ok := get(JSONDecode(tx, true), "@server").(*Array); ok {
				for _, k := range l.vals {
					if s, ok := k.(string); ok {
						out[NormKey(s)] = true
					}
				}
			}
		}
		return out
	}
	const flags = JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE
	bootJSON := func() Value {
		if cur == nil {
			return nil
		}
		skip := serverKeys()
		s := NewArray()
		for i, k := range cur.strings.keys {
			if !skip[k] {
				s.SetKey(k, cur.strings.vals[i])
			}
		}
		j, _ := JSONEncode(Assoc("locale", cur.locale, "chain", listOf(cur.chain...), "strings", &Obj{s}), flags)
		return j
	}
	Classes["Lang"] = &Class{
		Consts: map[string]Value{"DEFAULT": DEFAULT, "COOKIE": COOKIE, "PSEUDO": PSEUDO, "LOCALE_RE": localeRe, "KEY_RE": `/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/`,
			"CATEGORIES": listOf("zero", "one", "two", "few", "many", "other")},
		Props: props,
		Methods: map[string]Fn{
			"use": func(a []Value) Value { use(arg(a, 0, nil), arg(a, 1, nil)); return nil },
			"available": func(a []Value) Value {
				bd := ToStr(arg(a, 0, ""))
				var list []string
				if cur != nil && (bd == "" || cur.dir == bd) && cur.available != nil {
					list = cur.available
				} else {
					list = locales(bd)
				}
				r := NewArray()
				for _, l := range list {
					if l != PSEUDO {
						r.Push(l)
					}
				}
				return r
			},
			"nameOf":      fn1(func(f Value) Value { return nameOf(ToStr(f)) }),
			"shellDir":    fn0(func() Value { return shellDir() }),
			"locales":     fn1(func(d Value) Value { return listOf(locales(ToStr(d))...) }),
			"validLocale": fn1(func(l Value) Value { return validLocale(ToStr(l)) }),
			"normalise":   fn1(func(t Value) Value { return normalise(ToStr(t)) }),
			"parseAccept": fn1(func(h Value) Value { return listOf(parseAccept(ToStr(h))...) }),
			"pseudo":      fn1(func(s Value) Value { return pseudo(ToStr(s)) }),
			"pseudoValue": fn1(pseudoValue),
			"locale": fn0(func() Value {
				if cur == nil {
					return DEFAULT
				}
				return cur.locale
			}),
			"has": fn1(func(k Value) Value {
				if cur == nil {
					return false
				}
				v, _ := cur.strings.Get(k)
				return v != nil
			}),
			"t":    func(a []Value) Value { return t(ToStr(a[0]), varsArg(a, 1)) },
			"e":    func(a []Value) Value { return HTMLSpecialChars(t(ToStr(a[0]), varsArg(a, 1))) },
			"fill": func(a []Value) Value { return fill(ToStr(a[0]), varsArg(a, 1)) },
			"choosePlural": func(a []Value) Value {
				return choosePlural(arrArg(a[0], "choosePlural"), arg(a, 1, nil), ToStr(arg(a, 2, DEFAULT)))
			},
			"pluralCategory": fn2(func(n, l Value) Value { return pluralCategory(n, ToStr(l)) }),
			"serverKeys": fn0(func() Value {
				r := NewArray()
				for k := range serverKeys() {
					r.SetKey(k, true)
				}
				return r
			}),
			"record": func(a []Value) Value {
				if ToBool(arg(a, 0, true)) {
					printed = NewArray()
				} else {
					printed = nil
				}
				return nil
			},
			"printedTag": fn0(func() Value {
				if printed == nil {
					return ""
				}
				j, _ := JSONEncode(printed, flags)
				return `<script type="application/json" id="cc-lang-printed">` + j + `</script>`
			}),
			"bootTag": fn0(func() Value {
				if booted || cur == nil {
					return ""
				}
				booted = true
				return `<script type="application/json" id="cc-lang">` + ToStr(bootJSON()) + `</script>`
			}),
			"bootJson": fn0(bootJSON),
			"reset": fn0(func() Value {
				cur, booted, fileCache = nil, false, map[string]*Array{}
				return nil
			}),
			"siteChoices":    fn0(func() Value { Fatal("Lang::siteChoices is not ported (the site only)"); return nil }),
			"rememberChoice": fn0(func() Value { Fatal("Lang::rememberChoice is not ported (the site only)"); return nil }),
		},
	}
}
