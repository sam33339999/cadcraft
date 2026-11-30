// SPDX-License-Identifier: Apache-2.0

package php

import (
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

// ------------------------------------------------------------------ JSON (PHP's json_encode / json_decode)

const (
	JSON_HEX_TAG                    = 1
	JSON_HEX_AMP                    = 2
	JSON_HEX_APOS                   = 4
	JSON_HEX_QUOT                   = 8
	JSON_FORCE_OBJECT               = 16
	JSON_UNESCAPED_SLASHES          = 64
	JSON_UNESCAPED_UNICODE          = 256
	JSON_PRESERVE_ZERO_FRACTION     = 1024
	JSON_UNESCAPED_LINE_TERMINATORS = 2048
)

const hexd = "0123456789abcdef"

func u4(b *strings.Builder, c rune) {
	b.WriteString(`\u`)
	b.WriteByte(hexd[(c>>12)&15])
	b.WriteByte(hexd[(c>>8)&15])
	b.WriteByte(hexd[(c>>4)&15])
	b.WriteByte(hexd[c&15])
}

func jsonStr(b *strings.Builder, s string, flags int) bool {
	if !utf8.ValidString(s) {
		return false
	}
	b.WriteByte('"')
	for _, c := range s {
		switch {
		case c == '"':
			if flags&JSON_HEX_QUOT != 0 {
				b.WriteString("\\u0022")
			} else {
				b.WriteString(`\"`)
			}
		case c == '\\':
			b.WriteString(`\\`)
		case c == '/':
			if flags&JSON_UNESCAPED_SLASHES != 0 {
				b.WriteByte('/')
			} else {
				b.WriteString(`\/`)
			}
		case c == '\b':
			b.WriteString(`\b`)
		case c == '\f':
			b.WriteString(`\f`)
		case c == '\n':
			b.WriteString(`\n`)
		case c == '\r':
			b.WriteString(`\r`)
		case c == '\t':
			b.WriteString(`\t`)
		case c < 0x20:
			u4(b, c)
		case c == '<' && flags&JSON_HEX_TAG != 0:
			b.WriteString("\\u003C")
		case c == '>' && flags&JSON_HEX_TAG != 0:
			b.WriteString("\\u003E")
		case c == '&' && flags&JSON_HEX_AMP != 0:
			b.WriteString("\\u0026")
		case c == '\'' && flags&JSON_HEX_APOS != 0:
			b.WriteString("\\u0027")
		case c < 0x80:
			b.WriteRune(c)
		case flags&JSON_UNESCAPED_UNICODE != 0:
			if (c == 0x2028 || c == 0x2029) && flags&JSON_UNESCAPED_LINE_TERMINATORS == 0 {
				u4(b, c)
			} else {
				b.WriteRune(c)
			}
		case c > 0xffff:
			v := c - 0x10000
			u4(b, 0xd800+(v>>10))
			u4(b, 0xdc00+(v&0x3ff))
		default:
			u4(b, c)
		}
	}
	b.WriteByte('"')
	return true
}

func jsonEnc(b *strings.Builder, v Value, flags int) bool {
	switch x := v.(type) {
	case nil:
		b.WriteString("null")
	case bool:
		if x {
			b.WriteString("true")
		} else {
			b.WriteString("false")
		}
	case int64:
		b.WriteString(strconv.FormatInt(x, 10))
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return false
		}
		s := Gcvt(x, -1, 'e')
		b.WriteString(s)
		if flags&JSON_PRESERVE_ZERO_FRACTION != 0 && !strings.ContainsAny(s, ".e") {
			b.WriteString(".0")
		}
	case string:
		return jsonStr(b, x, flags)
	case *Array:
		if x.IsList() && flags&JSON_FORCE_OBJECT == 0 {
			b.WriteByte('[')
			for i, e := range x.vals {
				if i > 0 {
					b.WriteByte(',')
				}
				if !jsonEnc(b, e, flags) {
					return false
				}
			}
			b.WriteByte(']')
			return true
		}
		return jsonObj(b, x, flags)
	case *Obj:
		return jsonObj(b, x.A, flags)
	default:
		return false
	}
	return true
}
func jsonObj(b *strings.Builder, a *Array, flags int) bool {
	b.WriteByte('{')
	for i, k := range a.keys {
		if i > 0 {
			b.WriteByte(',')
		}
		if !jsonStr(b, k.String(), flags) {
			return false
		}
		b.WriteByte(':')
		if !jsonEnc(b, a.vals[i], flags) {
			return false
		}
	}
	b.WriteByte('}')
	return true
}

