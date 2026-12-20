// test copy only. Runs before the popup's page: keeps it away from the real keyboard hook, the real clipboard,
// the key sender and the network. Price data is simulated; anything else that is asked for is refused and noted.
const base = require('js-desktop-base');
const electron = require('electron');

let t = window.__t = {
	shortcuts: [], sent: [], ipc: [], requests: [], unexpected: [], passedThrough: [],
	// the simulated trade site: listings [{id, base, price, value, category, amount, currency}] over the items in
	// `cannedItems`; price is in exalts, amount and currency are what the listing asks if not that many exalts
	market: [], cannedItems: [], searches: [], fetches: 0, failSearch: '',
	// extra headers for the simulated trade site's next answer, e.g. a rate limit; used once
	rateHeaders: null,
	clipboard: '', clipboardReads: 0, frontTitle: 'Path of Exile 2',
	scout: {
		currency: [
			{Text: 'Divine Orb', ApiId: 'divine', ItemMetadata: {name: 'Divine Orb'}, CurrentPrice: 400},
			{Text: 'Exalted Orb', ApiId: 'exalted', ItemMetadata: {name: 'Exalted Orb'}, CurrentPrice: 1},
		],
		accessory: [
			{Text: 'Eyes of the Greatwolf', ItemMetadata: {name: 'Eyes of the Greatwolf'}, CurrentPrice: 800},
		],
	},
};

base.keyHook_ = {addShortcut: (modifiers, key, handler) => t.shortcuts.push({modifiers, key, handler})};
base.keySender_ = {TYPE: 'TYPE', strings: (...args) => t.sent.push(args)};
base.frontWindowTitle_ = {get: async () => ({out: t.frontTitle})};

electron.clipboard.readText = () => {
	t.clipboardReads++;
	return t.clipboard;
};
electron.clipboard.writeText = () => {
	throw new Error('test: clipboard write');
};

let invoke = electron.ipcRenderer.invoke.bind(electron.ipcRenderer);
electron.ipcRenderer.invoke = (channel, ...args) => {
	if (channel === 'key-snippet')
		t.ipc.push(args);
	return invoke(channel, ...args);
};

let realFetch = window.fetch.bind(window);
window.fetch = async (url, options) => {
	url = String(url);
	t.requests.push(url);
	let json;
	if (url === 'https://api.poe2scout.com/poe2/Leagues')
		json = [{Value: require('../services/config/configData').config.league, ShortName: 'test'}];
	else if (url.startsWith('https://api.poe2scout.com/poe2/Leagues/test/'))
		json = {Items: t.scout[new URL(url).searchParams.get('Category')] || []};
	else if (/\/api\/trade2?\/data\/static$/.test(url))
		json = {result: [{id: 'Currency', entries: [{id: 'divine', text: 'Divine Orb'}, {id: 'exalted', text: 'Exalted Orb'}]}]};
	else if (/^https:\/\/www\.pathofexile\.com\/api\/trade2\/data\/(filters|stats|items|leagues)$/.test(url) && (!options?.method || options.method === 'GET')) {
		// reference lists (item types, stat names), as the app's main window loads them at every start
		t.passedThrough.push(url);
		return realFetch(url, options);
	} else {
		t.unexpected.push(url);
		throw new Error('test: unexpected request ' + url);
	}
	let body = JSON.stringify(json);
	return {ok: true, status: 200, text: async () => body, json: async () => json};
};

