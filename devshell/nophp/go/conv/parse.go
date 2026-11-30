// SPDX-License-Identifier: Apache-2.0

// Package conv turns PHP templates (render.php, ui.inc, settings.inc, app-settings.inc, app-splash.inc) into Go, by
// machine (docs/nophp.md). A lexer that cuts the file as PHP does (inline HTML, <?php, <?= = echo, ?> = ";" and eats
// one newline after it), a parser for the part of PHP these files use, and a writer (gen.go) that turns each statement
// into Go calling package php. Whatever is outside that part stops the conversion with the file and the line — it never
// guesses. The same steps as devshell/nophp/node/inc2js.mjs.
package conv

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
)

type Error struct{ Msg string }

func (e *Error) Error() string { return e.Msg }

func fail(file string, line int, f string, a ...any) {
	panic(&Error{fmt.Sprintf("%s:%d: %s", file, line, fmt.Sprintf(f, a...))})
}

// ------------------------------------------------------------------ lexer

type Tok struct {
	T     string // html var id num str tpl op cast eof
	V     string
	Num   float64
	Int   int64
	Float bool
	Parts []Part
	Line  int
}

type Part struct {
	S string
	E *Node
}

var ops = []string{"===", "!==", "<=>", "**=", "...", "??=", "<<=", ">>=", "?->", "==", "!=", "<>", "<=", ">=", "&&", "||", "??", "->", "=>", "::",
	"++", "--", "+=", "-=", "*=", "/=", ".=", "%=", "|=", "&=", "^=", "**", "<<", ">>",
	"+", "-", "*", "/", "%", "=", "<", ">", "!", ".", ",", ";", ":", "?", "(", ")", "[", "]", "{", "}", "@", "&", "|", "^", "~"}

var (
	castRe = regexp.MustCompile(`(?i)^\(\s*(int|integer|float|double|string|bool|boolean|array|object)\s*\)`)
	idRe   = regexp.MustCompile(`^\\?[A-Za-z_\x80-\x{10FFFF}][A-Za-z0-9_\x80-\x{10FFFF}]*(\\[A-Za-z_\x80-\x{10FFFF}][A-Za-z0-9_\x80-\x{10FFFF}]*)*`)
	numRe  = regexp.MustCompile(`^(0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|([0-9][0-9_]*)?\.[0-9][0-9_]*([eE][+-]?[0-9]+)?|[0-9][0-9_]*\.?[0-9]*([eE][+-]?[0-9]+)?)`)
	openRe = regexp.MustCompile(`(?i)^<\?php(\s|$)`)
)

