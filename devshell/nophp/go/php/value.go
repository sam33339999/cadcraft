// SPDX-License-Identifier: Apache-2.0

// Package php holds the PHP values and functions the converted templates run on (docs/nophp.md). Not a PHP: only
// what render.php and the .inc files use, with PHP's own results. Anything else fails loudly.
//
// Values: nil, bool, int64, float64, string (bytes, as PHP's), *Array (never changed in place once a variable holds
// it: every write makes a new one, which gives PHP's copy-on-assign), *Obj (stdClass), *Closure.
package php

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
)

type Value = any

// Error is a PHP fatal error; Exit is exit().
type Error struct{ Msg string }

func (e *Error) Error() string { return e.Msg }

type Exit struct{ Code int }

func Fatal(format string, a ...any) { panic(&Error{fmt.Sprintf(format, a...)}) }

// ------------------------------------------------------------------ arrays

type Key struct {
	S   string
	I   int64
	Str bool
}

func (k Key) Value() Value {
	if k.Str {
		return k.S
	}
	return k.I
}
func (k Key) String() string {
	if k.Str {
		return k.S
	}
	return strconv.FormatInt(k.I, 10)
}

type Array struct {
	keys []Key
	vals []Value
	pos  map[Key]int
	next int64
}

type Obj struct{ A *Array }

type Closure struct{ Fn func(args []Value) Value }

func NewArray() *Array { return &Array{pos: map[Key]int{}} }

func List(vs ...Value) *Array {
	a := NewArray()
	for _, v := range vs {
		a.Push(v)
	}
	return a
}

// Assoc("k", v, "k2", v2…) — keys in order.
func Assoc(kv ...Value) *Array {
	a := NewArray()
	for i := 0; i+1 < len(kv); i += 2 {
		a.Set(kv[i], kv[i+1])
	}
	return a
}

var intKey = regexp.MustCompile(`^(0|-?[1-9][0-9]*)$`)

// NormKey: PHP's array key rules ("12" → 12, true → 1, null → "", 1.7 → 1).
func NormKey(k Value) Key {
	switch v := k.(type) {
	case string:
		if intKey.MatchString(v) {
			if n, err := strconv.ParseInt(v, 10, 64); err == nil {
				return Key{I: n}
			}
		}
		return Key{S: v, Str: true}
	case int64:
		return Key{I: v}
	case int:
		return Key{I: int64(v)}
	case float64:
		return Key{I: int64(v)}
	case bool:
		if v {
			return Key{I: 1}
		}
		return Key{I: 0}
	case nil:
		return Key{S: "", Str: true}
	}
	Fatal("Illegal offset type: %s", TypeName(k))
	return Key{}
}

func (a *Array) Len() int { return len(a.keys) }
func (a *Array) GetKey(k Key) (Value, bool) {
	if i, ok := a.pos[k]; ok {
		return a.vals[i], true
	}
	return nil, false
}
func (a *Array) Get(k Value) (Value, bool) { return a.GetKey(NormKey(k)) }

// Lookup: the value, or nil when the key is missing.
func (a *Array) Lookup(k Value) Value { v, _ := a.Get(k); return v }
func (a *Array) Has(k Value) bool     { _, ok := a.Get(k); return ok }
func (a *Array) SetKey(k Key, v Value) *Array {
	if i, ok := a.pos[k]; ok {
		a.vals[i] = v
	} else {
		a.pos[k] = len(a.keys)
		a.keys = append(a.keys, k)
		a.vals = append(a.vals, v)
	}
	if !k.Str && k.I >= a.next {
		a.next = k.I + 1
	}
	return a
}
func (a *Array) Set(k Value, v Value) *Array { return a.SetKey(NormKey(k), v) }
func (a *Array) Push(v Value) *Array        { return a.SetKey(Key{I: a.next}, v) }
func (a *Array) Delete(k Value) {
	kk := NormKey(k)
	i, ok := a.pos[kk]
	if !ok {
		return
	}
	a.keys = append(a.keys[:i:i], a.keys[i+1:]...)
	a.vals = append(a.vals[:i:i], a.vals[i+1:]...)
	a.pos = make(map[Key]int, len(a.keys))
	for j, k := range a.keys {
		a.pos[k] = j
	}
}
func (a *Array) Clone() *Array {
	b := &Array{keys: append([]Key(nil), a.keys...), vals: append([]Value(nil), a.vals...), pos: make(map[Key]int, len(a.keys)), next: a.next}
	for k, i := range a.pos {
		b.pos[k] = i
	}
	return b
}
func (a *Array) Keys() []Key     { return a.keys }
func (a *Array) Values() []Value { return a.vals }
func (a *Array) IsList() bool {
	for i, k := range a.keys {
		if k.Str || k.I != int64(i) {
			return false
		}
	}
	return true
}

