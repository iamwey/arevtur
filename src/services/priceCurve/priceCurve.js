// Prices an item by what it costs to buy one that is at least as good for one kind of buyer.
//
// A curve belongs to one item type and one buyer, e.g. belts for the build loaded in PoB. It is
// filled by searches of the form 'the best listings at `cap` or less': each adds a level holding
// the listings it returned, as {id, price, value}; price in one currency, value on the buyer's
// own scale. An item of value v is then worth about what the `RANK`th cheapest listing with
// value >= v costs. Searches are only made at the fixed `CAPS`, so that a level answers for every
// item of the type: pricing the first item takes up to 4 searches, later ones fewer or none.
//
// Has no dependencies, so that it can be used outside this app too.

// Price caps of the searches; the last is a search without a cap. Between two caps a price is
// partly guessed (see `estimate`), so wider steps mean rougher prices and narrower steps more
// searches.
const CAPS = [1, 5, 20, 100, 400, 2000, 8000, 40000, Infinity];
// how many listings as good must be on offer before their price counts; 1 would let a single
// mispriced listing set the price
const RANK = 3;
// a level older than this is not used
const MAX_AGE = 6 * 60 * 60 * 1000;
// asked price / estimate outside 1/2..2 counts as off, see `backTest`
const OFF_FACTOR = 2;

let newCurve = () => ({levels: {}});

// `listings` are the best listings at `cap` or less, [{id, price, value}]. `complete` says that
// they are all there is at that price: the search found no more than these.
let addLevel = (curve, cap, listings, now = Date.now(), complete = false) => {
	curve.levels[String(cap)] = {
		at: now,
		complete,
		listings: listings
			.filter(listing => Number.isFinite(listing.price) && Number.isFinite(listing.value))
			.map(({id, price, value, name = ''}) => ({id, price, value, name})),
	};
};

let freshLevels = (curve, now, maxAge = MAX_AGE) =>
	Object.entries(curve.levels || {})
		.filter(([_, level]) => now - level.at <= maxAge)
		.map(([key, level]) => ({cap: Number(key), ...level}));

// removes the levels that are too old to use
let prune = (curve, now = Date.now(), maxAge = MAX_AGE) => {
	let fresh = new Set(freshLevels(curve, now, maxAge).map(level => String(level.cap)));
	Object.keys(curve.levels).filter(key => !fresh.has(key)).forEach(key => delete curve.levels[key]);
	return curve;
};

// caps that still have to be searched before the curve can price every value
let missingCaps = (curve, now = Date.now()) => {
	let fresh = new Set(freshLevels(curve, now).map(level => level.cap));
	return CAPS.filter(cap => !fresh.has(cap));
};