func isSpace(c byte) bool { return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\v' || c == '\f' }

func Lex(src, file string) []Tok {
	var toks []Tok
	i, line := 0, 1
	push := func(t Tok) { t.Line = line; toks = append(toks, t) }
	adv := func(n int) {
		line += strings.Count(src[i:i+n], "\n")
		i += n
	}
	for i < len(src) {
		j := i
		for {
			k := strings.Index(src[j:], "<?")
			if k < 0 {
				j = len(src)
				break
			}
			j += k
			if strings.HasPrefix(src[j:], "<?=") || openRe.MatchString(src[j:]) {
				break
			}
			j += 2 // short_open_tag is off: "<?" alone is text
		}
		if j > i {
			push(Tok{T: "html", V: src[i:j]})
			adv(j - i)
		}
		if i >= len(src) {
			break
		}
		if strings.HasPrefix(src[i:], "<?=") {
			adv(3)
			push(Tok{T: "id", V: "echo"})
		} else {
			adv(5)
			if strings.HasPrefix(src[i:], "\r\n") {
				adv(2)
			} else if i < len(src) && isSpace(src[i]) {
				adv(1)
			}
		}
		for {
			if i >= len(src) {
				return append(toks, Tok{T: "eof", Line: line})
			}
			c := src[i]
			if c == '\n' || c == ' ' || c == '\t' || c == '\r' {
				adv(1)
				continue
			}
			if strings.HasPrefix(src[i:], "?>") {
				adv(2)
				push(Tok{T: "op", V: ";"})
				if strings.HasPrefix(src[i:], "\n") {
					adv(1)
				} else if strings.HasPrefix(src[i:], "\r\n") {
					adv(2)
				}
				break
			}
			if (c == '#' && !strings.HasPrefix(src[i:], "#[")) || strings.HasPrefix(src[i:], "//") {
				k := i
				for k < len(src) && src[k] != '\n' && !strings.HasPrefix(src[k:], "?>") {
					k++
				}
				adv(k - i)
				continue
			}
			if strings.HasPrefix(src[i:], "/*") {
				k := strings.Index(src[i+2:], "*/")
				if k < 0 {
					fail(file, line, "unclosed comment")
				}
				adv(k + 4)
				continue
			}
			if c == '$' && i+1 < len(src) && (src[i+1] == '_' || src[i+1] >= 0x80 || (src[i+1]|32 >= 'a' && src[i+1]|32 <= 'z')) {
				m := idRe.FindString(src[i+1:])
				push(Tok{T: "var", V: m})
				adv(1 + len(m))
				continue
			}
			if c == '\'' {
				k := i + 1
				var v strings.Builder
				for {
					if k >= len(src) {
						fail(file, line, "unclosed string")
					}
					if src[k] == '\\' && k+1 < len(src) && (src[k+1] == '\'' || src[k+1] == '\\') {
						v.WriteByte(src[k+1])
						k += 2
						continue
					}
					if src[k] == '\'' {
						break
					}
					v.WriteByte(src[k])
					k++
				}
				push(Tok{T: "str", V: v.String()})
				adv(k + 1 - i)
				continue
			}
			if c == '"' {
				parts, end := dquote(src, i+1, file, line)
				push(Tok{T: "tpl", Parts: parts})
				adv(end - i)
				continue
			}
			if strings.HasPrefix(src[i:], "<<<") {
				fail(file, line, "heredoc is not supported")
			}
			if c == '(' {
				if m := castRe.FindStringSubmatch(src[i:min(len(src), i+20)]); m != nil {
					push(Tok{T: "cast", V: strings.ToLower(m[1])})
					adv(len(m[0]))
					continue
				}
			}
			if (c >= '0' && c <= '9') || (c == '.' && i+1 < len(src) && src[i+1] >= '0' && src[i+1] <= '9') {
				m := numRe.FindString(src[i:])
				t := strings.ReplaceAll(m, "_", "")
				tok := Tok{T: "num"}
				var n int64
				var err error
				switch {
				case strings.HasPrefix(t, "0x") || strings.HasPrefix(t, "0X"):
					n, err = strconv.ParseInt(t[2:], 16, 64)
				case strings.HasPrefix(t, "0b") || strings.HasPrefix(t, "0B"):
					n, err = strconv.ParseInt(t[2:], 2, 64)
				case strings.HasPrefix(t, "0o") || strings.HasPrefix(t, "0O"):
					n, err = strconv.ParseInt(t[2:], 8, 64)
				case strings.ContainsAny(t, ".eE"):
					tok.Float = true
					tok.Num, _ = strconv.ParseFloat(t, 64)
				case len(t) > 1 && t[0] == '0':
					n, err = strconv.ParseInt(t, 8, 64)
				default:
					n, err = strconv.ParseInt(t, 10, 64)
				}
				if !tok.Float {
					if err != nil {
						tok.Float = true
						tok.Num, _ = strconv.ParseFloat(t, 64)
						if math.IsInf(tok.Num, 0) {
							fail(file, line, "number %s", t)
						}
					} else {
						tok.Int = n
					}
				}
				push(tok)
				adv(len(m))
				continue
			}
			if m := idRe.FindString(src[i:]); m != "" {
				push(Tok{T: "id", V: strings.TrimPrefix(m, `\`)})
				adv(len(m))
				continue
			}
			found := false
			for _, op := range ops {
				if strings.HasPrefix(src[i:], op) {
					push(Tok{T: "op", V: op})
					adv(len(op))
					found = true
					break
				}
			}
			if !found {
				fail(file, line, "unexpected character %q", c)
			}
		}
	}
	return append(toks, Tok{T: "eof", Line: line})
}

var simpleKey = regexp.MustCompile(`^[A-Za-z_]\w*$`)
var intText = regexp.MustCompile(`^-?\d+$`)
var varText = regexp.MustCompile(`^\$[A-Za-z_]\w*$`)

// dquote: a "double-quoted" string — its text and $var / {$expr} parts.
func dquote(src string, i int, file string, line int) ([]Part, int) {
	var parts []Part
	var s strings.Builder
	flush := func() {
		if s.Len() > 0 {
			parts = append(parts, Part{S: s.String()})
			s.Reset()
		}
	}
	for {
		if i >= len(src) {
			fail(file, line, "unclosed string")
		}
		c := src[i]
		if c == '"' {
			i++
			break
		}
		if c == '\\' && i+1 < len(src) {
			e := src[i+1]
			simple := map[byte]string{'n': "\n", 't': "\t", 'r': "\r", 'v': "\v", 'e': "\x1b", 'f': "\f", '\\': "\\", '$': "$", '"': "\""}
			if r, ok := simple[e]; ok {
				s.WriteString(r)
				i += 2
				continue
			}
			if e >= '0' && e <= '7' {
				m := regexp.MustCompile(`^[0-7]{1,3}`).FindString(src[i+1:])
				n, _ := strconv.ParseInt(m, 8, 32)
				s.WriteByte(byte(n))
				i += 1 + len(m)
				continue
			}
			if e == 'x' {
				if m := regexp.MustCompile(`^[0-9a-fA-F]{1,2}`).FindString(src[i+2:]); m != "" {
					n, _ := strconv.ParseInt(m, 16, 32)
					s.WriteByte(byte(n))
					i += 2 + len(m)
					continue
				}
			}
			if e == 'u' && i+2 < len(src) && src[i+2] == '{' {
				k := strings.IndexByte(src[i:], '}') + i
				n, _ := strconv.ParseInt(src[i+3:k], 16, 32)
				s.WriteRune(rune(n))
				i = k + 1
				continue
			}
			s.WriteByte(c)
			i++
			continue
		}
		if c == '$' && i+1 < len(src) && (src[i+1] == '_' || (src[i+1]|32 >= 'a' && src[i+1]|32 <= 'z')) {
			m := idRe.FindString(src[i+1:])
			flush()
			e := &Node{K: "var", Name: m, Line: line}
			i += 1 + len(m)
			if i < len(src) && src[i] == '[' {
				k := strings.IndexByte(src[i:], ']') + i
				inner := src[i+1 : k]
				var key *Node
				switch {
				case intText.MatchString(inner):
					n, _ := strconv.ParseInt(inner, 10, 64)
					key = &Node{K: "num", Int: n, Line: line}
				case simpleKey.MatchString(inner):
					key = &Node{K: "str", S: inner, Line: line}
				case varText.MatchString(inner):
					key = &Node{K: "var", Name: inner[1:], Line: line}
				default:
					fail(file, line, `"$a[…]" with %s inside a string`, inner)
				}
				e = &Node{K: "idx", Base: e, Key: key, Line: line}
				i = k + 1
			} else if strings.HasPrefix(src[i:], "->") {
				fail(file, line, `"$a->b" inside a string`)
			}
			parts = append(parts, Part{E: e})
			continue
		}
		if c == '{' && i+1 < len(src) && src[i+1] == '$' {
			depth, k := 0, i
			for ; k < len(src); k++ {
				if src[k] == '{' {
					depth++
				} else if src[k] == '}' {
					depth--
					if depth == 0 {
						break
					}
				}
			}
			flush()
			p := &Parser{t: Lex("<?php "+src[i+1:k]+";", file), file: file}
			parts = append(parts, Part{E: p.Expr(0)})
			i = k + 1
			continue
		}
		if c == '$' && i+1 < len(src) && src[i+1] == '{' {
			fail(file, line, `"${…}" inside a string`)
		}
		s.WriteByte(c)
		i++
	}
	flush()
	if len(parts) == 0 {
		parts = append(parts, Part{S: ""})
	}
	return parts, i
}

// ------------------------------------------------------------------ parser

type Node struct {
	K, Name, Op, Cls, S string
	Line                int
	Int                 int64
	Num                 float64
	Float, B            bool
	E, L, R, C, A, Base *Node
	Key, Target, Value  *Node
	Callee, Expr        *Node
	KeyT, ValT          *Node
	Args, Body, Else    []*Node
	Init, Cond, Step    []*Node
	Parts               []Part
	Items               []*Item
	Branches            []Branch
	Params              []Param
	Uses, Names         []string
	Arrow, Prefix, Once bool
	Count               int64
}
type Item struct {
	Key, Value *Node
	Spread     bool
}
type Branch struct {
	C    *Node
	Body []*Node
}
type Param struct {
	Name string
	Def  *Node
}

var bp = map[string]int{"or": 1, "xor": 2, "and": 3, "?": 5, "??": 6, "||": 7, "&&": 8, "|": 9, "^": 10, "&": 11,
	"==": 12, "!=": 12, "===": 12, "!==": 12, "<>": 12, "<=>": 12, "<": 13, "<=": 13, ">": 13, ">=": 13,
	".": 14, "<<": 15, ">>": 15, "+": 16, "-": 16, "*": 17, "/": 17, "%": 17, "instanceof": 19, "**": 21}
var assignOps = map[string]bool{"=": true, "+=": true, "-=": true, "*=": true, "/=": true, ".=": true, "%=": true, "??=": true, "**=": true, "|=": true, "&=": true, "^=": true, "<<=": true, ">>=": true}
var endAlt = map[string]bool{"endif": true, "elseif": true, "else": true, "endforeach": true, "endfor": true, "endwhile": true}

type Parser struct {
	t    []Tok
	i    int
	file string
}

func (p *Parser) cur() Tok         { return p.t[p.i] }
func (p *Parser) peek(n int) Tok   { return p.t[min(p.i+n, len(p.t)-1)] }
func (p *Parser) err(f string, a ...any) { fail(p.file, p.cur().Line, f, a...) }
func (p *Parser) isOp(v string) bool     { t := p.cur(); return t.T == "op" && t.V == v }
func isOpT(t Tok, v string) bool         { return t.T == "op" && t.V == v }
func isKwT(t Tok, v string) bool         { return t.T == "id" && strings.ToLower(t.V) == v }
func (p *Parser) isKw(v string) bool     { return isKwT(p.cur(), v) }
func (p *Parser) desc() string {
	t := p.cur()
	switch t.T {
	case "eof":
		return "the end of the file"
	case "html":
		return "HTML"
	}
	return strconv.Quote(t.V)
}
func (p *Parser) eat(v string) {
	if !p.isOp(v) {
		p.err(`expected "%s", found %s`, v, p.desc())
	}
	p.i++
}
func (p *Parser) eatKw(v string) {
	if !p.isKw(v) {
		p.err(`expected "%s", found %s`, v, p.desc())
	}
	p.i++
}
func (p *Parser) semi() {
	if p.isOp(";") {
		p.i++
		return
	}
	if p.cur().T == "eof" {
		return
	}
	p.err(`expected ";", found %s`, p.desc())
}

func Parse(src, file string) []*Node {
	p := &Parser{t: Lex(src, file), file: file}
	var body []*Node
	for p.cur().T != "eof" {
		body = append(body, p.stmt())
	}
	return body
}

func (p *Parser) block() []*Node {
	p.eat("{")
	var b []*Node
	for !p.isOp("}") {
		if p.cur().T == "eof" {
			p.err("unclosed {")
		}
		b = append(b, p.stmt())
	}
	p.i++
	return b
}
func (p *Parser) body(alt string) (bool, []*Node) {
	if p.isOp(":") {
		p.i++
		var b []*Node
		for !(p.cur().T == "id" && endAlt[strings.ToLower(p.cur().V)]) {
			if p.cur().T == "eof" {
				p.err("missing %s", alt)
			}
			b = append(b, p.stmt())
		}
		return true, b
	}
	s := p.stmt()
	if s.K == "block" {
		return false, s.Body
	}
	return false, []*Node{s}
}
func (p *Parser) altUntil(ends ...string) []*Node {
	var b []*Node
	for {
		for _, e := range ends {
			if p.isKw(e) {
				return b
			}
		}
		if p.cur().T == "eof" {
			p.err("missing %s", strings.Join(ends, "/"))
		}
		b = append(b, p.stmt())
	}
}

func (p *Parser) stmt() *Node {
	tok := p.cur()
	line := tok.Line
	if tok.T == "html" {
		p.i++
		return &Node{K: "html", S: tok.V, Line: line}
	}
	if p.isOp(";") {
		p.i++
		return &Node{K: "nop", Line: line}
	}
	if p.isOp("{") {
		return &Node{K: "block", Body: p.block(), Line: line}
	}
	if tok.T == "id" {
		kw := strings.ToLower(tok.V)
		switch kw {
		case "if":
			p.i++
			n := &Node{K: "if", Line: line}
			p.eat("(")
			c := p.Expr(0)
			p.eat(")")
			alt, b := p.body("endif")
			n.Branches = append(n.Branches, Branch{c, b})
			if alt {
				for {
					if p.isKw("elseif") {
						p.i++
						p.eat("(")
						c = p.Expr(0)
						p.eat(")")
						p.eat(":")
						n.Branches = append(n.Branches, Branch{c, p.altUntil("elseif", "else", "endif")})
						continue
					}
					if p.isKw("else") {
						p.i++
						if p.isKw("if") {
							p.err(`"else if" in the ": … endif;" form`)
						}
						p.eat(":")
						n.Else = p.altUntil("endif")
						if n.Else == nil {
							n.Else = []*Node{}
						}
					}
					p.eatKw("endif")
					p.semi()
					break
				}
			} else {
				for {
					if p.isKw("elseif") || (p.isKw("else") && isKwT(p.peek(1), "if")) {
						if p.isKw("elseif") {
							p.i++
						} else {
							p.i += 2
						}
						p.eat("(")
						c = p.Expr(0)
						p.eat(")")
						alt, b = p.body("")
						if alt {
							p.err("mixed if syntax")
						}
						n.Branches = append(n.Branches, Branch{c, b})
						continue
					}
					if p.isKw("else") {
						p.i++
						_, n.Else = p.body("")
						if n.Else == nil {
							n.Else = []*Node{}
						}
					}
					break
				}
			}
			return n
		case "foreach":
			p.i++
			p.eat("(")
			n := &Node{K: "foreach", Line: line, E: p.Expr(0)}
			p.eatKw("as")
			n.ValT = p.target()
			if p.isOp("=>") {
				p.i++
				n.KeyT, n.ValT = n.ValT, p.target()
			}
			p.eat(")")
			var alt bool
			alt, n.Body = p.body("endforeach")
			if alt {
				p.eatKw("endforeach")
				p.semi()
			}
			return n
		case "for":
			p.i++
			p.eat("(")
			list := func(end string) []*Node {
				var l []*Node
				for !p.isOp(end) {
					l = append(l, p.Expr(0))
					if p.isOp(",") {
						p.i++
					}
				}
				p.eat(end)
				return l
			}
			n := &Node{K: "for", Line: line}
			n.Init, n.Cond, n.Step = list(";"), list(";"), list(")")
			var alt bool
			alt, n.Body = p.body("endfor")
			if alt {
				p.eatKw("endfor")
				p.semi()
			}
			return n
		case "while":
			p.i++
			p.eat("(")
			n := &Node{K: "while", Line: line, C: p.Expr(0)}
			p.eat(")")
			var alt bool
			alt, n.Body = p.body("endwhile")
			if alt {
				p.eatKw("endwhile")
				p.semi()
			}
			return n
		case "continue", "break":
			p.i++
			n := &Node{K: kw, Count: 1, Line: line}
			if p.cur().T == "num" {
				n.Count = p.cur().Int
				p.i++
			}
			p.semi()
			return n
		case "return":
			p.i++
			n := &Node{K: "return", Line: line}
			if !p.isOp(";") && p.cur().T != "eof" {
				n.E = p.Expr(0)
			}
			p.semi()
			return n
		case "echo":
			p.i++
			n := &Node{K: "echo", Line: line, Args: []*Node{p.Expr(0)}}
			for p.isOp(",") {
				p.i++
				n.Args = append(n.Args, p.Expr(0))
			}
			p.semi()
			return n
		case "print":
			p.err("print is not supported (use echo)")
		case "global":
			p.i++
			n := &Node{K: "global", Line: line}
			for {
				if p.cur().T != "var" {
					p.err("global needs $names")
				}
				n.Names = append(n.Names, p.cur().V)
				p.i++
				if !p.isOp(",") {
					break
				}
				p.i++
			}
			p.semi()
			return n
		case "unset":
			p.i++
			p.eat("(")
			n := &Node{K: "unset", Line: line}
			for !p.isOp(")") {
				n.Args = append(n.Args, p.Expr(0))
				if p.isOp(",") {
					p.i++
				}
			}
			p.eat(")")
			p.semi()
			return n
		case "function":
			if p.peek(1).T == "id" || (isOpT(p.peek(1), "&") && p.peek(2).T == "id") {
				p.i++
				if p.isOp("&") {
					p.err("functions returning by reference")
				}
				n := &Node{K: "fn", Name: p.cur().V, Line: line}
				p.i++
				n.Params = p.params()
				p.retType()
				n.Body = p.block()
				return n
			}
		case "declare":
			p.i++
			p.eat("(")
			for !p.isOp(")") {
				p.i++
			}
			p.i++
			p.semi()
			return &Node{K: "nop", Line: line}
		case "static":
			if p.peek(1).T == "var" {
				p.err("static variables in functions are not supported")
			}
		case "switch", "match", "try", "throw", "class", "interface", "trait", "enum", "namespace", "use", "goto", "do":
			if kw != "match" || isOpT(p.peek(1), "(") {
				p.err(`"%s" is not supported`, tok.V)
			}
		case "endif", "endforeach", "endfor", "endwhile", "else", "elseif":
			p.err(`unexpected "%s"`, tok.V)
		}
	}
	e := p.Expr(0)
	p.semi()
	return &Node{K: "expr", E: e, Line: line}
}

func (p *Parser) target() *Node {
	if p.isOp("&") {
		p.err("foreach by reference is not supported")
	}
	e := p.unary()
	if e.K != "var" && e.K != "arr" && e.K != "idx" {
		p.err("foreach target must be a variable or a list")
	}
	return e
}
func (p *Parser) params() []Param {
	p.eat("(")
	var ps []Param
	for !p.isOp(")") {
		p.typ()
		if p.isOp("&") {
			p.err("by-reference parameters are not supported")
		}
		if p.isOp("...") {
			p.err("variadic parameters are not supported")
		}
		if p.cur().T != "var" {
			p.err("expected a parameter")
		}
		pr := Param{Name: p.cur().V}
		p.i++
		if p.isOp("=") {
			p.i++
			pr.Def = p.Expr(0)
		}
		ps = append(ps, pr)
		if p.isOp(",") {
			p.i++
		}
	}
	p.i++
	return ps
}
func (p *Parser) typ() {
	for (p.cur().T == "id" && !p.isKw("fn")) || p.isOp("?") || p.isOp("|") {
		p.i++
	}
}
func (p *Parser) retType() {
	if p.isOp(":") {
		p.i++
		p.typ()
	}
}

// Expr: Pratt, binding powers = PHP 8's precedence (bp above).
func (p *Parser) Expr(min int) *Node {
	left := p.unary()
	for {
		tok := p.cur()
		var op string
		if tok.T == "op" {
			op = tok.V
		} else if tok.T == "id" {
			op = strings.ToLower(tok.V)
		} else {
			break
		}
		b, ok := bp[op]
		if !ok || b <= min {
			break
		}
		p.i++
		if op == "?" {
			if p.isOp(":") {
				p.i++
				left = &Node{K: "tern", C: left, B: true, R: p.Expr(5), Line: tok.Line}
				continue
			}
			a := p.Expr(0)
			p.eat(":")
			left = &Node{K: "tern", C: left, A: a, R: p.Expr(5), Line: tok.Line}
			continue
		}
		if op == "instanceof" {
			p.err("instanceof is not supported")
		}
		var right *Node
		if op == "??" || op == "**" {
			right = p.Expr(b - 1)
		} else {
			right = p.Expr(b)
		}
		left = &Node{K: "bin", Op: op, L: left, R: right, Line: tok.Line}
	}
	return left
}
func (p *Parser) unary() *Node {
	tok := p.cur()
	line := tok.Line
	if tok.T == "op" {
		switch tok.V {
		case "!":
			p.i++
			return &Node{K: "un", Op: "!", E: p.Expr(18), Line: line}
		case "-", "+", "~", "@":
			p.i++
			return &Node{K: "un", Op: tok.V, E: p.Expr(20), Line: line}
		case "++", "--":
			p.i++
			return &Node{K: "incdec", Op: tok.V, Prefix: true, Target: p.postfix(p.primary()), Line: line}
		case "&":
			p.err("references are not supported")
		}
	}
	if tok.T == "cast" {
		p.i++
		return &Node{K: "cast", Op: tok.V, E: p.Expr(20), Line: line}
	}
	e := p.postfix(p.primary())
	if t := p.cur(); t.T == "op" && assignOps[t.V] && (e.K == "var" || e.K == "idx" || e.K == "sprop" || e.K == "prop" || (e.K == "arr" && t.V == "=")) {
		p.i++
		if p.isOp("&") {
			p.err("assignment by reference is not supported")
		}
		return &Node{K: "assign", Op: t.V, Target: e, Value: p.Expr(3), Line: line}
	}
	if t := p.cur(); t.T == "op" && (t.V == "++" || t.V == "--") && (e.K == "var" || e.K == "idx") {
		p.i++
		return &Node{K: "incdec", Op: t.V, Target: e, Line: line}
	}
	return e
}
func (p *Parser) postfix(e *Node) *Node {
	for {
		line := p.cur().Line
		if p.isOp("[") {
			p.i++
			if p.isOp("]") {
				p.i++
				e = &Node{K: "idx", Base: e, Line: line}
				continue
			}
			k := p.Expr(0)
			p.eat("]")
			e = &Node{K: "idx", Base: e, Key: k, Line: line}
			continue
		}
		if p.isOp("->") || p.isOp("?->") {
			p.i++
			if p.cur().T != "id" {
				p.err("dynamic property names are not supported")
			}
			name := p.cur().V
			p.i++
			if p.isOp("(") {
				e = &Node{K: "mcall", Base: e, Name: name, Args: p.args(), Line: line}
				continue
			}
			e = &Node{K: "prop", Base: e, Name: name, Line: line}
			continue
		}
		if p.isOp("::") {
			if e.K != "name" {
				p.err(`"::" on an expression is not supported`)
			}
			p.i++
			cls := e.Name
			switch strings.ToLower(cls) {
			case "self", "static", "parent":
				p.err("%s:: outside a class", cls)
			}
			if p.cur().T == "var" {
				e = &Node{K: "sprop", Cls: cls, Name: p.cur().V, Line: line}
				p.i++
				continue
			}
			if p.cur().T != "id" {
				p.err("expected a name after ::")
			}
			name := p.cur().V
			p.i++
			if p.isOp("(") {
				e = &Node{K: "scall", Cls: cls, Name: name, Args: p.args(), Line: line}
				continue
			}
			e = &Node{K: "cconst", Cls: cls, Name: name, Line: line}
			continue
		}
		if p.isOp("(") {
			if e.K == "name" {
				e = &Node{K: "call", Name: e.Name, Args: p.args(), Line: e.Line}
				continue
			}
			switch e.K {
			case "var", "idx", "closure", "paren", "call", "scall":
				e = &Node{K: "callv", Callee: e, Args: p.args(), Line: line}
				continue
			}
			p.err("call on this expression is not supported")
		}
		break
	}
	if e.K == "name" {
		e = &Node{K: "const", Name: e.Name, Line: e.Line}
	}
	if e.K == "paren" {
		e = e.E
	}
	return e
}
func (p *Parser) args() []*Node {
	p.eat("(")
	var a []*Node
	for !p.isOp(")") {
		if p.isOp("...") {
			p.i++
			if p.isOp(")") {
				p.err("first-class callable syntax f(...) is not supported")
			}
			a = append(a, &Node{K: "spread", E: p.Expr(0), Line: p.cur().Line})
		} else {
			if p.cur().T == "id" && isOpT(p.peek(1), ":") {
				p.err("named arguments are not supported")
			}
			a = append(a, p.Expr(0))
		}
		if p.isOp(",") {
			p.i++
		} else if !p.isOp(")") {
			p.err(`expected "," or ")", found %s`, p.desc())
		}
	}
	p.i++
	return a
}
func (p *Parser) arrayItems(end string) []*Item {
	var items []*Item
	for !p.isOp(end) {
		if p.isOp(",") {
			p.i++
			items = append(items, nil)
			continue
		}
		if p.isOp("...") {
			p.i++
			items = append(items, &Item{Spread: true, Value: p.Expr(0)})
		} else {
			if p.isOp("&") {
				p.err("references in arrays are not supported")
			}
			v := p.Expr(0)
			if p.isOp("=>") {
				p.i++
				if p.isOp("&") {
					p.err("references in arrays are not supported")
				}
				items = append(items, &Item{Key: v, Value: p.Expr(0)})
			} else {
				items = append(items, &Item{Value: v})
			}
		}
		if p.isOp(",") {
			p.i++
		} else if !p.isOp(end) {
			p.err(`expected "," or "%s", found %s`, end, p.desc())
		}
	}
	p.i++
	return items
}
func (p *Parser) primary() *Node {
	tok := p.cur()
	line := tok.Line
	switch tok.T {
	case "var":
		p.i++
		if tok.V == "this" {
			p.err("$this is not supported")
		}
		return &Node{K: "var", Name: tok.V, Line: line}
	case "num":
		p.i++
		return &Node{K: "num", Int: tok.Int, Num: tok.Num, Float: tok.Float, Line: line}
	case "str":
		p.i++
		return &Node{K: "str", S: tok.V, Line: line}
	case "tpl":
		p.i++
		if len(tok.Parts) == 1 && tok.Parts[0].E == nil {
			return &Node{K: "str", S: tok.Parts[0].S, Line: line}
		}
		return &Node{K: "interp", Parts: tok.Parts, Line: line}
	case "op":
		switch tok.V {
		case "(":
			p.i++
			e := p.Expr(0)
			p.eat(")")
			return &Node{K: "paren", E: e, Line: line}
		case "[":
			p.i++
			return &Node{K: "arr", Items: p.arrayItems("]"), Line: line}
		}
	case "id":
		kw := strings.ToLower(tok.V)
		switch {
		case kw == "true" || kw == "false":
			p.i++
			return &Node{K: "bool", B: kw == "true", Line: line}
		case kw == "null":
			p.i++
			return &Node{K: "null", Line: line}
		case (kw == "array" || kw == "list") && isOpT(p.peek(1), "("):
			p.i += 2
			return &Node{K: "arr", Items: p.arrayItems(")"), Line: line}
		case kw == "isset":
			p.i++
			return &Node{K: "isset", Args: p.args(), Line: line}
		case kw == "empty":
			p.i++
			a := p.args()
			if len(a) != 1 {
				p.err("empty() takes one argument")
			}
			return &Node{K: "empty", E: a[0], Line: line}
		case kw == "exit" || kw == "die":
			p.i++
			n := &Node{K: "exit", Line: line}
			if p.isOp("(") {
				if a := p.args(); len(a) > 0 {
					n.E = a[0]
				}
			}
			return n
		case kw == "include" || kw == "include_once" || kw == "require" || kw == "require_once":
			p.i++
			return &Node{K: "include", Once: strings.HasSuffix(kw, "_once"), E: p.Expr(3), Line: line}
		case kw == "static" && (isKwT(p.peek(1), "function") || isKwT(p.peek(1), "fn")):
			p.i++
			return p.closure()
		case kw == "function" || kw == "fn":
			return p.closure()
		case kw == "new" || kw == "clone" || kw == "print" || kw == "yield" || kw == "match" || kw == "throw" || kw == "eval":
			p.err(`"%s" is not supported`, tok.V)
		}
		p.i++
		return &Node{K: "name", Name: tok.V, Line: line}
	}
	p.err("unexpected %s", p.desc())
	return nil
}
func (p *Parser) closure() *Node {
	n := &Node{K: "closure", Line: p.cur().Line, Arrow: p.isKw("fn")}
	p.i++
	if p.isOp("&") {
		p.err("closures returning by reference")
	}
	n.Params = p.params()
	if !n.Arrow && p.isKw("use") {
		p.i++
		p.eat("(")
		for !p.isOp(")") {
			if p.isOp("&") {
				p.err("use (&$x) is not supported")
			}
			if p.cur().T != "var" {
				p.err("expected $name in use()")
			}
			n.Uses = append(n.Uses, p.cur().V)
			p.i++
			if p.isOp(",") {
				p.i++
			}
		}
		p.i++
	}
	p.retType()
	if n.Arrow {
		p.eat("=>")
		n.Expr = p.Expr(0)
		return n
	}
	n.Body = p.block()
	return n
}