// ------------------------------------------------------------------ types and conversions

func TypeName(v Value) string {
	switch v.(type) {
	case nil:
		return "null"
	case bool:
		return "bool"
	case int64:
		return "int"
	case float64:
		return "float"
	case string:
		return "string"
	case *Array:
		return "array"
	case *Closure:
		return "Closure"
	case *Obj:
		return "stdClass"
	}
	return fmt.Sprintf("%T", v)
}

var numericRe = regexp.MustCompile(`^[ \t\n\r\v\f]*[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?[ \t\n\r\v\f]*$`)
var leadingRe = regexp.MustCompile(`^[ \t\n\r\v\f]*[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?`)
var intRe = regexp.MustCompile(`^[+-]?[0-9]+$`)

func IsNumericStr(s string) bool { return numericRe.MatchString(s) }

func strNum(s string, leading bool) Value {
	var m string
	if leading {
		m = leadingRe.FindString(s)
	} else if numericRe.MatchString(s) {
		m = s
	}
	t := strings.TrimSpace(m)
	if t == "" {
		return int64(0)
	}
	if intRe.MatchString(t) {
		if n, err := strconv.ParseInt(t, 10, 64); err == nil {
			return n
		}
	}
	f, _ := strconv.ParseFloat(t, 64)
	return f
}

// ToNum: int64 or float64.
func ToNum(v Value) Value {
	switch x := v.(type) {
	case nil:
		return int64(0)
	case bool:
		if x {
			return int64(1)
		}
		return int64(0)
	case int64, float64:
		return x
	case string:
		return strNum(x, true)
	}
	Fatal("Unsupported operand types: %s", TypeName(v))
	return nil
}
func ToInt(v Value) int64 {
	switch x := v.(type) {
	case int64:
		return x
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return 0
		}
		return int64(x)
	case string:
		return ToInt(strNum(x, true))
	case *Array:
		if x.Len() > 0 {
			return 1
		}
		return 0
	case bool:
		if x {
			return 1
		}
	}
	return 0
}
func ToFloat(v Value) float64 {
	switch x := ToNum(v).(type) {
	case int64:
		return float64(x)
	case float64:
		return x
	}
	return 0
}
func ToBool(v Value) bool {
	switch x := v.(type) {
	case nil:
		return false
	case bool:
		return x
	case int64:
		return x != 0
	case float64:
		return x != 0
	case string:
		return x != "" && x != "0"
	case *Array:
		return x.Len() > 0
	}
	return true
}
func ToStr(v Value) string {
	switch x := v.(type) {
	case string:
		return x
	case nil:
		return ""
	case bool:
		if x {
			return "1"
		}
		return ""
	case int64:
		return strconv.FormatInt(x, 10)
	case float64:
		return Gcvt(x, 14, 'E')
	case *Array:
		Warn("Array to string conversion", "")
		return "Array"
	}
	Fatal("Object of class %s could not be converted to string", TypeName(v))
	return ""
}
func ToArr(v Value) *Array {
	switch x := v.(type) {
	case *Array:
		return x
	case nil:
		return NewArray()
	case *Obj:
		return x.A
	}
	return List(v)
}
func ToObj(v Value) *Obj {
	switch x := v.(type) {
	case *Obj:
		return x
	case *Array:
		return &Obj{x}
	case nil:
		return &Obj{NewArray()}
	}
	return &Obj{Assoc("scalar", v)}
}

