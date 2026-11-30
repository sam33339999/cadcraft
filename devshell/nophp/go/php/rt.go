// SPDX-License-Identifier: Apache-2.0

package php

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// ------------------------------------------------------------------ the running script (one per process, as php)

var (
	out      = []*strings.Builder{{}}
	direct   strings.Builder
	StderrB  strings.Builder
	silence  int
	Globals  = NewScope()
	SG       = NewScope() // superglobals: _GET, _COOKIE, _SERVER, _ENV
	Fns      = map[string]Fn{}
	Classes  = map[string]*Class{}
	Consts   = map[string]Value{}
	included = map[string]bool{}
	// Natives: basename → loader of a hand-ported PHP file (stubs.php, Lang.php; shell.go)
	Natives = map[string]func(file string){}
	// Templates: the converted files (tpl/, written by inc2go), by their path in the repo
	Templates = map[string]*Template{}
)

type Fn func(args []Value) Value

type Class struct {
	Consts  map[string]Value
	Props   map[string]Value
	Methods map[string]Fn
}

type Template struct {
	Rel  string
	Hash string
	Fn   func(s *Scope, file string) Value
}

// Register is called by each converted file (tpl/*.go).
func Register(rel, hash string, fn func(s *Scope, file string) Value) {
	Templates[rel] = &Template{rel, hash, fn}
}

func init() {
	for _, n := range []string{"_GET", "_COOKIE", "_SERVER", "_ENV"} {
		SG.Set(n, NewArray())
	}
}

// Output: what the script printed (exit() and fatal errors included).
func Output() string {
	var b strings.Builder
	b.WriteString(direct.String())
	for _, o := range out {
		b.WriteString(o.String())
	}
	return b.String()
}

func Echo(v Value) {
	if s, ok := v.(string); ok {
		out[len(out)-1].WriteString(s)
		return
	}
	out[len(out)-1].WriteString(ToStr(v))
}

// Warn prints a PHP warning as the php command line does (display_errors on, no HTML): into the page, where it happened.
func Warn(msg, where string) { WarnKind("Warning", msg, where) }
func WarnKind(kind, msg, where string) {
	if silence > 0 {
		return
	}
	file, line := "Unknown", "0"
	if i := strings.LastIndexByte(where, ':'); i >= 0 {
		file, line = where[:i], where[i+1:]
	}
	Echo("\n" + kind + ": " + msg + " in " + file + " on line " + line + "\n")
}

func Silenced(f func() Value) Value {
	silence++
	defer func() { silence-- }()
	return f()
}

// ------------------------------------------------------------------ variables

type Cell struct{ V Value }
type Scope struct{ m map[string]*Cell }

func NewScope() *Scope { return &Scope{m: map[string]*Cell{}} }
func (s *Scope) Get(n string) (Value, bool) {
	if c, ok := s.m[n]; ok {
		return c.V, true
	}
	return nil, false
}
func (s *Scope) Set(n string, v Value) Value {
	if c, ok := s.m[n]; ok {
		c.V = v
	} else {
		s.m[n] = &Cell{v}
	}
	return v
}
func (s *Scope) Unset(n string) { delete(s.m, n) }

// BindGlobal is `global $x` in a function: the local name is the global's cell.
func (s *Scope) BindGlobal(n string) {
	c, ok := Globals.m[n]
	if !ok {
		c = &Cell{}
		Globals.m[n] = c
	}
	s.m[n] = c
}

// Snapshot: a copy of every variable (an arrow function's by-value capture).
func (s *Scope) Snapshot() *Scope {
	r := NewScope()
	for k, c := range s.m {
		r.m[k] = &Cell{c.V}
	}
	return r
}

// With: a new scope holding these variables (a closure's use (…)).
func With(vars map[string]Value) *Scope {
	r := NewScope()
	for k, v := range vars {
		r.m[k] = &Cell{v}
	}
	return r
}

// Rv reads $x; PHP warns on an undefined one and gives null.
func Rv(s *Scope, n, where string) Value {
	if c, ok := s.m[n]; ok {
		return c.V
	}
	Warn("Undefined variable $"+n, where)
	return nil
}

// Vq reads $x inside isset() / ?? / empty(): no warning.
func Vq(s *Scope, n string) Value {
	if c, ok := s.m[n]; ok {
		return c.V
	}
	return nil
}

func keyText(k Key) string {
	if k.Str {
		return `"` + k.S + `"`
	}
	return strconv.FormatInt(k.I, 10)
}

