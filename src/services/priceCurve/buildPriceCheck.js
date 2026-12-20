const fs = require('fs');
const path = require('path');
const priceCurve = require('./priceCurve');
const itemStats = require('./itemStats');
const listingLog = require('./listingLog');
const marketModel = require('./marketModel');
const marketPrice = require('./marketPrice');
const saleSpeed = require('./saleSpeed');
const priceVerdict = require('./priceVerdict');
const appData = require('../appData');
const configData = require('../config/configData');
const apiConstants = require('../apiConstants');
const pobApi = require('../pobApi/pobApi');
const ItemData = require('../ItemData');
const UnifiedQueryParams = require('../UnifiedQueryParams');
const TradeQuery = require('../tradeQuery/TradeQuery');
const {round} = require('../../util/util');

// item class in a copied item's text -> the trade site's name of that type
const TRADE_TYPES = {
	'Rings': 'Ring',
	'Amulets': 'Amulet',
	'Belts': 'Belt',
	'Body Armours': 'Body Armour',
	'Helmets': 'Helmet',
	'Gloves': 'Gloves',
	'Boots': 'Boots',
	'Shields': 'Shield',
	'Bucklers': 'Buckler',
	'Foci': 'Focus',
	'Quivers': 'Quiver',
	'Bows': 'Bow',
	'Crossbows': 'Crossbow',
	'Quarterstaves': 'Quarterstaff',
	'Staves': 'Staff',
	'Wands': 'Wand',
	'Sceptres': 'Sceptre',
	'Spears': 'Spear',
	'Flails': 'Flail',
	'One Hand Maces': 'One Handed Mace',
	'Two Hand Maces': 'Two Handed Mace',
};
// Item classes whose base types differ in their implicit mod only. For every other class, a
// listing can only pass for 'at least as good in every mod' if it is of the same base type.
const ANY_BASE_CLASSES = ['Rings', 'Amulets', 'Belts', 'Quivers'];
// Item classes whose worth is in their mods. What the market pays for is only learned for
// these: the others are also bought for their damage or defences, which are not mods.
const MARKET_CLASSES = ['Rings', 'Amulets', 'Belts', 'Quivers'];
// how many listings of a search make a level: the best for the buyer at that price or less
const LEVEL_SIZE = 10;
// how many of the cheapest listings that are better in every mod a search for them gets
const BETTER_SIZE = 10;
// how many of the next best the back-test prices; they cost another request, but not another search
const SAMPLE_SIZE = 10;
// how many listings of each price band the market is learned from
const MARKET_SIZE = 30;
// how many listings a search shows at most
const SHOWN = 100;
// The market is learned from the newest listings: those of the shortest of these times that is
// expected to hold `least` of the type, going by how many the last day has. What was just put up
// is what sellers ask now, cheap and dear alike; what has been up for long is what nobody
// wanted. And the trade site counts and sorts 10000 listings at most, so of a longer time on a
// busy market it shows only a part.
const WINDOWS = [
	{option: '1hour', hours: 1, least: 300},
	{option: '3hours', hours: 3, least: 300},
	{option: '12hours', hours: 12, least: 300},
	{option: '1day', hours: 24, least: 300},
	{option: '3days', hours: 72, least: 300},
	{option: '1week', hours: 168, least: 100},
	{option: '2weeks', hours: 336, least: 0},
];
// the time whose listings say how busy the market is
const DAY = WINDOWS[3];
// the longest time of a market with enough listings; listings like an item are looked for in it
// if the newest have hardly any
const LONG = WINDOWS[4];
// newest first, as the trade site's own page asks for it
const NEWEST = {indexed: 'desc'};
// How the market is sampled, as a number. A model learned from a sample taken another way is not
// used: up to 1 the sample was the cheapest listings of each price band, which on a busy market
// are thousands at one round price.
const SAMPLER = 2;
// Listings with the same stats priced further apart than this (the natural logarithm of a factor
// of 4.5) say too little about what an item sells for: the market is not priced by.
const SPREAD_MAX = 1.5;
// a listing sampled longer ago than this is not learned from again
const SAMPLE_MAX_AGE = 3 * 24 * 60 * 60 * 1000;
// how many listings like the item a check loads, and below how many it looks over a longer time
const LIKE_SIZE = 25;
const LIKE_MIN = 8;
// how fast listings sell is learned from at least this many, seen in this time
const SPEED_MIN = 30;
const SPEED_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
// where the fit of the sale speed starts from, see saleSpeed.fit
const SPEED_PRIOR = {k: 3, kSd: 3};
// below this price, in exalted orbs, an item gets no search for better ones
const JUNK = 1;
// a model older than this is not used; prices move
const MODEL_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
// how many stat ids the search for what the market values asks the trade site to weigh
const MARKET_WEIGHTS = 24;
// a listing loaded longer ago than this is loaded again when a search returns it
const LISTING_MAX_AGE = 10 * 60 * 1000;
// how many listings seen earlier one check asks the trade site about again, in how many
// requests at most; a request takes 10 listings that came from the same search
const LOOK_AGAIN = 40;
const LOOK_AGAIN_REQUESTS = 5;
// Following: every FOLLOW_EVERY ms, if nothing else runs, up to FOLLOW_SIZE of the listings that
// are due are asked about in FOLLOW_REQUESTS requests, so that a price check never waits long.
const FOLLOW_EVERY = 60 * 1000;
const FOLLOW_SIZE = 27;
const FOLLOW_REQUESTS = 3;

let hash = string => {
	let h = 5381;
	for (let i = 0; i < string.length; i++)
		h = (h * 33 ^ string.charCodeAt(i)) >>> 0;
	return h.toString(36);
};

// Prices non-unique items from the instant buyout listings of the trade site.
// - For the market: what the item sells for within about a day. A regression learned from a
//   sample of the newest listings (`learnMarket`, marketModel.js) says what items with its stats
//   ask; the newest listings that score like the item say how much more or less its kind asks;
//   and how long listings have been up, and which were gone or cheaper when looked at again, say
//   how far from what is asked an item has to be priced to sell (marketPrice.js, saleSpeed.js).
//   Only for the item classes whose worth is in their mods.
// - For the build loaded in PoB: what an item costs that PoB values at least as much for that
//   build (priceCurve.js). That is what it costs to buy one as good, not what this one sells
//   for; it is the only price where the market was not learned.
// - The ceiling: what listings cost that are at least as good in every mod (itemStats.js).
// It remembers the listings it saw and looks at them again, to learn which sell (listingLog.js).
// Each search is a real trade site search and counts towards its rate limit, so nothing here
// searches unless asked to: `peek` only reads what earlier searches left. The one thing it does
// unasked is to look again at listings it sampled, and only once that was turned on (`following`).
// PoE 2 only.
class BuildPriceCheck {
	#saved = null;
	#logs = null;
	// goes up whenever the listings seen change
	#logStamp = 0;
	#index = null;
	#queue = Promise.resolve();
	#running = null;
	#divine = 0;
	// listing id -> when it was loaded
	#loaded = new Map();
	// {id, at}: a listing a search returned last, so one that was there at that time
	#alive = null;
	// type and league -> {stamp, fit, info}, see `#speed`
	#speeds = new Map();
	// how many searches returned listings far over their price limit
	capWarnings = 0;
	// how many searches for listings like an item returned mostly listings that are not like it
	scoreWarnings = 0;
	// following makes no request before this time: its last ones did not get through
	#followRest = 0;