// Gcvt is PHP's float printing (zend_gcvt / php_gcvt): `precision` significant digits (14 for echo; -1 = the
// shortest that reads back, as json_encode with serialize_precision = -1), fixed unless the exponent is below -4 or
// past the digits.
func Gcvt(v float64, precision int, expChar byte) string {
	if math.IsNaN(v) {
		return "NAN"
	}
	if math.IsInf(v, 0) {
		if v > 0 {
			return "INF"
		}
		return "-INF"
	}
	if v == 0 {
		if math.Signbit(v) {
			return "-0"
		}
		return "0"
	}
	ndigit := precision
	var s string
	if precision < 0 {
		ndigit = 17
		s = strconv.FormatFloat(math.Abs(v), 'e', -1, 64)
	} else {
		s = strconv.FormatFloat(math.Abs(v), 'e', precision-1, 64)
	}
	e := strings.IndexByte(s, 'e')
	digits := strings.TrimRight(strings.Replace(s[:e], ".", "", 1), "0")
	if digits == "" {
		digits = "0"
	}
	exp, _ := strconv.Atoi(s[e+1:])
	decpt := exp + 1
	sign := ""
	if v < 0 {
		sign = "-"
	}
	if (decpt < 0 && decpt < -3) || (decpt >= 0 && decpt > ndigit) {
		x := decpt - 1
		m := digits[:1] + "." + digits[1:]
		if len(digits) == 1 {
			m = digits + ".0"
		}
		es := "+"
		if x < 0 {
			es = "-"
			x = -x
		}
		return sign + m + string(expChar) + es + strconv.Itoa(x)
	}
	if decpt <= 0 {
		return sign + "0." + strings.Repeat("0", -decpt) + digits
	}
	if len(digits) <= decpt {
		return sign + digits + strings.Repeat("0", decpt-len(digits))
	}
	return sign + digits[:decpt] + "." + digits[decpt:]
}

// ------------------------------------------------------------------ operators

func StrictEq(a, b Value) bool {
	switch x := a.(type) {
	case nil:
		return b == nil
	case bool:
		y, ok := b.(bool)
		return ok && x == y
	case int64:
		y, ok := b.(int64)
		return ok && x == y
	case float64:
		y, ok := b.(float64)
		return ok && x == y
	case string:
		y, ok := b.(string)
		return ok && x == y
	case *Array:
		y, ok := b.(*Array)
		if !ok || x.Len() != y.Len() {
			return false
		}
		for i, k := range x.keys {
			if y.keys[i] != k || !StrictEq(x.vals[i], y.vals[i]) {
				return false
			}
		}
		return true
	}
	return a == b
}

func sgn(f float64) int {
	if f < 0 {
		return -1
	}
	if f > 0 {
		return 1
	}
	return 0
}
func numF(v Value) float64 {
	if i, ok := v.(int64); ok {
		return float64(i)
	}
	return v.(float64)
}
func cmpNum(a, b Value) int {
	if x, ok := a.(int64); ok {
		if y, ok := b.(int64); ok {
			if x < y {
				return -1
			}
			if x > y {
				return 1
			}
			return 0
		}
	}
	return sgn(numF(a) - numF(b))
}
func isNum(v Value) bool { _, i := v.(int64); _, f := v.(float64); return i || f }