// JSONEncode: PHP's json_encode; ok = false where PHP gives false.
func JSONEncode(v Value, flags int) (string, bool) {
	var b strings.Builder
	if !jsonEnc(&b, v, flags) {
		return "", false
	}
	return b.String(), true
}

// JSONDecode: json_decode($s, true) — objects become arrays (keys in order, "12" → 12); nil when not JSON.
func JSONDecode(s string, assoc bool) Value {
	d := &jdec{s: s, assoc: assoc}
	defer func() {
		if r := recover(); r != nil {
			if _, ok := r.(jerr); !ok {
				panic(r)
			}
		}
	}()
	v := d.val()
	d.ws()
	if d.i != len(s) {
		return nil
	}
	return v
}

type jerr struct{}
type jdec struct {
	s     string
	i     int
	assoc bool
}

func (d *jdec) fail() { panic(jerr{}) }
func (d *jdec) ws() {
	for d.i < len(d.s) && (d.s[d.i] == ' ' || d.s[d.i] == '\t' || d.s[d.i] == '\n' || d.s[d.i] == '\r') {
		d.i++
	}
}
func (d *jdec) hex4() rune {
	if d.i+4 > len(d.s) {
		d.fail()
	}
	n, err := strconv.ParseUint(d.s[d.i:d.i+4], 16, 32)
	if err != nil {
		d.fail()
	}
	d.i += 4
	return rune(n)
}
func (d *jdec) str() string {
	d.i++
	var b strings.Builder
	for {
		if d.i >= len(d.s) {
			d.fail()
		}
		c := d.s[d.i]
		if c == '"' {
			d.i++
			break
		}
		if c < 0x20 {
			d.fail()
		}
		if c != '\\' {
			j := d.i
			for j < len(d.s) && d.s[j] != '"' && d.s[j] != '\\' && d.s[j] >= 0x20 {
				j++
			}
			b.WriteString(d.s[d.i:j])
			d.i = j
			continue
		}
		d.i++
		if d.i >= len(d.s) {
			d.fail()
		}
		e := d.s[d.i]
		d.i++
		switch e {
		case '"', '\\', '/':
			b.WriteByte(e)
		case 'b':
			b.WriteByte('\b')
		case 'f':
			b.WriteByte('\f')
		case 'n':
			b.WriteByte('\n')
		case 'r':
			b.WriteByte('\r')
		case 't':
			b.WriteByte('\t')
		case 'u':
			r := d.hex4()
			if r >= 0xd800 && r < 0xdc00 {
				if d.i+6 <= len(d.s) && d.s[d.i] == '\\' && d.s[d.i+1] == 'u' {
					d.i += 2
					r2 := d.hex4()
					if r2 >= 0xdc00 && r2 < 0xe000 {
						r = 0x10000 + (r-0xd800)<<10 + (r2 - 0xdc00)
					} else {
						d.fail()
					}
				} else {
					d.fail()
				}
			} else if r >= 0xdc00 && r < 0xe000 {
				d.fail()
			}
			b.WriteRune(r)
		default:
			d.fail()
		}
	}
	if !utf8.ValidString(b.String()) {
		d.fail()
	}
	return b.String()
}

var jnum = regexp.MustCompile(`^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?`)

func (d *jdec) val() Value {
	d.ws()
	if d.i >= len(d.s) {
		d.fail()
	}
	switch c := d.s[d.i]; {
	case c == '{':
		d.i++
		a := NewArray()
		d.ws()
		if d.i < len(d.s) && d.s[d.i] == '}' {
			d.i++
		} else {
			for {
				d.ws()
				if d.i >= len(d.s) || d.s[d.i] != '"' {
					d.fail()
				}
				k := d.str()
				d.ws()
				if d.i >= len(d.s) || d.s[d.i] != ':' {
					d.fail()
				}
				d.i++
				a.Set(k, d.val())
				d.ws()
				if d.i < len(d.s) && d.s[d.i] == ',' {
					d.i++
					continue
				}
				if d.i < len(d.s) && d.s[d.i] == '}' {
					d.i++
					break
				}
				d.fail()
			}
		}
		if d.assoc {
			return a
		}
		return &Obj{a}
	case c == '[':
		d.i++
		a := NewArray()
		d.ws()
		if d.i < len(d.s) && d.s[d.i] == ']' {
			d.i++
			return a
		}
		for {
			a.Push(d.val())
			d.ws()
			if d.i < len(d.s) && d.s[d.i] == ',' {
				d.i++
				continue
			}
			if d.i < len(d.s) && d.s[d.i] == ']' {
				d.i++
				return a
			}
			d.fail()
		}
	case c == '"':
		return d.str()
	case strings.HasPrefix(d.s[d.i:], "true"):
		d.i += 4
		return true
	case strings.HasPrefix(d.s[d.i:], "false"):
		d.i += 5
		return false
	case strings.HasPrefix(d.s[d.i:], "null"):
		d.i += 4
		return nil
	}
	end := d.i + 64
	if end > len(d.s) {
		end = len(d.s)
	}
	m := jnum.FindStringSubmatch(d.s[d.i:end])
	if m == nil {
		d.fail()
	}
	d.i += len(m[0])
	if m[2] == "" && m[3] == "" {
		if n, err := strconv.ParseInt(m[0], 10, 64); err == nil {
			return n
		}
	}
	f, _ := strconv.ParseFloat(m[0], 64)
	return f
}