	constructor() {
		// see `followTick`; the timer must not keep a script alive that only loads this file
		let timer = setInterval(() => this.followTick().catch(e => console.warn('BuildPriceCheck, following failed', e)), FOLLOW_EVERY);
		timer.unref?.();
	}

	get file() {
		return path.resolve(appData.basePath, 'priceCurves.json');
	}

	get listingsFile() {
		return path.resolve(appData.basePath, 'priceListings.json');
	}

	get backTestFile() {
		return path.resolve(appData.basePath, 'priceBackTest.json');
	}

	// {tradeType, market} if items of this class can be priced, else null; `market` says whether
	// what the market pays for can be learned for it
	type(itemClass) {
		let tradeType = TRADE_TYPES[itemClass];
		return tradeType && configData.config.version2 ? {tradeType, market: MARKET_CLASSES.includes(itemClass)} : null;
	}

	// whether items of this class get a sale price: the market of their type is learned
	hasMarket(itemClass) {
		let type = this.type(itemClass);
		return !!type && !!this.#model(type);
	}

	// What is known about `item` (as itemReader.read returns it) without searching. `value` is
	// PoB's value of it for the build. Resolves as `check` does.
	async peek(item, value) {
		let type = this.#requireType(item.itemClass);
		return this.#describe(await this.#assess(type, item, value));
	}

