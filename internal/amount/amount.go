// Package amount reads, compares, adds, scales and shows ingredient amounts typed as free text.
package amount

import (
	"math/big"
	"math/bits"
	"regexp"
	"strconv"
	"strings"
)

// The families of units. Amounts of different families never compare.
const (
	Mass   = "mass"
	Volume = "volume"
	Pieces = "pieces"
	Other  = "other"
)

// A larger amount is a typing mistake, and the bound keeps sums far from overflow.
const most = 1_000_000_000_000

// Quantity is an amount in thousandths of its family's base unit: g, ml or one piece.
// Other units have no base unit, so it counts thousandths of Unit.
type Quantity struct {
	Milli  int64
	Family string
	// Unit is the unit as typed, empty for a bare number.
	Unit string
}

var units = map[string]struct {
	family string
	factor uint64
}{
	"":      {Pieces, 1},
	"g":     {Mass, 1},
	"kg":    {Mass, 1000},
	"ml":    {Volume, 1},
	"cl":    {Volume, 10},
	"dl":    {Volume, 100},
	"l":     {Volume, 1000},
	"pc":    {Pieces, 1},
	"pcs":   {Pieces, 1},
	"piece": {Pieces, 1},

	"pieces": {Pieces, 1},
}

var fractions = strings.NewReplacer(
	"½", " 1/2", "⅓", " 1/3", "⅔", " 2/3", "¼", " 1/4", "¾", " 3/4",
	"⅕", " 1/5", "⅛", " 1/8", "⅜", " 3/8", "⅝", " 5/8", "⅞", " 7/8", "⁄", "/",
)

const number = `(?:(?:\d+ +)?\d+ */ *\d+|\d+(?:,\d+)*(?:\.\d+)?|[.,]\d+)`

var (
	// A number, perhaps the larger end of a range, then whatever follows it.
	amountPattern = regexp.MustCompile(`^(` + number + `)(?: *(?:-|–|—|to) *(` + number + `))? *(.*)$`)
	unitPattern   = regexp.MustCompile(`^\pL*`)
	groupPattern  = regexp.MustCompile(`^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$`)
	morePattern   = regexp.MustCompile(`^(?:[/\-–—0-9]|to *[.,]?\d)`)
	// Anywhere in what follows: a number joined on by a word or sign, or a slash that is not a
	// fraction's.
	joinedPattern = regexp.MustCompile(`(?i)(?:(?:^|\PL)(?:x|and|or|plus|times)|[×*&]) *(?:[.,]?\d|an? +(?:half|quarter)\b)|[^\d ] */ *\d`)
)

// Read reports the quantity a text states, and false when it states none that can be relied on.
func Read(text string) (Quantity, bool) {
	q, _, ok := parse(text)
	return q, ok
}

// Exact gives the thousandths of a text that Read accepts, before Read rounds them up.
func Exact(text string) (*big.Rat, bool) {
	_, exact, ok := parse(text)
	return exact, ok
}

func parse(text string) (Quantity, *big.Rat, bool) {
	text = strings.Join(strings.Fields(fractions.Replace(text)), " ")
	m := amountPattern.FindStringSubmatch(text)
	if m == nil {
		return Quantity{}, nil, false
	}
	rest := strings.TrimRight(m[3], " .,;:")
	word := unitPattern.FindString(rest)
	after := strings.TrimLeft(rest[len(word):], " .,;:")
	// A second number or a sum would be left out, and the need would come up short.
	if strings.HasPrefix(m[3], ".") || strings.HasPrefix(m[3], ",") || morePattern.MatchString(after) || strings.Contains(rest, "+") || joinedPattern.MatchString(rest) {
		return Quantity{}, nil, false
	}
	unit, known := units[strings.ToLower(word)]
	// An empty word before more text, as in "(large)", is not a bare number.
	if known && (word != "" || rest == "") {
		rest = word
	} else {
		unit.family, unit.factor = Other, 1
	}

	milli, exact, ok := thousandths(m[1], unit.factor)
	if ok && m[2] != "" {
		upper, exactUpper, okUpper := thousandths(m[2], unit.factor)
		ok = okUpper
		if ok && exactUpper.Cmp(exact) > 0 {
			milli, exact = upper, exactUpper
		}
	}
	if !ok {
		return Quantity{}, nil, false
	}
	return Quantity{milli, unit.family, rest}, exact, true
}

