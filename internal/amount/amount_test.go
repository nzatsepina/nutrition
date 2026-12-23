package amount

import "testing"

func read(t *testing.T, text string) Quantity {
	t.Helper()
	q, ok := Read(text)
	if !ok {
		t.Fatalf("Read(%q) found no quantity", text)
	}
	return q
}

func TestRead(t *testing.T) {
	for _, c := range []struct {
		text string
		want Quantity
	}{
		{"200 g", Quantity{200_000, Mass, "g"}},
		{"200g", Quantity{200_000, Mass, "g"}},
		{"1.5 KG", Quantity{1_500_000, Mass, "KG"}},
		{"0,9 kg", Quantity{900_000, Mass, "kg"}},
		{"1,000 g", Quantity{1_000_000, Mass, "g"}},
		{"1,500ml", Quantity{1_500_000, Volume, "ml"}},
		{"1,000", Quantity{1_000_000, Pieces, ""}},
		{"2,000 cloves", Quantity{2_000_000, Other, "cloves"}},
		{"1,000-2,000 g", Quantity{2_000_000, Mass, "g"}},
		{"1,000,000 g", Quantity{1_000_000_000, Mass, "g"}},
		{"1,000,000 kg", Quantity{1_000_000_000_000, Mass, "kg"}},
		{"1,250.5 g", Quantity{1_250_500, Mass, "g"}},
		{"1,250.5 kg", Quantity{1_250_500_000, Mass, "kg"}},
		{"1,250 kg", Quantity{1_250_000, Mass, "kg"}},
		{"1,250 l", Quantity{1_250_000, Volume, "l"}},
		{"1,250 cl", Quantity{12_500, Volume, "cl"}},
		{"1,250 dl", Quantity{125_000, Volume, "dl"}},
		{"0,250 g", Quantity{250, Mass, "g"}},
		{"0,5 l", Quantity{500_000, Volume, "l"}},
		{"1,5 g", Quantity{1500, Mass, "g"}},
		{"1,0000 g", Quantity{1000, Mass, "g"}},
		{"1234,567 g", Quantity{1_234_567, Mass, "g"}},
		{"90 g dry", Quantity{90_000, Mass, "g"}},
		{"400 g (1 tin)", Quantity{400_000, Mass, "g"}},
		{"90 g dry (1/2 cup)", Quantity{90_000, Mass, "g"}},
		{"400 g peeled and halved", Quantity{400_000, Mass, "g"}},
		{"200 ml whole or half-fat", Quantity{200_000, Volume, "ml"}},
		{"400 g box for 2", Quantity{400_000, Mass, "g"}},
		{"50 ml", Quantity{50_000, Volume, "ml"}},
		{"5 cl", Quantity{50_000, Volume, "cl"}},
		{"2 dl", Quantity{200_000, Volume, "dl"}},
		{"1 L", Quantity{1_000_000, Volume, "L"}},
		{"2", Quantity{2000, Pieces, ""}},
		{"3 pcs.", Quantity{3000, Pieces, "pcs"}},
		{"1 Piece", Quantity{1000, Pieces, "Piece"}},
		{"2 cloves", Quantity{2000, Other, "cloves"}},
		{"1 small  bunch", Quantity{1000, Other, "small bunch"}},
		{"1/2", Quantity{500, Pieces, ""}},
		{"½ tsp", Quantity{500, Other, "tsp"}},
		{"1 1/2 l", Quantity{1_500_000, Volume, "l"}},
		{"1½ kg", Quantity{1_500_000, Mass, "kg"}},
		{"⅓", Quantity{334, Pieces, ""}},
		{".5 kg", Quantity{500_000, Mass, "kg"}},
		{"0.0001 g", Quantity{1, Mass, "g"}},
		{"1.0000000000000000000001 g", Quantity{1001, Mass, "g"}},
		{"0 g", Quantity{0, Mass, "g"}},
		{"2-3", Quantity{3000, Pieces, ""}},
		{"3 – 2 cloves", Quantity{3000, Other, "cloves"}},
		{"200 to 250 g", Quantity{250_000, Mass, "g"}},
	} {
		if got, ok := Read(c.text); !ok || got != c.want {
			t.Errorf("Read(%q) = %+v, %v; want %+v", c.text, got, ok, c.want)
		}
	}
}

func TestReadGivesNoQuantity(t *testing.T) {
	for _, text := range []string{
		"", "a pinch", "salt to taste", "-2", "−200 g", "1/0",
		"99999999999999999999 g", "999999999 kg", "999999999 999999999/1 kg",
		// Reading only the first number would leave the need short.
		"1 kg 500 g", "200 g + 50 g", "1 tbsp + 1 tsp", "200 g - 300 g", "1.000.000 g",
		"200 g to 250 g",
		"400 g x 2", "400 g × 2", "400 g X2", "400 g (x 2)", "2 × 400 g", "2 * 400 g", "400 g*2", "400 g times 2",
		"500 g or 1 kg", "400 g and 200 g", "400 g & 200 g", "400 g, plus 2 tbsp", "1 kg and a half",
		"1 and a half kg", "500 g dry / 1 kg cooked", "1 tbsp - 2 tbsp", "0to0to0",
		"1,00,000 g", "1,5.5 g",
	} {
		if q, ok := Read(text); ok {
			t.Errorf("Read(%q) = %+v; want no quantity", text, q)
		}
	}
}