// Cmp is PHP 8's loose comparison (<0, 0, >0).
func Cmp(a, b Value) int {
	as, aok := a.(string)
	bs, bok := b.(string)
	if aok && bok {
		if IsNumericStr(as) && IsNumericStr(bs) {
			return cmpNum(strNum(as, false), strNum(bs, false))
		}
		return strings.Compare(as, bs)
	}
	_, ab := a.(bool)
	_, bb := b.(bool)
	if ab || bb || a == nil || b == nil {
		if a == nil && bok {
			return strings.Compare("", bs)
		}
		if b == nil && aok {
			return strings.Compare(as, "")
		}
		x, y := 0, 0
		if ToBool(a) {
			x = 1
		}
		if ToBool(b) {
			y = 1
		}
		return x - y
	}
	aa, aArr := a.(*Array)
	ba, bArr := b.(*Array)
	if aArr && bArr {
		if aa.Len() != ba.Len() {
			return sgn(float64(aa.Len() - ba.Len()))
		}
		for i, k := range aa.keys {
			v, ok := ba.GetKey(k)
			if !ok {
				return 1
			}
			if c := Cmp(aa.vals[i], v); c != 0 {
				return c
			}
		}
		return 0
	}
	if aArr {
		return 1
	}
	if bArr {
		return -1
	}
	if isNum(a) && isNum(b) {
		return cmpNum(a, b)
	}
	if isNum(a) && bok {
		if IsNumericStr(bs) {
			return cmpNum(a, strNum(bs, false))
		}
		return strings.Compare(ToStr(a), bs)
	}
	if aok && isNum(b) {
		if IsNumericStr(as) {
			return cmpNum(strNum(as, false), b)
		}
		return strings.Compare(as, ToStr(b))
	}
	Fatal("cannot compare %s with %s", TypeName(a), TypeName(b))
	return 0
}
func LooseEq(a, b Value) bool { return Cmp(a, b) == 0 }

func arith(a, b Value, op byte) Value {
	x, y := ToNum(a), ToNum(b)
	xi, xok := x.(int64)
	yi, yok := y.(int64)
	if xok && yok {
		switch op {
		case '+':
			if r := xi + yi; (r > xi) == (yi > 0) {
				return r
			}
		case '-':
			if r := xi - yi; (r < xi) == (yi > 0) {
				return r
			}
		case '*':
			if xi == 0 || yi == 0 {
				return int64(0)
			}
			if r := xi * yi; r/yi == xi && !(xi == -1 && yi == math.MinInt64) && !(yi == -1 && xi == math.MinInt64) {
				return r
			}
		case '/':
			if yi == 0 {
				Fatal("Division by zero")
			}
			if xi%yi == 0 {
				return xi / yi
			}
			return float64(xi) / float64(yi)
		}
	}
	p, q := numF(x), numF(y)
	switch op {
	case '+':
		return p + q
	case '-':
		return p - q
	case '*':
		return p * q
	}
	if q == 0 {
		Fatal("Division by zero")
	}
	return p / q
}

// Add is + : the union of two arrays (the left's keys win), else a number.
func Add(a, b Value) Value {
	if x, ok := a.(*Array); ok {
		if y, ok := b.(*Array); ok {
			r := x.Clone()
			for i, k := range y.keys {
				if _, has := r.pos[k]; !has {
					r.SetKey(k, y.vals[i])
				}
			}
			return r
		}
	}
	return arith(a, b, '+')
}
func Sub(a, b Value) Value { return arith(a, b, '-') }
func Mul(a, b Value) Value { return arith(a, b, '*') }
func Div(a, b Value) Value { return arith(a, b, '/') }
func Mod(a, b Value) Value {
	y := ToInt(b)
	if y == 0 {
		Fatal("Modulo by zero")
	}
	return ToInt(a) % y
}
// Bit: | & ^ << >> ~ on ints.
func Bit(op string, a, b Value) Value {
	x, y := ToInt(a), ToInt(b)
	switch op {
	case "|":
		return x | y
	case "&":
		return x & y
	case "^":
		return x ^ y
	case "<<":
		return x << uint64(y)
	case ">>":
		return x >> uint64(y)
	}
	return ^x
}
func Pow(a, b Value) Value {
	x, y := ToNum(a), ToNum(b)
	if xi, ok := x.(int64); ok {
		if yi, ok := y.(int64); ok && yi >= 0 {
			r := math.Pow(float64(xi), float64(yi))
			if math.Abs(r) < 1<<53 {
				return int64(r)
			}
			return r
		}
	}
	return math.Pow(numF(x), numF(y))
}
func Neg(a Value) Value {
	switch x := ToNum(a).(type) {
	case int64:
		return -x
	case float64:
		return -x
	}
	return nil
}
func Cat(a, b Value) Value { return ToStr(a) + ToStr(b) }