window.addEventListener('DOMContentLoaded', () => {
	if (!location.href.endsWith('keySnippet.html'))
		return;
	let tradeSite = require('../services/tradeSite/tradeSiteForRenderer');
	let respond = (status, json, extra = t.rateHeaders) => (t.rateHeaders = null, {
		status,
		ok: status === 200,
		headers: Object.entries({'x-rate-limit-rules': 'Account', 'x-rate-limit-account': '60:300:1800', 'x-rate-limit-account-state': '1:300:0', ...extra}),
		json: async () => json,
		text: async () => JSON.stringify(json),
	});
	// The page's clock can be moved forward: t.clock is added to it, in ms.
	if (!t.realNow) {
		t.realNow = Date.now.bind(Date);
		t.clock = 0;
		Date.now = () => t.realNow() + t.clock;
	}
	// A listing of the simulated market is there from `listedAt` (default: always) until `goneAt`.
	let there = entry => !(entry.goneAt && entry.goneAt <= Date.now()) && (entry.listedAt || 0) <= Date.now();
	// the trade api's answer for a listing of the simulated market; one that is gone is left out,
	// or with goneStyle 'flag' comes back marked as gone
	t.listing = id => {
		let entry = t.market.find(entry => entry.id === id);
		if (!entry || !there(entry) && entry.goneStyle !== 'flag')
			return null;
		let listing = JSON.parse(JSON.stringify(t.cannedItems[entry.base]));
		listing.id = id;
		listing.listing.price = {type: '~b/o', amount: entry.amount ?? entry.price, currency: entry.currency || 'exalted'};
		if (entry.listedAt)
			listing.listing.indexed = new Date(entry.listedAt).toISOString().replace(/\.\d+Z$/, 'Z');
		if (!there(entry))
			listing.gone = true;
		delete listing.listing.whisper;
		delete listing.listing.whisper_token;
		return listing;
	};
	// every request for listings: {ids, query}; and how many of the next ones get an answer without any listing
	t.fetchRequests = [];
	t.emptyFetches = 0;
	const WITHIN_HOURS = {'1hour': 1, '3hours': 3, '12hours': 12, '1day': 24, '3days': 72, '1week': 168, '2weeks': 336, '1month': 720, '2months': 1440};
	// Stat filters work on an entry's `stats`, {trade stat id: value}, pseudo stats included. A stat sits where
	// its id says: 'explicit.stat_1' does not find a fractured mod.
	let holds = (entry, filter) => {
		let value = entry.stats?.[filter.id];
		let {min, max} = filter.value || {};
		return value !== undefined && (min === undefined || min === null || value >= min) && (max === undefined || max === null || value <= max);
	};
	let passes = (entry, group) =>
		group.type === 'and' ? group.filters.every(filter => holds(entry, filter)) :
			group.type === 'count' ? group.filters.filter(filter => holds(entry, filter)).length >= (group.value?.min ?? 1) :
				group.type === 'not' ? !group.filters.some(filter => holds(entry, filter)) :
					// a weighted sum can have a least and a most; an entry without `stats` passes
					group.type === 'weight' && entry.stats && group.value ?
						t.weightedSum(entry, group) >= (group.value.min ?? -Infinity) && t.weightedSum(entry, group) <= (group.value.max ?? Infinity) : true;
	t.weightedSum = (entry, group) => group.filters.reduce((sum, filter) => sum + (filter.value?.weight ?? 1) * (entry.stats?.[filter.id] || 0), 0);
	tradeSite.fetch = async (sessionId, endpoint, options) => {
		let p = endpoint.replace('https://www.pathofexile.com', '');
		if (sessionId)
			t.unexpected.push('a session id was passed');
		if (p.includes('/search/')) {
			let body = JSON.parse(options.body);
			t.searches.push(body);
			if (t.failSearch)
				return respond(400, {error: {code: 2, message: t.failSearch}});
			// refuses only the searches for better listings: by price, with stat filters
			if (t.failBetter && body.sort?.price === 'asc' && (body.query.stats || []).some(group => group.type !== 'weight'))
				return respond(400, {error: {code: 2, message: t.failBetter}});
			// refuses the searches that ask for the newest listings first
			if (t.failNewest && body.sort?.indexed)
				return respond(400, {error: {code: 2, message: t.failNewest}});
			let filters = body.query.filters || {};
			let price = filters.trade_filters?.filters?.price || {};
			let within = WITHIN_HOURS[filters.trade_filters?.filters?.indexed?.option];
			let category = filters.type_filters?.filters?.category?.option;
			let uncorrupted = [false, 'false'].includes(filters.misc_filters?.filters?.corrupted?.option);
			let groups = body.query.stats || [];
			let weights = groups.find(group => group.type === 'weight');
			let found = t.market.filter(entry => {
				let item = t.cannedItems[entry.base].item;
				return there(entry) &&
					entry.price <= (price.max ?? Infinity) && entry.price >= (price.min ?? 0) &&
					(!entry.category || entry.category === category) &&
					(!body.query.type || item.baseType === body.query.type) &&
					(!uncorrupted || !item.corrupted) &&
					(!within || (entry.listedAt || 0) >= Date.now() - within * 3600000) &&
					groups.every(group => passes(entry, group));
			});
			// By price, or by the weighted sum of the stats. An entry without `stats` has its place in that order
			// as `value`.
			let rank = entry => entry.stats && weights ? t.weightedSum(entry, weights) : entry.value;
			found.sort(body.sort?.price === 'asc' ? (a, b) => a.price - b.price :
				body.sort?.indexed === 'desc' && !t.ignoreNewest ? (a, b) => (b.listedAt || 0) - (a.listedAt || 0) : body.sort?.indexed ? (a, b) => a.price - b.price : (a, b) => rank(b) - rank(a));
			return respond(200, {id: 'q' + t.searches.length, result: found.slice(0, 100).map(entry => entry.id), total: found.length});
		}
		if (p.includes('/fetch/')) {
			t.fetches++;
			let ids = p.split('/fetch/')[1].split('?')[0].split(',');
			t.fetchRequests.push({ids, query: /[?&]query=([^&]*)/.exec(p)?.[1] || ''});
			if (t.failFetch)
				throw new Error(t.failFetch);
			if (t.emptyFetches > 0) {
				t.emptyFetches--;
				return respond(200, {result: ids.map(() => null)});
			}
			return respond(200, {result: ids.map(t.listing)});
		}
		t.unexpected.push('trade site: ' + p.slice(0, 80));
		throw new Error('test: unexpected trade site request');
	};
});
