// Checks the price curve module on made-up markets, against a brute-force answer that sees every listing.
// usage: node test/unit/price-curve-check.js
const pc = require('../../src/services/priceCurve/priceCurve');
let passed = 0, failed = 0;
const check = (name, ok, detail = '') => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? '  [' + String(detail).slice(0, 320) + ']' : ''}`); };
const J = JSON.stringify;

// a small random number generator with a seed, so that a failure can be repeated
const rng = seed => () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
// what the trade site does for 'best listings at `cap` or less': the 10 of highest value
const search = (market, cap) => {
	let found = market.filter(l => l.price <= cap).sort((a, b) => b.value - a.value);
	return {listings: found.slice(0, 10), complete: found.length <= 10};
};
const addLevel = (curve, market, cap, now) => { let {listings, complete} = search(market, cap); pc.addLevel(curve, cap, listings, now, complete); };
// prices `value`, searching as often as the module asks; returns the result and the caps searched
const price = (market, curve, value, now = 1000) => {
	let caps = [];
	let result;
	while ((result = pc.estimate(curve, value, {now})).state === 'search') {
		caps.push(result.nextCap);
		addLevel(curve, market, result.nextCap, now);
		if (caps.length > 12) break;
	}
	return {result, caps};
};
// the true answer: the RANKth cheapest listing in the whole market that is as good
const truth = (market, value) => market.filter(l => l.value >= value).sort((a, b) => a.price - b.price)[pc.RANK - 1]?.price ?? null;

// --- a hand-made market: better items cost more, 4 listings per quality step
let market = [];
[[10, 0.5], [20, 3], [30, 8], [40, 30], [50, 150], [60, 700], [70, 5000]].forEach(([value, base], i) =>
	[1, 1.1, 1.3, 1.6].forEach((factor, j) => market.push({id: `m${i}-${j}`, value, price: base * factor})));

let curve = pc.newCurve();
let first = price(market, curve, 40);
check('first item of a type: priced with at most 4 searches', first.caps.length <= 4 && first.result.state === 'done', J(first.caps));
check('value 40: fewer than 3 as good at 20 or less, 3 or more at 100 or less', first.result.kind === 'range' && first.result.low === 20 && first.result.high === 100, J(first.result));
check('value 40: the search returned every listing as good, so the price is the 3rd cheapest of them, 39', first.result.exact && Math.abs(first.result.price - 39) < 1e-9 && first.result.price === truth(market, 40) && first.result.bound === first.result.price, J([first.result.price, truth(market, 40)]));
check('value 40: says how many listings back it up', first.result.found >= 3 && first.result.rank === 3 && first.result.cheapest === 30, J([first.result.found, first.result.cheapest]));

let again = price(market, curve, 40);
check('same value again: no search', again.caps.length === 0 && again.result.price === first.result.price);
let near = price(market, curve, 38);
check('a value priced by the same levels: no search either', near.caps.length === 0 && near.result.price === first.result.price, J(near));
let junk = price(market, curve, 5);
check('a junk item: 1 or less ("floor")', junk.result.kind === 'floor' && junk.result.high === 1 && junk.result.low === 0 && junk.result.price <= 1, J([junk.caps, junk.result]));
let top = price(market, curve, 70);
check('the best items: between 2000 and 8000', top.result.kind === 'range' && top.result.low === 2000 && top.result.high === 8000 && top.result.price === truth(market, 70), J([top.caps, top.result]));
let dear = [...market, ...[1, 1.1, 1.3, 1.6].map((factor, j) => ({id: `d${j}`, value: 90, price: 60000 * factor}))];
let dearCurve = pc.newCurve();
let dearest = price(dear, dearCurve, 90);
check('items dearer than the highest limit are priced from the search without a limit', dearest.result.kind === 'range' && dearest.result.low === 40000 && dearest.result.high === Infinity && dearest.result.price === truth(dear, 90), J([dearest.caps, dearest.result]));
let better = price(market, curve, 75);
check('better than anything on offer: no price, found 0', better.result.kind === 'none' && better.result.price === null && better.result.bound === null && better.result.found === 0 && better.result.low === Infinity, J(better.result));
let rare = price([...market, {id: 'x1', value: 80, price: 9000}, {id: 'x2', value: 80, price: 9500}], pc.newCurve(), 78);
check('only 2 listings as good at any price: no price, but says what there is', rare.result.kind === 'none' && rare.result.found === 2 && rare.result.cheapest === 9000 && rare.result.price === null, J(rare.result));
check('after pricing these, every item of the type needs at most 9 searches in all', Object.keys(curve.levels).length <= 9 && pc.missingCaps(curve, 1000).length === 9 - Object.keys(curve.levels).length, J(Object.keys(curve.levels)));

// --- a single mispriced listing does not set the price
let withBargain = [...market, {id: 'bargain', value: 65, price: 2}];
let b = price(withBargain, pc.newCurve(), 50);
check('one great item listed for almost nothing does not pull the price down', b.result.price === truth(withBargain, 50) && b.result.price > 100, J([b.result.price, truth(withBargain, 50)]));

// --- many listings as good between two limits: the search returns only the 10 best of them
let crowded = [
	...Array.from({length: 5}, (_, i) => ({id: `lo${i}`, value: 40 + i, price: 60 + 7 * i})),
	...Array.from({length: 30}, (_, i) => ({id: `mid${i}`, value: 50 + i, price: 110 + 9 * i})),
];
let c = price(crowded, pc.newCurve(), 55);
check('crowded: 25 listings are as good, the search shows the 10 best, which cost the most: not exact', c.result.kind === 'range' && !c.result.exact && c.result.low === 100 && c.result.high === 400 && c.result.bound === 308 && truth(crowded, 55) === 173, J([c.result, truth(crowded, 55)]));
check('crowded: the price is read off between the limit below and those 10, and lands near the true 173 where their 3rd cheapest is 308', c.result.price > 100 && c.result.price < 308 && Math.abs(c.result.price / 173 - 1) < 0.15, c.result.price);
let cTop = price(crowded, pc.newCurve(), 72);
check('crowded: an item among the 10 best is priced exactly', cTop.result.exact && cTop.result.price === truth(crowded, 72), J([cTop.result.price, truth(crowded, 72)]));
let cEdge = price(crowded, pc.newCurve(), 44.5);
check('crowded: an item barely better than what the lower limit buys is priced barely above that limit', !cEdge.result.exact && cEdge.result.price > 100 && cEdge.result.price < 125 && truth(crowded, 44.5) === 128, J([cEdge.result.price, truth(crowded, 44.5)]));
let few = [...crowded.slice(0, 5), ...crowded.slice(5, 11)];
let f = price(few, pc.newCurve(), 50);
check('when the search returned all there is, the price is exact even if every listing is as good', f.result.exact && f.result.price === truth(few, 50), J([f.result, truth(few, 50)]));

// --- age
let old = pc.newCurve();
price(market, old, 40, 1000);
let later = 1000 + pc.MAX_AGE + 1;
check('levels older than 6 hours are not used: it asks to search again', pc.estimate(old, 40, {now: later}).state === 'search' && pc.estimate(old, 40, {now: 1000 + pc.MAX_AGE - 1}).state === 'done');
pc.prune(old, later);
check('pruning removes them', Object.keys(old.levels).length === 0);
check('a result says when its oldest level was searched', first.result.at === 1000);

// --- what a level stores survives being saved as JSON
let saved = JSON.parse(JSON.stringify(dearCurve));
check('a curve saved as JSON prices the same, including the level without a limit', 'Infinity' in saved.levels && J(pc.estimate(saved, 90, {now: 1000})) === J(pc.estimate(dearCurve, 90, {now: 1000})) && pc.estimate(saved, 90, {now: 1000}).high === Infinity);
let dirty = pc.newCurve();
pc.addLevel(dirty, 100, [{id: 'a', price: Infinity, value: 5}, {id: 'b', price: 3, value: NaN}, {id: 'c', price: 3, value: 5}], 1000);
check('listings without a usable price or value are dropped', dirty.levels['100'].listings.length === 1);

// --- random markets against the brute-force answer
let worstSearches = 0, outside = 0, priceOutside = 0, exactWrong = 0, total = 0, noneWrong = 0;
let errors = {exact: [], guessed: [], guessedByBound: []};
for (let seed = 1; seed <= 400; seed++) {
	let random = rng(seed);
	let size = 5 + Math.floor(random() ** 2 * 1500);
	// price loosely follows value, with a lot of noise
	let randomMarket = Array.from({length: size}, (_, i) => {
		let value = Math.round(random() * 100 * 10) / 10 - 20;
		return {id: `r${i}`, value, price: Math.round(Math.exp(value / 9 + random() * 4 - 2) * 100) / 100};
	});
	let randomCurve = pc.newCurve();
	for (let k = 0; k < 8; k++) {
		let value = Math.round(random() * 110) - 25;
		let before = Object.keys(randomCurve.levels).length;
		let {result, caps} = price(randomMarket, randomCurve, value);
		if (!before) worstSearches = Math.max(worstSearches, caps.length);
		let t = truth(randomMarket, value);
		total++;
		if (result.kind === 'none') { if (t !== null) noneWrong++; continue; }
		if (t === null || !(t > result.low && t <= result.bound + 1e-9)) outside++;
		if (!(result.price <= result.bound + 1e-9 && result.price >= result.low && result.bound <= result.high)) priceOutside++;
		if (result.exact && Math.abs(result.price - t) > 1e-9) exactWrong++;
		let factor = (a, b) => Math.max(a / b, b / a);
		if (result.exact) errors.exact.push(factor(result.price, t));
		else { errors.guessed.push(factor(result.price, t)); errors.guessedByBound.push(factor(result.bound, t)); }
	}
}
let share = (list, limit) => Math.round(list.filter(v => v <= limit).length / list.length * 100);
console.log(`INFO  ${total} prices in 400 random markets of 5 to 1500 listings: ${errors.exact.length} exact, ${errors.guessed.length} read off between two limits`);
console.log(`INFO  of those read off: typically off by a factor of ${pc.median(errors.guessed).toFixed(2)}, ${share(errors.guessed, 2)}% within a factor of 2; taking the 3rd cheapest shown instead: ${pc.median(errors.guessedByBound).toFixed(2)}, ${share(errors.guessedByBound, 2)}%`);
check('400 random markets: the first item never takes more than 4 searches', worstSearches <= 4, worstSearches);
check(`${total} random prices: the true price is always above the lower limit and at most the bound given`, outside === 0 && noneWrong === 0, J({outside, noneWrong}));
check('the price given always lies between the two as well', priceOutside === 0, priceOutside);
check('a price marked exact is the true price, every time', exactWrong === 0 && errors.exact.length > 500, J({exactWrong, exact: errors.exact.length}));
check('reading a price off between two limits is closer to the truth than taking the 3rd cheapest shown', pc.median(errors.guessed) < pc.median(errors.guessedByBound) && errors.guessed.length > 200, J([pc.median(errors.guessed), pc.median(errors.guessedByBound)]));

// --- back-test arithmetic
let full = pc.newCurve();
pc.CAPS.forEach(cap => addLevel(full, market, cap, 1000));
let samples = [
	{id: 's1', value: 40, price: 39},      // asks what the curve says
	{id: 's2', value: 40, price: 400},     // asks 10 times as much
	{id: 's3', value: 40, price: 10},      // asks a quarter
	{id: 's4', value: 99, price: 5},       // nothing as good on offer
	{id: 'm3-0', value: 40, price: 30},    // one of the curve's own listings: priced without itself
];
let report = pc.backTest(full, samples, {now: 1000});
check('back-test: sorts listings into within, above, below and unmatched', report.count === 5 && report.within === 2 && report.above === 1 && report.below === 1 && report.unmatched === 1 && report.unknown === 0, J([report.within, report.above, report.below, report.unmatched, report.unknown]));
check('back-test: a listing that is in the curve is priced with itself left out', report.rows[4].estimate === 48 && report.rows[0].estimate === 39, J([report.rows[4].estimate, report.rows[0].estimate]));
check('back-test: typical factor is the median of how far off, as a factor', Math.abs(report.typicalFactor - (48 / 30 + 39 / 10) / 2) < 1e-9 && report.compared === 4, J([report.typicalFactor, report.medianRatio]));
check('back-test with a level missing says so instead of guessing', pc.backTest(pc.newCurve(), samples, {now: 1000}).unknown === 5);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
