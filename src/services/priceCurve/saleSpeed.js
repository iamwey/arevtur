// Learns from listings how fast items sell at which price.
//
// A listing that is priced to sell is gone soon, so the listings found at such a price are all
// young; an overpriced one stays, so those found are of every age. Among the listings found at
// one price, the share that is t hours old is in proportion to the share of all listings put up
// at that price that last t hours or more. How long listings have been up therefore tells how
// long one stays up, with no need to wait and see. Looking at a listing again later adds to it:
// gone or still there after so many hours.
//
// The model: of the listings put up at a price x, the share still there after t hours is
//   S(t) = (1 + t / (a T))^-a,  T = exp(c + k x) hours.
// x is the logarithm of the price relative to some reference, such as what a regression says
// items of that kind ask. k is how much longer a higher price takes. a says how alike the
// listings at one price are: a large a is the same chance to sell in every hour for all of them
// (S(t) = exp(-t / T)); a small one is a mix of listings that go at once and listings that stay,
// as it is when two items that look the same to this app are not the same to buyers.
//
// An observation is one of
//   {x, age, window}: found listed, `age` hours after it was put up, by a search that only
//     shows listings of the last `window` hours
//   {x, age, span, gone}: seen listed at `age` hours, and `span` hours later gone (true) or
//     still there (false)
// each with an optional `weight`.
//
// Has no dependencies, so that it can be used outside this app too.

// T is searched between 3 minutes and a year
const C_MIN = Math.log(.05);
const C_MAX = Math.log(8760);
const K_MAX = 12;
// below this slope the price says too little about the time to sell to read a price off it
const K_MIN = .4;
const SHAPES = [.35, .5, .75, 1.1, 1.6, 2.5, 4, 8, 1000];
// a search without a limit to the age shows listings as old as the league; the model needs an end
const LONGEST = 24 * 90;
const GOLDEN = (Math.sqrt(5) - 1) / 2;

// ln S(t)
let logSurvival = (t, T, a) => a >= 500 ? -t / T : -a * Math.log1p(t / (a * T));
// the integral of S from 0 to w
let area = (w, T, a) => {
	if (a >= 500)
		return -T * Math.expm1(-w / T);
	if (Math.abs(a - 1) < 1e-9)
		return T * Math.log1p(w / T);
	return a * T / (a - 1) * -Math.expm1(-(a - 1) * Math.log1p(w / (a * T)));
};

let logLikelihood = (observations, c, k, a = 1000) => {
	let sum = 0;
	for (let observation of observations) {
		let weight = observation.weight ?? 1;
		let T = Math.exp(c + k * observation.x);
		let age = Math.max(observation.age || 0, 0);
		if (observation.span !== undefined) {
			let kept = logSurvival(age + observation.span, T, a) - logSurvival(age, T, a);
			sum += weight * (observation.gone ? Math.log(Math.max(-Math.expm1(kept), 1e-300)) : kept);
			continue;
		}
		let window = Math.min(Number.isFinite(observation.window) ? observation.window : LONGEST, LONGEST);
		sum += weight * (logSurvival(Math.min(age, window), T, a) - Math.log(area(window, T, a)));
	}
	return sum;
};

// `prior` is {c, cSd, k, kSd}, any of them missing: where the values are expected to be
let penalty = (prior, c, k) =>
	(prior?.cSd ? -.5 * ((c - prior.c) / prior.cSd) ** 2 : 0) +
	(prior?.kSd ? -.5 * ((k - prior.k) / prior.kSd) ** 2 : 0);

// the x in [low, high] at which f is largest; f has one peak there
let peak = (f, low, high, steps = 32) => {
	let a = high - GOLDEN * (high - low), b = low + GOLDEN * (high - low);
	let fa = f(a), fb = f(b);
	for (let i = 0; i < steps; i++)
		if (fa < fb) {
			low = a; a = b; fa = fb; b = low + GOLDEN * (high - low); fb = f(b);
		} else {
			high = b; b = a; fb = fa; a = high - GOLDEN * (high - low); fa = f(a);
		}
	return (low + high) / 2;
};

// Fits c, k and a to the observations. `slope` and `shape` fix k and a, e.g. to what many more
// observations of the same kind of item said. Returns null if there is nothing to fit, else
// {c, k, a, n, cVar, kVar, ckCov}: the variances say how well the observations pin c and k down.
let fit = (observations, {slope = null, shape = null, prior = null} = {}) => {
	observations = observations.filter(observation =>
		Number.isFinite(observation.x) && (observation.span !== undefined ? observation.span > 0 : Number.isFinite(observation.age)));
	if (!observations.length && !prior?.cSd)
		return null;
	let best = null;
	for (let a of shape === null ? SHAPES : [shape]) {
		let objective = (c, k) => logLikelihood(observations, c, k, a) + penalty(prior, c, k);
		let bestC = k => peak(c => objective(c, k), C_MIN, C_MAX);
		let k = slope;
		if (k === null) {
			// the likelihood can have more than one peak in k: a coarse pass first
			let top = -Infinity;
			for (let candidate = 0; candidate <= K_MAX; candidate += .5) {
				let value = objective(bestC(candidate), candidate);
				if (value > top)
					[top, k] = [value, candidate];
			}
			k = peak(candidate => objective(bestC(candidate), candidate), Math.max(0, k - .5), Math.min(K_MAX, k + .5), 20);
		}
		let c = bestC(k);
		let value = objective(c, k);
		if (!best || value > best.value)
			best = {c, k, a, value, objective};
	}
	let {c, k, a, objective} = best;
	// how sharp the peak is, from second differences
	let [dc, dk] = [.05, .05];
	let at = objective(c, k);
	let cc = (objective(c + dc, k) - 2 * at + objective(c - dc, k)) / dc ** 2;
	let result = {c, k, a, n: observations.length, cVar: cc < 0 ? -1 / cc : Infinity, kVar: 0, ckCov: 0};
	if (slope !== null)
		return result;
	let kk = (objective(c, k + dk) - 2 * at + objective(c, k - dk)) / dk ** 2;
	let ck = (objective(c + dc, k + dk) - objective(c + dc, k - dk) - objective(c - dc, k + dk) + objective(c - dc, k - dk)) / (4 * dc * dk);
	let determinant = cc * kk - ck ** 2;
	if (cc < 0 && kk < 0 && determinant > 0)
		Object.assign(result, {cVar: -kk / determinant, kVar: -cc / determinant, ckCov: ck / determinant});
	else
		Object.assign(result, {cVar: Infinity, kVar: Infinity});
	return result;
};

// The price, as x, at which a listing has the chance `share` to be gone within `hours`, and
// how sure that is: {x, se}. Null if the price says too little about the time to sell.
let priceFor = (fitted, hours, share = .5) => {
	if (!fitted || !(fitted.k >= K_MIN))
		return null;
	let {a} = fitted;
	// S(hours) = 1 - share
	let T = a >= 500 ? -hours / Math.log(1 - share) : hours / (a * ((1 - share) ** (-1 / a) - 1));
	let x = (Math.log(T) - fitted.c) / fitted.k;
	let variance = (fitted.cVar + 2 * x * fitted.ckCov + x ** 2 * fitted.kVar) / fitted.k ** 2;
	return {x, se: Math.sqrt(Math.max(variance, 0))};
};

// the chance that a listing put up at price x is gone within `hours`
let goneWithin = (fitted, x, hours) => 1 - Math.exp(logSurvival(hours, Math.exp(fitted.c + fitted.k * x), fitted.a));

module.exports = {K_MIN, logLikelihood, fit, priceFor, goneWithin};