// ------------------------------------------------------------------ regular expressions

var reCache = map[string]*regexp.Regexp{}

// PCRE: a PHP pattern ('/…/flags', '#…#', …) as a Go regexp (RE2); what RE2 cannot do the same way is refused.
func PCRE(pat string) *regexp.Regexp {
	if re, ok := reCache[pat]; ok {
		return re
	}
	if pat == "" {
		Fatal("preg: empty pattern")
	}
	d := pat[0]
	cl := map[byte]byte{'(': ')', '[': ']', '{': '}', '<': '>'}[d]
	if cl == 0 {
		cl = d
	}
	end := strings.LastIndexByte(pat, cl)
	if end <= 0 || strings.IndexByte("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789\\ \t\n", d) >= 0 {
		Fatal("preg: bad delimiter in %s", pat)
	}
	body, mods := pat[1:end], pat[end+1:]
	flags := ""
	dollarEndOnly := false
	for _, m := range mods {
		switch m {
		case 'i', 's', 'm':
			flags += string(m)
		case 'u':
		case 'D':
			dollarEndOnly = true
		default:
			Fatal("preg: modifier %c is not supported (%s)", m, pat)
		}
	}
	if bad := regexp.MustCompile(`\(\?[=!<]|\\[1-9]|\[\[:|\\[GKRhHvVX]|[*+?}]\+`); bad.MatchString(body) {
		Fatal("preg: syntax RE2 does not have: %s", pat)
	}
	if d != '/' {
		body = strings.ReplaceAll(body, "\\"+string(d), string(d))
	}
	// PCRE's $ (no m, no D) also matches before a final newline; \z is the very end in both
	if !strings.Contains(flags, "m") && !dollarEndOnly {
		var o strings.Builder
		inClass := false
		for k := 0; k < len(body); k++ {
			c := body[k]
			if c == '\\' && k+1 < len(body) {
				o.WriteByte(c)
				o.WriteByte(body[k+1])
				k++
				continue
			}
			if inClass {
				if c == ']' {
					inClass = false
				}
				o.WriteByte(c)
				continue
			}
			if c == '[' {
				inClass = true
				o.WriteByte(c)
				if k+1 < len(body) && body[k+1] == ']' {
					o.WriteByte(']')
					k++
				}
				continue
			}
			if c == '$' {
				o.WriteString(`(?:\n?\z)`)
			} else {
				o.WriteByte(c)
			}
		}
		body = o.String()
	}
	if flags != "" {
		body = "(?" + flags + ")" + body
	}
	re, err := regexp.Compile(body)
	if err != nil {
		Fatal("preg: %s: %v", pat, err)
	}
	reCache[pat] = re
	return re
}

// ------------------------------------------------------------------ version_compare (ext/standard/versioning.c, step for step)

func isDig(c byte) bool { return c >= '0' && c <= '9' }
func isAlnum(c byte) bool {
	return isDig(c) || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
}
func canonVersion(v string) string {
	if v == "" {
		return ""
	}
	q := []byte{v[0]}
	lp := v[0]
	isdig := func(x byte) bool { return isDig(x) && x != '.' }
	isndig := func(x byte) bool { return !isDig(x) && x != '.' }
	for i := 1; i < len(v); i++ {
		c := v[i]
		if c == '-' || c == '_' || c == '+' {
			if q[len(q)-1] != '.' {
				q = append(q, '.')
			}
		} else if (isndig(lp) && isdig(c)) || (isdig(lp) && isndig(c)) {
			if q[len(q)-1] != '.' {
				q = append(q, '.')
			}
			q = append(q, c)
		} else if !isAlnum(c) {
			if q[len(q)-1] != '.' {
				q = append(q, '.')
			}
		} else {
			q = append(q, c)
		}
		lp = c
	}
	return string(q)
}