// What an item of `value` is worth by the curve. Returns either
//   {state: 'search', nextCap, searchesLeft}: the level at `nextCap` is needed first, or
//   {state: 'done', kind, low, high, bound, price, exact, cheapest, found, rank, at}:
//     kind 'range': fewer than `rank` listings as good cost the cap `low` or less; `rank` of
//       them are known at `bound` or less, which is at most the next cap, `high`. `price` is the
//       estimate, between the two:
//       - `exact`: the search at `high` returned every listing as good, so `price` is `bound`,
//         what the `rank`th cheapest of them costs.
//       - otherwise there may be more that the search did not return, cheaper ones among them.
//         Then `price` is read off between `low` and `bound` by where `value` lies between the
//         best to be had for `low` and the worst the search at `high` returned.
//     kind 'floor': even at the lowest cap there are `rank`; low is 0, price is `bound`,
//       which is `exact` or not as above
//     kind 'none': fewer than `rank` listings as good are on offer at any price; price and
//       bound are null, `found` and `cheapest` say what there is
//     `found` is how many listings as good are known at `high` or less, `at` when the oldest
//     level used was searched
// `excludeId` leaves one listing out, to price a listing as if it weren't on offer.
let estimate = (curve, value, {now = Date.now(), rank = RANK, excludeId = null} = {}) => {
	let levels = freshLevels(curve, now).map(level =>
		({...level, listings: level.listings.filter(listing => listing.id !== excludeId)}));
	let byCap = new Map(levels.map(level => [level.cap, level]));
	let seen = new Set();
	let all = levels
		.flatMap(level => level.listings)
		.filter(listing => !seen.has(listing.id) && seen.add(listing.id));
	let asGood = all
		.filter(listing => listing.value >= value)
		.sort((a, b) => a.price - b.price);
	let countUpTo = cap => asGood.filter(listing => listing.price <= cap).length;

	// per cap, whether `rank` listings as good cost that or less: true, false, or null if unknown.
	// A search returns the best listings under its cap, so if they aren't among them, there are none.
	let known = CAPS.map(cap => countUpTo(cap) >= rank ? true : byCap.has(cap) ? false : null);
	let hi = known.indexOf(true);
	let lo = known.lastIndexOf(false);
	let unknown = known
		.map((v, i) => i)
		.filter(i => known[i] === null && i > lo && (hi === -1 || i < hi));
	if (unknown.length)
		return {
			state: 'search',
			nextCap: CAPS[unknown[Math.floor(unknown.length / 2)]],
			searchesLeft: Math.ceil(Math.log2(unknown.length + 1)),
		};

	let result = {
		state: 'done',
		kind: hi === -1 ? 'none' : hi === 0 ? 'floor' : 'range',
		low: lo === -1 ? 0 : CAPS[lo],
		high: hi === -1 ? Infinity : CAPS[hi],
		bound: asGood[rank - 1]?.price ?? null,
		price: asGood[rank - 1]?.price ?? null,
		exact: true,
		cheapest: asGood[0]?.price ?? null,
		found: hi === -1 ? asGood.length : countUpTo(CAPS[hi]),
		rank,
		at: Math.min(...levels.map(level => level.at)),
	};
	if (result.kind === 'none')
		return result;

	// The level at `high`, or the next one that was searched: some listing as good that costs
	// more than `low` is known, and it came from such a level. If that search returned a listing
	// that is worse, it returned every one that is as good, as it returns the best first.
	let level = levels
		.filter(level => level.cap >= result.high)
		.sort((a, b) => a.cap - b.cap)[0];
	result.exact = level.complete || level.listings.some(listing => listing.value < value);
	if (result.exact || result.kind === 'floor')
		return result;
	// Otherwise the item is worse than all that the search returned, but better than what `low`
	// buys. The worst that it returned and the best for `low` are both priced exactly.
	let worstReturned = Math.min(...level.listings.map(listing => listing.value));
	let bestForLow = all
		.filter(listing => listing.price <= result.low)
		.map(listing => listing.value)
		.sort((a, b) => b - a)[rank - 1];
	if (bestForLow === undefined || worstReturned <= bestForLow)
		return result;
	let share = Math.min(Math.max((value - bestForLow) / (worstReturned - bestForLow), 0), 1);
	result.price = result.low * (result.bound / result.low) ** share;
	return result;
};

let median = values => {
	let sorted = values.slice().sort((a, b) => a - b);
	if (!sorted.length)
		return null;
	let mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

// Compares the curve with real listings: each of `samples` ({id, price, value}) is priced with
// its own price hidden. Per sample, `ratio` is asked price / estimate and `verdict` one of
//   'within': the two are within a factor of `OFF_FACTOR`
//   'above': the listing asks more than that; overpriced, or worth more to another kind of buyer
//   'below': the listing asks less; a bargain, or the curve is too high
//   'unmatched': nothing as good is on offer, so there is no estimate to compare with
//   'unknown': a level is missing
// `typicalFactor` is the median of how far off the estimate is, as a factor >= 1.
let backTest = (curve, samples, options = {}) => {
	let rows = samples.map(sample => {
		let result = estimate(curve, sample.value, {...options, excludeId: sample.id});
		let ratio = result.state === 'done' && result.price ? sample.price / result.price : null;
		let verdict = result.state !== 'done' ? 'unknown' :
			ratio === null ? 'unmatched' :
				ratio > OFF_FACTOR ? 'above' :
					ratio < 1 / OFF_FACTOR ? 'below' : 'within';
		return {
			id: sample.id, name: sample.name || '', asked: sample.price, value: sample.value,
			estimate: result.price ?? null, low: result.low ?? null, bound: result.bound ?? null,
			exact: result.exact ?? null, ratio, verdict,
		};
	});
	let count = verdict => rows.filter(row => row.verdict === verdict).length;
	let ratios = rows.map(row => row.ratio).filter(ratio => ratio !== null);
	return {
		count: rows.length,
		compared: ratios.length,
		within: count('within'),
		above: count('above'),
		below: count('below'),
		unmatched: count('unmatched'),
		unknown: count('unknown'),
		medianRatio: median(ratios),
		typicalFactor: median(ratios.map(ratio => Math.max(ratio, 1 / ratio))),
		rows,
	};
};

module.exports = {CAPS, RANK, MAX_AGE, OFF_FACTOR, newCurve, addLevel, prune, missingCaps, estimate, backTest, median};
