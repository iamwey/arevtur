// Puts together what is known about an item's price and says how far to trust it.
//
// Has no dependencies, so that it can be used outside this app too.

// the price is 'close under' the ceiling when the ceiling is at most this many times the price
const CLOSE = 1.5;
// how many comparable listings a price should rest on
const ENOUGH = 5;
const FEW = 3;

// `build` and `market` are priceCurve.estimate results for the two kinds of buyer, or null:
//   what an item as good for that buyer costs. `market.beyond` lists the stats of which the
//   item has more than any listing the market was learned from; its price is then a guess.
// `ceiling` is null, or {price, count, complete}: what listings cost that are at least as good
//   in every mod, price null if there are too few to say; `complete` when every mod of the
//   item could be compared.
// `evidence` is listingLog.evidence's result for comparable listings, or null.
// Returns {price, low, high, buyer, capped, found, grade, enough, close, selling, sitting}:
//   price: the estimate, null if there is nothing to go by
//   low, high: the range it lies in
//   buyer: 'build' or 'market', whoever pays more; null if neither has a price
//   capped: a better item is on offer for less than the buyers' price, so `price` is its price
//   guessed: the price is the market's, and a guess as said above
//   grade: 'high', 'medium', 'low' or 'none'
let combine = ({build = null, market = null, ceiling = null, evidence = null}) => {
	let [buyer, chosen] = [['build', build], ['market', market]]
		.filter(([_, estimate]) => estimate && estimate.price !== null && estimate.price !== undefined)
		.sort((a, b) => b[1].price - a[1].price)[0] || [null, null];
	let price = chosen ? chosen.price : null;
	let ceilingPrice = ceiling && ceiling.price !== null && ceiling.price !== undefined ? ceiling.price : null;
	let capped = ceilingPrice !== null && (price === null || ceilingPrice < price);
	if (capped)
		price = ceilingPrice;
	let result = {
		price,
		low: chosen ? Math.min(chosen.low, price) : 0,
		high: chosen ? Math.min(chosen.bound, ceilingPrice ?? Infinity) : ceilingPrice,
		buyer,
		capped,
		found: chosen ? chosen.found : 0,
		grade: 'none',
		enough: false,
		close: false,
		guessed: !capped && buyer === 'market' && !!chosen.beyond?.length,
		selling: evidence?.verdict === 'selling',
		sitting: evidence?.verdict === 'sitting',
	};
	if (price === null)
		return result;
	result.enough = result.found >= ENOUGH || capped && ceiling.count >= FEW;
	result.close = ceilingPrice !== null && !!ceiling.complete && ceilingPrice <= price * CLOSE;
	if (result.guessed)
		result.grade = 'low';
	else if (result.enough && result.close && result.selling)
		result.grade = 'high';
	else if ((result.found >= FEW || capped) && !result.sitting)
		result.grade = 'medium';
	else
		result.grade = 'low';
	return result;
};

module.exports = {CLOSE, ENOUGH, FEW, combine};