// thousandths turns a number matched by the pattern into thousandths of the base unit, rounded up
// and exact.
func thousandths(s string, factor uint64) (int64, *big.Rat, bool) {
	var num, den uint64
	if before, after, isFraction := strings.Cut(s, "/"); isFraction {
		top := strings.Fields(before)
		n, okN := digits(top[len(top)-1])
		d, okD := digits(strings.TrimSpace(after))
		whole, okW := uint64(0), true
		if len(top) == 2 {
			whole, okW = digits(top[0])
		}
		if !okN || !okD || !okW || d == 0 {
			return 0, nil, false
		}
		num, den = whole*d+n, d
	} else {
		// One group before kg, l, cl or dl is a decimal comma: nobody buys 1,250 kg.
		if groupPattern.MatchString(s) && (factor == 1 || strings.ContainsRune(s, '.') || strings.Count(s, ",") > 1) {
			s = strings.ReplaceAll(s, ",", "")
		}
		whole, frac, _ := strings.Cut(strings.Replace(s, ",", ".", 1), ".")
		// Digits past the ninth only say whether to round up.
		cut := min(len(frac), 9)
		extra := strings.Trim(frac[cut:], "0") != ""
		w, okW := digits("0" + whole)
		f, okF := digits("0" + frac[:cut])
		if !okW || !okF || strings.Trim(frac, "0123456789") != "" {
			return 0, nil, false
		}
		den = 1
		for range cut {
			den *= 10
		}
		num = w*den + f
		if extra {
			num++
		}
	}
	milli := mulDivUp(num, factor*1000, den)
	exact := new(big.Rat).SetFrac(new(big.Int).SetUint64(num), new(big.Int).SetUint64(den))
	exact.Mul(exact, new(big.Rat).SetInt64(int64(factor)*1000))
	return milli, exact, milli <= most
}

// digits keeps numbers small enough that the arithmetic on them cannot overflow.
func digits(s string) (uint64, bool) {
	s = strings.TrimLeft(s, "0")
	if len(s) > 9 {
		return 0, false
	}
	if s == "" {
		return 0, true
	}
	n, err := strconv.ParseUint(s, 10, 64)
	return n, err == nil
}

// mulDivUp is a*b/c rounded up, or most+1 when that is past the bound.
func mulDivUp(a, b, c uint64) int64 {
	hi, lo := bits.Mul64(a, b)
	if hi >= c {
		return most + 1
	}
	quo, rem := bits.Div64(hi, lo, c)
	if quo > most {
		return most + 1
	}
	if rem > 0 {
		quo++
	}
	return int64(quo)
}

// Comparable reports whether two quantities can be added and subtracted.
func Comparable(a, b Quantity) bool {
	return a.Family == b.Family && (a.Family != Other || Singular(a.Unit) == Singular(b.Unit))
}

// Singular is the word two units of the family Other must share to compare.
func Singular(unit string) string {
	u := strings.ToLower(unit)
	for _, ending := range [][2]string{
		{"leaves", "leaf"}, {"loaves", "loaf"}, {"halves", "half"},
		{"ches", "ch"}, {"shes", "sh"}, {"sses", "ss"}, {"xes", "x"},
		{"ss", "ss"}, {"s", ""},
	} {
		// A unit of one letter is not a plural: without it the unit would be no word at all.
		if stem, ok := strings.CutSuffix(u, ending[0]); ok && stem+ending[1] != "" {
			return stem + ending[1]
		}
	}
	return u
}

// Add returns a+b in a's unit, held at the largest amount there is, and false if they do not compare.
func Add(a, b Quantity) (Quantity, bool) {
	if !Comparable(a, b) {
		return a, false
	}
	a.Milli = min(a.Milli+b.Milli, most)
	return a, true
}

// Sub returns a-b in a's unit, never below zero, and false if they do not compare.
func Sub(a, b Quantity) (Quantity, bool) {
	if !Comparable(a, b) {
		return a, false
	}
	a.Milli = max(a.Milli-b.Milli, 0)
	return a, true
}

// String shows the quantity to a person, rounded up to two decimals.
func (q Quantity) String() string {
	switch q.Family {
	case Mass:
		return metric(q.Milli, "g", "kg")
	case Volume:
		return metric(q.Milli, "ml", "l")
	}
	// Pieces typed as "pcs" are shown as a bare number.
	if q.Family == Pieces || q.Unit == "" {
		return decimal(q.Milli, 1000)
	}
	return decimal(q.Milli, 1000) + " " + q.Unit
}

func metric(milli int64, small, large string) string {
	// 999.999 rounds up to 1000, so the unit is chosen after rounding.
	if (milli+9)/10 >= 100_000 {
		return decimal(milli, 1_000_000) + " " + large
	}
	return decimal(milli, 1000) + " " + small
}

// decimal writes milli/one with at most two decimals, rounded up so that nothing shows as 0.
func decimal(milli, one int64) string {
	step := one / 100
	hundredths := (milli + step - 1) / step
	s := strconv.FormatInt(hundredths/100, 10)
	if rest := hundredths % 100; rest != 0 {
		s += "." + strings.TrimRight(strconv.FormatInt(100+rest, 10)[1:], "0")
	}
	return s
}

// Key is the form of a name under which two spellings of it are the same.
func Key(name string) string {
	return strings.Join(strings.Fields(strings.ToLower(name)), " ")
}