// Idx is $a[$k].
func Idx(base, key Value, where string) Value {
	switch b := base.(type) {
	case *Array:
		k := NormKey(key)
		if v, ok := b.GetKey(k); ok {
			return v
		}
		Warn("Undefined array key "+keyText(k), where)
		return nil
	case string:
		i := ToInt(key)
		j := i
		if i < 0 {
			j = int64(len(b)) + i
		}
		if j < 0 || j >= int64(len(b)) {
			Warn("Uninitialized string offset "+strconv.FormatInt(i, 10), where)
			return ""
		}
		return b[j : j+1]
	case nil:
		Warn("Trying to access array offset on null", where)
		return nil
	case *Obj:
		Fatal("Cannot use object of type stdClass as array")
	}
	Warn("Trying to access array offset on "+TypeName(base), where)
	return nil
}

// Idxq is $a[$k] inside isset() / ?? / empty(): no warning.
func Idxq(base, key Value) Value {
	switch b := base.(type) {
	case *Array:
		v, _ := b.Get(key)
		return v
	case string:
		i := ToInt(key)
		if i < 0 {
			i += int64(len(b))
		}
		if i >= 0 && i < int64(len(b)) {
			return b[i : i+1]
		}
	}
	return nil
}

type appendT struct{}

// Append is the key of $a[] = …
var Append = &appendT{}

// SetPath: $a[k1][k2]… = v → a new array at each level (a copy, never the one another variable holds).
func SetPath(base Value, keys []Value, v Value, where string) Value {
	if len(keys) == 0 {
		return v
	}
	var a *Array
	switch b := base.(type) {
	case *Array:
		a = b.Clone()
	case nil:
		a = NewArray()
	case string:
		if b != "" {
			Fatal("Cannot use a scalar value as an array")
		}
		a = NewArray()
	case bool:
		if b {
			Fatal("Cannot use a scalar value as an array")
		}
		WarnKind("Deprecated", "Automatic conversion of false to array is deprecated", where)
		a = NewArray()
	default:
		Fatal("Cannot use a scalar value as an array (%s)", TypeName(base))
	}
	k, rest := keys[0], keys[1:]
	if k == Append {
		a.Push(SetPath(nil, rest, v, where))
	} else {
		old, _ := a.Get(k)
		a.Set(k, SetPath(old, rest, v, where))
	}
	return a
}
func AssignPath(s *Scope, n string, keys []Value, v Value, where string) Value {
	old, _ := s.Get(n)
	s.Set(n, SetPath(old, keys, v, where))
	return v
}
func UnsetPath(s *Scope, n string, keys []Value) {
	var walk func(base Value, ks []Value) Value
	walk = func(base Value, ks []Value) Value {
		b, ok := base.(*Array)
		if !ok {
			return base
		}
		a := b.Clone()
		if len(ks) == 1 {
			a.Delete(ks[0])
		} else if v, ok := a.Get(ks[0]); ok {
			a.Set(ks[0], walk(v, ks[1:]))
		}
		return a
	}
	if v, ok := s.Get(n); ok {
		s.Set(n, walk(v, keys))
	}
}
func IncDec(s *Scope, n string, d int64, post bool, where string) Value {
	old := Rv(s, n, where)
	var nv Value
	if old == nil {
		if d > 0 {
			nv = int64(1)
		}
	} else {
		nv = Add(old, d)
	}
	s.Set(n, nv)
	if post {
		return old
	}
	return nv
}

type KV struct {
	K Value
	V Value
}

// Iter: foreach over a snapshot (PHP's by-value foreach).
func Iter(v Value, where string) []KV {
	var a *Array
	switch x := v.(type) {
	case *Array:
		a = x
	case *Obj:
		a = x.A
	default:
		Warn("foreach() argument must be of type array|object, "+TypeName(v)+" given", where)
		return nil
	}
	r := make([]KV, len(a.keys))
	for i, k := range a.keys {
		r[i] = KV{k.Value(), a.vals[i]}
	}
	return r
}

// Item is one entry of an array literal: Kind 0 = no key, 1 = key, 2 = ...spread.
type Item struct {
	Kind int
	K, V Value
}

func Arr(items ...Item) *Array {
	a := NewArray()
	for _, it := range items {
		switch it.Kind {
		case 0:
			a.Push(it.V)
		case 1:
			a.Set(it.K, it.V)
		case 2:
			for _, kv := range Iter(it.V, "") {
				if _, isInt := kv.K.(int64); isInt {
					a.Push(kv.V)
				} else {
					a.Set(kv.K, kv.V)
				}
			}
		}
	}
	return a
}

// ------------------------------------------------------------------ calls, classes, constants