	// Prices the item with as few searches as it takes.
	// Where the market was learned, the item has a price before any search. This looks closer:
	// one search for listings like the item, a second one if there are hardly any, and one for
	// listings that are better in every mod. `forBuild` adds what an item as good costs the
	// build (at most 4 searches). Where the market was not learned, that is the only price.
	// Then it looks again at listings seen earlier, which takes no search.
	// `onProgress({done, left})` is called before each search, `onTurn()` when its turn has come
	// (see `running`). Rejects if the price can't be
	// had; if a later step fails, the result has what it says in `problem` and that step is
	// left to do.
	// Resolves to {state, basis, pending, due, verdict, build, ceiling, speed, texts, problem}:
	//   state: 'done' when there is a price, else 'search'
	//   basis: 'market' or 'build', what the price rests on
	//   pending: how many searches at most are left to do
	//   due: how many listings seen earlier can be looked at again, which takes no search
	//   verdict: {price, low, high, grade, capped, ...}, see `#assess`
	//   build: see priceCurve.estimate; null if PoB has no value for the item
	//   ceiling: null while not searched for, else {price, cheapest, count, total, rank, prices,
	//     complete, compared, skipped}: what the `rank`th cheapest listing costs that is at least
	//     as good in every mod, null if there are fewer than 3; how many of them the search got,
	//     how many there are in all, and what they cost, cheapest first; whether every mod could
	//     be compared, how many were, and which were not
	//   speed: null, or {listings, followed, gone}: how many listings say how fast items of this
	//     type sell, how many of them were looked at again, and how many of those were gone
	check(item, value, onProgress = () => 0, {forBuild = false, onTurn = () => 0} = {}) {
		let type = this.#requireType(item.itemClass);
		return this.#inTurn(async () => {
			this.#running = {what: 'check', itemClass: item.itemClass};
			onTurn();
			let done = 0;
			let step = async () => onProgress({done: done++, left: (await this.#assess(type, item, value, forBuild)).pending});

			let settle = async buyer => {
				let result;
				for (let i = 0; (result = priceCurve.estimate(buyer.curve, buyer.value)).state === 'search'; i++) {
					if (i > priceCurve.CAPS.length)
						throw new Error('The price check did not settle');
					await step();
					await this.#addLevel(type, buyer, result.nextCap, LEVEL_SIZE);
				}
			};
			// What goes wrong after the price is had must not take it away.
			let problem = '';
			let attempt = (what, handler) => handler().catch(e => {
				console.warn(`BuildPriceCheck, ${what} failed`, e);
				problem ||= `${what} failed: ${e?.message || e}`;
			});

			let market = await this.#market(type, item);
			if (!market)
				await settle(await this.#buildBuyer(type, value));
			else if (!this.#like(market.key)) {
				await step();
				await this.#searchLike(type, market, step);
			}
			if (market && forBuild && Number.isFinite(value))
				await attempt('The search for what it costs your build', async () => settle(await this.#buildBuyer(type, value)));
			await attempt('The search for better listings', async () => {
				let assessed = await this.#assess(type, item, value, forBuild);
				if (!assessed.ceilingNeeded)
					return;
				await step();
				await this.#searchCeiling(type, item, assessed.better);
			});
			await attempt('The look at listings seen earlier', async () =>
				this.#lookAgain(type, (await this.#assess(type, item, value, forBuild)).watched));
			return {...await this.#describe(await this.#assess(type, item, value, forBuild)), problem};
		});
	}

	// Searches every level anew and, with each search, gets the listings that just missed the
	// level: next best for the build, and not part of the curve. Prices those by the curve and
	// compares with what they ask. `onProgress({done, of})` is called before each search.
	// Resolves to priceCurve.backTest's report, which is also written to `backTestFile`.
	backTest(itemClass, onProgress = () => 0) {
		let type = this.#requireType(itemClass);
		return this.#inTurn(async () => {
			this.#running = {what: 'test', itemClass};
			let buyer = await this.#buildBuyer(type, 0);
			let {curve} = buyer;
			let samples = [];
			for (let [done, cap] of priceCurve.CAPS.entries()) {
				onProgress({done, of: priceCurve.CAPS.length});
				samples.push(...await this.#addLevel(type, buyer, cap, LEVEL_SIZE + SAMPLE_SIZE));
			}
			// A listing that is in a level was picked for being the best at its price, so it says
			// nothing about listings in general.
			let inLevels = new Set(Object.values(curve.levels).flatMap(level => level.listings.map(listing => listing.id)));
			samples = samples.filter((sample, i) =>
				!inLevels.has(sample.id) && samples.findIndex(other => other.id === sample.id) === i);
			let report = priceCurve.backTest(curve, samples);
			let saved = {
				at: new Date().toISOString(),
				league: configData.config.league,
				type: type.tradeType,
				rank: priceCurve.RANK,
				offFactor: priceCurve.OFF_FACTOR,
				searches: priceCurve.CAPS.length,
				caps: priceCurve.CAPS.map(cap => Number.isFinite(cap) ? cap : 'none'),
				levels: priceCurve.CAPS.map(cap => curve.levels[String(cap)].listings
					.map(({price, value, name}) => ({price, value, name}))),
				...report,
				// the trade site's listing ids aren't needed to read the report
				rows: report.rows.map(({id, ...row}) => row),
			};
			try {
				fs.writeFileSync(this.backTestFile, JSON.stringify(saved, null, '\t'));
			} catch (e) {
				console.warn('BuildPriceCheck, could not save the back-test', e);
			}
			return report;
		});
	}

	// Takes a sample of the type's newest listings in every price band and learns from it which
	// stats the market pays for, how far apart items of one kind are priced, and how long listings
	// stay up. The newest are of the last hour on a busy market, of a longer time on a quiet one.
	// One search to see how busy it is, then one per band; `onProgress({done, of})` is called
	// before each. Resolves as `marketInfo` does.
	learnMarket(itemClass, onProgress = () => 0) {
		let type = this.#requireType(itemClass);
		if (!type.market)
			throw new Error(`What the market pays for can't be learned for items of class '${itemClass}'`);
		return this.#inTurn(async () => {
			let of = this.learnSearches;
			let running = this.#running = {what: 'learn', itemClass, done: 0, of};
			let listedWithin = (apiQuery, option, sort) => {
				let filters = BuildPriceCheck.#tradeFilters(apiQuery);
				filters.indexed = {option};
				apiQuery.sort = sort;
				return filters;
			};
			onProgress({done: 0, of});
			let {total: perDay} = await this.#search(type, {
				source: 'market', note: 'market size', pick: () => [],
				alter: apiQuery => listedWithin(apiQuery, DAY.option, apiConstants.sort.price),
			});
			let window = WINDOWS.find(window => perDay * window.hours / DAY.hours >= window.least);

			let started = Date.now();
			let log = this.#log(type);
			let lowest = 0;
			for (let [done, cap] of priceCurve.CAPS.entries()) {
				running.done = done + 1;
				onProgress({done: done + 1, of});
				let min = lowest;
				let {listings, total} = await this.#search(type, {
					cap, source: 'market', note: 'market sample', window: window.hours, newest: true,
					pick: ids => marketPrice.spaced(ids, MARKET_SIZE),
					alter: apiQuery => {
						let filters = listedWithin(apiQuery, window.option, NEWEST);
						if (min)
							filters.price.min = min;
					},
				}).catch(e => {
					throw new Error(`The search for the newest listings failed: ${e?.message || e}`);
				});
				// A band's newest listings are some of every price in it. In the regression each
				// band counts alike, so that the dear listings, which are few, say as much as the
				// cheap; for counting, a listing stands for its share of the whole band.
				listings.forEach(listing => Object.assign(log.listings[listing.id], {
					sampled: started,
					sampler: SAMPLER,
					weight: Math.min(total, SHOWN) / listings.length,
					stands: total / listings.length,
				}));
				lowest = cap;
			}

			let index = await this.#statIndex();
			let features = entry => BuildPriceCheck.#features(entry, index);
			let sampled = Object.values(log.listings)
				.filter(entry => entry.sampler === SAMPLER && entry.sampled && started - entry.sampled <= SAMPLE_MAX_AGE)
				.sort((a, b) => a.sampled - b.sampled || a.first - b.first);
			let model = marketModel.fit(sampled.map(entry => ({price: entry.price, stats: features(entry), weight: entry.weight})));
			// '#% to Fire Resistance' -> 'Fire Resistance'
			model.features.forEach(feature => feature.text = feature.key.startsWith('pool:') ?
				`total ${feature.key.slice(5)}` :
				(index.texts.get(feature.key) || feature.key).replace(/#%? ?/g, '').replace(/^to /, '').trim());
			let current = sampled.filter(entry => entry.sampled === started);
			Object.assign(model, {
				sampler: SAMPLER,
				window: window.hours,
				listed: perDay,
				market: marketPrice.summarize(current.map(entry => ({
					x: Math.log(entry.price) - marketModel.logPrice(model, features(entry)),
					age: (started - entry.indexed) / listingLog.HOUR,
					weight: entry.weight,
				}))),
				sample: current.map(entry => ({score: round(marketModel.score(model, features(entry)), 3), stands: round(entry.stands, 2)})),
			});
			this.#files().models[this.#typeKey(type)] = model;
			this.#save();
			this.#saveLogs();
			return this.marketInfo(itemClass);
		});
	}

	// What was learned about the market of this item class, or null:
	// {usable, reason, again, apart, n, at, rank, factor, stale, top, spread, window, listed};
	// `again` is whether learning it again could make it usable; `apart` that it is not used
	// because listings with the same stats are priced too far apart; `top` are the
	// names of the stats that raise the price most, `spread` is how far apart listings of one
	// kind are priced, as a factor, `window` is how many hours of listings it was learned from
	// and `listed` how many were put up in the last day; see marketModel.fit for the rest.
	marketInfo(itemClass) {
		let type = this.#requireType(itemClass);
		let model = this.#files().models[this.#typeKey(type)];
		if (!model)
			return null;
		let {usable, reason, n, at, rank, factor} = model;
		if (usable && (!model.market || model.sampler !== SAMPLER))
			[usable, reason] = [false, 'it was learned by an earlier version of the price check'];
		let apart = usable && model.market.spread > SPREAD_MAX;
		if (apart)
			[usable, reason] = [false, `listings with the same stats were priced a factor of ${round(Math.exp(model.market.spread), 1)} apart, which is too far to price by`];
		return {
			usable, reason, n, at, rank, factor,
			again: !apart,
			apart,
			stale: Date.now() - at > MODEL_MAX_AGE,
			top: model.features.slice(0, 5).map(feature => feature.text),
			spread: model.market?.spread ? Math.exp(model.market.spread) : null,
			window: model.window || 0,
			listed: model.listed ?? null,
		};
	}

	// What a running check or back-test is waiting for when the trade site's rate limit holds
	// its next request back, as a sentence; '' when it isn't.
	get waitText() {
		let waits = [[TradeQuery.searcher.rateLimitWait, 'searches'], [TradeQuery.itemGetter.rateLimitWait, 'listing requests']];
		for (let [wait, requests] of waits) {
			let remaining = wait.until - Date.now();
			// the usual half second between requests isn't worth a mention
			if (remaining < 1500)
				continue;
			let seconds = Math.ceil(remaining / 1000);
			let duration = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
			return wait.restricted ?
				`The trade site is refusing ${requests} from this connection for another ${duration}.` :
				`Next request in ${duration}, to stay under the trade site's rate limit.`;
		}
		return '';
	}

	// how many searches `backTest` and `learnMarket` make
	get backTestSearches() {
		return priceCurve.CAPS.length;
	}

	get learnSearches() {
		return priceCurve.CAPS.length + 1;
	}

	// Whether the listings sampled are followed. If they are, the trade site is asked about them
	// again about 1, 6, 24 and 72 hours after they were seen, a few at a time, for as long as the
	// app runs: still there, and at what price? That says which sell. It takes no search, only
	// requests for listings, but they are made without anyone asking at that moment, so it is off
	// until it is turned on.
	get following() {
		return !!this.#files().settings.follow;
	}

	setFollowing(on) {
		this.#files().settings.follow = !!on;
		this.#save();
	}

	// What following has to show for an item class: {on, listings, again, gone, repriced, silent,
	// due, nextAt, requests}: how many listings are followed, how many of them were looked at
	// again, how many were gone, how many were found at another price and how many the trade site
	// gives no answer about, how many are due now, when the next one is due (ms, 0 if none is),
	// and how many requests a look at all of them takes.
	followInfo(itemClass) {
		let type = this.#requireType(itemClass);
		let entries = Object.values(this.#allLogs()[this.#typeKey(type)]?.listings || {}).filter(BuildPriceCheck.#followed);
		let now = Date.now();
		let next = entries.map(listingLog.followAt).filter(at => at);
		return {
			on: this.following,
			listings: entries.length,
			again: entries.filter(entry => entry.gone || entry.offers?.length || entry.last - entry.first >= listingLog.MIN_SPAN).length,
			gone: entries.filter(entry => entry.gone).length,
			repriced: entries.filter(entry => entry.offers?.length).length,
			silent: entries.filter(entry => entry.silent >= listingLog.SILENT_MAX).length,
			due: next.filter(at => at <= now).length,
			nextAt: next.length ? Math.min(...next) : 0,
			requests: Math.ceil(entries.length / 9),
		};
	}

	// One step of following: if it is on, nothing else is running and listings are due, asks the
	// trade site about up to FOLLOW_SIZE of them. Resolves to how many it asked about.
	async followTick() {
		let now = Date.now();
		if (this.#running || !configData.config?.version2 || !this.following || now < this.#followRest)
			return 0;
		let wanted = entry => {
			let at = BuildPriceCheck.#followed(entry) ? listingLog.followAt(entry) : 0;
			return !!at && at <= now;
		};
		for (let itemClass of MARKET_CLASSES) {
			let type = this.type(itemClass);
			let log = this.#allLogs()[this.#typeKey(type)];
			if (!log || !listingLog.due(log, wanted, now, 1).length)
				continue;
			return this.#inTurn(async () => {
				this.#running = {what: 'follow', itemClass};
				let {asked, reached} = await this.#lookAgain(type, wanted, {limit: FOLLOW_SIZE, requests: FOLLOW_REQUESTS});
				// e.g. no connection, or not logged in: not again for an hour
				if (asked && !reached)
					this.#followRest = Date.now() + listingLog.HOUR;
				return asked;
			});
		}
		return 0;
	}

	// a listing that is followed: one whose age said something when a search found it, and that
	// has its price as the listing states it (so that the same price is known for the same)
	static #followed(entry) {
		return !!entry.window && !!entry.ask;
	}

