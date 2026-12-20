// Checks listingLog.js, marketModel.js and priceVerdict.js on made-up data.
// usage: node test/unit/price-parts-check.js
const path = require('path');
const dir = path.join(__dirname, '../../src/services/priceCurve');
const log = require(path.join(dir, 'listingLog.js'));
const model = require(path.join(dir, 'marketModel.js'));
const verdict = require(path.join(dir, 'priceVerdict.js'));
const J = JSON.stringify;
let passed = 0, failed = 0;
const check = (name, ok, detail = '') => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + String(detail).slice(0, 500) + ']' : ''}`); };
const H = log.HOUR;

// --- listing log
let book = log.newLog();
let t0 = 1e12;
['a', 'b', 'c', 'd', 'e', 'f'].forEach((id, i) => log.record(book, {id, price: 100 + i, name: id, own: {}, runes: {}, indexed: t0 - 2 * H, searchId: 's1', source: 'build', value: {key: 'k', value: i}}, t0));
check('a listing just seen is not asked about again', log.due(book, () => true, t0 + H / 2).length === 0 && log.due(book, () => true, t0 + H).length === 6);
check('the ones to ask about are filtered and limited, longest unseen first', J(log.due(book, entry => entry.value.value >= 2, t0 + 2 * H, 3)) === J(['c', 'd', 'e']));
check('listings seen once say nothing yet', log.evidence(Object.values(book.listings), t0 + 2 * H).verdict === 'unknown' && log.evidence(Object.values(book.listings), t0 + 2 * H).checked === 0);
// 5 hours later 4 of the 6 are gone, 2 are still listed
['a', 'b', 'c', 'd'].forEach(id => log.markGone(book, id, t0 + 5 * H));
['e', 'f'].forEach((id, i) => log.record(book, {id, price: 104 + i, name: id, own: {}, runes: {}, indexed: t0 - 2 * H, searchId: 's2', source: 'build', value: null}, t0 + 5 * H));
let e1 = log.evidence(Object.values(book.listings), t0 + 5 * H);
check('4 of 6 gone within 5 hours: selling', e1.verdict === 'selling' && e1.checked === 6 && e1.gone === 4 && e1.goneHours === 5 && e1.keptHours === 5 && e1.listedHours === 7, J(e1));
check('a listing seen again keeps its value for the buyer, and takes the new search id', book.listings.e.value.value === 4 && book.listings.e.searchId === 's2' && book.listings.e.first === t0);
check('gone listings are not asked about again', J(log.due(book, () => true, t0 + 9 * H)) === J(['e', 'f']));
log.record(book, {id: 'f', price: 80, name: 'f', own: {}, runes: {}, indexed: t0 + 6 * H, searchId: 's3', source: 'build', value: null}, t0 + 7 * H);
check('at a new price a listing is watched anew', book.listings.f.first === t0 + 7 * H && book.listings.f.price === 80);
let sitting = log.newLog();
['a', 'b', 'c', 'd', 'e'].forEach(id => log.record(sitting, {id, price: 50, own: {}, runes: {}, indexed: t0 - 100 * H}, t0));
check('not looked at again, but all listed for 4 days: sitting', log.evidence(Object.values(sitting.listings), t0).verdict === 'sitting');
['a', 'b', 'c', 'd', 'e'].forEach(id => log.record(sitting, {id, price: 50, own: {}, runes: {}, indexed: t0 - 100 * H}, t0 + 30 * H));
let e2 = log.evidence(Object.values(sitting.listings), t0 + 30 * H);
check('none of 5 gone after 30 hours: sitting', e2.verdict === 'sitting' && e2.checked === 5 && e2.gone === 0 && e2.keptHours === 30, J(e2));
log.markGone(sitting, 'a', t0 + 40 * H); log.markGone(sitting, 'b', t0 + 40 * H);
check('2 of 5 gone: neither', log.evidence(Object.values(sitting.listings), t0 + 40 * H).verdict === 'unknown');
let big = log.newLog();
for (let i = 0; i < 3100; i++) log.record(big, {id: 'x' + i, price: 1, own: {}, runes: {}}, t0 + i);
log.markGone(big, 'x3099', t0 + 3500);
check('the log is kept to 3000 listings, the longest unseen dropped, and those gone for 2 weeks', Object.keys(log.prune(big, t0 + 4000).listings).length === 3000 && !big.listings.x0 && big.listings.x3099 && !log.prune(big, t0 + 15 * 24 * H).listings.x3099);
check('the log survives being saved', J(JSON.parse(J(book))) === J(book));

// --- market model: a made-up market where price follows 3 stats and ignores 2
let seed = 7;
let random = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
let normal = () => Math.sqrt(-2 * Math.log(random() || 1e-9)) * Math.cos(2 * Math.PI * random());
let roll = (max, chance = .6) => random() < chance ? Math.round(max * (.2 + .8 * random())) : 0;
let truth = stats => Math.exp(.5 + 3 * (stats.life || 0) / 100 + 2 * (stats.res || 0) / 90 + 2.5 * (stats.spirit || 0) / 50);
let market = n => Array.from({length: n}, () => {
	let stats = {life: roll(100), res: roll(90), spirit: roll(50, .3), light: roll(15, .4), thorns: roll(30, .4), rare: roll(10, .02)};
	Object.keys(stats).forEach(key => stats[key] || delete stats[key]);
	// asked prices scatter, and 3 in 10 are far too high
	let price = truth(stats) * Math.exp(.3 * normal()) * (random() < .3 ? 1.5 + 4.5 * random() : 1);
	return {price, stats};
});
let samples = market(180);
let fitted = model.fit(samples, 123);
console.log('INFO  model:', J({usable: fitted.usable, n: fitted.n, rank: +fitted.rank.toFixed(3), factor: +fitted.factor.toFixed(2), features: fitted.features.map(f => [f.key, f.scale, +f.beta.toFixed(2)])}));
let betas = Object.fromEntries(fitted.features.map(f => [f.key, f.beta]));
check('from 180 listings it finds the 3 stats that carry price, in the right order', fitted.usable && fitted.at === 123 && J(fitted.features.slice(0, 3).map(f => f.key)) === J(['life', 'spirit', 'res']), J(fitted.features.map(f => f.key)));
check('the stats that do not are left out or count for little', ['light', 'thorns'].every(key => (betas[key] || 0) < betas.res / 4) && !('rare' in betas), J(betas));
check('it ranks listings it has not seen well', fitted.rank > .7, fitted.rank);
let fresh = market(300);
let trueRank = model.rankCorrelation(fresh.map(s => model.score(fitted, s.stats)), fresh.map(s => Math.log(truth(s.stats))));
check('its score orders new items as their true worth does', trueRank > .9, trueRank);
let lean = fresh.map(s => Math.log(model.predict(fitted, s.stats) / truth(s.stats))).sort((a, b) => a - b)[150];
console.log('INFO  its own price is off from the true worth by a factor of', +Math.exp(lean).toFixed(2), 'in the middle (asks are 1.0 or far above)');
check('its own price leans to the fair listings, not to the overpriced ones', Math.exp(lean) > .7 && Math.exp(lean) < 1.5, Math.exp(lean));
check('more of a stat scores higher, a stat it does not know scores nothing', model.score(fitted, {life: 90}) > model.score(fitted, {life: 40}) && model.score(fitted, {unknown: 99}) === 0 && model.score(fitted, {}) === 0);
let few = model.fit(market(30));
check('30 listings are too few', !few.usable && /only 30 listings/.test(few.reason), few.reason);
let noise = model.fit(Array.from({length: 120}, () => ({price: Math.exp(3 * random()), stats: {life: roll(100), res: roll(90)}})));
check('prices that have nothing to do with the stats: not usable', !noise.usable && !!noise.reason, J([noise.rank, noise.reason]));
let weighted = model.fit(samples.map(s => ({...s, weight: s.price > truth(s.stats) * 1.4 ? .2 : 1.5})));
check('samples can be weighted', weighted.usable && weighted.rank >= fitted.rank - .05, J([weighted.rank, fitted.rank]));
check('the model survives being saved', model.score(JSON.parse(J(fitted)), {life: 50, res: 30}) === model.score(fitted, {life: 50, res: 30}));

// --- verdict
let est = (price, more = {}) => ({price, low: price * .8, bound: price * 1.3, found: 6, ...more});
let v = verdict.combine({build: est(100), market: est(140), ceiling: {price: 180, count: 4, complete: true}, evidence: {verdict: 'selling'}});
check('the buyer who pays more sets the price; 5+ comparables, a close ceiling and sales: high', v.price === 140 && v.buyer === 'market' && v.grade === 'high' && !v.capped && v.high === 180 && v.low === 112, J(v));
v = verdict.combine({build: est(100), ceiling: {price: 60, count: 4, complete: true}, evidence: {verdict: 'selling'}});
check('a better item on offer for less caps the price', v.price === 60 && v.capped && v.high === 60 && v.low === 60 && v.grade === 'high', J(v));
v = verdict.combine({build: est(100), ceiling: {price: 400, count: 2, complete: true}, evidence: {verdict: 'selling'}});
check('a ceiling far above: medium', v.grade === 'medium' && v.price === 100 && v.high === 130, J(v));
check('no sales evidence yet: medium', verdict.combine({build: est(100), ceiling: {price: 120, count: 4, complete: true}, evidence: {verdict: 'unknown'}}).grade === 'medium');
check('a ceiling that could not compare every mod does not make it high', verdict.combine({build: est(100), ceiling: {price: 120, count: 4, complete: false}, evidence: {verdict: 'selling'}}).grade === 'medium');
check('comparables that sit: low', verdict.combine({build: est(100), ceiling: {price: 120, count: 4, complete: true}, evidence: {verdict: 'sitting'}}).grade === 'low');
check('fewer than 3 comparables: low', verdict.combine({build: est(100, {found: 2})}).grade === 'low');
v = verdict.combine({build: {price: null, low: 400, bound: null, found: 1}, ceiling: {price: null, count: 0, complete: true}});
check('nothing as good and nothing better listed: no price', v.price === null && v.grade === 'none' && v.buyer === null, J(v));
v = verdict.combine({build: {price: null, low: 400, bound: null, found: 1}, ceiling: {price: 900, count: 1, complete: true}});
check('only a better item to go by: its price, at most medium', v.price === 900 && v.capped && v.grade === 'medium', J(v));

// --- added with the end-to-end test
{
	let [listingLog, marketModel, priceVerdict] = [log, model, verdict];
	let seen = listingLog.newLog();
	let HOUR = listingLog.HOUR;
	listingLog.record(seen, {id: 'a', price: 5, own: {}, runes: {}}, 0);
	listingLog.record(seen, {id: 'b', price: 5, own: {}, runes: {}}, 0);
	listingLog.markAsked(seen, 'a', 2 * HOUR);
	check('log: a listing that was asked about without an answer is not due again within the hour, but after it', J(listingLog.due(seen, () => true, 2.5 * HOUR)) === J(['b']) && J(listingLog.due(seen, () => true, 3 * HOUR).sort()) === J(['a', 'b']) && !seen.listings.a.gone);
	let fitted = {features: [{key: 'life', scale: 100, beta: 2, max: 150}, {key: 'res', scale: 40, beta: 1, max: 45}]};
	check('model: says of which stats an item has more than any listing it was fitted on', J(marketModel.beyond(fitted, {life: 151, res: 45})) === J(['life']) && J(marketModel.beyond(fitted, {life: 10})) === '[]');
	let estimate = (price, more = {}) => ({state: 'done', kind: 'range', price, low: price / 2, bound: price, high: price * 2, found: 6, ...more});
	let selling = {verdict: 'selling'};
	let guessed = priceVerdict.combine({build: estimate(10), market: estimate(50, {beyond: ['life']}), ceiling: {price: 60, count: 5, complete: true}, evidence: selling});
	let known = priceVerdict.combine({build: estimate(10), market: estimate(50, {beyond: []}), ceiling: {price: 60, count: 5, complete: true}, evidence: selling});
	let capped = priceVerdict.combine({build: estimate(10), market: estimate(50, {beyond: ['life']}), ceiling: {price: 20, count: 5, complete: true}, evidence: selling});
	check('verdict: a market price for more of a stat than the market was learned on is a guess and graded low; not so when real better listings cap it', guessed.guessed && guessed.grade === 'low' && !known.guessed && known.grade === 'high' && !capped.guessed && capped.price === 20 && capped.grade === 'high', J([guessed, known, capped]));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
