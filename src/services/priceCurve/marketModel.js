// Learns from a sample of listings which stats the market pays for: a regression of the
// logarithm of the asked price on the stats, so that each stat multiplies the price rather
// than adding to it.
//
// What it is good for is ranking: which of two items buyers in general would rather have. Its
// own price for an item is rough, so the price comes from real listings that score as high
// (see priceCurve.js), and the model only says which those are.
//
// Asked prices are not sale prices: overpriced listings stay up and pile up. So the fit leans
// to the cheaper listings (an expectile below the middle), and takes a weight per sample, to
// count listings that sold more and listings that sit less.
//
// Has no dependencies, so that it can be used outside this app too.

// fewer samples than this teach nothing
const MIN_SAMPLES = 40;
// a stat that fewer samples have than this is left out
const MIN_STAT_COUNT = 5;
// where between the cheapest (0) and the dearest (1) listings of a kind the fit lies
const TAU = .3;
// pulls the weights of stats towards 0; more for less noise, less for more detail
const RIDGE = 1;
const FOLDS = 5;
// below this rank correlation between its scores and the prices of listings it has not seen,
// the model is not used
const MIN_RANK = .5;

// solves A x = b by elimination; null if A is singular
let solve = (A, b) => {
	let n = b.length;
	let M = A.map((row, i) => [...row, b[i]]);
	for (let column = 0; column < n; column++) {
		let pivot = column;
		for (let row = column + 1; row < n; row++)
			if (Math.abs(M[row][column]) > Math.abs(M[pivot][column]))
				pivot = row;
		if (Math.abs(M[pivot][column]) < 1e-12)
			return null;
		[M[column], M[pivot]] = [M[pivot], M[column]];
		for (let row = column + 1; row < n; row++) {
			let factor = M[row][column] / M[column][column];
			for (let k = column; k <= n; k++)
				M[row][k] -= factor * M[column][k];
		}
	}
	let x = new Array(n).fill(0);
	for (let row = n - 1; row >= 0; row--) {
		let sum = M[row][n];
		for (let k = row + 1; k < n; k++)
			sum -= M[row][k] * x[k];
		x[row] = sum / M[row][row];
	}
	return x;
};

// weighted least squares with a ridge on all but the first column
let leastSquares = (X, y, weights) => {
	let p = X[0].length;
	let A = Array.from({length: p}, (_, i) => new Array(p).fill(0).map((_, j) => i === j && i ? RIDGE : 0));
	let b = new Array(p).fill(0);
	X.forEach((row, i) => {
		for (let j = 0; j < p; j++) {
			if (!row[j])
				continue;
			b[j] += weights[i] * row[j] * y[i];
			for (let k = 0; k < p; k++)
				A[j][k] += weights[i] * row[j] * row[k];
		}
	});
	return solve(A, b);
};

let quantile = (values, q) => {
	let sorted = values.slice().sort((a, b) => a - b);
	return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};

// `samples` are [{price, stats: {key: value}, weight}]. Returns {intercept, features}, features
// as [{key, scale, beta, max}]: a stat's value divided by `scale` (a high roll of it) times
// `beta` is what it adds to the logarithm of the price; `max` is the most of it any sample has.
// Stats that would lower the price are left out: for an item's own mods that is noise, not
// knowledge.
let fitOnce = samples => {
	let counts = {};
	samples.forEach(sample => Object.entries(sample.stats).forEach(([key, value]) => {
		if (value > 0)
			(counts[key] ||= []).push(value);
	}));
	let features = Object.entries(counts)
		.filter(([_, values]) => values.length >= MIN_STAT_COUNT)
		.map(([key, values]) => ({key, scale: quantile(values, .9), beta: 0, max: Math.max(...values)}));
	let y = samples.map(sample => Math.log(sample.price));
	let beta;
	for (let round = 0; round < 8; round++) {
		let X = samples.map(sample => [1, ...features.map(({key, scale}) => Math.max(sample.stats[key] || 0, 0) / scale)]);
		let weights = samples.map(sample => sample.weight ?? 1);
		beta = leastSquares(X, y, weights);
		for (let i = 0; beta && i < 25; i++) {
			let residuals = X.map((row, r) => y[r] - row.reduce((sum, x, j) => sum + x * beta[j], 0));
			let next = leastSquares(X, y, samples.map((sample, r) => (sample.weight ?? 1) * (residuals[r] > 0 ? TAU : 1 - TAU)));
			if (!next)
				break;
			let moved = Math.max(...next.map((value, j) => Math.abs(value - beta[j])));
			beta = next;
			if (moved < 1e-6)
				break;
		}
		if (!beta)
			return null;
		let kept = features.filter((_, j) => beta[j + 1] > 0);
		if (kept.length === features.length)
			break;
		features = kept;
	}
	features.forEach((feature, j) => feature.beta = beta[j + 1]);
	return {intercept: beta[0], features: features.sort((a, b) => b.beta - a.beta)};
};

// what the model adds to the logarithm of the price for these stats
let score = (model, stats) => model.features
	.reduce((sum, {key, scale, beta}) => sum + beta * Math.max(stats[key] || 0, 0) / scale, 0);

// The stats, as keys, of which these have more than any listing the model was fitted on. There
// the model guesses: it has seen no price for that much.
let beyond = (model, stats) => model.features
	.filter(({key, max}) => (stats[key] || 0) > max)
	.map(({key}) => key);

