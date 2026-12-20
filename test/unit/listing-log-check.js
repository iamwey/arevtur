// Checks listingLog.js: a listing's price as it states it, the prices it had before, and when it is followed.
// usage: node test/unit/listing-log-check.js
const ll = require('../../src/services/priceCurve/listingLog');
const H = ll.HOUR;
let passed = 0, failed = 0;
let check = (name, ok, detail = '') => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + detail}`); };
let J = JSON.stringify;

let log = ll.newLog();
let t0 = 1000 * H;
let ask = (currency, amount) => ({currency, amount});
ll.record(log, {id: 'a', price: 300, ask: ask('divine', 1), indexed: t0 - 2 * H}, t0);
check('a new listing starts at the time it was seen', log.listings.a.first === t0 && log.listings.a.last === t0 && log.listings.a.gone === 0 && !log.listings.a.offers);

// the currency trades for something else now: the same offer
ll.record(log, {id: 'a', price: 320, ask: ask('divine', 1), indexed: t0 - 2 * H}, t0 + 2 * H);
check('the same amount of the same currency is the same offer, whatever it converts to now; the price stays as first converted',
	log.listings.a.first === t0 && log.listings.a.last === t0 + 2 * H && log.listings.a.price === 300 && !log.listings.a.offers, J(log.listings.a));

// cheaper, and listed anew by the site an hour before it was seen
ll.record(log, {id: 'a', price: 200, ask: ask('exalted', 200), indexed: t0 + 4 * H}, t0 + 5 * H);
let a = log.listings.a;
check('at another price it is a new offer from now on, and the old one is kept as not sold until the listing was put up anew',
	a.first === t0 + 5 * H && a.price === 200 && J(a.ask) === J(ask('exalted', 200)) && J(a.offers) === J([{price: 300, indexed: t0 - 2 * H, first: t0, until: t0 + 4 * H}]), J(a));

// the site keeps the listing's date: the old offer stood until it was last seen
ll.record(log, {id: 'a', price: 150, ask: ask('exalted', 150), indexed: t0 + 4 * H}, t0 + 9 * H);
check('if the site does not say when it was changed, the old offer stood until it was last seen', a.offers.length === 2 && a.offers[1].until === t0 + 5 * H && a.offers[1].first === t0 + 5 * H && a.first === t0 + 9 * H, J(a.offers));
for (let i = 0; i < 6; i++)
	ll.record(log, {id: 'a', price: 100 - i, ask: ask('exalted', 100 - i), indexed: t0 + 4 * H}, t0 + (10 + i) * H);
check('only the last few earlier prices are kept', a.offers.length === 4 && a.offers[3].price === 96, J(a.offers.map(o => o.price)));

// the trade site dates a listing anew, at the same price
let bumped = ll.newLog();
ll.record(bumped, {id: 'b', price: 7, ask: ask('exalted', 7), indexed: t0 - H}, t0);
ll.record(bumped, {id: 'b', price: 7, ask: ask('exalted', 7), indexed: t0 + H}, t0 + 2 * H);
ll.record(bumped, {id: 'b', price: 7, ask: ask('exalted', 7), indexed: t0 + H}, t0 + 3 * H);
check('a later date at the same price is the same offer: the first date stays, and it is noted that the date moved', bumped.listings.b.indexed === t0 - H && bumped.listings.b.first === t0 && bumped.listings.b.bumps === 1 &&
	bumped.listings.b.bumped === t0 + H && !bumped.listings.b.offers, J(bumped.listings.b));
ll.record(bumped, {id: 'b', price: 5, ask: ask('exalted', 5), indexed: t0 + 4 * H}, t0 + 5 * H);
check('at a new price the date is the new one', bumped.listings.b.indexed === t0 + 4 * H && bumped.listings.b.offers.length === 1 && bumped.listings.b.offers[0].indexed === t0 - H, J(bumped.listings.b));

// entries of earlier versions have no price as stated: the converted price decides
ll.record(log, {id: 'old', price: 10, indexed: t0}, t0);
ll.record(log, {id: 'old', price: 10, ask: ask('exalted', 10), indexed: t0}, t0 + H);
check('an entry without the price as stated goes by the converted price, and gets the stated one when seen', log.listings.old.first === t0 && J(log.listings.old.ask) === J(ask('exalted', 10)) && !log.listings.old.offers, J(log.listings.old));

// when a followed listing is looked at next
let entry = {first: t0, last: t0, gone: 0};
check('a listing is first looked at again an hour after it was seen', ll.followAt(entry) === t0 + H);
entry.last = t0 + 1.2 * H;
check('seen again after an hour, it is next looked at six hours after it was first seen', ll.followAt(entry) === t0 + 6 * H);
entry.last = t0 + 5.8 * H;
check('but not within an hour of when it was last seen', ll.followAt(entry) === t0 + 6.8 * H);
entry.last = t0 + 7 * H;
check('then a day after', ll.followAt(entry) === t0 + 24 * H);
entry.last = t0 + 30 * H;
check('then three days after', ll.followAt(entry) === t0 + 72 * H);
entry.last = t0 + 73 * H;
check('and after that it is not followed any further', ll.followAt(entry) === 0);
check('one that is gone is not followed', ll.followAt({first: t0, last: t0, gone: t0 + H}) === 0);
entry = {first: t0, last: t0, gone: 0, asked: t0 + 3 * H};
check('one that was asked about without an answer is asked about again an hour later', ll.followAt(entry) === t0 + 4 * H);
// the trade site answers without any listing, time and again
let quiet = ll.newLog();
ll.record(quiet, {id: 'q', price: 5, ask: ask('exalted', 5), indexed: t0}, t0);
ll.markAsked(quiet, 'q', t0 + H);
check('a request that did not get through is not held against a listing', !quiet.listings.q.silent && ll.followAt(quiet.listings.q) === t0 + 2 * H);
ll.markAsked(quiet, 'q', t0 + 2 * H, true);
ll.markAsked(quiet, 'q', t0 + 3 * H, true);
check('two answers without any listing: still followed', quiet.listings.q.silent === 2 && ll.followAt(quiet.listings.q) === t0 + 4 * H);
ll.markAsked(quiet, 'q', t0 + 4 * H, true);
check('after the third it is not followed any further, and does not count as gone', ll.followAt(quiet.listings.q) === 0 && quiet.listings.q.gone === 0);
ll.record(quiet, {id: 'q', price: 5, ask: ask('exalted', 5), indexed: t0}, t0 + 9 * H);
check('seen again, it is followed again', quiet.listings.q.silent === undefined && ll.followAt(quiet.listings.q) === t0 + 24 * H);

// due() and followAt agree: what followAt says is due, due() returns
let both = {listings: {x: {first: t0, last: t0 + 5.8 * H, gone: 0}, y: {first: t0, last: t0 + 1.2 * H, gone: 0}}};
let now = t0 + 6.1 * H;
let wanted = e => { let at = ll.followAt(e); return !!at && at <= now; };
check('what is due by its hours is what the log hands out to ask about', J(ll.due(both, wanted, now, 10)) === J(['y']) && Object.values(both.listings).filter(wanted).length === 1, J(ll.due(both, wanted, now, 10)));

// pruning keeps the listings heard of last
let big = ll.newLog();
for (let i = 0; i < 3100; i++)
	big.listings['l' + i] = {first: t0, last: t0 + i, gone: 0};
big.listings.l0.gone = t0 + 5000;
ll.prune(big, t0 + 6000);
check('above 3000 listings the ones not heard of for the longest go; one just found gone was heard of then', Object.keys(big.listings).length === 3000 && !!big.listings.l0 && !big.listings.l1 && !!big.listings.l3099, J(Object.keys(big.listings).length));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
