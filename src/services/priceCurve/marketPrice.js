// Puts a price on an item from what the market asks for items like it, and says how far off
// that price may be.
//
// The price is the one at which the item has an even chance to sell within a day. It has three
// parts, each the natural logarithm of a price or of a factor:
//   own    what a regression (marketModel.js) says listings with these stats ask
//   local  how much more or less the listings most like the item ask than the regression says
//   level  how far from what is asked a listing has to be to sell within a day, from how long
//          listings have been up and which were gone when looked at again (saleSpeed.js)
// The range around it is meant to hold the true price 8 times in 10. How wide it has to be was
// measured on made-up markets (see SPREAD_FACTOR); it is the first thing to set anew once there
// are real sales to measure by.
//
// Has no dependencies but saleSpeed.js, so that it can be used outside this app too.

const saleSpeed = require('./saleSpeed');

const HOURS = 24;
// 8 of 10 values of a bell curve are within this many standard deviations
const Z80 = 1.2816;
// listings like the item, relative to the regression: fewer say nothing, and they count as much
// as LOCAL_WEIGHT listings that agree with the regression
const LOCAL_MIN = 5;
const LOCAL_WEIGHT = 8;
// How far apart the listings like the item are priced counts as much as SPREAD_WEIGHT listings
// that are as far apart as the market's: a handful can be close together by chance.
const SPREAD_WEIGHT = 20;
// What the price is unsure by beyond the spread of the listings it rests on, as a share of the
// market's spread: without listings like the item, and with them. Measured: with nothing for
// the second, the range held the price 3 times in 4 after a closer look.
const UNSURE_ALONE = .5;
const UNSURE_LIKE = .35;
// how far what sells within a day is expected to be from what is asked, before any listing's age
// is looked at
const LEVEL_SD = .25;
// the fit of the sale speed is surer of itself than it has reason to be
const SE_FACTOR = 2;
// The price of an item is off by about this share of how far apart listings of one kind are
// priced: part of that spread is sellers asking too much or too little, the rest is what makes
// one item worth more than another without showing in its stats.
const SPREAD_FACTOR = .7;
// a spread to assume where there are too few listings to see one
const SPREAD_UNKNOWN = .6;
// Asks of the last day show the spread; older ones are what nobody wanted. From fewer than
// FRESH_MIN the spread comes out half as wide as it is now and then, so all asks are taken then:
// that errs on the wide side.
const FRESH = 24;
const FRESH_MIN = 25;
// how wide a band of the regression's score to look for listings like the item in, to find WANTED
const BANDS = [.05, .1, .15, .25, .4, .6, .9];
const WANTED = 25;
// the grades: within 1.5 times 8 times in 10, within 2 times 8 times in 10
const HIGH = Math.log(1.5) / Z80;
const MEDIUM = Math.log(2) / Z80;

let median = (values, weights = null) => {
	if (!values.length)
		return null;
	let order = values.map((value, i) => [value, weights ? weights[i] : 1]).sort((a, b) => a[0] - b[0]);
	let half = order.reduce((sum, entry) => sum + entry[1], 0) / 2;
	let sum = 0;
	for (let i = 0; i < order.length; i++) {
		sum += order[i][1];
		if (sum > half)
			return order[i][0];
		if (sum === half)
			return (order[i][0] + order[Math.min(i + 1, order.length - 1)][0]) / 2;
	}
	return order[order.length - 1][0];
};

// how far apart values are, as the standard deviation of a bell curve with the same middle half;
// one odd value does not change it
let spread = values => {
	if (values.length < 4)
		return null;
	let middle = median(values);
	return 1.4826 * median(values.map(value => Math.abs(value - middle)));
};

// `count` of `ids`, evenly spaced: of listings sorted by price, some of every price
let spaced = (ids, count) => ids.length <= count ? ids.slice() :
	Array.from({length: count}, (_, i) => ids[Math.floor((i + .5) * ids.length / count)]);

// What the listings a regression was learned from say about its market. `observations` are
// {x, age, weight}: x is the logarithm of a listing's price less what the regression says, age
// is in hours, weight is how many listings it stands for.
let summarize = observations => {
	let fresh = observations.filter(observation => observation.age <= FRESH);
	let shown = fresh.length >= FRESH_MIN ? fresh : observations;
	return {
		n: observations.length,
		center: median(observations.map(observation => observation.x), observations.map(observation => observation.weight ?? 1)) ?? 0,
		spread: spread(shown.map(observation => observation.x)),
		spreadFrom: shown.length,
		fresh: fresh.length,
	};
};