	// the price as a listing of the trade site states it: {currency, amount}, or undefined
	static #ask(data) {
		let price = data?.listing?.price;
		return price?.currency && Number.isFinite(price.amount) ? {currency: price.currency, amount: price.amount} : undefined;
	}

	// What the trade site shows of a listing's item beyond the stats read from it: its level,
	// rarity and base, what it is marked as (corrupted, ...), its properties, and every mod line as
	// written, by kind. Kept for the listings the market is sampled from, to learn later what
	// else a price goes with. Nothing in it is about the seller.
	static #details(data) {
		let item = data?.item;
		if (!item)
			return undefined;
		let text = mod => typeof mod === 'string' ? mod : mod?.description || '';
		return {
			ilvl: item.ilvl ?? null,
			rarity: item.rarity || '',
			base: item.baseType || '',
			marks: [
				...Object.keys(item).filter(key => item[key] === true && !['verified', 'identified', 'support'].includes(key)),
				...item.identified === false ? ['unidentified'] : [],
			],
			properties: (item.properties || []).map(property =>
				[property?.name || '', (property?.values || []).map(value => value?.[0] ?? '').join(' ')].join(': ')),
			sockets: item.sockets?.length || 0,
			lines: Object.fromEntries(Object.entries(item)
				.filter(([key, mods]) => key.endsWith('Mods') && Array.isArray(mods) && mods.length)
				.map(([key, mods]) => [key.slice(0, -4), mods.map(text).filter(line => line)])),
		};
	}

	// a price in exalted orbs as text
	format(price) {
		if (!Number.isFinite(price))
			return 'any price';
		if (this.#divine && price >= this.#divine)
			return `${round(price / this.#divine, 1)} divine`;
		return `${round(price, price < 10 ? 1 : 0)} exalt`;
	}

	#requireType(itemClass) {
		let type = this.type(itemClass);
		if (!type)
			throw new Error(`Items of class '${itemClass}' can't be priced`);
		return type;
	}

	// One thing after the other. The handler says what it is in `#running`, for what waits its
	// turn behind it.
	#inTurn(handler) {
		let promise = this.#queue.then(async () => {
			try {
				return await handler();
			} finally {
				this.#running = null;
			}
		});
		this.#queue = promise.catch(() => 0);
		return promise;
	}

	// What is running now, for what waits its turn behind it: null, or {what, itemClass} with
	// `what` 'check', 'test', 'learn' or 'follow'. The sampling of a market ('learn') also says
	// which of how many searches it is on, as {done, of}.
	get running() {
		return this.#running;
	}

	#typeKey(type) {
		return `${configData.config.league} ${type.tradeType}`;
	}

	// what the price file holds: {curves, ceilings, likes, models, settings}
	#files() {
		if (!this.#saved) {
			let read = {};
			try {
				read = JSON.parse(fs.readFileSync(this.file, 'utf8'));
			} catch (e) {
			}
			this.#saved = {curves: read.curves || {}, ceilings: read.ceilings || {}, likes: read.likes || {}, models: read.models || {}, settings: read.settings || {}};
		}
		return this.#saved;
	}

	#save() {
		let {curves, ceilings, likes} = this.#files();
		Object.entries(curves).forEach(([key, curve]) => {
			priceCurve.prune(curve);
			if (!Object.keys(curve.levels).length)
				delete curves[key];
		});
		Object.entries(ceilings).forEach(([key, ceiling]) => {
			if (Date.now() - ceiling.at > priceCurve.MAX_AGE)
				delete ceilings[key];
		});
		Object.entries(likes).forEach(([key, like]) => {
			if (Date.now() - like.at > priceCurve.MAX_AGE)
				delete likes[key];
		});
		try {
			fs.writeFileSync(this.file, JSON.stringify({version: 2, ...this.#files()}));
		} catch (e) {
			console.warn('BuildPriceCheck, could not save the price data', e);
		}
	}

	// the listings seen, by type and league
	#allLogs() {
		if (!this.#logs) {
			try {
				this.#logs = JSON.parse(fs.readFileSync(this.listingsFile, 'utf8')).logs || {};
			} catch (e) {
				this.#logs = {};
			}
		}
		return this.#logs;
	}

	// the listings seen of a type and league
	#log(type) {
		return this.#allLogs()[this.#typeKey(type)] ||= listingLog.newLog();
	}

	#saveLogs() {
		this.#logStamp++;
		Object.values(this.#logs || {}).forEach(log => listingLog.prune(log));
		try {
			fs.writeFileSync(this.listingsFile, JSON.stringify({version: 1, logs: this.#logs || {}}));
		} catch (e) {
			console.warn('BuildPriceCheck, could not save the listings seen', e);
		}
	}

	#statIndex() {
		return this.#index ||= apiConstants.properties.then(properties => itemStats.makeIndex(properties));
	}

	// The stats a model is fitted on and scores by: the item's own, with the ones buyers take one
	// for the other added up. Rune mods are left out; the buyer can replace them.
	static #features(stats, index) {
		let own = {own: stats.own || {}};
		let pooled = hash => index.pools.some(pool => pool.hashes[hash]);
		return {
			...Object.fromEntries(Object.entries(own.own).filter(([hash]) => !pooled(hash))),
			...Object.fromEntries(index.pools
				.map(pool => [`pool:${pool.name}`, itemStats.pooled(own, pool)])
				.filter(([_, total]) => total)),
		};
	}

	// What says the build's prices are still good: a curve is only good for the build, weights
	// and league it was searched with.
	#buildKey() {
		let buildTime = 0;
		try {
			buildTime = fs.statSync(pobApi.buildPath).mtimeMs;
		} catch (e) {
		}
		return hash(JSON.stringify([configData.config.league, pobApi.buildPath, buildTime,
			pobApi.weights2, pobApi.needs, pobApi.extraMods, pobApi.options]));
	}

	#curve(key) {
		return this.#files().curves[key] ||= priceCurve.newCurve();
	}

	// A buyer is {name, curve, value, weights(), valueOf(listing)}: the curve of what this kind
	// of buyer pays, what the item is worth to them on their own scale, the trade site stat
	// weights that find them the best listings, and a listing's worth on that scale.
	// The build loaded in PoB:
	async #buildBuyer(type, value) {
		return {
			name: 'build',
			curve: this.#curve(`${this.#buildKey()} ${type.tradeType}`),
			value,
			weights: async () => {
				let weights = await pobApi.getModWeights(type.tradeType).catch(e => {
					throw new Error(typeof e === 'string' ? `PoB is not ready (${e})` : e?.message || 'PoB did not answer');
				});
				if (!weights?.modWeights?.length)
					throw new Error('PoB found no mods of this item type that improve the build');
				return weights.modWeights;
			},
			valueOf: listing => listing.buildValue,
		};
	}

	// the model of a type's market, if it can be used: learned well enough, not long ago, and
	// with what the price needs
	#model(type) {
		let model = this.#files().models[this.#typeKey(type)];
		return model?.usable && model.market && model.sampler === SAMPLER && !(model.market.spread > SPREAD_MAX) && Date.now() - model.at <= MODEL_MAX_AGE ? model : null;
	}

	// What the market's model says about `item`, null if there is no model:
	// {model, score, own, beyond, key, valueOf(stats), logPrice(stats), weights()}
	//   score: the item's score by the model; own: the logarithm of the model's price for it
	//   beyond: the names of the stats of which the item has more than the model has seen
	//   key: names the search for listings like the item
	//   weights: the trade site stat weights that make the trade site score as the model does
	async #market(type, item) {
		let model = this.#model(type);
		if (!model)
			return null;
		let index = await this.#statIndex();
		let features = stats => BuildPriceCheck.#features(stats, index);
		let own = features(itemStats.readItem(item, index));
		let score = marketModel.score(model, own);
		let beyond = marketModel.beyond(model, own);
		return {
			model,
			score,
			own: marketModel.logPrice(model, own),
			beyond: model.features.filter(feature => beyond.includes(feature.key)).map(feature => feature.text),
			key: hash(JSON.stringify([this.#typeKey(type), model.at, Math.round(score * 200)])),
			valueOf: stats => marketModel.score(model, features(stats)),
			logPrice: stats => marketModel.logPrice(model, features(stats)),
			weights: () => model.features.flatMap(({key, scale, beta}) => {
				let pool = index.pools.find(pool => `pool:${pool.name}` === key);
				if (pool)
					return [{tradeModId: pool.pseudoId, weight: beta / scale}];
				// The trade site weighs a stat where it sits: as an explicit mod, and for the
				// stats that bases come with, as an implicit one.
				let known = [...index.sources.get(key) || []];
				let sources = ['explicit', 'implicit'].filter(source => known.includes(source));
				return (sources.length ? sources : known.slice(0, 1))
					.map(source => ({tradeModId: `${source}.stat_${key}`, weight: beta / scale}));
			}).slice(0, MARKET_WEIGHTS),
		};
	}

	// what the search for listings like an item found, null if it was not searched for lately:
	// {at, xs, total, covered, delta, wide}, see `#searchLike`
	#like(key) {
		let like = this.#files().likes[key];
		return like && Date.now() - like.at <= priceCurve.MAX_AGE ? like : null;
	}

	// How fast listings of the type sell at which price, from the listings seen: {fit, info}.
	// `fit` is saleSpeed.fit's result, null if too few were seen; `info` is {listings, followed,
	// gone, repriced}: how many were seen, how many of them were looked at again an hour or more
	// later or found changed, how many of those were gone, and how many were at another price.
	#speed(type, market) {
		let key = this.#typeKey(type);
		let stamp = `${market.model.at} ${this.#logStamp}`;
		let cached = this.#speeds.get(key);
		if (cached?.stamp === stamp)
			return cached;
		let now = Date.now();
		let info = {listings: 0, followed: 0, gone: 0, repriced: 0};
		let observations = [];
		Object.values(this.#log(type).listings).forEach(entry => {
			// Only a listing from a search that takes listings of any age up to some limit says
			// something by its age.
			// Nor does one that an earlier version of the price check found, which has no
			// `windowAt`: its searches took the cheapest listings, on a busy market the leftovers.
			if (!entry.window || !entry.windowAt || !entry.indexed || !(entry.price > 0) || now - entry.first > SPEED_MAX_AGE)
				return;
			let reference = market.logPrice(entry);
			// the prices it was listed at, each until it was changed, and last the one it has now
			let offers = [...entry.offers || [], {price: entry.price, indexed: entry.indexed, first: entry.first, until: entry.last}]
				.map(offer => ({
					...offer,
					x: Math.log(offer.price) - reference,
					age: (offer.first - offer.indexed) / listingLog.HOUR,
					watched: (offer.until - offer.first) / listingLog.HOUR,
				}));
			// the offer the search found it at
			let found = offers.find(offer => offer.first === entry.windowAt);
			if (!found || !(found.age >= 0) || found.age > entry.window || offers.some(offer => !Number.isFinite(offer.x)))
				return;
			info.listings++;
			observations.push({x: found.x, age: found.age, window: entry.window});
			let current = offers[offers.length - 1];
			// an offer that was changed stood unsold for as long as it was watched
			offers.slice(0, -1).filter(offer => offer.watched > 0)
				.forEach(offer => observations.push({x: offer.x, age: Math.max(offer.age, 0), span: offer.watched, gone: false}));
			let age = Math.max(current.age, 0);
			if (current.watched >= 1)
				observations.push({x: current.x, age, span: current.watched, gone: false});
			if (entry.gone)
				observations.push({x: current.x, age: age + current.watched, span: Math.max((entry.gone - entry.last) / listingLog.HOUR, .01), gone: true});
			if (current.watched >= 1 || entry.gone || offers.length > 1) {
				info.followed++;
				info.gone += entry.gone ? 1 : 0;
				info.repriced += offers.length > 1 ? 1 : 0;
			}
		});
		let speed = {stamp, info, fit: info.listings >= SPEED_MIN ? saleSpeed.fit(observations, {prior: SPEED_PRIOR}) : null};
		this.#speeds.set(key, speed);
		return speed;
	}

	// One search for the newest listings that score like the item by the market's model, of the
	// time the model was learned from: being the newest, they are some of every price. If that
	// time has hardly any, a second search takes the last 3 days; `step` is called before it. What
	// the search returns is scored again here. Keeps {at, xs, total, covered, delta, wide, hours}:
	// the logarithm of each listing's price less the model's price for it, how many such listings
	// there are, that they stand for all of them, how far their score may be from the item's,
	// whether it took the second search, and how many hours of listings they are of.
	async #searchLike(type, market, step) {
		let {model, score} = market;
		let weights = market.weights();
		let delta = marketPrice.band(model.sample, score);
		let search = async window => {
			let found = await this.#search(type, {
				weights, source: 'like', note: 'listings like it', window: window.hours, newest: true,
				pick: ids => marketPrice.spaced(ids, LIKE_SIZE),
				alter: apiQuery => {
					let group = apiQuery.query.stats?.find(group => group.type === 'weight');
					if (!group)
						throw new Error('The market\'s model has no stat the trade site can search by');
					group.value = {min: Math.max(score - delta, 0), max: score + delta};
					BuildPriceCheck.#tradeFilters(apiQuery).indexed = {option: window.option};
					apiQuery.sort = NEWEST;
				},
			});
			return {...found, window};
		};
		let found = await search(WINDOWS.find(window => window.hours === model.window) || LONG);
		let wide = found.total < LIKE_MIN && found.window.hours < LONG.hours;
		if (wide) {
			await step();
			found = await search(LONG);
		}
		let like = found.listings.filter(listing => Math.abs(market.valueOf(listing) - score) <= delta * 1.25 + .02);
		if (like.length < found.listings.length / 2) {
			this.scoreWarnings++;
			console.warn(`BuildPriceCheck, ${found.listings.length - like.length} of ${found.listings.length} listings the search for ones like the item returned do not score like it`);
		}
		this.#files().likes[market.key] = {
			at: Date.now(),
			xs: like.map(listing => round(Math.log(listing.price) - market.logPrice(listing), 4)),
			total: found.total,
			covered: true,
			delta,
			wide,
			hours: found.window.hours,
		};
		this.#save();
	}

	// Searches the best `count` listings for the buyer at `cap` or less and makes the first
	// `LEVEL_SIZE` the curve's level. Resolves to the rest.
	async #addLevel(type, buyer, cap, count) {
		let {listings, found} = await this.#search(type, {weights: await buyer.weights(), cap, count, source: buyer.name});
		listings.forEach(listing => listing.value = buyer.valueOf(listing));
		if (listings.length && listings.every(listing => !Number.isFinite(listing.value)))
			throw new Error('PoB could not value the listings found');
		listings = listings.filter(listing => Number.isFinite(listing.value));
		// The search had fewer than asked for, and they all fit: that is all there is at this price.
		priceCurve.addLevel(buyer.curve, cap, listings.slice(0, LEVEL_SIZE), Date.now(),
			found < count && listings.length <= LEVEL_SIZE);
		this.#save();
		return listings.slice(LEVEL_SIZE);
	}

	// What a listing must have to be at least as good as `item` in every mod, see
	// itemStats.requirementsOf: {requirements, skipped, base, key}. `base` is the base type it
	// must be of, '' for any; `key` names the search that finds such listings.
	async #better(type, item) {
		let index = await this.#statIndex();
		let {requirements, skipped} = itemStats.requirementsOf(itemStats.readItem(item, index), index);
		let base = '';
		if (!ANY_BASE_CLASSES.includes(item.itemClass)) {
			base = await apiConstants.nameToItem(item.base).catch(() => '') || '';
			if (!base)
				skipped = [...skipped, 'its base type'];
		}
		let key = hash(JSON.stringify([this.#typeKey(type), base, !!item.corrupted, itemStats.signature(requirements)]));
		return {requirements, skipped, base, key};
	}

	#ceiling(key) {
		let ceiling = this.#files().ceilings[key];
		return ceiling && Date.now() - ceiling.at <= priceCurve.MAX_AGE ? ceiling : null;
	}

	// One search for the cheapest listings that are at least as good as the item in every mod.
	// What the search returns is checked again here, mod by mod.
	async #searchCeiling(type, item, better) {
		let index = await this.#statIndex();
		let {listings, total} = await this.#search(type, {
			count: BETTER_SIZE, source: 'better', note: 'better listings', alter: apiQuery => {
				apiQuery.query.stats = itemStats.toStatGroups(better.requirements, index);
				if (better.base)
					apiQuery.query.type = better.base;
				// an item that can't be changed anymore is not as good as one that can
				if (!item.corrupted)
					(apiQuery.query.filters.misc_filters ||= {filters: {}}).filters.corrupted = {option: false};
				apiQuery.sort = apiConstants.sort.price;
			},
		});
		let verified = listings
			.filter(listing =>
				itemStats.meets(listing, better.requirements, index) &&
				(!better.base || listing.base === better.base) &&
				(item.corrupted || !listing.corrupted))
			.sort((a, b) => a.price - b.price);
		if (verified.length < listings.length)
			console.warn(`BuildPriceCheck, ${listings.length - verified.length} of ${listings.length} listings the search for better ones returned are not better`);
		this.#files().ceilings[better.key] = {
			at: Date.now(),
			prices: verified.map(listing => listing.price),
			ids: verified.map(listing => listing.id),
			// how many better listings there are in all: of those the search found, the share that
			// held up when checked here
			total: listings.length ? Math.round(total * verified.length / listings.length) : 0,
		};
		this.#save();
	}

	// Asks the trade site about up to `limit` of the listings `wanted(entry, id)` that were seen
	// an hour or more ago, in `requests` requests at most: still there, at what price? Takes no
	// search, only requests for listings. Resolves to {asked, reached}: how many it asked about,
	// and whether the trade site answered any of the requests.
	async #lookAgain(type, wanted, {limit = LOOK_AGAIN, requests = LOOK_AGAIN_REQUESTS} = {}) {
		let log = this.#log(type);
		let due = listingLog.due(log, wanted, Date.now(), limit);
		if (!due.length)
			return {asked: 0, reached: false};
		let reached = false;
		let {league, sessionId} = configData.config;
		// The trade site takes up to 10 listings per request, with the search they came from.
		// With each request goes a listing that should be there: one a search returned a moment
		// ago, else those seen last. Each request needs one of its own, as a listing is only
		// asked about once at a time.
		let controls = [...new Set([
			...this.#alive && Date.now() - this.#alive.at < LISTING_MAX_AGE ? [this.#alive.id] : [],
			...Object.entries(log.listings)
				.filter(([id, entry]) => !entry.gone && !due.includes(id))
				.sort((a, b) => b[1].last - a[1].last)
				.map(([id]) => id),
		])];
		let bySearch = new Map();
		due.forEach(id => {
			let {searchId} = log.listings[id];
			let batch = [...bySearch.get(searchId) || []].find(batch => batch.ids.length < 9);
			if (batch)
				batch.ids.push(id);
			else
				bySearch.set(searchId, [...bySearch.get(searchId) || [], {searchId, ids: [id]}]);
		});
		let batches = [...bySearch.values()].flat()
			.sort((a, b) => b.ids.length - a.ids.length)
			.slice(0, requests);
		let get = (searchId, id) => {
			TradeQuery.itemGetter.clearCache(id);
			return TradeQuery.itemGetter.get(true, sessionId, {}, searchId, id).then(data => ({data}), error => ({error}));
		};
		let answers = batches.map(({searchId, ids}, i) =>
			Promise.all([...ids, ...controls.slice(i, i + 1)].map(id => get(searchId, id))));
		TradeQuery.itemGetter.flush();
		for (let [i, {ids}] of batches.entries()) {
			let results = await answers[i];
			// A listing that is gone is left out of the answer. That only says so if the answer
			// has any listing in it: an answer without any may be the trade site not answering
			// for this search anymore. Those listings are asked about again another time.
			let answered = results.some(({data}) => data && !data.gone);
			// the trade site answered: with listings, or with none of those asked for
			let silent = results.every(({data, error}) => !data && error === 'missing from response');
			reached ||= answered || silent || results.some(({data}) => data);
			for (let [j, id] of ids.entries()) {
				let {data, error} = results[j];
				let listed = data && !data.gone && data.listing?.price;
				if (listed) {
					let {price} = await ItemData.price(league, listed.currency, listed.amount, {}, 0);
					let {first, last, gone, ...entry} = log.listings[id];
					listingLog.record(log, {
						...entry, id, price,
						ask: BuildPriceCheck.#ask(data) || entry.ask,
						indexed: Date.parse(data.listing.indexed) || entry.indexed,
					});
				} else if (data || error === 'missing from response' && answered)
					listingLog.markGone(log, id);
				else
					listingLog.markAsked(log, id, Date.now(), silent);
			}
		}
		this.#saveLogs();
		return {asked: batches.reduce((sum, batch) => sum + batch.ids.length, 0), reached};
	}

	// One search for the type's non-unique instant buyout listings that cost `cap` or less, and
	// the fetch of the first `count` of them: best first by the trade site stat `weights`,
	// without weights cheapest first. `pick(ids, total)` chooses the ones to fetch instead, from
	// the up to 100 the search shows of all `total` it found. `alter(apiQuery)` can change the
	// search before it is sent; if it limits the search to listings put up in the last so many
	// hours and to nothing else that goes with their age, `window` says how many, and `newest`
	// that it asks for the newest first.
	// Resolves to {listings, found, total}: the listings that are still there and priced, in
	// the search's order, as {id, name, price, base, corrupted, own, runes, buildValue}, how many
	// were to be fetched, and how many the search found. They are also added to the log of
	// listings seen.
	async #search(type, {weights = null, cap = Infinity, count, pick = null, source, note = 'price check', alter = null, window = 0, newest = false}) {
		if (!await apiConstants.typeTextToId(type.tradeType))
			throw new Error(`The trade site has no item type '${type.tradeType}'`);

		let params = new UnifiedQueryParams();
		params.typeText = type.tradeType;
		if (weights)
			params = await UnifiedQueryParams.fromModWeights(params, 0, weights);
		params.offline = 'securable';
		params.rarity = 'nonunique';
		if (Number.isFinite(cap))
			params.maxPrice = cap;

		// The app keeps every listing it has loaded for as long as it runs. One loaded a while
		// ago may have a new price since.
		let now = Date.now();
		this.#loaded.forEach((at, id) => {
			if (now - at < LISTING_MAX_AGE)
				return;
			TradeQuery.itemGetter.clearCache(id);
			this.#loaded.delete(id);
		});

		let {league, sessionId} = configData.config;
		let tradeQuery = new TradeQuery(params, true, league, sessionId);
		let apiQuery = await tradeQuery.getQuery();
		alter?.(apiQuery);
		// a price filter without a limit says nothing, and the trade site may not take one
		let tradeFilters = apiQuery.query.filters.trade_filters?.filters;
		if (tradeFilters?.price && !Object.keys(tradeFilters.price).length)
			delete tradeFilters.price;
		let items = await tradeQuery.queryAndParseItems(apiQuery, note, pick || count);
		let {status} = tradeQuery;
		if (!items || !status.searchesAnswered)
			throw new Error(status.errors[0] || 'The trade site did not answer the search');
		// Listings that could not be loaded or read must not pass for nothing being listed: that
		// would be kept as the answer for hours.
		if (status.listingsExpected && !items.length)
			throw new Error(status.errors[0] || 'The listings found could not be read');

		items.forEach(item => this.#loaded.has(item.id) || this.#loaded.set(item.id, now));

		this.#divine = (await apiConstants.currencyPrices(league)).divine || this.#divine;
		let index = await this.#statIndex();
		let buildKey = this.#buildKey();
		let log = this.#log(type);
		let listings = await Promise.all(items.map(async item => {
			let build = await item.buildValuePromise.catch(() => null);
			return {
				id: item.id,
				name: item.name,
				price: (await item.pricePromise).price,
				ask: BuildPriceCheck.#ask(item.debug),
				details: BuildPriceCheck.#details(item.debug),
				base: item.subtype,
				corrupted: !!item.corrupted,
				...itemStats.readListing(item.debug, index),
				// without `changes`, PoB could not equip the item and its value of 0 means nothing
				buildValue: build?.changes ? build.value : NaN,
				gone: item.gone,
				indexed: Date.parse(item.date) || 0,
				searchId: item.queryId,
			};
		}));
		listings = listings.filter(listing => !listing.gone && Number.isFinite(listing.price));
		// The newest were asked for first. If they came in another order, the trade site did not
		// sort as asked, and what it returned is not a sample of what is being put up.
		if (newest) {
			let dates = listings.map(listing => listing.indexed).filter(indexed => indexed);
			let earlier = dates.filter((indexed, i) => i && indexed > dates[i - 1] + 60000).length;
			if (dates.length >= 6 && earlier > (dates.length - 1) / 4)
				throw new Error('The trade site did not put the newest listings first');
		}
		if (listings.length)
			this.#alive = {id: listings[0].id, at: now};
		// A search for the newest listings that found more than it shows reaches back only as far
		// as the oldest listing it showed, not over the whole of its time.
		let total = status.listingsTotal ?? status.listingsExpected;
		let ages = listings.filter(listing => listing.indexed).map(listing => (now - listing.indexed) / listingLog.HOUR);
		let reach = newest && total > SHOWN && ages.length ? Math.min(window || Infinity, Math.max(...ages, 1 / 60)) : window;
		listings.forEach(({id, name, price, ask, details, own, runes, indexed, searchId, buildValue}) => {
			let entry = listingLog.record(log, {
				id, name, price, ask, own, runes, indexed, searchId,
				// kept for the listings the market is sampled from
				...source === 'market' && details ? {details} : {},
				// once part of the market sample, it stays part of it
				source: log.listings[id]?.source === 'market' ? 'market' : source,
				value: Number.isFinite(buildValue) ? {key: buildKey, value: buildValue} : null,
			}, now);
			// How long a listing had been up when it was first seen at its price says how fast
			// listings sell, if the search took listings of any age up to so many hours.
			if (entry.first === now)
				Object.assign(entry, {window: reach, windowAt: now});
		});
		this.#saveLogs();
		// The site converts prices at rates of its own, which were seen to value a divine orb at
		// two thirds of what it traded for, so somewhat over the cap is normal. Far over means the
		// price limit does not work as assumed here.
		let overCap = listings.filter(listing => listing.price > cap * 3).length;
		if (overCap) {
			this.capWarnings++;
			console.warn(`BuildPriceCheck, ${overCap} of ${listings.length} listings cost far more than the limit of ${cap} searched for`);
		}
		return {listings, found: status.listingsExpected, total};
	}

	// the trade filters of a search, with a price filter to set limits in
	static #tradeFilters(apiQuery) {
		let filters = (apiQuery.query.filters.trade_filters ||= {filters: {}}).filters;
		filters.price ||= {};
		return filters;
	}

	// Everything known about the item's price, without searching:
	// {basis, build, verdict, better, ceiling, ceilingNeeded, pending, watched, due, speed, at}
	// `verdict` is {basis, price, low, high, grade, capped} and, by its basis:
	//   'market', from marketPrice.estimate: `low` to `high` is meant to hold the price the item
	//     sells at within a day 8 times in 10, and the grade says how narrow that is.
	//     closer: whether listings like the item were searched for; likeCount, likeTotal,
	//     covered, wide: how many of them the price rests on, how many there are, whether the
	//     search showed them all, and whether it had to look wider; own: the model's price;
	//     local, level: the factors on it for listings like the item and for what sells;
	//     levelKnown: whether the listings seen say what sells; spread: how far apart listings
	//     like it are priced, as a factor; beyond: the stats of which it has more than the model
	//     has seen
	//   'build', from priceVerdict.combine: what an item as good for the build costs to buy. It
	//     says little about what this one sells for, so its grade is never above 'low'.
	async #assess(type, item, value, forBuild = false) {
		let market = await this.#market(type, item);
		let build = Number.isFinite(value) ? priceCurve.estimate((await this.#buildBuyer(type, value)).curve, value) : null;
		let buildDone = build?.state === 'done' ? build : null;

		let better = await this.#better(type, item);
		let found = this.#ceiling(better.key);
		// It takes `RANK` better listings to limit a price: a single one is often a mistake of its
		// seller, and gone with the next buyer. A rank that grows with how many better listings
		// there are was measured too, and priced worse.
		let total = found && Math.max(found.total ?? 0, found.prices.length);
		let rank = priceCurve.RANK;
		let ceiling = found && {
			price: found.prices[rank - 1] ?? null,
			cheapest: found.prices[0] ?? null,
			count: found.prices.length,
			total,
			rank,
			prices: found.prices,
			complete: !better.skipped.length,
			compared: better.requirements.length,
			skipped: better.skipped,
			at: found.at,
		};

		let like = market && this.#like(market.key);
		let speed = market && this.#speed(type, market);
		let verdict, junk;
		if (market) {
			let estimate = marketPrice.estimate({
				own: market.own,
				market: market.model.market,
				speed: speed.fit,
				like: like || undefined,
				// a listing that is only better in the mods that could be compared is no limit
				ceiling: ceiling && ceiling.price !== null && ceiling.complete ? Math.log(ceiling.price) : null,
				beyond: !!market.beyond.length,
				// too few of the type get listed for the last 3 days to show the market
				thin: (market.model.window || 0) > LONG.hours,
			});
			let {price, low, high, grade, capped, sigma, parts} = estimate;
			verdict = {
				basis: 'market', price, low, high, grade, capped, sigma,
				closer: !!like,
				likeCount: estimate.likeCount,
				likeTotal: like?.total ?? 0,
				likeHours: like?.hours ?? 0,
				covered: !!like?.covered,
				wide: !!like?.wide,
				own: Math.exp(parts.own),
				local: Math.exp(parts.local),
				level: Math.exp(parts.level),
				levelKnown: parts.levelKnown,
				spread: Math.exp(estimate.spread),
				beyond: market.beyond,
				thin: estimate.thin,
				detail: estimate.detail,
			};
			// what is to be had for next to nothing needs no ceiling
			junk = price < JUNK;
		} else {
			verdict = {...priceVerdict.combine({build: buildDone, ceiling}), basis: 'build'};
			if (verdict.grade !== 'none')
				verdict.grade = 'low';
			junk = buildDone?.kind === 'floor';
		}
		let ceilingNeeded = !!better.requirements.length && !found && !junk;
		let buildLeft = build?.state === 'search' ? build.searchesLeft : 0;
		// the search for listings like the item may have to be made again, over a longer time
		let likeLeft = !market || like ? 0 : (market.model.window || 0) < LONG.hours ? 2 : 1;
		let pending = (market ? likeLeft + (forBuild ? buildLeft : 0) : buildLeft) + (ceilingNeeded ? 1 : 0);

		// The listings to look at again: the ones that say how fast items sell, and the better
		// ones, which are gone when the ceiling is not what it was.
		let betterIds = new Set(found?.ids || []);
		let watched = (entry, id) => !!entry.window && !!entry.windowAt || betterIds.has(id);
		return {
			basis: verdict.basis, build, verdict, better, ceiling, ceilingNeeded, pending, watched,
			due: listingLog.due(this.#log(type), watched, Date.now(), LOOK_AGAIN).length,
			speed: speed ? speed.info : null,
			at: Math.min(...[market ? like?.at ?? market.model.at : build?.at, ceiling?.at].filter(at => at)),
		};
	}

	// an assessment as `check` resolves to, with its prices as texts
	async #describe({basis, build, verdict, ceiling, pending, due, speed, at}) {
		if (!this.#divine)
			this.#divine = (await apiConstants.currencyPrices(configData.config.league).catch(() => ({}))).divine || 0;
		let described = estimate => estimate?.state === 'done' ? {
			...estimate,
			texts: {
				price: estimate.price === null ? '' : this.format(estimate.price),
				bound: estimate.bound === null ? '' : this.format(estimate.bound),
				low: this.format(estimate.low),
				high: this.format(estimate.high),
				cheapest: estimate.cheapest === null ? '' : this.format(estimate.cheapest),
			},
		} : null;
		return {
			state: basis === 'market' ? 'done' : build?.state || 'search',
			basis,
			pending,
			due,
			verdict,
			build: described(build),
			buildSearches: build?.state === 'search' ? build.searchesLeft : 0,
			ceiling,
			speed,
			capWarnings: this.capWarnings,
			scoreWarnings: this.scoreWarnings,
			at,
			texts: {
				price: verdict.price === null ? '' : this.format(verdict.price),
				low: this.format(verdict.low),
				high: verdict.high === null ? '' : this.format(verdict.high),
				own: basis === 'market' ? this.format(verdict.own) : '',
				ceiling: ceiling && ceiling.price !== null ? this.format(ceiling.price) : '',
				cheapestBetter: ceiling && ceiling.cheapest !== null ? this.format(ceiling.cheapest) : '',
			},
		};
	}
}

module.exports = new BuildPriceCheck();
