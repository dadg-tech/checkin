package domain

import (
	"math/big"
	"testing"
)

func TestSharePercentWithRefunds(t *testing.T) {
	t.Parallel()
	positive := big.NewInt(100)
	for _, nonPositive := range []*big.Int{nil, big.NewInt(0), big.NewInt(-10)} {
		if got := SharePercent(positive, nonPositive); got != 0 {
			t.Errorf("share of total %v = %d", nonPositive, got)
		}
		if got := SharePercent(nonPositive, positive); got != 0 {
			t.Errorf("share of amount %v = %d", nonPositive, got)
		}
	}
	if got := SharePercent(big.NewInt(15), big.NewInt(40)); got != 38 {
		t.Errorf("rounded share = %d, want 38", got)
	}
}

func TestPricePerLiterWithoutPositiveVolume(t *testing.T) {
	t.Parallel()
	amount := Kopecks(50000)
	for _, ml := range []int64{0, -1} {
		if got := PricePerLiter(&amount, &ml); got != nil {
			t.Errorf("price for %d ml = %v", ml, got)
		}
	}
}
