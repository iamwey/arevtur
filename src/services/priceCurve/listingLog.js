// Remembers the listings that searches returned, so that a later look can tell which of them
// are gone. A listing that is gone was sold or taken down; the log can't tell which, so one
// listing says little and only many together count as evidence of what sells.
//
// An entry is {price, ask, offers, name, own, runes, indexed, first, last, gone, asked, silent, searchId, source,
// value}:
//   silent: how many times in a row the trade site answered a request about it without any listing
//   indexed: when the trade site says it was listed, as first seen at its price; bumps, bumped: how many
//     times the site gave it a later date at the same price, and the latest of those dates
//   details: what else the trade site shows of the item, see buildPriceCheck.js; only for sampled listings
//   price: in exalted orbs, at what the currencies traded for when it was first seen at that price
//   ask: {currency, amount}, the price as the listing states it; missing in entries of earlier versions
//   offers: the prices it was listed at before, oldest first, as {price, indexed, first, until}: seen at
//     that price from `first`, and not sold at it by `until`; missing if there were none
//   own, runes: its stats, see itemStats.readListing
//   indexed: when the trade site says it was listed
//   first: when it was first seen at its current price; last: when it was last seen listed
//   gone: when it was found gone, else 0
//   asked: when the trade site was last asked about it without a clear answer; may be missing
//   value: {key, value}, what it is worth to a buyer, e.g. to the build loaded in PoB
// Times are in ms.
//
// Has no dependencies, so that it can be used outside this app too.

const HOUR = 60 * 60 * 1000;
// a listing counts as evidence once it was looked at again this long after it was first seen
const MIN_SPAN = HOUR;
// a listing is not asked about again sooner than this
const RECHECK_AFTER = HOUR;
// how many listings must have been looked at again before they say anything
const MIN_CHECKED = 3;
// at least this share of them gone: items like these sell
const SELLING_SHARE = .5;
// at most this share gone, after a day or more: they don't
const SITTING_SHARE = .2;
const SITTING_SPAN = 24 * HOUR;
// listings that have been up this long without selling say the same, before any second look
const STALE_AGE = 72 * HOUR;
const MAX_LISTINGS = 3000;
const MAX_OFFERS = 4;
// a followed listing is looked at again once each of these hours has passed since it was first seen
// at its price
const FOLLOW_HOURS = [1, 6, 24, 72];
// a listing the trade site answered nothing about this many times in a row is not followed any further
const SILENT_MAX = 3;
const GONE_KEPT = 14 * 24 * HOUR;