// An item that is good at many things at once costs more than the sum of what its stats add,
// and one that is good at nothing costs less. A sum can't show that, so prices are compared
// with the model's along its own score, and what is left is kept as a curve: {mean, sd, low,
// high, coefficients}, null if there is none to be had.
let bendOf = (model, samples) => {
	let scores = samples.map(sample => score(model, sample.stats));
	let weights = samples.map(sample => sample.weight ?? 1);
	let total = weights.reduce((sum, weight) => sum + weight, 0);
	let mean = scores.reduce((sum, value, i) => sum + weights[i] * value, 0) / total;
	let sd = Math.sqrt(scores.reduce((sum, value, i) => sum + weights[i] * (value - mean) ** 2, 0) / total);
	if (!(sd > 0))
		return null;
	let z = scores.map(value => (value - mean) / sd);
	let left = samples.map((sample, i) => Math.log(sample.price) - model.intercept - scores[i]);
	let X = z.map(value => [1, value, value ** 2]);
	let coefficients = leastSquares(X, left, weights);
	for (let i = 0; coefficients && i < 25; i++) {
		let residuals = X.map((row, r) => left[r] - row.reduce((sum, x, j) => sum + x * coefficients[j], 0));
		let next = leastSquares(X, left, weights.map((weight, r) => weight * (residuals[r] > 0 ? TAU : 1 - TAU)));
		if (!next)
			break;
		let moved = Math.max(...next.map((value, j) => Math.abs(value - coefficients[j])));
		coefficients = next;
		if (moved < 1e-6)
			break;
	}
	if (!coefficients)
		return null;
	let [low, high] = [Math.min(...z), Math.max(...z)];
	// a higher score must never make for a lower price
	let rising = at => sd + coefficients[1] + 2 * coefficients[2] * at > 0;
	return rising(low) && rising(high) ? {mean, sd, low, high, coefficients} : null;
};

// what the curve adds to the logarithm of the price at a score; beyond the scores the model has
// seen, what it adds at the last one it has
let bent = (model, value) => {
	if (!model.bend)
		return 0;
	let {mean, sd, low, high, coefficients} = model.bend;
	let z = Math.min(Math.max((value - mean) / sd, low), high);
	return coefficients[0] + coefficients[1] * z + coefficients[2] * z ** 2;
};

// the logarithm of the price the model has for these stats
let logPrice = (model, stats) => {
	let value = score(model, stats);
	return model.intercept + value + bent(model, value);
};

// the model's own price for these stats
let predict = (model, stats) => Math.exp(logPrice(model, stats));

// rank correlation of two lists
let rankCorrelation = (a, b) => {
	let ranks = values => {
		let order = values.map((value, i) => [value, i]).sort((x, y) => x[0] - y[0]);
		let result = new Array(values.length);
		for (let i = 0; i < order.length;) {
			let j = i;
			while (j < order.length && order[j][0] === order[i][0])
				j++;
			for (let k = i; k < j; k++)
				result[order[k][1]] = (i + j - 1) / 2;
			i = j;
		}
		return result;
	};
	let [ra, rb] = [ranks(a), ranks(b)];
	let mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
	let [ma, mb] = [mean(ra), mean(rb)];
	let covariance = ra.reduce((sum, value, i) => sum + (value - ma) * (rb[i] - mb), 0);
	let spread = Math.sqrt(ra.reduce((sum, value) => sum + (value - ma) ** 2, 0) * rb.reduce((sum, value) => sum + (value - mb) ** 2, 0));
	return spread ? covariance / spread : 0;
};

// Fits the model and tests it on listings it was not fitted on. Returns
// {usable, reason, n, at, intercept, features, bend, rank, factor}:
//   rank: rank correlation between score and asked price on unseen listings, 1 is perfect
//   factor: how far its own price typically is from the asked one on unseen listings, as a
//     factor; with the lean to cheaper listings in it, so not a fair measure of the ranking
//   usable: enough samples, and it ranks unseen listings well enough
let fit = (samples, now = Date.now()) => {
	samples = samples.filter(sample => Number.isFinite(sample.price) && sample.price > 0);
	let result = {usable: false, reason: '', n: samples.length, at: now, intercept: 0, features: [], rank: 0, factor: null};
	if (samples.length < MIN_SAMPLES)
		return {...result, reason: `only ${samples.length} listings, ${MIN_SAMPLES} are needed`};
	let model = fitOnce(samples);
	if (!model || !model.features.length)
		return {...result, reason: 'no stat goes with a higher price'};
	// every 5th sample is left out in turn; the order is the samples' own, which is by search
	let predicted = [];
	let asked = [];
	for (let fold = 0; fold < FOLDS; fold++) {
		let part = fitOnce(samples.filter((_, i) => i % FOLDS !== fold));
		samples.filter((_, i) => i % FOLDS === fold).forEach(sample => {
			predicted.push(part ? part.intercept + score(part, sample.stats) : 0);
			asked.push(Math.log(sample.price));
		});
	}
	let errors = predicted.map((value, i) => Math.abs(value - asked[i])).sort((a, b) => a - b);
	result = {...result, ...model, bend: bendOf(model, samples), rank: rankCorrelation(predicted, asked), factor: Math.exp(errors[errors.length >> 1])};
	result.usable = result.rank >= MIN_RANK;
	if (!result.usable)
		result.reason = 'its ranking of listings it has not seen is too poor';
	return result;
};

module.exports = {MIN_SAMPLES, MIN_STAT_COUNT, TAU, MIN_RANK, fit, score, beyond, logPrice, predict, rankCorrelation};
