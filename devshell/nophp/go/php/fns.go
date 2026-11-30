// SPDX-License-Identifier: Apache-2.0

package php

import (
	"math"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"unicode/utf8"
)

// The PHP functions the converted templates call (only those), each with PHP's own result.

type stream struct{ name string }

var (
	stderrH = &stream{"stderr"}
	stdoutH = &stream{"stdout"}
)

func arg(a []Value, i int, def Value) Value {
	if i < len(a) {
		return a[i]
	}
	return def
}
func arrArg(v Value, fn string) *Array {
	a, ok := v.(*Array)
	if !ok {
		Fatal("%s(): Argument must be of type array, %s given", fn, TypeName(v))
	}
	return a
}
// asciiLower / asciiUpper: PHP 8's strtolower / strtoupper — A-Z only, byte by byte (never touches UTF-8 bytes).
func asciiLower(s string) string {
	b := []byte(s)
	for i, c := range b {
		if c >= 'A' && c <= 'Z' {
			b[i] = c + 32
		}
	}
	return string(b)
}
func asciiUpper(s string) string {
	b := []byte(s)
	for i, c := range b {
		if c >= 'a' && c <= 'z' {
			b[i] = c - 32
		}
	}
	return string(b)
}
func trimSet(a []Value, i int) string {
	if i >= len(a) {
		return " \n\r\t\v\x00"
	}
	c := ToStr(a[i])
	var set []byte
	for k := 0; k < len(c); k++ {
		if k+3 < len(c) && c[k+1] == '.' && c[k+2] == '.' {
			for x := int(c[k]); x <= int(c[k+3]); x++ {
				set = append(set, byte(x))
			}
			k += 3
		} else {
			set = append(set, c[k])
		}
	}
	return string(set)
}
func isFile(p string) bool { st, err := os.Stat(p); return err == nil && st.Mode().IsRegular() }
func isDir(p string) bool  { st, err := os.Stat(p); return err == nil && st.IsDir() }
func phpDirname(p string, levels int) string {
	for i := 0; i < levels; i++ {
		if p == "" {
			return ""
		}
		p = path.Dir(p)
	}
	return p
}

var replRef = regexp.MustCompile(`\\\\|\$\{(\d{1,2})\}|\$(\d{1,2})|\\(\d{1,2})`)

