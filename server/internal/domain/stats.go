package domain

import "math/big"

func PricePerLiter(amount *Kopecks, ml *int64) *big.Int {
	if amount == nil || ml == nil || *ml <= 0 {
		return nil
	}
	return roundedRatio(big.NewInt(int64(*amount)), 1000, big.NewInt(*ml))
}

func SharePercent(amount, total *big.Int) int64 {
	if total == nil || total.Sign() <= 0 || amount == nil || amount.Sign() <= 0 {
		return 0
	}
	return roundedRatio(amount, 100, total).Int64()
}

func CostPerUnit(totalKopecks *big.Int, units int64) *big.Int {
	if units <= 0 {
		return nil
	}
	return roundedRatio(totalKopecks, 1, big.NewInt(units))
}

func roundedRatio(value *big.Int, multiplier int64, denominator *big.Int) *big.Int {
	// Intermediate multiplication and monthly totals can exceed int64 even if each expense fits.
	numerator := new(big.Int).Mul(value, big.NewInt(multiplier))
	half := new(big.Int).Rsh(denominator, 1)
	return numerator.Add(numerator, half).Quo(numerator, denominator)
}