// How far from the item's the regression's score of a listing may be for the listing to count
// as like the item. `sample` are the listings the regression was learned from, as
// {score, stands}: `stands` is how many listings each stands for. The band is as narrow as
// still holds WANTED listings.
let band = (sample, own) => {
	let expected = delta => sample.reduce((sum, entry) => sum + (Math.abs(entry.score - own) <= delta ? entry.stands ?? 1 : 0), 0);
	return BANDS.find(delta => expected(delta) >= WANTED) ?? BANDS[BANDS.length - 1];
};

// how far from what is asked a listing has to be priced to sell within a day: {shift, sd, known,
// x, se}; x and se are what the sale speed says by itself, and how sure it is of that
let level = speed => {
	let day = saleSpeed.priceFor(speed, HOURS);
	if (!day || !Number.isFinite(day.se))
		return {shift: 0, sd: LEVEL_SD, known: false, x: null, se: null};
	let se = day.se * SE_FACTOR;
	let trust = LEVEL_SD ** 2 / (LEVEL_SD ** 2 + se ** 2);
	return {shift: day.x * trust, sd: Math.sqrt(trust) * se, known: true, x: day.x, se: day.se};
};

// The price of an item.
//   own: the regression's logarithm of the price
//   market: what `summarize` returned
//   speed: what saleSpeed.fit returned for the listings of this type, or null
//   like: {xs, covered}: the listings like the item, as their x; `covered` is whether the search
//     showed all of them (of more than it shows, it shows the cheapest, which says little)
//   ceiling: the logarithm of a price the item cannot sell above, or null
//   beyond: whether the item's stats are outside what the regression was learned from
// Returns {price, low, high, sigma, grade, capped, parts: {own, local, level}, likeCount, spread,
// detail}; `detail` is what went into it, to set the numbers of this file anew from sales.
let estimate = ({own, market, speed = null, like = {xs: [], covered: false}, ceiling = null, beyond = false, thin = false}) => {
	let xs = like.xs || [];
	let useLocal = like.covered && xs.length >= LOCAL_MIN;
	let local = useLocal ? (median(xs) - market.center) * xs.length / (xs.length + LOCAL_WEIGHT) : 0;
	let sold = level(speed);
	let log = own + local + sold.shift;

	let ownSpread = spread(xs);
	let marketSpread = market.spread ?? SPREAD_UNKNOWN;
	let around = ownSpread === null ? marketSpread :
		Math.sqrt((xs.length * ownSpread ** 2 + SPREAD_WEIGHT * marketSpread ** 2) / (xs.length + SPREAD_WEIGHT));
	// without listings like it, the item's price rests on the regression alone
	let alone = (useLocal ? UNSURE_LIKE : UNSURE_ALONE) * marketSpread;
	let sigma = Math.sqrt((SPREAD_FACTOR * around) ** 2 + sold.sd ** 2 + alone ** 2 + (beyond ? .3 ** 2 : 0));

	let capped = ceiling !== null && log > ceiling;
	if (capped)
		log = ceiling;
	// The range is not cut off at the ceiling: better listings miss what the stats do not show.
	// Measured, a range cut off there held the price only half the time.
	return {
		price: Math.exp(log),
		low: Math.exp(log - Z80 * sigma),
		high: Math.exp(log + Z80 * sigma),
		sigma,
		// beyond what the regression has seen it guesses, and how far off it may be there is not known
		// Nor does a thin market get the highest grade: what a few listings of weeks say is not as
		// sure as it looks. Measured, 6 of 10 such prices were within 1.5 times, not 8.
		grade: beyond ? 'low' : sigma <= HIGH && !thin ? 'high' : sigma <= MEDIUM ? 'medium' : 'low',
		thin: thin && !beyond && sigma <= HIGH,
		capped,
		parts: {own, local, level: sold.shift, levelKnown: sold.known},
		likeCount: xs.length,
		spread: around,
		detail: {
			localRaw: useLocal ? median(xs) - market.center : null,
			levelX: sold.x,
			levelSe: sold.se,
			levelSd: sold.sd,
			ownSpread,
			marketSpread,
			spreadFrom: market.spreadFrom ?? null,
			fresh: market.fresh ?? null,
			beyond,
		},
	};
};

module.exports = {HOURS, BANDS, WANTED, HIGH, MEDIUM, median, spread, spaced, summarize, band, level, estimate};