let median = values => {
	let sorted = values.slice().sort((a, b) => a - b);
	let middle = sorted.length >> 1;
	return !sorted.length ? null : sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

let newLog = () => ({listings: {}});

// `listing` is {id, price, name, own, runes, indexed, searchId, source, value}, seen listed now.
let record = (log, listing, now = Date.now()) => {
	let {id, ...seen} = listing;
	let entry = log.listings[id];
	if (!entry)
		return log.listings[id] = {...seen, first: now, last: now, gone: 0};
	// The same amount of the same currency is the same offer, whatever the currencies trade for now.
	let same = entry.ask && seen.ask ?
		entry.ask.currency === seen.ask.currency && entry.ask.amount === seen.ask.amount :
		entry.price === seen.price;
	if (same) {
		// The trade site may date a listing anew although its price did not change: still the same offer.
		if (seen.indexed && entry.indexed && Math.abs(seen.indexed - entry.indexed) > 1000) {
			entry.bumps = (entry.bumps || 0) + (seen.indexed === entry.bumped ? 0 : 1);
			entry.bumped = seen.indexed;
		}
		seen = {...seen, price: entry.price, indexed: entry.indexed || seen.indexed};
	}
	else {
		// At a new price it is a new offer: how long the old one stood says nothing about this one. The
		// old one did not sell for as long as it stood: until the listing was put up anew, if the trade
		// site says when that was, else until it was last seen.
		let until = Math.min(Math.max(seen.indexed || 0, entry.last), now);
		entry.offers = [...entry.offers || [], {price: entry.price, indexed: entry.indexed, first: entry.first, until}].slice(-MAX_OFFERS);
		entry.first = now;
	}
	Object.assign(entry, seen, {value: seen.value || entry.value, last: now, gone: 0});
	delete entry.silent;
	return entry;
};

let markGone = (log, id, now = Date.now()) => {
	let entry = log.listings[id];
	if (entry && !entry.gone)
		entry.gone = now;
};

// The trade site was asked about a listing and the answer did not say whether it is there.
// `silent`: the trade site answered, but without any listing
let markAsked = (log, id, now = Date.now(), silent = false) => {
	let entry = log.listings[id];
	if (!entry)
		return;
	entry.asked = now;
	if (silent)
		entry.silent = (entry.silent || 0) + 1;
};

// Ids of up to `limit` listings to ask the trade site about again: those `wanted(entry, id)`
// that weren't seen, asked about or found gone lately, longest ago first.
let due = (log, wanted, now = Date.now(), limit = 20) => Object.entries(log.listings)
	.filter(([id, entry]) => !entry.gone && now - Math.max(entry.last, entry.asked || 0) >= RECHECK_AFTER && wanted(entry, id))
	.sort((a, b) => a[1].last - b[1].last)
	.slice(0, limit)
	.map(([id]) => id);

// When a followed listing is next to be looked at again, 0 if it is not followed any further: it is
// gone, was seen after the last of FOLLOW_HOURS, or the trade site keeps giving no answer about it.
let followAt = entry => {
	if (entry.gone || entry.silent >= SILENT_MAX)
		return 0;
	let hours = FOLLOW_HOURS.find(hours => entry.first + hours * HOUR > entry.last);
	return hours ? Math.max(entry.first + hours * HOUR, Math.max(entry.last, entry.asked || 0) + RECHECK_AFTER) : 0;
};

// What `entries` say about whether listings like them sell:
// {seen, checked, gone, goneHours, keptHours, listedHours, verdict}
//   checked: how many were looked at again an hour or more after they were first seen
//   gone: how many of those were gone; goneHours: within how many hours, typically
//   keptHours: how long the others have typically been watched
//   listedHours: how long the ones still listed have typically been up, by the trade site
//   verdict: 'selling', 'sitting' or 'unknown'
let evidence = (entries, now = Date.now()) => {
	let checked = entries.filter(entry => (entry.gone || entry.last) - entry.first >= MIN_SPAN);
	let gone = checked.filter(entry => entry.gone);
	let kept = checked.filter(entry => !entry.gone);
	let listed = entries.filter(entry => !entry.gone && entry.indexed);
	let result = {
		seen: entries.length,
		checked: checked.length,
		gone: gone.length,
		goneHours: median(gone.map(entry => (entry.gone - entry.first) / HOUR)),
		keptHours: median(kept.map(entry => (entry.last - entry.first) / HOUR)),
		listedHours: median(listed.map(entry => (now - entry.indexed) / HOUR)),
		verdict: 'unknown',
	};
	if (checked.length >= MIN_CHECKED && gone.length >= checked.length * SELLING_SHARE)
		result.verdict = 'selling';
	else if (checked.length >= MIN_CHECKED && gone.length <= checked.length * SITTING_SHARE && result.keptHours * HOUR >= SITTING_SPAN)
		result.verdict = 'sitting';
	else if (checked.length < MIN_CHECKED && listed.length >= MIN_CHECKED && result.listedHours * HOUR >= STALE_AGE)
		result.verdict = 'sitting';
	return result;
};

// Drops the listings that were found gone long ago, and above the limit the ones nothing was heard of
// for the longest; a listing found gone was heard of then.
let prune = (log, now = Date.now()) => {
	let entries = Object.entries(log.listings)
		.filter(([_, entry]) => !entry.gone || now - entry.gone < GONE_KEPT)
		.sort((a, b) => Math.max(b[1].last, b[1].gone) - Math.max(a[1].last, a[1].gone))
		.slice(0, MAX_LISTINGS);
	log.listings = Object.fromEntries(entries);
	return log;
};

module.exports = {HOUR, MIN_SPAN, RECHECK_AFTER, MIN_CHECKED, STALE_AGE, FOLLOW_HOURS, SILENT_MAX, newLog, record, markGone, markAsked, due, followAt, evidence, prune, median};