func expandRepl(r string, m []string) string {
	return replRef.ReplaceAllStringFunc(r, func(x string) string {
		if x == `\\` {
			return `\`
		}
		sub := replRef.FindStringSubmatch(x)
		n := sub[1] + sub[2] + sub[3]
		i := int(ToInt(n))
		if i < len(m) {
			return m[i]
		}
		return ""
	})
}
func submatches(re *regexp.Regexp, s string, loc []int) []string {
	m := make([]string, len(loc)/2)
	for i := range m {
		if loc[2*i] >= 0 {
			m[i] = s[loc[2*i]:loc[2*i+1]]
		}
	}
	return m
}

func minmax(a []Value, want int) Value {
	xs := a
	if len(a) == 1 {
		if arr, ok := a[0].(*Array); ok {
			xs = arr.vals
		}
	}
	m := xs[0]
	for _, x := range xs[1:] {
		if Cmp(x, m)*want > 0 {
			m = x
		}
	}
	return m
}

func init() {
	b := func(v bool) Value { return v }
	F := map[string]Fn{
		// arrays
		"count": func(a []Value) Value {
			if o, ok := a[0].(*Obj); ok {
				return int64(o.A.Len())
			}
			return int64(arrArg(a[0], "count").Len())
		},
		"array_keys": func(a []Value) Value {
			r := NewArray()
			for _, k := range arrArg(a[0], "array_keys").keys {
				r.Push(k.Value())
			}
			return r
		},
		"array_values": func(a []Value) Value { return List(arrArg(a[0], "array_values").vals...) },
		"array_merge": func(a []Value) Value {
			r := NewArray()
			for _, x := range a {
				arr := arrArg(x, "array_merge")
				for i, k := range arr.keys {
					if k.Str {
						r.SetKey(k, arr.vals[i])
					} else {
						r.Push(arr.vals[i])
					}
				}
			}
			return r
		},
		"array_flip": func(a []Value) Value {
			r := NewArray()
			arr := arrArg(a[0], "array_flip")
			for i, k := range arr.keys {
				switch arr.vals[i].(type) {
				case string, int64:
					r.Set(arr.vals[i], k.Value())
				default:
					Warn("array_flip(): Can only flip string and integer values, entry skipped", "")
				}
			}
			return r
		},
		"array_slice": func(a []Value) Value {
			arr := arrArg(a[0], "array_slice")
			n := int64(arr.Len())
			o := ToInt(a[1])
			if o < 0 {
				o = max(0, n+o)
			}
			o = min(o, n)
			end := n
			if l := arg(a, 2, nil); l != nil {
				if ToInt(l) < 0 {
					end = n + ToInt(l)
				} else {
					end = o + ToInt(l)
				}
			}
			end = min(max(end, o), n)
			keep := ToBool(arg(a, 3, false))
			r := NewArray()
			for i := o; i < end; i++ {
				if !arr.keys[i].Str && !keep {
					r.Push(arr.vals[i])
				} else {
					r.SetKey(arr.keys[i], arr.vals[i])
				}
			}
			return r
		},
		"array_map": func(a []Value) Value {
			if len(a) > 2 {
				Fatal("array_map with several arrays is not supported")
			}
			arr := arrArg(a[1], "array_map")
			r := NewArray()
			for i, k := range arr.keys {
				v := arr.vals[i]
				if a[0] != nil {
					v = CallV(a[0], []Value{v}, "array_map")
				}
				r.SetKey(k, v)
			}
			return r
		},
		"array_filter": func(a []Value) Value {
			arr := arrArg(a[0], "array_filter")
			cb, mode := arg(a, 1, nil), ToInt(arg(a, 2, int64(0)))
			r := NewArray()
			for i, k := range arr.keys {
				v := arr.vals[i]
				var keep bool
				switch {
				case cb == nil:
					keep = ToBool(v)
				case mode == 2:
					keep = ToBool(CallV(cb, []Value{k.Value()}, "array_filter"))
				case mode == 1:
					keep = ToBool(CallV(cb, []Value{v, k.Value()}, "array_filter"))
				default:
					keep = ToBool(CallV(cb, []Value{v}, "array_filter"))
				}
				if keep {
					r.SetKey(k, v)
				}
			}
			return r
		},
		"array_unique": func(a []Value) Value {
			arr := arrArg(a[0], "array_unique")
			seen := map[string]bool{}
			r := NewArray()
			for i, k := range arr.keys {
				s := ToStr(arr.vals[i])
				if !seen[s] {
					seen[s] = true
					r.SetKey(k, arr.vals[i])
				}
			}
			return r
		},
		"array_key_exists": func(a []Value) Value {
			if arr, ok := a[1].(*Array); ok {
				return arr.Has(a[0])
			}
			return false
		},
		"array_intersect": func(a []Value) Value {
			want := map[string]bool{}
			for _, v := range arrArg(a[1], "array_intersect").vals {
				want[ToStr(v)] = true
			}
			arr := arrArg(a[0], "array_intersect")
			r := NewArray()
			for i, k := range arr.keys {
				if want[ToStr(arr.vals[i])] {
					r.SetKey(k, arr.vals[i])
				}
			}
			return r
		},
		"array_search": func(a []Value) Value {
			arr := arrArg(a[1], "array_search")
			strict := ToBool(arg(a, 2, false))
			for i, k := range arr.keys {
				if (strict && StrictEq(arr.vals[i], a[0])) || (!strict && LooseEq(arr.vals[i], a[0])) {
					return k.Value()
				}
			}
			return false
		},
		"in_array": func(a []Value) Value {
			strict := ToBool(arg(a, 2, false))
			for _, v := range arrArg(a[1], "in_array").vals {
				if (strict && StrictEq(v, a[0])) || (!strict && LooseEq(v, a[0])) {
					return true
				}
			}
			return false
		},
		"implode": func(a []Value) Value {
			sep, arr := a[0], arg(a, 1, nil)
			if arr == nil {
				sep, arr = "", a[0]
			}
			if x, ok := sep.(*Array); ok {
				sep, arr = arr, x
			}
			var parts []string
			for _, v := range arrArg(arr, "implode").vals {
				parts = append(parts, ToStr(v))
			}
			return strings.Join(parts, ToStr(sep))
		},
		"explode": func(a []Value) Value {
			sep, s := ToStr(a[0]), ToStr(a[1])
			if sep == "" {
				Fatal("explode(): Argument #1 ($separator) cannot be empty")
			}
			if l := arg(a, 2, nil); l != nil && ToInt(l) > 0 {
				p := strings.SplitN(s, sep, int(ToInt(l)))
				return List(strs(p)...)
			}
			return List(strs(strings.Split(s, sep))...)
		},
		"min": func(a []Value) Value { return minmax(a, -1) },
		"max": func(a []Value) Value { return minmax(a, 1) },
		// numbers
		"round": func(a []Value) Value { return Round(ToFloat(a[0]), int(ToInt(arg(a, 1, int64(0))))) },
		"floor": func(a []Value) Value { return math.Floor(ToFloat(a[0])) },
		"ceil":  func(a []Value) Value { return math.Ceil(ToFloat(a[0])) },
		"abs": func(a []Value) Value {
			switch x := ToNum(a[0]).(type) {
			case int64:
				if x < 0 {
					return -x
				}
				return x
			case float64:
				return math.Abs(x)
			}
			return nil
		},
		// strings
		"strlen":     func(a []Value) Value { return int64(len(ToStr(a[0]))) },
		"mb_strlen":  func(a []Value) Value { return int64(utf8.RuneCountInString(ToStr(a[0]))) },
		"strtolower": func(a []Value) Value { return asciiLower(ToStr(a[0])) },
		"strtoupper": func(a []Value) Value { return asciiUpper(ToStr(a[0])) },
		"ucfirst": func(a []Value) Value {
			s := ToStr(a[0])
			if s == "" {
				return s
			}
			return asciiUpper(s[:1]) + s[1:]
		},
		"trim":            func(a []Value) Value { return strings.Trim(ToStr(a[0]), trimSet(a, 1)) },
		"ltrim":           func(a []Value) Value { return strings.TrimLeft(ToStr(a[0]), trimSet(a, 1)) },
		"rtrim":           func(a []Value) Value { return strings.TrimRight(ToStr(a[0]), trimSet(a, 1)) },
		"str_repeat":      func(a []Value) Value { return strings.Repeat(ToStr(a[0]), int(ToInt(a[1]))) },
		"str_starts_with": func(a []Value) Value { return strings.HasPrefix(ToStr(a[0]), ToStr(a[1])) },
		"str_ends_with":   func(a []Value) Value { return strings.HasSuffix(ToStr(a[0]), ToStr(a[1])) },
		"str_contains":    func(a []Value) Value { return strings.Contains(ToStr(a[0]), ToStr(a[1])) },
		"strpos": func(a []Value) Value {
			h, o := ToStr(a[0]), int(ToInt(arg(a, 2, int64(0))))
			i := strings.Index(h[o:], ToStr(a[1]))
			if i < 0 {
				return false
			}
			return int64(i + o)
		},
		"substr": func(a []Value) Value {
			s := ToStr(a[0])
			n := int64(len(s))
			st := ToInt(a[1])
			if st < 0 {
				st = max(0, n+st)
			}
			if st > n {
				return ""
			}
			en := n
			if l := arg(a, 2, nil); l != nil {
				if ToInt(l) < 0 {
					en = n + ToInt(l)
				} else {
					en = st + ToInt(l)
				}
			}
			en = min(max(en, st), n)
			return s[st:en]
		},
		"str_replace": func(a []Value) Value {
			one := func(s string) string {
				var ss []Value
				if x, ok := a[0].(*Array); ok {
					ss = x.vals
				} else {
					ss = []Value{a[0]}
				}
				rs, isArr := a[1].(*Array)
				for i, x := range ss {
					from := ToStr(x)
					if from == "" {
						continue
					}
					to := ""
					if isArr {
						if i < len(rs.vals) {
							to = ToStr(rs.vals[i])
						}
					} else {
						to = ToStr(a[1])
					}
					s = strings.ReplaceAll(s, from, to)
				}
				return s
			}
			if subj, ok := a[2].(*Array); ok {
				r := NewArray()
				for i, k := range subj.keys {
					r.SetKey(k, one(ToStr(subj.vals[i])))
				}
				return r
			}
			return one(ToStr(a[2]))
		},
		"strtr": func(a []Value) Value {
			s := ToStr(a[0])
			if len(a) == 3 {
				from, to := ToStr(a[1]), ToStr(a[2])
				n := min(len(from), len(to))
				m := map[byte]byte{}
				for i := 0; i < n; i++ {
					m[from[i]] = to[i]
				}
				bs := []byte(s)
				for i, c := range bs {
					if r, ok := m[c]; ok {
						bs[i] = r
					}
				}
				return string(bs)
			}
			arr := arrArg(a[1], "strtr")
			type pair struct{ k, v string }
			var ps []pair
			for i, k := range arr.keys {
				if k.String() != "" {
					ps = append(ps, pair{k.String(), ToStr(arr.vals[i])})
				}
			}
			sort.SliceStable(ps, func(i, j int) bool { return len(ps[i].k) > len(ps[j].k) })
			var o strings.Builder
			for i := 0; i < len(s); {
				hit := false
				for _, p := range ps {
					if strings.HasPrefix(s[i:], p.k) {
						o.WriteString(p.v)
						i += len(p.k)
						hit = true
						break
					}
				}
				if !hit {
					o.WriteByte(s[i])
					i++
				}
			}
			return o.String()
		},
		"htmlspecialchars": func(a []Value) Value { return HTMLSpecialChars(ToStr(a[0])) },
		"version_compare": func(a []Value) Value {
			op := ""
			if o := arg(a, 2, nil); o != nil {
				op = ToStr(o)
			}
			return VersionCompare(ToStr(a[0]), ToStr(a[1]), op)
		},
		// regular expressions
		"preg_match": func(a []Value) Value {
			if PCRE(ToStr(a[0])).MatchString(ToStr(a[1])) {
				return int64(1)
			}
			return int64(0)
		},
		"preg_replace": func(a []Value) Value {
			if len(a) > 3 {
				Fatal("preg_replace with a limit is not supported")
			}
			re, s, r := PCRE(ToStr(a[0])), ToStr(a[2]), ToStr(a[1])
			var o strings.Builder
			last := 0
			for _, loc := range re.FindAllStringSubmatchIndex(s, -1) {
				o.WriteString(s[last:loc[0]])
				o.WriteString(expandRepl(r, submatches(re, s, loc)))
				last = loc[1]
			}
			o.WriteString(s[last:])
			return o.String()
		},
		"preg_replace_callback": func(a []Value) Value {
			if len(a) > 3 {
				Fatal("preg_replace_callback with a limit is not supported")
			}
			re, s := PCRE(ToStr(a[0])), ToStr(a[2])
			var o strings.Builder
			last := 0
			for _, loc := range re.FindAllStringSubmatchIndex(s, -1) {
				o.WriteString(s[last:loc[0]])
				m := NewArray()
				n := len(loc) / 2
				for n > 1 && loc[2*(n-1)] < 0 {
					n--
				}
				for i := 0; i < n; i++ {
					if loc[2*i] >= 0 {
						m.Push(s[loc[2*i]:loc[2*i+1]])
					} else {
						m.Push("")
					}
				}
				o.WriteString(ToStr(CallV(a[1], []Value{m}, "preg_replace_callback")))
				last = loc[1]
			}
			o.WriteString(s[last:])
			return o.String()
		},
		"preg_split": func(a []Value) Value {
			re, s := PCRE(ToStr(a[0])), ToStr(a[1])
			limit, flags := ToInt(arg(a, 2, int64(-1))), ToInt(arg(a, 3, int64(0)))
			if flags&4 != 0 {
				Fatal("preg_split PREG_SPLIT_OFFSET_CAPTURE is not supported")
			}
			var out []Value
			add := func(x string) {
				if flags&1 == 0 || x != "" {
					out = append(out, x)
				}
			}
			from := 0
			for q := 0; q < len(s) && (limit <= 0 || int64(len(out)) < limit-1); {
				loc := re.FindStringSubmatchIndex(s[q:])
				if loc == nil || loc[0] != 0 || q+loc[1] == from {
					_, size := utf8.DecodeRuneInString(s[q:])
					q += size
					continue
				}
				add(s[from:q])
				if flags&2 != 0 {
					for i := 1; i < len(loc)/2; i++ {
						if loc[2*i] >= 0 && (flags&1 == 0 || loc[2*i+1] > loc[2*i]) {
							out = append(out, s[q+loc[2*i]:q+loc[2*i+1]])
						}
					}
				}
				q += loc[1]
				from = q
			}
			add(s[from:])
			return List(out...)
		},
		// JSON
		"json_encode": func(a []Value) Value {
			s, ok := JSONEncode(a[0], int(ToInt(arg(a, 1, int64(0)))))
			if !ok {
				return false
			}
			return s
		},
		"json_decode": func(a []Value) Value { return JSONDecode(ToStr(a[0]), arg(a, 1, nil) == true) },
		// files and the process
		"file_get_contents": func(a []Value) Value {
			f := ToStr(a[0])
			bs, err := os.ReadFile(f)
			if err != nil {
				Warn("file_get_contents("+f+"): Failed to open stream: No such file or directory", "")
				return false
			}
			if len(a) > 3 {
				off := ToInt(a[3])
				end := int64(len(bs))
				if l := arg(a, 4, nil); l != nil {
					end = min(end, off+ToInt(l))
				}
				return string(bs[min(off, int64(len(bs))):end])
			}
			return string(bs)
		},
		"file_put_contents": func(a []Value) Value {
			s := ToStr(a[1])
			if err := os.WriteFile(ToStr(a[0]), []byte(s), 0o666); err != nil {
				Warn("file_put_contents("+ToStr(a[0])+"): Failed to open stream", "")
				return false
			}
			return int64(len(s))
		},
		"is_file":     func(a []Value) Value { return isFile(ToStr(a[0])) },
		"is_dir":      func(a []Value) Value { return isDir(ToStr(a[0])) },
		"file_exists": func(a []Value) Value { _, err := os.Stat(ToStr(a[0])); return err == nil },
		"filesize": func(a []Value) Value {
			st, err := os.Stat(ToStr(a[0]))
			if err != nil {
				return false
			}
			return st.Size()
		},
		"realpath": func(a []Value) Value {
			p, err := filepath.Abs(ToStr(a[0]))
			if err == nil {
				p, err = filepath.EvalSymlinks(p)
			}
			if err != nil {
				return false
			}
			return p
		},
		"dirname": func(a []Value) Value { return phpDirname(ToStr(a[0]), int(ToInt(arg(a, 1, int64(1))))) },
		"basename": func(a []Value) Value {
			s := strings.TrimRight(ToStr(a[0]), "/")
			bn := path.Base(s)
			if s == "" {
				bn = ""
			}
			if suf := ToStr(arg(a, 1, "")); suf != "" && strings.HasSuffix(bn, suf) && bn != suf {
				bn = bn[:len(bn)-len(suf)]
			}
			return bn
		},
		"getenv": func(a []Value) Value {
			v, ok := os.LookupEnv(ToStr(a[0]))
			if !ok {
				return false
			}
			return v
		},
		"fwrite": func(a []Value) Value {
			s := ToStr(a[1])
			switch a[0] {
			case stderrH:
				StderrB.WriteString(s)
			case stdoutH:
				direct.WriteString(s)
			default:
				Fatal("fwrite to this handle is not supported")
			}
			return int64(len(s))
		},
		"ob_start": func(a []Value) Value { out = append(out, &strings.Builder{}); return true },
		"ob_get_clean": func(a []Value) Value {
			if len(out) < 2 {
				return false
			}
			s := out[len(out)-1].String()
			out = out[:len(out)-1]
			return s
		},
		// types
		"is_array":  func(a []Value) Value { _, ok := a[0].(*Array); return ok },
		"is_string": func(a []Value) Value { _, ok := a[0].(string); return ok },
		"is_int":    func(a []Value) Value { _, ok := a[0].(int64); return ok },
		"is_float":  func(a []Value) Value { _, ok := a[0].(float64); return ok },
		"is_bool":   func(a []Value) Value { _, ok := a[0].(bool); return ok },
		"is_null":   func(a []Value) Value { return a[0] == nil },
		"is_numeric": func(a []Value) Value {
			switch x := a[0].(type) {
			case int64, float64:
				return true
			case string:
				return IsNumericStr(x)
			}
			return false
		},
		"is_scalar": func(a []Value) Value {
			switch a[0].(type) {
			case int64, float64, string, bool:
				return true
			}
			return false
		},
		"intval":  func(a []Value) Value { return ToInt(a[0]) },
		"strval":  func(a []Value) Value { return ToStr(a[0]) },
		"boolval": func(a []Value) Value { return ToBool(a[0]) },
		// the program itself
		"function_exists": func(a []Value) Value {
			_, ok := Fns[strings.TrimPrefix(asciiLower(ToStr(a[0])), `\`)]
			return ok
		},
		"class_exists": func(a []Value) Value { _, ok := Classes[strings.TrimPrefix(ToStr(a[0]), `\`)]; return ok },
		"method_exists": func(a []Value) Value {
			c, ok := Classes[ToStr(a[0])]
			if !ok {
				return false
			}
			_, ok = c.Methods[ToStr(a[1])]
			return ok
		},
		"defined": func(a []Value) Value { _, ok := Consts[ToStr(a[0])]; return b(ok) },
	}
	for k, f := range F {
		Fns[k] = f
	}
	osFamily := map[string]string{"windows": "Windows", "darwin": "Darwin"}[runtime.GOOS]
	if osFamily == "" {
		osFamily = "Linux"
	}
	for k, v := range map[string]Value{
		"STDERR": stderrH, "STDOUT": stdoutH, "PHP_VERSION_ID": int64(80300), "PHP_VERSION": "8.3.0-nophp", "PHP_INT_MAX": int64(math.MaxInt64), "PHP_OS_FAMILY": osFamily,
		"PHP_EOL": "\n", "JSON_HEX_TAG": int64(1), "JSON_HEX_AMP": int64(2), "JSON_HEX_APOS": int64(4), "JSON_HEX_QUOT": int64(8), "JSON_FORCE_OBJECT": int64(16),
		"JSON_UNESCAPED_SLASHES": int64(64), "JSON_PRETTY_PRINT": int64(128), "JSON_UNESCAPED_UNICODE": int64(256), "JSON_PRESERVE_ZERO_FRACTION": int64(1024),
		"JSON_UNESCAPED_LINE_TERMINATORS": int64(2048), "JSON_THROW_ON_ERROR": int64(4194304), "ENT_QUOTES": int64(3), "ENT_SUBSTITUTE": int64(8),
		"ENT_HTML5": int64(48), "ENT_HTML401": int64(0), "PREG_SPLIT_NO_EMPTY": int64(1), "PREG_SPLIT_DELIM_CAPTURE": int64(2), "PREG_SPLIT_OFFSET_CAPTURE": int64(4),
		"ARRAY_FILTER_USE_KEY": int64(2), "ARRAY_FILTER_USE_BOTH": int64(1), "SORT_REGULAR": int64(0), "SORT_STRING": int64(2),
	} {
		Consts[k] = v
	}
}

func strs(ss []string) []Value {
	r := make([]Value, len(ss))
	for i, s := range ss {
		r[i] = s
	}
	return r
}

// Run runs a PHP script as the php command line does → stdout, stderr, exit status.
func Run(script string, argv []string) (stdout, stderr string, status int) {
	args := List(strs(append([]string{script}, argv...))...)
	Globals.Set("argv", args)
	Globals.Set("argc", int64(len(argv)+1))
	SG.Set("_SERVER", Assoc("argv", args, "argc", int64(len(argv)+1), "SCRIPT_NAME", script, "PHP_SELF", script))
	func() {
		defer func() {
			if r := recover(); r != nil {
				switch e := r.(type) {
				case Exit:
					status = e.Code
				case *Error:
					StderrB.WriteString("nophp: fatal: " + e.Msg + "\n")
					status = 255
				default:
					panic(r)
				}
			}
		}()
		abs, _ := filepath.Abs(script)
		Include(abs, Globals, false, "php")
	}()
	return Output(), StderrB.String(), status
}
