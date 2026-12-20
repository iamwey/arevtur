// Checks saleSpeed.js, marketPrice.js and the bend of marketModel.js on made-up data.
// usage: node test/unit/market-price-check.js
const path = require('path');
const dir = path.join(__dirname, '../../src/services/priceCurve');
const speed = require(path.join(dir, 'saleSpeed.js'));
const price = require(path.join(dir, 'marketPrice.js'));
const model = require(path.join(dir, 'marketModel.js'));
const J = JSON.stringify;
let passed = 0, failed = 0;
const check = (name, ok, detail = '') => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + String(detail).slice(0, 500) + ']' : ''}`); };
// a random number generator that gives the same numbers every run
let seed = 12345;
let random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
let normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
let near = (a, b, by) => Math.abs(a - b) <= by;

// --- sale speed: listings put up over 300 hours; each stays for a time that grows with its price
const C = Math.log(30), K = 4;
// the price, as x, at which half are gone within a day: T = 24 / ln 2
const DAY_X = (Math.log(24 / Math.LN2) - C) / K;
let listings = [];
for (let i = 0; i < 6000; i++) {
	let x = .3 * normal();
	listings.push({x, age: 300 * random(), life: -Math.exp(C + K * x) * Math.log(1 - random())});
}
// a search for the listings of the last 3 days finds the ones still there
let found = listings.filter(l => l.life > l.age && l.age <= 72);
let seen = found.map(l => ({x: l.x, age: l.age, window: 72}));
let fitted = speed.fit(seen);
let day = speed.priceFor(fitted, 24);
check(`from the ages of ${found.length} listings found: the dearer, the longer it takes, and the price that sells within a day is about right`, found.length > 300 && fitted.k > 2 && fitted.k < 7 && near(day.x, DAY_X, .12) && day.se > 0 && day.se < .2, J([fitted, day, DAY_X]));
check('a cheap listing is likelier to be gone within a day than a dear one', speed.goneWithin(fitted, -.3, 24) > speed.goneWithin(fitted, 0, 24) && speed.goneWithin(fitted, 0, 24) > speed.goneWithin(fitted, .3, 24) &&
	near(speed.goneWithin(fitted, day.x, 24), .5, 1e-6), J([-.3, 0, .3].map(x => speed.goneWithin(fitted, x, 24))));
// looking again 6 hours later says more
let again = found.flatMap(l => l.life > l.age + 6 ? [{x: l.x, age: l.age, span: 6, gone: false}] : [{x: l.x, age: l.age, span: 6, gone: true}]);
let fitted2 = speed.fit([...seen, ...again]);
let day2 = speed.priceFor(fitted2, 24);
check('looking at them again 6 hours later makes it surer', day2.se < day.se && near(day2.x, DAY_X, .1), J([day2, day]));
check('a quarter gone within a day takes a higher price than half gone', speed.priceFor(fitted2, 24, .25).x > day2.x && speed.priceFor(fitted2, 6).x < day2.x);
// listings whose price says nothing about how long they stay
let flat = [];
for (let i = 0; i < 3000; i++) {
	let l = {x: .3 * normal(), age: 300 * random(), life: -30 * Math.log(1 - random())};
	if (l.life > l.age && l.age <= 72) flat.push({x: l.x, age: l.age, window: 72});
}
let fittedFlat = speed.fit(flat);
check('where the price says nothing about the time to sell, no price is read off it', fittedFlat.k < speed.K_MIN && speed.priceFor(fittedFlat, 24) === null && speed.priceFor(null, 24) === null, J(fittedFlat));
check('nothing to fit: no result; a fixed slope is kept', speed.fit([]) === null && speed.fit([{x: NaN, age: 3, window: 72}]) === null && speed.fit(seen, {slope: 3}).k === 3);
let few = seen.slice(0, 12);
let prior = speed.fit(few, {prior: {k: 3, kSd: 1}});
check('with few listings, what is expected beforehand counts', Math.abs(prior.k - 3) < Math.abs(speed.fit(few).k - 3) + 1e-9 && prior.n === 12, J([prior.k, speed.fit(few).k]));
// a mix of listings that go at once and listings that stay
let mixed = [];
for (let i = 0; i < 8000; i++) {
	let x = .3 * normal();
	let l = {x, age: 300 * random(), life: -Math.exp(C + K * x + 1.2 * normal()) * Math.log(1 - random())};
	if (l.life > l.age && l.age <= 72) mixed.push({x: l.x, age: l.age, window: 72});
}
let fittedMixed = speed.fit(mixed);
check('listings that are not alike at one price are seen as such', fittedMixed.a < 500 && fitted.a >= fittedMixed.a, J([fittedMixed.a, fitted.a]));

// --- the middle, the spread, and picking some of every price
check('median: plain, and with weights', price.median([3, 1, 2]) === 2 && price.median([1, 2, 3, 10]) === 2.5 && price.median([1, 2, 3], [1, 1, 5]) === 3 && price.median([]) === null);
check('spread: one odd value does not change it; under 4 values there is none', price.spread([1, 2, 3]) === null && near(price.spread([-1, -.5, 0, .5, 1]), price.spread([-1, -.5, 0, .5, 100]), .4) && price.spread([5, 5, 5, 5]) === 0);
let ids = Array.from({length: 100}, (_, i) => i);
let some = price.spaced(ids, 30);
check('some of every price: 30 of 100, evenly spaced; all of them if there are no more', some.length === 30 && new Set(some).size === 30 && some[0] <= 3 && some[29] >= 96 && some.every((id, i) => !i || id - some[i - 1] >= 3 && id - some[i - 1] <= 4) &&
	J(price.spaced([1, 2, 3], 30)) === J([1, 2, 3]), J(some));
let observations = [...Array.from({length: 30}, (_, i) => ({x: (i - 14.5) * .03, age: 5, weight: 1})), ...Array.from({length: 10}, (_, i) => ({x: 1 + i * .3, age: 100, weight: 1}))];
let summary = price.summarize(observations);
check('a market\'s summary: the middle of all asks, the spread of the asks of the last day', summary.n === 40 && summary.center > -.1 && summary.center < 1.1 && summary.spreadFrom === 30 && near(summary.spread, price.spread(observations.slice(0, 30).map(o => o.x)), 1e-12), J(summary));
check('with too few asks of the last day, the spread is that of all', price.summarize(observations.slice(6)).spreadFrom === 34 && near(price.summarize(observations.slice(6)).spread, price.spread(observations.slice(6).map(o => o.x)), 1e-12));
let sample = Array.from({length: 60}, (_, i) => ({score: i * .05, stands: 2}));
check('the band to look for listings like an item in is as narrow as still holds 25', price.band(sample, 1.5) === .4 && price.band(sample, .1) === .6 && price.band(sample.map(s => ({...s, stands: 20})), 1.5) === .05 && price.band(sample.slice(0, 5), 1.5) === .9,
	J([price.band(sample, 1.5), price.band(sample, .1), price.band(sample.map(s => ({...s, stands: 20})), 1.5), price.band(sample.slice(0, 5), 1.5)]));

// --- the price and its range
let market = {n: 200, center: .1, spread: .25};
let plain = price.estimate({own: Math.log(50), market});
check('with nothing but the regression: its price, a range around it, and not the highest grade', near(plain.price, 50, 1e-9) && plain.low < 50 && plain.high > 50 && near(plain.low * plain.high, 2500, 1e-6) && !plain.capped && plain.likeCount === 0 &&
	plain.parts.local === 0 && plain.parts.level === 0 && !plain.parts.levelKnown && plain.grade !== 'high', J(plain));
let xs = [.28, .3, .32, .3, .29, .31, .3, .3, .33, .27];
let local = price.estimate({own: Math.log(50), market, like: {xs, covered: true}});
check('listings like it that ask more raise the price, the more so the more there are', near(local.parts.local, (.3 - .1) * 10 / 18, 1e-9) && near(local.price, 50 * Math.exp(.2 * 10 / 18), 1e-6) && local.likeCount === 10 && local.sigma < plain.sigma, J(local));
let cheapest = price.estimate({own: Math.log(50), market, like: {xs, covered: false}});
let fewLike = price.estimate({own: Math.log(50), market, like: {xs: xs.slice(0, 4), covered: true}});
check('if the search showed only the cheapest of them, or there are under 5, they do not move the price', cheapest.parts.local === 0 && near(cheapest.price, 50, 1e-9) && fewLike.parts.local === 0 && fewLike.likeCount === 4);
let sure = {c: Math.log(24 / Math.LN2) + 3 * .2, k: 3, a: 1000, n: 500, cVar: .0004, kVar: .0004, ckCov: 0};
let level = price.level(sure);
check('what sells within a day: read off the sale speed, less so the less sure that is', level.known && level.shift < 0 && level.shift > -.2 && near(level.x, -.2, 1e-9) && near(price.level({...sure, cVar: 4}).shift, 0, .01) && !price.level(null).known && price.level(null).shift === 0 &&
	!price.level({...sure, k: .1}).known, J([level, price.level({...sure, cVar: 4})]));
let sold = price.estimate({own: Math.log(50), market, speed: sure});
check('the price moves by that, and says so', near(sold.price, 50 * Math.exp(level.shift), 1e-6) && sold.parts.levelKnown && near(sold.parts.level, level.shift, 1e-12), J(sold));
let capped = price.estimate({own: Math.log(50), market, ceiling: Math.log(30)});
let roofed = price.estimate({own: Math.log(50), market, ceiling: Math.log(55)});
check('better listings limit the price; the range around it stays as wide', capped.capped && near(capped.price, 30, 1e-9) && near(capped.high / 30, plain.high / plain.price, 1e-9) && near(capped.low / 30, plain.low / plain.price, 1e-9) && !roofed.capped && near(roofed.price, 50, 1e-9) && near(roofed.high, plain.high, 1e-9) && plain.high > 55, J([capped, roofed]));
let liked = price.estimate({own: 3, market: {n: 200, center: 0, spread: .4}, like: {xs, covered: true}});
let unliked = price.estimate({own: 3, market: {n: 200, center: 0, spread: .4}});
check('with listings like it the price is surer than without, but not as sure as their spread alone would have it', near(liked.sigma ** 2, (.7 * liked.spread) ** 2 + liked.detail.levelSd ** 2 + (.35 * .4) ** 2, 1e-9) &&
	near(unliked.sigma ** 2, (.7 * .4) ** 2 + unliked.detail.levelSd ** 2 + (.5 * .4) ** 2, 1e-9), J([liked.sigma, liked.spread, unliked.sigma]));
let beyond = price.estimate({own: Math.log(50), market, beyond: true});
check('more of a stat than the regression has seen widens the range', beyond.sigma > plain.sigma && near(beyond.price, 50, 1e-9));
let tight = price.estimate({own: 3, market: {n: 200, center: 0, spread: .1}, like: {xs: xs.map(x => x * .3), covered: true}});
let wide = price.estimate({own: 3, market: {n: 200, center: 0, spread: .9}, like: {xs: xs.map(x => (x - .3) * 30), covered: true}});
check('the grade goes by how wide the range is: high where listings of a kind are priced close together, low where far apart', tight.grade === 'high' && tight.sigma <= price.HIGH && wide.grade === 'low' && wide.sigma > price.MEDIUM, J([tight.sigma, wide.sigma, price.HIGH, price.MEDIUM]));
let thin = price.estimate({own: 3, market: {n: 200, center: 0, spread: .1}, like: {xs: xs.map(x => x * .3), covered: true}, thin: true});
check('in a thin market the grade is medium at most, and the price says that this is why', thin.grade === 'medium' && thin.thin && near(thin.sigma, tight.sigma, 1e-12) && !tight.thin && !price.estimate({own: 3, market: {n: 200, center: 0, spread: .9}, thin: true}).thin, J([thin.grade, thin.thin, tight.thin]));
let lucky = price.estimate({own: 3, market: {n: 200, center: 0, spread: .6}, like: {xs: [.3, .31, .3, .29, .3, .3], covered: true}});
check('a handful of listings that happen to be priced alike in a market that is not do not make for the highest grade', lucky.grade !== 'high', J(lucky.sigma));
check('a market whose spread could not be seen is taken for a wide one', price.estimate({own: 3, market: {n: 3, center: 0, spread: null}}).grade === 'low');

// --- the bend: items that are good at many things cost more than the sum of their stats says
let samples = [];
for (let i = 0; i < 240; i++) {
	let life = 20 + 130 * random(), res = 90 * random();
	let sum = .03 * life + .015 * res;
	samples.push({price: Math.exp(-1 + sum + .09 * Math.max(sum - 2.5, 0) ** 2 * 3 + .1 * normal()), stats: {life, res}});
}
let truth = stats => { let sum = .03 * stats.life + .015 * stats.res; return -1 + sum + .27 * Math.max(sum - 2.5, 0) ** 2; };
let fittedModel = model.fit(samples);
let straight = {...fittedModel, bend: null};
let best = {life: 145, res: 85}, poor = {life: 30, res: 10};
let off = (m, stats) => Math.abs(model.logPrice(m, stats) - truth(stats));
check('prices that rise faster at the top: the model bends with them and is closer for the best items', fittedModel.usable && fittedModel.bend && fittedModel.bend.coefficients[2] > 0 && off(fittedModel, best) < off(straight, best) && off(fittedModel, best) < .35 && off(fittedModel, poor) < .35,
	J([fittedModel.bend, off(fittedModel, best), off(straight, best), off(fittedModel, poor)]));
check('the price never falls when the score rises, and beyond the scores seen the bend stays as it is at the last', [0, 1, 2, 3, 4, 5, 6].every(i => model.logPrice(fittedModel, {life: 20 + 25 * i, res: 40}) < model.logPrice(fittedModel, {life: 45 + 25 * i, res: 40})) &&
	near(model.logPrice(fittedModel, {life: 400, res: 90}) - model.logPrice(fittedModel, {life: 300, res: 90}), model.score(fittedModel, {life: 400, res: 90}) - model.score(fittedModel, {life: 300, res: 90}), 1e-9));
check('predict is the price of logPrice; the score is what the trade site can sum up', near(model.predict(fittedModel, best), Math.exp(model.logPrice(fittedModel, best)), 1e-9) &&
	near(model.score(fittedModel, best), fittedModel.features.reduce((sum, f) => sum + f.beta / f.scale * best[f.key], 0), 1e-9));
let line = [];
for (let i = 0; i < 240; i++) {
	let life = 20 + 130 * random();
	line.push({price: Math.exp(.03 * life + .1 * normal()), stats: {life}});
}
let fittedLine = model.fit(line);
check('prices that follow the sum of the stats: hardly any bend', fittedLine.usable && (!fittedLine.bend || Math.abs(model.logPrice(fittedLine, {life: 140}) - model.logPrice({...fittedLine, bend: null}, {life: 140})) < .25), J(fittedLine.bend));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