func TestComparable(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want bool
	}{
		{"1 kg", "5 g", true},
		{"1 l", "5 cl", true},
		{"2", "3 pieces", true},
		{"1 clove", "2 Cloves", true},
		{"1 bunch", "2 bunches", true},
		{"1 loaf", "2 loaves", true},
		{"1 glass", "2 glasses", true},
		{"1 g", "1 ml", false},
		{"2", "2 packs", false},
		{"1 tub", "1 carton", false},
		{"1 bunch", "1 small bunch", false},
	} {
		if got := Comparable(read(t, c.a), read(t, c.b)); got != c.want {
			t.Errorf("Comparable(%q, %q) = %v; want %v", c.a, c.b, got, c.want)
		}
	}
}

func TestAddAndSub(t *testing.T) {
	left := read(t, "0.9 kg")
	for range 3 {
		left, _ = Sub(left, read(t, "0.3 kg"))
	}
	if left.Milli != 0 {
		t.Errorf("0.9 less 0.3 three times = %d; want 0", left.Milli)
	}
	if got, ok := Add(read(t, "1 kg"), read(t, "200 g")); !ok || got != (Quantity{1_200_000, Mass, "kg"}) {
		t.Errorf("1 kg + 200 g = %+v, %v", got, ok)
	}
	if got, ok := Sub(read(t, "1 g"), read(t, "2 g")); !ok || got.Milli != 0 {
		t.Errorf("1 g less 2 g = %+v, %v; want nothing left", got, ok)
	}
	if _, ok := Add(read(t, "1 g"), read(t, "1 ml")); ok {
		t.Error("added grams to millilitres")
	}
	if _, ok := Sub(read(t, "1 g"), read(t, "1 ml")); ok {
		t.Error("took millilitres from grams")
	}
	most := read(t, "1000000 kg")
	if got, _ := Add(most, most); got.Milli != most.Milli {
		t.Errorf("adding past the limit = %d; want %d", got.Milli, most.Milli)
	}
}

func TestScale(t *testing.T) {
	for _, c := range []struct {
		text              string
		members, portions int
		want              int64
	}{
		{"200 g", 2, 4, 100_000},
		{"200 g", 2, 3, 133_334},
		{"200 g", 3, 0, 200_000},
		{"200 g", 0, 4, 0},
		{"1000000 kg", 1 << 62, 1, 1_000_000_000_000},
		{"1000000 kg", 1 << 30, 1 << 29, 1_000_000_000_000},
	} {
		if got := read(t, c.text).Scale(c.members, c.portions); got.Milli != c.want {
			t.Errorf("%q scaled by %d/%d = %d; want %d", c.text, c.members, c.portions, got.Milli, c.want)
		}
	}
}

func TestString(t *testing.T) {
	for _, c := range []struct{ text, want string }{
		{"1500 g", "1.5 kg"},
		{"200 g", "200 g"},
		{"1000 g", "1 kg"},
		{"999.999 g", "1 kg"},
		{"1005 g", "1.01 kg"},
		{"150 cl", "1.5 l"},
		{"2 dl", "200 ml"},
		{"3 pcs", "3"},
		{"2 cloves", "2 cloves"},
		{"0.001 g", "0.01 g"},
		{"1/3 tsp", "0.34 tsp"},
		{"0 g", "0 g"},
	} {
		if got := read(t, c.text).String(); got != c.want {
			t.Errorf("%q shows as %q; want %q", c.text, got, c.want)
		}
	}
}

func TestKey(t *testing.T) {
	if got, want := Key("  Crème\u00a0 FRAÎCHE\t"), "crème fraîche"; got != want {
		t.Errorf("Key = %q; want %q", got, want)
	}
}

// What is shown is bought against what is needed, so reading it back must give no less.
func FuzzRead(f *testing.F) {
	for _, s := range []string{"200 g", "1 1/2 kg", "2-3 cloves", "⅓", "999999999 l", "1,000,000 g", "1,250 kg", "1 to 2", "3 x 400 g", "400 g or 1 kg", "1 tin/2"} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, text string) {
		q, ok := Read(text)
		if !ok {
			return
		}
		if q.Milli < 0 || q.Milli > most {
			t.Fatalf("Read(%q) = %d, out of range", text, q.Milli)
		}
		back, ok := Read(q.String())
		if !ok || !Comparable(q, back) || back.Milli < q.Milli {
			t.Fatalf("Read(%q) = %+v shows as %q, which reads as %+v, %v", text, q, q.String(), back, ok)
		}
	})
}