func Call(name string, args []Value, where string) Value {
	fn, ok := Fns[strings.ToLower(name)]
	if !ok {
		Fatal("Call to undefined function %s() (%s)", name, where)
	}
	return fn(args)
}
func CallV(c Value, args []Value, where string) Value {
	switch f := c.(type) {
	case *Closure:
		return f.Fn(args)
	case string:
		return Call(f, args, where)
	case *Array:
		if f.Len() == 2 {
			return SCall(ToStr(f.vals[0]), ToStr(f.vals[1]), args, where)
		}
	}
	Fatal("Value not callable (%s)", where)
	return nil
}
func cls(n, where string) *Class {
	c, ok := Classes[n]
	if !ok {
		Fatal(`Class "%s" not found (%s)`, n, where)
	}
	return c
}
func SCall(c, m string, args []Value, where string) Value {
	fn, ok := cls(c, where).Methods[m]
	if !ok {
		Fatal("Call to undefined method %s::%s() (%s)", c, m, where)
	}
	return fn(args)
}
func CConst(c, n, where string) Value {
	if n == "class" {
		return c
	}
	v, ok := cls(c, where).Consts[n]
	if !ok {
		Fatal("Undefined constant %s::%s (%s)", c, n, where)
	}
	return v
}
func SProp(c, n, where string) Value {
	v, ok := cls(c, where).Props[n]
	if !ok {
		Fatal("Access to undeclared static property %s::$%s (%s)", c, n, where)
	}
	return v
}
func SetSProp(c, n string, v Value, where string) Value {
	k := cls(c, where)
	if _, ok := k.Props[n]; !ok {
		Fatal("Access to undeclared static property %s::$%s (%s)", c, n, where)
	}
	k.Props[n] = v
	return v
}
func Constant(n, where string) Value {
	v, ok := Consts[n]
	if !ok {
		Fatal(`Undefined constant "%s" (%s)`, n, where)
	}
	return v
}
func NewClosure(fn func(args []Value) Value) *Closure { return &Closure{fn} }
func DefFn(name string, fn Fn, where string) {
	k := strings.ToLower(name)
	if _, ok := Fns[k]; ok {
		Fatal("Cannot redeclare %s() (%s)", name, where)
	}
	Fns[k] = fn
}
func Arg(a []Value, i int, where string) Value {
	if i < len(a) {
		return a[i]
	}
	Fatal("Too few arguments: argument #%d is missing (%s)", i+1, where)
	return nil
}
func DoExit(v Value) Value {
	if s, ok := v.(string); ok {
		Echo(s)
		panic(Exit{0})
	}
	if v == nil {
		panic(Exit{0})
	}
	panic(Exit{int(ToInt(v))})
}
func Spread(v Value) []Value {
	var r []Value
	for _, kv := range Iter(v, "") {
		r = append(r, kv.V)
	}
	return r
}

// ------------------------------------------------------------------ require / include

// AllowChanged: run a converted template even when its PHP file has changed since (NOPHP_ALLOW_CHANGED=1).
var AllowChanged = os.Getenv("NOPHP_ALLOW_CHANGED") == "1"

// Include: a hand-ported file (Natives) or a converted template. The PHP file must be there and be the one that was
// converted (its sha256), else the page stops: "run go generate".
func Include(p Value, s *Scope, once bool, where string) Value {
	file := ToStr(p)
	abs, _ := filepath.Abs(file)
	if once && included[abs] {
		return true
	}
	if nat, ok := Natives[filepath.Base(abs)]; ok {
		included[abs] = true
		nat(abs)
		return true
	}
	src, err := os.ReadFile(abs)
	if err != nil {
		Fatal("Failed opening required '%s' (%s)", file, where)
	}
	included[abs] = true
	t := findTemplate(abs)
	if t == nil {
		Fatal("%s was not converted (add it to cmd/inc2go's list, then go generate ./... and go build)", abs)
	}
	sum := sha256.Sum256(src)
	if hex.EncodeToString(sum[:]) != t.Hash && !AllowChanged {
		Fatal("%s changed since it was converted: run `go generate ./...` in devshell/nophp/go and build again (NOPHP_ALLOW_CHANGED=1 runs the old conversion)", abs)
	}
	r := t.Fn(s, abs)
	if r == nil {
		return int64(1)
	}
	return r
}

// findTemplate: the converted file whose repo path is the longest tail of abs (the edition renders from a staged copy).
func findTemplate(abs string) *Template {
	abs = filepath.ToSlash(abs)
	var best *Template
	for rel, t := range Templates {
		if strings.HasSuffix(abs, "/"+rel) && (best == nil || len(rel) > len(best.Rel)) {
			best = t
		}
	}
	return best
}

// TemplateNames: the converted files, sorted.
func TemplateNames() []string {
	var r []string
	for k := range Templates {
		r = append(r, k)
	}
	sort.Strings(r)
	return r
}

// Dirname is __DIR__ of a converted file.
func Dirname(file string) string { return filepath.Dir(file) }