var specialForms = []struct {
	n string
	o int
}{{"dev", 0}, {"alpha", 1}, {"a", 1}, {"beta", 2}, {"b", 2}, {"RC", 3}, {"rc", 3}, {"#", 4}, {"pl", 5}, {"p", 5}}

func special(a, b string) int {
	o := func(s string) int {
		for _, f := range specialForms {
			if strings.HasPrefix(s, f.n) {
				return f.o
			}
		}
		return -1
	}
	return sgn(float64(o(a) - o(b)))
}
func strtol(s string) int64 {
	m := regexp.MustCompile(`^[+-]?[0-9]+`).FindString(strings.TrimLeft(s, " \t\n\r\v\f"))
	n, _ := strconv.ParseInt(m, 10, 64)
	return n
}
func first(s string) byte {
	if s == "" {
		return 0
	}
	return s[0]
}
func vcmp(a, b string) int {
	if a == "" || b == "" {
		if a == "" && b == "" {
			return 0
		}
		if a != "" {
			return 1
		}
		return -1
	}
	A, B := a, b
	if a[0] != '#' {
		A = canonVersion(a)
	}
	if b[0] != '#' {
		B = canonVersion(b)
	}
	pa, pb := strings.Split(A, "."), strings.Split(B, ".")
	i := 0
	for ; i < len(pa) && i < len(pb); i++ {
		x, y := pa[i], pb[i]
		var r int
		switch {
		case isDig(first(x)) && isDig(first(y)):
			r = sgn(float64(strtol(x) - strtol(y)))
		case !isDig(first(x)) && !isDig(first(y)):
			r = special(x, y)
		case isDig(first(x)):
			r = special("#N#", y)
		default:
			r = special(x, "#N#")
		}
		if r != 0 {
			return r
		}
	}
	if i < len(pa) {
		if isDig(first(pa[i])) {
			return 1
		}
		return vcmp(strings.Join(pa[i:], "."), "#N#")
	}
	if i < len(pb) {
		if isDig(first(pb[i])) {
			return -1
		}
		return vcmp("#N#", strings.Join(pb[i:], "."))
	}
	return 0
}

// VersionCompare: version_compare($a, $b) (op == "") or with an operator.
func VersionCompare(a, b, op string) Value {
	r := vcmp(a, b)
	switch op {
	case "":
		return int64(r)
	case "<", "lt":
		return r == -1
	case "<=", "le":
		return r != 1
	case ">", "gt":
		return r == 1
	case ">=", "ge":
		return r != -1
	case "==", "eq":
		return r == 0
	case "!=", "<>", "ne":
		return r != 0
	}
	Fatal("version_compare(): bad operator %s", op)
	return nil
}

// Round is PHP's round(): pre-rounds away the float noise, then half away from zero.
func Round(v float64, places int) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) || v == 0 {
		return v
	}
	p := math.Pow(10, math.Abs(float64(places)))
	t := v * p
	if places < 0 {
		t = v / p
	}
	if math.Abs(t) >= 1e15 {
		return v
	}
	t, _ = strconv.ParseFloat(strconv.FormatFloat(t, 'g', 15, 64), 64)
	var r float64
	if t >= 0 {
		r = math.Floor(t + 0.5)
	} else {
		r = math.Ceil(t - 0.5)
	}
	if places >= 0 {
		return r / p
	}
	return r * p
}

// HTMLSpecialChars: ENT_QUOTES | ENT_SUBSTITUTE, UTF-8 (bad bytes → U+FFFD).
func HTMLSpecialChars(s string) string {
	if !utf8.ValidString(s) {
		s = strings.ToValidUTF8(s, "�")
	}
	if !strings.ContainsAny(s, "&<>\"'") {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		switch c := s[i]; c {
		case '&':
			b.WriteString("&amp;")
		case '<':
			b.WriteString("&lt;")
		case '>':
			b.WriteString("&gt;")
		case '"':
			b.WriteString("&quot;")
		case '\'':
			b.WriteString("&#039;")
		default:
			b.WriteByte(c)
		}
	}
	return b.String()
}
