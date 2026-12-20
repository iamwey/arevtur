// Checks the price check on the item card: the sale price from the market (a regression learned from a sample of
// listings, the listings like the item, and how fast listings sell), the ceiling from listings that are better in
// every mod, the look back at listings seen earlier, and what an item as good costs the build.
// Runs in the isolated test copy. The trade site is simulated (overlay/testStubs.js): a made-up market of belts whose prices
// follow life, resistances and item rarity; PoB is real and values life and resistances only. No request reaches
// the real site's search. Keyboard hook, clipboard and key sender are stand-ins.
// usage: node price-check-test.js <port> [screenshot folder]   (see run.ps1)
const fs = require('fs');
const path = require('path');
const samples = require('../fixtures/item-samples.js');
const pc = require('../../src/services/priceCurve/priceCurve.js');
const [port, shotDir] = process.argv.slice(2);
// run.ps1 starts the copy with its own profile folder; the copy's settings are in the folder next to it
const copySettings = path.join(path.dirname(process.env.AREVTUR_TEST_PROFILE || ''), 'appdata');
const sleep = ms => new Promise(r => setTimeout(r, ms));
class Cdp {
	constructor(ws) {
		this.ws = ws; this.id = 0; this.pending = new Map(); this.events = [];
		ws.addEventListener('message', e => {
			let msg = JSON.parse(e.data);
			if (msg.id) { let {resolve, reject} = this.pending.get(msg.id); this.pending.delete(msg.id); msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result); }
			else this.events.push(msg);
		});
	}
	static async connect(url) { let ws = new WebSocket(url); await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); }); return new Cdp(ws); }
	send(method, params = {}) { let id = ++this.id; this.ws.send(JSON.stringify({id, method, params})); return new Promise((resolve, reject) => this.pending.set(id, {resolve, reject})); }
	async eval(expression) {
		let r = await this.send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
		if (r.exceptionDetails) throw new Error('page exception: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
		return r.result.value;
	}
	problems() {
		let out = this.events.flatMap(msg => {
			if (msg.method === 'Runtime.exceptionThrown') {
				let ex = msg.params.exceptionDetails.exception;
				return ['EXCEPTION ' + (msg.params.exceptionDetails.text + ' ' + (ex?.value !== undefined ? JSON.stringify(ex.value) : ex?.description || '')).slice(0, 300)];
			}
			if (msg.method === 'Runtime.consoleAPICalled' && ['warning', 'error'].includes(msg.params.type))
				return [msg.params.type.toUpperCase() + ' ' + msg.params.args.map(a => a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : a.description || a.type).join(' ').slice(0, 300)];
			return [];
		});
		this.events = [];
		return out;
	}
}
let passed = 0, failed = 0;
const check = (name, ok, detail = '') => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? '  [' + String(detail).slice(0, 460) + ']' : ''}`); };
const J = JSON.stringify;
const pv = require('../../src/services/priceCurve/priceVerdict.js');
const mm = require('../../src/services/priceCurve/marketModel.js');
const mp = require('../../src/services/priceCurve/marketPrice.js');
const ss = require('../../src/services/priceCurve/saleSpeed.js');
const ll = require('../../src/services/priceCurve/listingLog.js');
const HOUR = 3600000;

const setup = `(() => {
	let t = window.__t;
	let $ = s => document.querySelector(s);
	let shown = el => !!el && el.checkVisibility();
	let ft = el => el && el.shadowRoot ? [...el.shadowRoot.querySelectorAll('#container span')].map(s => s.textContent).join('') : '';
	let src = (...parts) => require('path').join(process.resourcesPath, 'app', 'src', ...parts);
	let c = window.__c = {};
	c.press = (index, text, delay = 30) => { t.shortcuts[index].handler(); if (text !== undefined) setTimeout(() => t.clipboard = text, delay); return true; };
	let button = el => ({shown: shown(el), text: el.textContent, disabled: el.disabled});
	c.card = () => ({
		name: $('#name').textContent,
		priceStatus: shown($('#price-status')) ? $('#price-status').textContent : '',
		prices: [...$('#prices').children].map(ft),
		buildStatus: shown($('#build-status')) ? $('#build-status').textContent : '', buildValue: $('#build-value').textContent,
		pinned: document.body.classList.contains('pinned'),
		contentHeight: Math.ceil($('#content').getBoundingClientRect().height), innerHeight: window.innerHeight,
		bp: {shown: shown($('#build-price')), text: ft($('#build-price-text')), note: $('#build-price-note').textContent, wait: $('#build-price-wait').textContent,
			button: button($('#build-price-button')), more: {shown: shown($('#build-price-more')), open: $('#build-price-more').open}, market: ft($('#build-price-market')),
			learn: button($('#build-price-learn')), test: button($('#build-price-test')), forBuild: button($('#build-price-forbuild')), report: ft($('#build-price-report')),
			follow: {shown: shown($('#build-price-follow-row')), checked: $('#build-price-follow').checked, note: shown($('#build-price-follow-note')) ? $('#build-price-follow-note').textContent : ''}},
	});
	c.mouse = type => { document.documentElement.dispatchEvent(new MouseEvent(type)); return true; };
	c.center = selector => { let r = $(selector).getBoundingClientRect(); return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)}; };
	c.bpc = () => require(src('services', 'priceCurve', 'buildPriceCheck.js'));
	c.pob = () => require(src('services', 'pobApi', 'pobApi.js'));
	c.read = text => require(src('services', 'itemReader.js')).read(text);
	// PoB's value of a copied item, as the card asks for it
	c.value = text => c.pob().evalItem(require(src('services', 'itemReader.js')).toPlainText(text)).then(r => r.value);
	// what the price check knows about a copied item, without searching
	c.peek = async text => JSON.parse(JSON.stringify(await c.bpc().peek(c.read(text), await c.value(text)), (k, v) => v === Infinity ? 'Infinity' : v));
	c.loaded = pattern => Object.keys(require.cache).filter(k => k.includes(pattern)).length;
	c.config = () => { let {league, version2, sessionId} = require(src('services', 'config', 'configData.js')).config; return {league, version2, sessionIdBlank: !sessionId}; };
	c.consts = async () => {
		let apiConstants = require(src('services', 'apiConstants.js'));
		let prices = await apiConstants.currencyPrices(c.config().league);
		return {belt: await apiConstants.typeTextToId('Belt'), ring: await apiConstants.typeTextToId('Ring'), body: await apiConstants.typeTextToId('Body Armour'), divine: prices.divine, exalted: prices.exalted};
	};
	// PoB's value of trade site listings, by the app's own reading of a listing
	c.values = async listings => {
		let ItemData = require(src('services', 'ItemData.js'));
		let UnifiedQueryParams = require(src('services', 'UnifiedQueryParams.js'));
		let defenses = new UnifiedQueryParams().defenseProperties;
		return Promise.all(listings.map(async listing => {
			let item = new ItemData(true, c.config().league, 0, defenses, {}, 'q', [], listing);
			let build = await item.buildValuePromise.catch(e => ({error: String(e)}));
			return {id: listing.id, value: build.value, ok: !!build.changes};
		}));
	};
	c.files = () => { let fs = require('fs'); let b = c.bpc(); let read = f => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return null; } };
		return {curves: read(b.file), listings: read(b.listingsFile), backTest: read(b.backTestFile), folder: require('path').dirname(b.file)}; };
	c.writeCurves = json => { require('fs').writeFileSync(c.bpc().file, json); return true; };
	c.clearFiles = () => { let fs = require('fs'); let b = c.bpc(); [b.file, b.listingsFile, b.backTestFile].forEach(f => fs.rmSync(f, {force: true})); return true; };
	return true;
})()`;

// --- the made-up market, as the trade site's api describes listings
const league = 'Conquerors of Wraeclast';
const H = {life: '3299347043', fire: '3372524247', cold: '4220027924', lightning: '1671376347', rarity: '3917489142', stun: '680068163'};
const TEXT = {
	life: n => `+${n} to maximum Life`,
	fire: n => `+${n}% to [Resistances|Fire Resistance]`,
	cold: n => `+${n}% to [Resistances|Cold Resistance]`,
	lightning: n => `+${n}% to [Resistances|Lightning Resistance]`,
	rarity: n => `${n}% increased [ItemRarity|Rarity of Items found]`,
	stun: n => `${n}% increased [StunThreshold|Stun Threshold]`,
};
const ELE = 'pseudo.pseudo_total_elemental_resistance';
// mods are [kind, amount, where it sits = 'explicit']
const listing = (id, name, mods, {implicit = 25, corrupted = false, base = 'Heavy Belt'} = {}) => {
	let mod = ([kind, n, source = 'explicit']) => ({description: TEXT[kind](n), domain: source, hash: `stat.${source}.stat_${H[kind]}`, mods: [{magnitudes: [{min: String(n), max: String(n)}]}]});
	let all = [...mods, ['stun', implicit, 'implicit']];
	let of = source => all.filter(m => (m[2] || 'explicit') === source);
	return {
		id,
		listing: {method: 'psapi', indexed: '2026-12-19T08:00:00Z', stash: {name: 'sale', x: 0, y: 0}, price: {type: '~b/o', amount: 1, currency: 'exalted'}, fee: 1200,
			account: {name: `Seller#${id}`, online: null, lastCharacterName: `Seller_${id}`, language: 'en_US', realm: 'poe2'}},
		item: {realm: 'poe2', verified: true, w: 2, h: 1, league, id, name, typeLine: base, baseType: base, rarity: 'Rare', ilvl: 79, identified: true,
			requirements: [{name: 'Level', values: [['50', 0]], displayMode: 0, type: 62}],
			implicitMods: of('implicit').map(mod),
			explicitMods: of('explicit').map(mod),
			...of('fractured').length ? {fractured: true, fracturedMods: of('fractured').map(mod)} : {},
			...corrupted ? {corrupted: true} : {},
			frameType: 2,
			extended: {mods: {explicit: []}, hashes: Object.fromEntries(['explicit', 'fractured', 'implicit'].filter(s => of(s).length).map(s => [s, of(s).map(([kind], i) => [`${s}.stat_${H[kind]}`, [i]])]))}},
	};
};
const amount = (mods, ...kinds) => mods.filter(([kind]) => kinds.includes(kind)).reduce((sum, [_, n]) => sum + n, 0);
// what the trade site's stat filters see of a listing
const statsOf = (mods, implicit = 25) => {
	let stats = {[`implicit.stat_${H.stun}`]: implicit};
	mods.forEach(([kind, n, source = 'explicit']) => stats[`${source}.stat_${H[kind]}`] = (stats[`${source}.stat_${H[kind]}`] || 0) + n);
	let pseudo = {[ELE]: amount(mods, 'fire', 'cold', 'lightning'), 'pseudo.pseudo_total_life': amount(mods, 'life'),
		'pseudo.pseudo_total_fire_resistance': amount(mods, 'fire'), 'pseudo.pseudo_total_cold_resistance': amount(mods, 'cold'), 'pseudo.pseudo_total_lightning_resistance': amount(mods, 'lightning')};
	Object.entries(pseudo).filter(([_, v]) => v).forEach(([id, v]) => stats[id] = v);
	return stats;
};
// What buyers in general pay for a belt: more for life and for resistance of any kind, and a lot for item rarity,
// which does nothing for the build.
const worthOf = mods => 0.4 * Math.exp(0.055 * (amount(mods, 'life') - 20) + 0.02 * amount(mods, 'fire', 'cold', 'lightning')) * (1 + amount(mods, 'rarity') / 10);
const beltMods = (q, j) => [
	['life', 20 + 12 * q + j - 5],
	['fire', Math.min(45, 5 + 4 * q)],
	...q >= 2 ? [['cold', Math.min(45, 4 * q)]] : [],
	...q >= 4 ? [['lightning', Math.min(45, 4 * q - 6)]] : [],
	...[2, 5, 8].includes(j) ? [['rarity', [8, 16, 24][(q + j) % 3]]] : [],
];
const FACTORS = [1, 1.08, 1.15, 1.22, 1.3, 1.45, 1.6, 1.8, 2, 2.2];
let market = [], canned = [];
// `age` is for how many hours it has been listed
let add = (id, name, mods, price, age, extra = {}, options = {}) => {
	canned.push(listing(id, name, mods, options));
	market.push({id, base: canned.length - 1, price, category: null, mods, stats: statsOf(mods, options.implicit), worth: worthOf(mods), age, ...extra});
};
for (let q = 0; q < 12; q++)
	for (let j = 0; j < 10; j++) {
		let factor = FACTORS[(q * 3 + j * 7) % 10];
		// the most overpriced of each kind has been sitting for 10 days
		add(`b${q}-${j}`, `Test Belt ${q}.${j}`, beltMods(q, j), Math.round(worthOf(beltMods(q, j)) * factor * 100) / 100, factor === 2.2 ? 240 : (q * 7 + j * 13) % 60 + 1);
	}
// the same mods as the sample belt that the tests copy
add('twin', 'Twin Cord', [['life', 92], ['fire', 24], ['lightning', 31, 'fractured']], 55, 5);
// three more that are a little better than it in every mod
[60, 66, 72].forEach((price, i) => add(`peer${i}`, `Peer Strap ${i}`, [['life', 95], ['fire', 26], ['lightning', 33]], price, 4 + 3 * i));
// a great belt for almost nothing, and a poor one for a fortune
add('bargain', 'Bargain Bind', beltMods(10, 4), 3, 2);
add('greedy', 'Greedy Girdle', beltMods(0, 4), 5000, 30);
// priced in divine orbs
add('divine', 'Divine Deal', beltMods(7, 4), 0, 8, {amount: 2, currency: 'divine'});
// better than the sample belt and cheap, but corrupted
add('corrupt', 'Corrupt Coil', beltMods(8, 4), 2, 3, {}, {corrupted: true});

const belt = (name, rarity, mods) => ['Item Class: Belts', `Rarity: ${rarity}`, ...name, '--------', 'Requires: Level 50', '--------', 'Item Level: 80', '--------',
	'25% increased Stun Threshold (implicit)', '--------', ...mods].join('\n');
const copies = {
	sample: {text: samples.beltAdvanced, mods: [['life', 92], ['fire', 24], ['lightning', 31, 'fractured']]},
	rarity: {text: belt(['Gilt Clasp', 'Heavy Belt'], 'Rare', ['+62 to maximum Life', '+20% to Fire Resistance', '+16% to Cold Resistance', '24% increased Rarity of Items found']),
		mods: [['life', 62], ['fire', 20], ['cold', 16], ['rarity', 24]]},
	junk: {text: belt(['Hale Heavy Belt'], 'Magic', ['+11 to maximum Life']), mods: [['life', 11]]},
	// more item rarity than any listing has
	beyond: {text: belt(['Glint Clasp', 'Heavy Belt'], 'Rare', ['+62 to maximum Life', '+20% to Fire Resistance', '+16% to Cold Resistance', '40% increased Rarity of Items found']),
		mods: [['life', 62], ['fire', 20], ['cold', 16], ['rarity', 40]]},
	top: {text: belt(['Apex Clasp', 'Heavy Belt'], 'Rare', ['+199 to maximum Life', '+45% to Fire Resistance', '+45% to Cold Resistance', '+45% to Lightning Resistance']),
		mods: [['life', 199], ['fire', 45], ['cold', 45], ['lightning', 45]]},
	uniqueBelt: {text: ['Item Class: Belts', 'Rarity: Unique', 'Test Sash', 'Heavy Belt', '--------', 'Requires: Level 50', '--------', 'Item Level: 80', '--------',
		'25% increased Stun Threshold (implicit)', '--------', '+80 to maximum Life'].join('\n')},
	rareRing: {text: ['Item Class: Rings', 'Rarity: Rare', 'Doom Loop', 'Gold Ring', '--------', 'Requires: Level 40', '--------', 'Item Level: 70', '--------',
		'12% increased Rarity of Items found (implicit)', '--------', '+60 to maximum Life', '+25% to Fire Resistance'].join('\n')},
};
// whether a listing is at least as good in every mod as a copied item with these mods: each stat that is not a
// resistance, the resistances together, and not corrupted
const dominates = (entry, mods) => !canned[entry.base].item.corrupted &&
	['life', 'rarity'].every(kind => amount(entry.mods, kind) >= amount(mods, kind)) &&
	amount(entry.mods, 'fire', 'cold', 'lightning') >= amount(mods, 'fire', 'cold', 'lightning');

(async () => {
	let target;
	for (let i = 0; i < 80 && !target; i++) {
		try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.url.endsWith('keySnippet/blank.html')); } catch (e) {}
		if (!target) await sleep(500);
	}
	if (!target) throw new Error('popup window not found');
	let cdp = await Cdp.connect(target.webSocketDebuggerUrl);
	await cdp.send('Runtime.enable');
	await cdp.send('Page.enable');
	await sleep(1500);
	let url = target.url.replace(/blank\.html$/, 'keySnippet.html');
	let pushMarket = () => cdp.eval(`(() => { window.__t.cannedItems = ${J(canned)}; window.__t.market = ${J(market)}; return true; })()`);
	let open = async () => {
		await cdp.send('Page.navigate', {url});
		let registered = -1;
		for (let i = 0; i < 60 && registered < 3; i++) { await sleep(250); try { registered = await cdp.eval('window.__t ? window.__t.shortcuts.length : -1'); } catch (e) {} }
		await cdp.eval(setup);
	};
	await open();
	let c = expression => cdp.eval(`window.__c.${expression}`);
	let t = expression => cdp.eval(`window.__t.${expression}`);
	let card = () => c('card()');
	let shot = async name => {
		if (!shotDir) return;
		await sleep(250);
		let r = await cdp.send('Page.captureScreenshot', {format: 'png'});
		fs.mkdirSync(shotDir, {recursive: true});
		fs.writeFileSync(path.join(shotDir, name + '.png'), Buffer.from(r.data, 'base64'));
	};
	// copies an item and waits until prices and PoB have answered and the price block has settled; the pointer
	// rests on the card, so that it stays
	let copy = async text => {
		await c(`press(2, ${J(text)})`);
		await sleep(350);
		await c(`mouse('mouseenter')`);
		let s;
		for (let i = 0; i < 160; i++) {
			s = await card();
			if (!/Looking up/.test(s.priceStatus) && !s.buildStatus && !/Waiting for PoB/.test(s.bp.note)) break;
			await sleep(250);
		}
		await sleep(300);
		return card();
	};
	let click = async (selector, button = 'left') => {
		let {x, y} = await c(`center(${J(selector)})`);
		await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button, buttons: button === 'left' ? 1 : 2, clickCount: 1});
		await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button, buttons: 0, clickCount: 1});
		await sleep(150);
	};
	let close = () => click('#name', 'right');
	// waits for a job that was started by a click
	let finished = async (done, seconds = 240) => {
		let s, notes = new Set();
		for (let i = 0; i < seconds * 5; i++) {
			s = await card();
			notes.add(s.bp.note); notes.add(s.bp.report.split('\n')[0]); notes.add(s.bp.wait.replace(/\d/g, '0'));
			if (done(s)) break;
			await sleep(200);
		}
		await sleep(300);
		return {s: await card(), notes: [...notes]};
	};
	// a price check, started with the main button
	let runCheck = async () => { await click('#build-price-button'); return finished(s => !s.bp.button.disabled && !/^(Searching|Asking)/.test(s.bp.note)); };
	let openMore = async () => { if (!(await card()).bp.more.open) await click('#build-price-more summary'); await sleep(250); };
	let counts = async () => ({searches: (await t('searches')).length, fetches: await t('fetches')});
	let pageNow = () => cdp.eval('Date.now()');
	let logOf = async () => Object.values(JSON.parse((await c('files()')).listings).logs)[0].listings;
	let ceilingsOf = async () => Object.values(JSON.parse((await c('files()')).curves).ceilings);
	let line = (text, start) => text.split('\n').find(l => l.startsWith(start)) || '';

	// --- start
	let config = await c('config()');
	check('test config: PoE 2, no session id', config.version2 && config.sessionIdBlank && config.league === league, J(config));
	await c('clearFiles()');
	check('the page and the test use one and the same price check and PoB', await c(`loaded('buildPriceCheck.js')`) === 1 && await c(`loaded('pobApi.js')`) === 1);
	let files = await c('files()');
	check('price files start absent, in the test copy\'s own settings folder', files.curves === null && files.listings === null && files.folder.toLowerCase().startsWith(copySettings.toLowerCase()), files.folder.slice(-60));
	let first = await cdp.eval(`window.__c.pob().evalItem(${J(samples.beltPlain)}).then(r => ({value: r.value, ok: !!r.changes}), e => ({error: String(e)}))`);
	console.log('INFO  PoB answered:', J(first));
	let consts = await c('consts()');
	check('the trade site\'s item type list knows belts, rings and body armours', !!consts.belt && !!consts.ring && !!consts.body && consts.exalted === 1 && consts.divine > 1, J(consts));

	// --- the market: PoB values every listing; each has been listed for its `age`
	let t0 = await pageNow();
	market.forEach(entry => { entry.category = consts.belt; entry.listedAt = t0 - entry.age * HOUR; if (entry.currency === 'divine') entry.price = entry.amount * consts.divine; });
	let values = await cdp.eval(`window.__c.values(${J(canned)})`);
	values.forEach((v, i) => market[i].value = v.value);
	check('PoB can value every simulated listing', values.every(v => v.ok && Number.isFinite(v.value)), J(values.filter(v => !v.ok).slice(0, 2)));
	let byId = id => market.find(l => l.id === id);
	console.log('INFO  PoB value and market worth by quality step:', J(Array.from({length: 12}, (_, q) => [Math.round(byId(`b${q}-4`).value * 10) / 10, Math.round(byId(`b${q}-4`).worth)])));
	let plainAndRare = [byId('b5-4'), byId('b5-5')];
	check('item rarity does nothing for the build, but the market pays for it', Math.abs(plainAndRare[0].value - plainAndRare[1].value) < 1.5 && plainAndRare[1].worth > plainAndRare[0].worth * 2, J(plainAndRare.map(l => [l.value, l.worth])));
	await pushMarket();

	// what the price check must come to: the same procedures on the same market, outside the app
	let there = (entry, now) => !(entry.goneAt && entry.goneAt <= now) && entry.listedAt <= now;
	let weighted = (entry, weights) => weights.reduce((sum, f) => sum + f.value.weight * (entry.stats[f.id] || 0), 0);
	let searchBy = (weights, cap, now) => market.filter(l => there(l, now) && l.price <= cap).sort((a, b) => weighted(b, weights) - weighted(a, weights));
	let simulate = (curve, value, weights, valueOf, now) => {
		let caps = [], result;
		while ((result = pc.estimate(curve, value, {now})).state === 'search') {
			let found = searchBy(weights, result.nextCap, now);
			caps.push(result.nextCap);
			pc.addLevel(curve, result.nextCap, found.slice(0, 10).map(l => ({id: l.id, price: l.price, value: valueOf(l)})), now, found.length < 10);
		}
		return {result, caps};
	};
	let better = (mods, now) => market.filter(l => there(l, now) && dominates(l, mods)).sort((a, b) => a.price - b.price);
	let ceilingOf = (mods, now) => { let all = better(mods, now); let prices = all.slice(0, 10).map(l => l.price); let rank = pc.RANK;
		return {price: prices[rank - 1] ?? null, cheapest: prices[0] ?? null, count: prices.length, total: all.length, rank, complete: true}; };
	let betterLine = text => text.split('\n').find(l => l.includes('at least as good in every mod')) || '';
	let betterText = ceil => `${ceil.rank} listings at least as good in every mod cost ${format(ceil.price)} or less (${ceil.total > ceil.count ? `about ${ceil.total}` : ceil.count} found, from ${format(ceil.cheapest)}).`;
	let truth = (value, by = 'value') => market.filter(l => l[by] >= value).sort((a, b) => a.price - b.price)[pc.RANK - 1]?.price ?? null;
	let format = price => !Number.isFinite(price) ? 'any price' : price >= consts.divine ? `${Math.round(price / consts.divine * 10) / 10} divine` : `${Math.round(price * (price < 10 ? 10 : 1)) / (price < 10 ? 10 : 1)} exalt`;
	let capOf = body => body.query.filters.trade_filters?.filters.price?.max ?? Infinity;
	let isWeighted = body => (body.query.stats || []).some(group => group.type === 'weight');
	let weightsOf = body => body.query.stats.find(group => group.type === 'weight').filters;
	let GRADES = {high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence'};
	// the window is as tall as the card, up to the most the screen allows; beyond that the card scrolls
	let fits = s => s.innerHeight === Math.min(s.contentHeight + 2, 720);
	let same = (x, y) => J(x) === J(JSON.parse(J(y, (k, v) => v === Infinity ? 'Infinity' : v)));
	let mirror = pc.newCurve();

	// --- what the card must say and the price check must come to, put together outside the app
	const NOTE_BUILD = 'Compares it with instant buyout listings: ones as good for your build, and ones better in every mod. That says what one as good costs to buy.';
	const NOT_LEARNED = 'The market of this item type was not learned yet. Until it is, the only price is what an item as good costs your build.';
	const LOW_BUILD = 'Low confidence: this is what an item as good for your build costs to buy, not what yours sells for.';
	let plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
	let moreText = factor => { let p = Math.round((factor - 1) * 100); return Math.abs(p) < 3 ? 'about the same' : p > 0 ? `${p}% more` : `${-p}% less`; };
	let apart = v => `listings of its kind are priced a factor of ${Math.round(v.spread * 10) / 10} apart`;
	let reasonOf = v => v.beyond.length ? `it has more ${v.beyond.join(' and ')} than any listing the market was learned from` :
		v.grade === 'high' ? 'listings of its kind are priced close together' :
			v.thin ? 'few items of this type get listed' : !v.closer ? 'not compared with listings like it yet' :
				v.spread >= 1.45 ? apart(v) :
					v.likeCount < 5 ? 'hardly any listings are like it' :
						!v.covered ? 'more listings are like it than a search shows' :
							!v.levelKnown ? 'the listings seen do not tell yet what sells' : apart(v);
	let hoursText = hours => hours < 1.5 ? 'an hour' : hours < 36 ? `${Math.round(hours)} hours` : `${Math.round(hours / 24)} days`;
	let lastText = hours => hours < 1.5 ? 'the last hour' : `the last ${hoursText(hours)}`;
	let likeSentence = v => { let last = lastText(v.likeHours || 72);
		return !v.closer ? '' : !v.likeTotal ? ` None like it were put up in ${last}.` :
			v.likeCount < 5 ? ` Only ${v.likeCount} like it ${v.likeCount === 1 ? 'was' : 'were'} put up in ${last}.` :
				v.likeTotal > v.likeCount ? ` The newest ${v.likeCount} of ${v.likeTotal} like it, put up in ${last}, ask ${moreText(v.local)}.` : ` The ${v.likeCount} like it put up in ${last} ask ${moreText(v.local)}.`; };
	let levelSentence = (v, speed) => v.levelKnown ?
		`To sell within a day it takes ${moreText(v.level)} than what is asked (${plural(speed.listings, 'listing', 'listings')} seen` +
		(speed.followed ? `, ${speed.gone} of ${speed.followed} looked at again were gone${speed.repriced ? `, ${speed.repriced} at another price` : ''}).` : ').') :
		'Not known yet what sells: the listings seen do not tell. The price is what is asked.';
	// the first five lines of the card for a price that rests on the market
	let marketLines = (v, speed) => [
		`About ${format(v.price)}`,
		`${GRADES[v.grade]}: ${reasonOf(v)}.`,
		`Likely between ${format(v.low)} and ${format(v.high)} (8 times in 10).`,
		`Listings with these stats ask ${format(v.own)}.${likeSentence(v)}`,
		levelSentence(v, speed),
	];
	let near = (x, y, tolerance = 1e-3) => x === y || Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= tolerance * Math.max(1, Math.abs(x), Math.abs(y));
	let modelOf = async () => Object.values(JSON.parse((await c('files()')).curves).models)[0];
	// the stats the model looks at: an item's own, with the resistances as their total
	let RES = [H.fire, H.cold, H.lightning];
	let featuresOf = (model, own) => {
		let pool = model.features.find(f => f.key.startsWith('pool:'))?.key || 'pool:elemental resistance';
		let total = RES.reduce((sum, hash) => sum + (own[hash] || 0), 0);
		return {...Object.fromEntries(Object.entries(own).filter(([hash]) => !RES.includes(hash))), ...total ? {[pool]: total} : {}};
	};
	let ownOf = mods => { let own = {[H.stun]: 25}; mods.forEach(([kind, n]) => own[H[kind]] = (own[H[kind]] || 0) + n); return own; };
	// how fast listings sell, from the listings the app has seen, by the app's rules
	let speedOf = (log, model, now) => {
		let info = {listings: 0, followed: 0, gone: 0, repriced: 0}, observations = [];
		Object.values(log).forEach(entry => {
			if (!entry.window || !entry.windowAt || !entry.indexed || !(entry.price > 0) || now - entry.first > 7 * 24 * HOUR) return;
			let reference = mm.logPrice(model, featuresOf(model, entry.own));
			// each price it was listed at, the one it has now last
			let offers = [...entry.offers || [], {price: entry.price, indexed: entry.indexed, first: entry.first, until: entry.last}]
				.map(o => ({x: Math.log(o.price) - reference, age: (o.first - o.indexed) / HOUR, watched: (o.until - o.first) / HOUR, first: o.first}));
			let found = offers.find(o => o.first === entry.windowAt);
			if (!found || !(found.age >= 0) || found.age > entry.window) return;
			info.listings++;
			observations.push({x: found.x, age: found.age, window: entry.window});
			let current = offers[offers.length - 1];
			offers.slice(0, -1).filter(o => o.watched > 0).forEach(o => observations.push({x: o.x, age: Math.max(o.age, 0), span: o.watched, gone: false}));
			let age = Math.max(current.age, 0);
			if (current.watched >= 1) observations.push({x: current.x, age, span: current.watched, gone: false});
			if (entry.gone) observations.push({x: current.x, age: age + current.watched, span: Math.max((entry.gone - entry.last) / HOUR, .01), gone: true});
			if (current.watched >= 1 || entry.gone || offers.length > 1) { info.followed++; info.gone += entry.gone ? 1 : 0; info.repriced += offers.length > 1 ? 1 : 0; }
		});
		return {info, fit: info.listings >= 30 ? ss.fit(observations, {prior: {k: 3, kSd: 3}}) : null};
	};
	// the search for listings like an item, as the simulated trade site answers it
	let newestFirst = (x, y) => y.listedAt - x.listedAt;
	let likeOf = (model, mods, weights, now) => {
		let score = mm.score(model, featuresOf(model, ownOf(mods)));
		let delta = mp.band(model.sample, score);
		let [min, max] = [Math.max(score - delta, 0), score + delta];
		let search = hours => {
			let found = market.filter(l => there(l, now) && l.listedAt >= now - hours * HOUR && weighted(l, weights) >= min && weighted(l, weights) <= max).sort(newestFirst);
			let fetched = mp.spaced(found.slice(0, 100).map(l => l.id), 25).map(byId);
			let like = fetched.filter(l => Math.abs(mm.score(model, featuresOf(model, ownOf(l.mods))) - score) <= delta * 1.25 + .02);
			return {total: found.length, covered: true, delta, hours, value: {min, max}, fetched: fetched.length, score,
				xs: like.map(l => Math.round((Math.log(l.price) - mm.logPrice(model, featuresOf(model, ownOf(l.mods)))) * 1e4) / 1e4)};
		};
		let first = search(model.window);
		return first.total < 8 && model.window < 72 ? {...search(72), wide: true, first} : {...first, wide: false};
	};
	// the price the app must come to for an item with these mods
	let expectMarket = async (mods, {like = null, ceiling = null} = {}) => {
		let model = await modelOf();
		let features = featuresOf(model, ownOf(mods));
		let speed = speedOf(await logOf(), model, await pageNow());
		let beyond = mm.beyond(model, features);
		let estimate = mp.estimate({own: mm.logPrice(model, features), market: model.market, speed: speed.fit, like: like || undefined,
			ceiling: ceiling && ceiling.price !== null && ceiling.complete ? Math.log(ceiling.price) : null, beyond: beyond.length > 0, thin: model.window > 72});
		return {estimate, speed, beyond: model.features.filter(f => beyond.includes(f.key)).map(f => f.text)};
	};
	// whether a verdict of the app is that price
	let agrees = (v, {estimate, beyond}, like) => v.basis === 'market' && near(v.price, estimate.price) && near(v.low, estimate.low) && near(v.high, estimate.high) && v.grade === estimate.grade && v.thin === estimate.thin && v.capped === estimate.capped &&
		near(v.own, Math.exp(estimate.parts.own)) && near(v.local, Math.exp(estimate.parts.local)) && near(v.level, Math.exp(estimate.parts.level)) && v.levelKnown === estimate.parts.levelKnown && near(v.spread, Math.exp(estimate.spread)) &&
		J(v.beyond) === J(beyond) && v.closer === !!like && v.likeCount === (like ? like.xs.length : 0) && v.likeTotal === (like ? like.total : 0) && v.covered === !!(like && like.covered) && v.wide === !!(like && like.wide) && v.likeHours === (like ? like.hours : 0);
	// whether the card `s` of an item shows the price that the same steps give outside the app
	let shows = async (s, copied, like) => {
		let peek = await c(`peek(${J(copied.text)})`);
		let expected = await expectMarket(copied.mods, {like, ceiling: peek.ceiling});
		let lines = marketLines(peek.verdict, peek.speed);
		return {ok: peek.basis === 'market' && agrees(peek.verdict, expected, like) && J(peek.speed) === J(expected.speed.info) && J(s.bp.text.split('\n').slice(0, 5)) === J(lines), peek, expected,
			why: J([s.bp.text.split('\n').slice(0, 5), lines, peek.verdict, expected.estimate, peek.speed, expected.speed.info, like])};
	};

	// --- copying a rare belt searches nothing by itself; without the market there is no sale price, and the card says so
	let a = await copy(copies.sample.text);
	await shot('1-before-check');
	check('a rare belt whose market is not learned: the button prices it for the build and says its cost; the price data part is open, says so, and offers to learn the market, with its cost', a.bp.shown && a.bp.button.shown && !a.bp.button.disabled &&
		a.bp.button.text === 'Check price (up to 5 searches)' && a.bp.note === NOTE_BUILD && a.bp.text === '' && a.bp.more.shown && a.bp.more.open && a.bp.market === NOT_LEARNED && a.bp.learn.shown && a.bp.learn.text === 'Learn the market (10 searches)' &&
		!a.bp.test.shown && !a.bp.forBuild.shown, J(a.bp));
	check('copying searched nothing', J(await counts()) === J({searches: 0, fetches: 0}), J(await counts()));
	check('the window is as tall as the card', fits(a), J([a.innerHeight, a.contentHeight]));

	// --- without the market: the price for the build, and the ceiling
	let beltValue = await c(`value(${J(copies.sample.text)})`);
	let run = await runCheck();
	await shot('2-build-price');
	let b = run.s;
	let n = await counts();
	let bodies = await t('searches');
	let buildBodies = bodies.filter(isWeighted), ceilingBody = bodies[bodies.length - 1];
	let buildWeights = weightsOf(buildBodies[0]);
	let expected = simulate(mirror, beltValue, buildWeights, l => l.value, await pageNow());
	let e = expected.result;
	check('while it searches, the card says which search it is on', run.notes.some(note => /^Searching the trade site: search \d of up to \d…$/.test(note)), J(run.notes.slice(0, 6)));
	check('it searched for the build at the price limits the procedure asks for, then once for better listings', J(buildBodies.map(capOf)) === J(expected.caps) && n.searches === expected.caps.length + 1 && !isWeighted(ceilingBody) && n.fetches <= n.searches + 2, J([n, bodies.map(capOf), expected.caps]));
	let groups = ceilingBody.query.stats;
	let and = groups.find(g => g.type === 'and'), count = groups.filter(g => g.type === 'count');
	check('the search for better listings: instant buyout, belts of any base, not unique, not corrupted, cheapest first, and no empty price filter', ceilingBody.query.status.option === 'securable' && ceilingBody.query.filters.type_filters.filters.category.option === consts.belt &&
		ceilingBody.query.filters.type_filters.filters.rarity.option === 'nonunique' && ceilingBody.query.filters.misc_filters.filters.corrupted.option === false && !ceilingBody.query.type && J(ceilingBody.sort) === J({price: 'asc'}) && capOf(ceilingBody) === Infinity &&
		!J(bodies).includes('"price":{}'), J({status: ceilingBody.query.status, filters: ceilingBody.query.filters, type: ceilingBody.query.type, sort: ceilingBody.sort}));
	check('it asks for the implicit, for the resistances together (24 + 31, whichever element), and for the life wherever that mod sits', groups.length === 2 &&
		J(and.filters) === J([{id: `implicit.stat_${H.stun}`, value: {min: 25}}, {id: ELE, value: {min: 55}}]) && count.length === 1 && count[0].value.min === 1 &&
		J(count[0].filters) === J(['explicit', 'fractured', 'desecrated', 'crafted'].map(s => ({id: `${s}.stat_${H.life}`, value: {min: 92}}))), J(groups));

	let peek = await c(`peek(${J(copies.sample.text)})`);
	let ceil = ceilingOf(copies.sample.mods, await pageNow());
	let v = {...pv.combine({build: e, ceiling: ceil}), basis: 'build'};
	v.grade = v.grade === 'none' ? 'none' : 'low';
	console.log('INFO  the sample belt: for the build', J({kind: e.kind, price: e.price, low: e.low, bound: e.bound, found: e.found}), 'better listings', J(better(copies.sample.mods, t0).slice(0, 6).map(l => [l.id, l.price])), 'verdict', J(v));
	console.log('INFO  card:', J(b.bp.text));
	check('the build\'s price is what the same procedure gives outside the app', e.kind === 'range' && line(b.bp.text, 'For your build:') === `For your build: about ${format(e.price)} (3 as good are listed for ${format(e.bound)} or less, fewer for ${format(e.low)} or less).`, J([line(b.bp.text, 'For your build:'), e]));
	check(`the ceiling is what the 3rd cheapest of the ${ceil.total} listings costs that are at least as good in every mod, found independently`, ceil.count >= 3 && ceil.rank === 3 &&
		peek.ceiling.price === ceil.price && peek.ceiling.count === ceil.count && peek.ceiling.total === ceil.total && peek.ceiling.rank === ceil.rank && peek.ceiling.cheapest === ceil.cheapest && peek.ceiling.complete &&
		betterLine(b.bp.text) === betterText(ceil) + (v.capped ? ' Yours won\'t sell above that.' : ''), J([betterLine(b.bp.text), ceil, {...peek.ceiling, prices: 0}]));
	let ceilingIds = (await ceilingsOf())[0].ids;
	check('the bargain and the corrupted belt are better and cheap; one bargain does not set the price, the corrupted one does not count', ceil.cheapest === 3 && v.price > 20 && !ceilingIds.includes('corrupt') && ceilingIds.includes('twin') && ceilingIds.includes('bargain'), J([ceil, v.price, ceilingIds]));
	check('without the market the headline is the build\'s price, capped by the ceiling; it is graded low, and the card says that this is not what the item sells for', peek.basis === 'build' && peek.state === 'done' && same(peek.verdict, v) && v.grade === 'low' &&
		b.bp.text.split('\n')[0] === `${v.capped ? 'At most' : 'About'} ${format(v.price)}` && b.bp.text.split('\n')[1] === LOW_BUILD, J([b.bp.text.split('\n').slice(0, 2), v, peek.verdict]));
	check('the note says where the price comes from; nothing is left to do, so the button is gone; the test of the build\'s prices is offered now', b.bp.note === 'Instant buyout listings, checked just now. Other builds may pay more.' && !b.bp.button.shown && b.bp.more.shown && b.bp.test.shown &&
		b.bp.test.text === 'Test the prices for your build on real listings (9 searches)' && !b.bp.forBuild.shown, J([b.bp.note, b.bp.button, b.bp.more, b.bp.test]));
	check('the window grew with the result', fits(b), J([b.innerHeight, b.contentHeight]));

	// --- what is kept on disk
	files = await c('files()');
	let stored = JSON.parse(files.curves);
	let log = await logOf();
	let returned = new Set([...buildBodies.flatMap(body => searchBy(buildWeights, capOf(body), t0).slice(0, 10)), ...better(copies.sample.mods, t0).slice(0, 10)].map(l => l.id));
	check('the price data file has the build\'s levels and the ceiling, with nothing about sellers', stored.version === 2 && Object.keys(stored.curves).length === 1 && Object.keys(stored.ceilings).length === 1 && J(stored.models) === '{}' && J(stored.likes) === '{}' && !/Seller|session|account|whisper|token/i.test(files.curves), files.curves.slice(0, 160));
	check('every listing a search returned is remembered with its price, also as the listing states it, its stats, listing date and search, and nothing about sellers', Object.keys(log).length === returned.size && [...returned].every(id => log[id]) && !/Seller|session|account|whisper|token/i.test(files.listings) &&
		Object.values(log).every(l => J(Object.keys(l).sort()) === J(['ask', 'first', 'gone', 'indexed', 'last', 'name', 'own', 'price', 'runes', 'searchId', 'source', 'value', 'window', 'windowAt']) && l.window === 0 && l.ask.amount > 0) &&
		J(log.twin.ask) === J({currency: 'exalted', amount: 55}) && J(log.divine?.ask || {currency: 'divine', amount: 2}) === J({currency: 'divine', amount: 2}) &&
		J(log.twin.own) === J({[H.life]: 92, [H.fire]: 24, [H.lightning]: 31, [H.stun]: 25}) && log.twin.indexed === byId('twin').listedAt - byId('twin').listedAt % 1000 && log.twin.price === 55 && Math.abs(log.twin.value.value - byId('twin').value) < 1e-9, J([Object.keys(log).length, returned.size, log.twin]));

	// --- the same belt again: answered from what is known
	await close();
	let again = await copy(copies.sample.text);
	check('the same belt again: the price is there at once, without a search', again.bp.text === b.bp.text && !again.bp.button.shown && J(await counts()) === J(n), J([again.bp.text.split('\n')[0], again.bp.button, await counts()]));

	// --- learning the market
	let before = await counts();
	let learnStart = await pageNow();
	await click('#build-price-learn');
	let learned = await finished(s => /^(The market is learned|Learning the market did not|It failed)/.test(s.bp.report) && !s.bp.learn.disabled);
	await shot('3-market-learned');
	let learnBodies = (await t('searches')).slice(before.searches);
	let now3 = await pageNow();
	let perDay = market.filter(l => there(l, now3) && l.listedAt >= now3 - 24 * HOUR).length;
	// the shortest time that should hold enough listings, going by how many the last day has
	let windowOf = perDay => [['1hour', 1, 300], ['3hours', 3, 300], ['12hours', 12, 300], ['1day', 24, 300], ['3days', 72, 300], ['1week', 168, 100], ['2weeks', 336, 0]].find(([_, hours, least]) => perDay * hours / 24 >= least);
	let win = windowOf(perDay);
	let bands = pc.CAPS.map((cap, i) => [i ? pc.CAPS[i - 1] : 0, cap]);
	let priceOf = body => body.query.filters.trade_filters.filters.price || {};
	let withinOf = body => body.query.filters.trade_filters.filters.indexed.option;
	// what each search for a price band must have had fetched: some of the up to 100 newest it shows
	let sampleMap = new Map();
	let bandFetches = 0;
	bands.forEach(([min, max]) => {
		let found = market.filter(l => there(l, now3) && l.listedAt >= now3 - win[1] * HOUR && l.price >= min && l.price <= max).sort(newestFirst);
		let picked = mp.spaced(found.slice(0, 100).map(l => l.id), 30);
		bandFetches += Math.ceil(picked.length / 10);
		picked.forEach(id => sampleMap.set(id, {weight: Math.min(found.length, 100) / picked.length, stands: found.length / picked.length}));
	});
	check('it says which search it is on and made 10: one to see how many listings the last day has, then one per price range, the newest first', learned.notes.some(note => /^Sampling the market: search \d+ of 10\. This takes a few minutes; the price follows\.$/.test(note)) && learnBodies.length === 10 &&
		withinOf(learnBodies[0]) === '1day' && priceOf(learnBodies[0]).min === undefined && priceOf(learnBodies[0]).max === undefined &&
		J(learnBodies[0].sort) === J({price: 'asc'}) && learnBodies.slice(1).every(body => J(body.sort) === J({indexed: 'desc'})) && learnBodies.every(body => !isWeighted(body) && body.query.status.option === 'securable') &&
		learnBodies.slice(1).every((body, i) => (priceOf(body).min ?? 0) === bands[i][0] && (priceOf(body).max ?? Infinity) === bands[i][1]) && !J(learnBodies).includes('"price":{}'), J([learned.notes.slice(0, 4), learnBodies.map(body => [withinOf(body), priceOf(body), body.sort])]));
	check(`with ${perDay} listings in a day the market is quiet, so it is learned from the newest listings of a week; the first search fetched nothing, the others up to 30 listings each`, win[0] === '1week' && learnBodies.slice(1).every(body => withinOf(body) === '1week') &&
		(await counts()).fetches - before.fetches <= bandFetches, J([perDay, win, learnBodies.map(withinOf), (await counts()).fetches - before.fetches, bandFetches]));
	log = await logOf();
	let inSample = Object.keys(log).filter(id => log[id].sampled);
	let model = await modelOf();
	console.log('INFO  the model:', J({n: model.n, usable: model.usable, reason: model.reason, rank: model.rank, window: model.window, listed: model.listed, market: model.market, bend: model.bend, features: model.features.map(f => [f.text, Math.round(f.beta * 100) / 100])}));
	check('the sample is the newest listings of every price range; each listing knows how many it stands for, when it was first seen in a search for the listings of a week, and what the trade site shows of its item', inSample.length === sampleMap.size &&
		inSample.every(id => sampleMap.has(id) && near(log[id].weight, sampleMap.get(id).weight) && near(log[id].stands, sampleMap.get(id).stands) && log[id].source === 'market' && log[id].sampler === 2 && log[id].details.ilvl === 79 && log[id].details.rarity === 'Rare' && log[id].details.base === 'Heavy Belt' && log[id].details.lines.explicit.length >= 1 && log[id].details.lines.implicit.length === 1 && log[id].window === (log[id].first >= learnStart ? 168 : 0)) &&
		inSample.some(id => log[id].window === 168) && inSample.every(id => byId(id).age <= 168) && model.n === sampleMap.size && model.sample.length === sampleMap.size,
		J([inSample.length, sampleMap.size, model.n, model.sample.length, inSample.filter(id => log[id].window === 168).length]));
	check('from them it learned that life, resistance of any kind and item rarity raise the price, and it ranks unseen listings well', model.usable && model.rank > .8 && ['maximum Life', 'total elemental resistance', 'increased Rarity of Items found'].every(text => model.features.some(f => f.text === text)), J(model.features.map(f => f.text)));
	// what the app keeps about the market, from the same listings outside the app
	let summary = mp.summarize(inSample.map(id => ({x: Math.log(log[id].price) - mm.logPrice(model, featuresOf(model, log[id].own)), age: (log[id].sampled - log[id].indexed) / HOUR, weight: log[id].weight})));
	check('it also keeps how far apart listings of one kind are priced and where their middle is, as the same listings give outside the app', model.window === 168 && model.listed === perDay && model.sampler === 2 && model.market.n === inSample.length && near(model.market.center, summary.center) && near(model.market.spread, summary.spread) && model.market.spread > 0,
		J([model.market, summary]));
	check('the card reports it', learned.s.bp.report === 'The market is learned. The price above is now what the item should sell at.\nIt goes by what is asked. Turn on following to learn what sells.' &&
		learned.s.bp.market.startsWith(`Market learned from ${model.n} listings, the newest put up in the last 7 days; just now.\nIt ranks listings it has not seen ${Math.round(model.rank * 100)}% right (100% is perfect).\nListings of one kind are priced a factor of ${Math.round(Math.exp(model.market.spread) * 10) / 10} apart.\nValued most: `) &&
		learned.s.bp.learn.text === 'Learn the market again (10 searches)' && fits(learned.s), J([learned.s.bp.report, learned.s.bp.market, learned.s.bp.learn, learned.s.innerHeight, learned.s.contentHeight]));
	let afterLearn = await shows(learned.s, copies.sample, null);
	console.log('INFO  the sample belt right after learning:', J(afterLearn.peek.verdict), 'speed', J(afterLearn.peek.speed), 'card:', J(learned.s.bp.text));
	check('the belt on the card has a sale price at once, with no further search: what the same steps give outside the app', afterLearn.ok && afterLearn.peek.state === 'done' && (await counts()).searches === before.searches + 10, afterLearn.why);
	check('below it: what one as good costs the build, found earlier, and the better listings', line(learned.s.bp.text, 'To buy one as good for your build:') === `To buy one as good for your build: about ${format(e.price)} (3 as good are listed for ${format(e.bound)} or less, fewer for ${format(e.low)} or less).` &&
		betterLine(learned.s.bp.text).startsWith(betterText(ceil)), J(learned.s.bp.text));
	check('the note says what the price is, and the button offers a closer look with its cost', /^The price it should sell at within about a day\. Instant buyout listings, market learned (just now|\d+ min ago)\.$/.test(learned.s.bp.note) && learned.s.bp.button.shown &&
		learned.s.bp.button.text === `Look closer (up to ${plural(afterLearn.peek.pending, 'search', 'searches')})` && [1, 2].includes(afterLearn.peek.pending), J([learned.s.bp.note, learned.s.bp.button, afterLearn.peek.pending]));
	await close();

	// --- an item copied after that has its price at once; a closer look takes a search for listings like it and one for better ones
	let priceItem = async (name, copied, shotName) => {
		let before = await counts();
		let s0 = await copy(copied.text);
		let instant = await shows(s0, copied, null);
		let atCopy = await counts();
		let asked = s0.bp.button.shown ? s0.bp.button.text : '';
		let s = s0.bp.button.shown ? (await runCheck()).s : s0;
		if (shotName) await shot(shotName);
		let bodies = (await t('searches')).slice(before.searches);
		let likeBodies = bodies.filter(isWeighted);
		let model = await modelOf();
		let like = likeBodies.length ? likeOf(model, copied.mods, weightsOf(likeBodies[0]), await pageNow()) : null;
		let closer = await shows(s, copied, like);
		let worth = worthOf(copied.mods);
		console.log(`INFO  ${name}: worth ${Math.round(worth * 10) / 10}; at once ${J(s0.bp.text.split('\n').slice(0, 4))}; card asked "${asked}", searches ${bodies.length} (${likeBodies.length} for listings like it: ${J(like && {total: like.total, n: like.xs.length, delta: like.delta, wide: like.wide, score: like.score})}); after: ${J(s.bp.text)}`);
		return {s0, instant, searchesAtCopy: atCopy.searches - before.searches, asked, s, bodies, likeBodies, like, closer, peek: closer.peek, worth, model};
	};
	let r = await priceItem('a belt with item rarity', copies.rarity, '4-rarity-belt');
	check('a belt copied after the market was learned has its price at once, without a search: what the same steps give outside the app', r.searchesAtCopy === 0 && r.instant.ok && r.instant.peek.state === 'done' && !/your build/.test(r.s0.bp.text), r.instant.why);
	let rv = r.instant.peek.verdict;
	check('that price has a range, and a grade that says it was not compared with listings like it yet', rv.low < rv.price && rv.price < rv.high && (rv.grade === 'high' || r.s0.bp.text.split('\n')[1] === `${GRADES[rv.grade]}: not compared with listings like it yet.`) &&
		r.asked === `Look closer (up to ${plural(r.instant.peek.pending, 'search', 'searches')})` && [2, 3].includes(r.instant.peek.pending), J([rv, r.s0.bp.text.split('\n')[1], r.asked]));
	check('it is near what its kind asks: the market pays for the item rarity, which does nothing for the build', Math.max(rv.price / (r.worth * 1.4), r.worth * 1.4 / rv.price) < 2, J([rv.price, r.worth]));
	let likeBody = r.likeBodies[0];
	let likeWeights = likeBody ? weightsOf(likeBody) : [];
	let likeGroup = likeBody?.query.stats.find(group => group.type === 'weight');
	check('the closer look searches for listings that score like the item by the model: its stats weighed by its weights, resistances as their total, the score within a band around the item\'s', r.likeBodies.length >= 1 && r.likeBodies.length <= 2 &&
		likeWeights.length <= 24 && r.model.features.every(f => (f.key.startsWith('pool:') ? [ELE] : [`explicit.stat_${f.key}`, `implicit.stat_${f.key}`]).every(id => { let w = likeWeights.find(w => w.id === id); return w && Math.abs(w.value.weight - f.beta / f.scale) < 1e-9; })) &&
		near(likeGroup.value.min, (r.like.first || r.like).value.min) && near(likeGroup.value.max, (r.like.first || r.like).value.max) && likeGroup.value.max > likeGroup.value.min, J([likeGroup && likeGroup.value, r.like, likeWeights]));
	check('those searches take listings of the week the market was learned from, the newest first, instant buyout; then it searched once for better listings, asking for the rarity too', r.likeBodies.every(body => withinOf(body) === '1week' && J(body.sort) === J({indexed: 'desc'}) && body.query.status.option === 'securable' && capOf(body) === Infinity) &&
		r.bodies.length === r.likeBodies.length + 1 && !isWeighted(r.bodies[r.bodies.length - 1]) && J(r.bodies[r.bodies.length - 1].query.stats).includes(H.rarity) && r.like.wide === (r.likeBodies.length === 2) && !J(r.bodies).includes('"price":{}'), J([r.bodies.length, r.likeBodies.length, r.like.wide]));
	let rCeil = ceilingOf(copies.rarity.mods, await pageNow());
	check('the price after the closer look is what the same steps give outside the app, with the listings like it and the better ones found independently', r.peek.ceiling && r.peek.ceiling.count === rCeil.count && r.peek.ceiling.price === rCeil.price && r.peek.ceiling.total === rCeil.total &&
		(rCeil.price === null || betterLine(r.s.bp.text).startsWith(betterText(rCeil))) && r.closer.ok && r.peek.verdict.closer && r.like.xs.length >= 5 &&
		!/returned mostly others|far more than the price limit/.test(r.s.bp.text), r.closer.why);
	check('nothing is left to search, so the button is gone; what it costs the build can be asked for in the price data part', !r.s.bp.button.shown && /^The price it should sell at within about a day\. Instant buyout listings, checked (just now|\d+ min ago)\.$/.test(r.s.bp.note) &&
		r.s.bp.forBuild.text === `What one as good costs your build (up to ${plural(r.peek.buildSearches, 'search', 'searches')})` && r.peek.buildSearches >= 1 && r.peek.build === null && !r.s.bp.more.open && fits(r.s), J([r.s.bp.button, r.s.bp.note, r.s.bp.forBuild, r.peek.buildSearches, r.s.bp.more]));
	files = await c('files()');
	stored = JSON.parse(files.curves);
	let storedLike = Object.values(stored.likes)[0];
	check('what the search for listings like it found is kept, with nothing about sellers', Object.keys(stored.likes).length === 1 && J(Object.keys(storedLike).sort()) === J(['at', 'covered', 'delta', 'hours', 'total', 'wide', 'xs']) && storedLike.hours === 168 && storedLike.xs.length === r.like.xs.length &&
		storedLike.xs.every((x, i) => Math.abs(x - r.like.xs[i]) < 2e-4) && storedLike.total === r.like.total && !/Seller|session|account|whisper|token/i.test(files.curves) && !/Seller|session|account|whisper|token/i.test(files.listings), J([stored.likes, r.like]));
	await close();

	let m = await priceItem('the sample belt', copies.sample, '5-sample-belt');
	check('the sample belt: its better listings were found before the market was learned, so the closer look takes only the search for listings like it', m.searchesAtCopy === 0 && m.instant.ok && m.bodies.length === m.likeBodies.length && m.likeBodies.length >= 1 && m.closer.ok && !m.s.bp.button.shown, m.closer.why);
	let mv = m.peek.verdict;
	check('better listings limit its price, and the card says so; the range still reaches above them', m.peek.ceiling.price === ceil.price && mv.price <= ceil.price * (1 + 1e-9) &&
		(mv.capped ? m.s.bp.text.split('\n')[0] === `About ${format(ceil.price)}` && mv.high > ceil.price && m.s.bp.text.split('\n')[2].endsWith(' (8 times in 10).') && betterLine(m.s.bp.text) === betterText(ceil) + ' That holds the price of yours down.' : /^About /.test(m.s.bp.text)), J([mv, ceil, m.s.bp.text]));
	await close();

	// --- an item with more of a stat than the model has seen, and one that is worth next to nothing
	let top = await priceItem('a belt better than any listed', copies.top, '6-top');
	check('a belt better than anything listed: it has a price, graded low, and the card says that it has more of its stats than any listing the market was learned from', top.instant.ok && top.closer.ok && top.peek.verdict.price > 0 && top.peek.verdict.beyond.includes('maximum Life') && top.peek.verdict.grade === 'low' &&
		top.s.bp.text.split('\n')[1] === `Low confidence: it has more ${top.peek.verdict.beyond.join(' and ')} than any listing the market was learned from.` && top.peek.ceiling.count === 0 &&
		line(top.s.bp.text, 'No listing') === 'No listing is at least as good in every mod.', top.closer.why);
	check('hardly any listing scores like it, and the card says so', top.peek.verdict.closer && top.peek.verdict.likeCount < 5 && /(None like it were put up in the last 7 days|Only \d like it (was|were) put up in the last 7 days)\.$/.test(top.s.bp.text.split('\n')[3]) && near(top.peek.verdict.local, 1), J([top.like, top.s.bp.text.split('\n')[3]]));
	await close();
	let junk = await priceItem('a magic belt with one small mod', copies.junk);
	check('a poor magic belt: it is priced at next to nothing at once, and no search for better listings is spent on it', junk.instant.ok && junk.instant.peek.verdict.price < 1 && junk.peek.ceiling === null && junk.bodies.length === junk.likeBodies.length && junk.bodies.length >= 1 && !junk.s.bp.button.shown &&
		junk.closer.ok && /^Look closer \(up to [12] search(es)?\)$/.test(junk.asked), J([junk.s.bp.text, junk.peek.ceiling, junk.bodies.length, junk.asked]) + junk.closer.why);
	await close();

	// --- a good hour later the listings seen can be looked at again; this time the trade site does not answer
	let sampleBetter = new Set(ceilingIds);
	let wanted = (entry, id) => entry.window > 0 || sampleBetter.has(id);
	let dueOf = async () => ll.due({listings: await logOf()}, wanted, await pageNow(), 40);
	log = await logOf();
	let watched = Object.keys(log).filter(id => wanted(log[id], id));
	// every third of them is gone after an hour; the trade site marks one as gone instead of leaving it out
	let removed = watched.filter((_, i) => i % 3 === 0);
	removed.forEach((id, i) => { byId(id).goneAt = t0 + HOUR; if (i === 0) byId(id).goneStyle = 'flag'; });
	await pushMarket();
	await cdp.eval(`window.__t.clock = ${1.2 * HOUR}; window.__t.fetchRequests = []`);
	console.log(`INFO  ${watched.length} listings are watched (${watched.filter(id => log[id].window > 0).length} say how fast listings sell); gone after an hour: ${removed.length}`);
	let later = await copy(copies.sample.text);
	let due1 = await dueOf();
	let laterShows = await shows(later, copies.sample, m.like);
	check('a good hour later the price is still shown, and the button offers to look again at the listings seen, 40 at a time, without a search', laterShows.ok && later.bp.button.shown && watched.length > 40 && due1.length === 40 &&
		later.bp.button.text === 'Look again at 40 listings seen earlier (no search)', J([later.bp.button, watched.length, due1.length]) + laterShows.why);
	before = await counts();
	await cdp.eval('window.__t.emptyFetches = 9');
	let unanswered = await runCheck();
	let requests = await t('fetchRequests');
	let logAfterEmpty = await logOf();
	let due2 = await dueOf();
	let askedEmpty = [...new Set(requests.flatMap(r => r.ids))].filter(id => due1.includes(id));
	check('if the trade site answers without any listing, nothing counts as gone; the listings asked about are not asked about again within the hour, the others still can be', Object.values(logAfterEmpty).every(l => !l.gone) &&
		(await counts()).searches === before.searches && (await counts()).fetches > before.fetches && requests.length >= 1 && requests.length <= 5 && askedEmpty.length >= 1 &&
		askedEmpty.every(id => logAfterEmpty[id].asked >= t0 + HOUR && !due2.includes(id)) && due2.length === Math.min(40, watched.length - askedEmpty.length) &&
		(due2.length ? unanswered.s.bp.button.text === `Look again at ${plural(due2.length, 'listing', 'listings')} seen earlier (no search)` : !unanswered.s.bp.button.shown),
		J([unanswered.s.bp.button, requests.length, askedEmpty.length, due2.length, await counts(), before]));
	await close();

	// --- another hour on, it answers
	await cdp.eval(`window.__t.emptyFetches = 0; window.__t.fetchRequests = []; window.__t.clock = ${2.3 * HOUR}`);
	later = await copy(copies.sample.text);
	let due3 = await dueOf();
	check('an hour after that the offer is there for all of them again', later.bp.button.shown && due3.length === 40 && later.bp.button.text === 'Look again at 40 listings seen earlier (no search)', J([later.bp.button, due3.length]));
	before = await counts();
	let looked = await runCheck();
	await shot('7-looked-again');
	requests = await t('fetchRequests');
	let now2 = await pageNow();
	log = await logOf();
	// in each request, the listings it asks about, and one more that should be there
	let processed = requests.map(r => r.ids.filter(id => due3.includes(id)));
	// gone for sure: marked so by the site, or left out of an answer that has other listings in it
	let expectGone = removed.filter(id => requests.some((r, i) => processed[i].includes(id) && (byId(id).goneStyle === 'flag' || r.ids.some(other => there(byId(other), now2)))));
	let goneInLog = Object.keys(log).filter(id => log[id].gone);
	console.log('INFO  requests for listings when looking again:', J(requests.map((r, i) => ({query: r.query, n: r.ids.length, due: processed[i].length}))), 'found gone:', J(goneInLog));
	check('looking again took no search and at most 5 requests for listings, each for up to 9 listings of one search and one more listing', (await counts()).searches === before.searches && requests.length >= 1 && requests.length <= 5 &&
		requests.every((r, i) => r.ids.length <= 10 && processed[i].length >= 1 && processed[i].length <= 9 && processed[i].length >= r.ids.length - 1 && processed[i].every(id => logAfterEmpty[id].searchId === r.query)), J([requests.map((r, i) => [r.query, r.ids.length, processed[i].length]), await counts()]));
	check('the listings that are gone are marked so, each that was asked about, and no other; the others asked about were seen again', J(goneInLog.slice().sort()) === J(expectGone.slice().sort()) && goneInLog.length >= 3 &&
		processed.flat().filter(id => !removed.includes(id)).every(id => !log[id].gone && log[id].last >= t0 + 2 * HOUR), J([goneInLog, expectGone]));
	let lookedShows = await shows(looked.s, copies.sample, m.like);
	let speedNow = lookedShows.peek.speed;
	console.log('INFO  after looking again: speed', J(speedNow), 'fit', J(lookedShows.expected.speed.fit), 'verdict', J(lookedShows.peek.verdict), 'card:', J(looked.s.bp.text));
	check('what was seen goes into how fast listings sell: the card counts the listings seen, those looked at again and those gone, and the price is what the same steps give outside the app', lookedShows.ok && speedNow.gone === goneInLog.filter(id => log[id].window > 0).length && speedNow.gone >= 1 &&
		speedNow.followed > speedNow.gone && (!lookedShows.peek.verdict.levelKnown || looked.s.bp.text.split('\n')[4].endsWith(`, ${speedNow.gone} of ${speedNow.followed} looked at again were gone).`)), lookedShows.why);
	check('the window fits the card', fits(looked.s), J([looked.s.innerHeight, looked.s.contentHeight]));
	await close();

	// --- nine hours on, what the searches found is too old: the price is still there, and a closer look searches again
	await cdp.eval(`window.__t.clock = ${9 * HOUR}; window.__t.fetchRequests = []`);
	let old = await copy(copies.sample.text);
	let oldShows = await shows(old, copies.sample, null);
	check('nine hours after the first check the price is still on the card, now without the listings like it and the better ones, and the button offers a closer look', oldShows.ok && /^About /.test(old.bp.text) && !oldShows.peek.verdict.closer && oldShows.peek.ceiling === null && oldShows.peek.build === null &&
		/^Look closer \(up to [23] searches\)$/.test(old.bp.button.text), J([old.bp.text, old.bp.button]) + oldShows.why);
	before = await counts();
	let renewed = await runCheck();
	let renewedBodies = (await t('searches')).slice(before.searches);
	requests = await t('fetchRequests');
	log = await logOf();
	// requests that ask about listings of an older search: their search id is not one of this round's
	let roundIds = new Set(renewedBodies.map((_, i) => 'q' + (before.searches + i + 1)));
	let lookBack = requests.filter(r => !roundIds.has(r.query));
	console.log('INFO  requests that look back:', J(lookBack.map(r => [r.query, r.ids.length])), 'card:', J(renewed.s.bp.text));
	check('the closer look searched again and then asked about listings seen earlier, each time together with a listing a search had just returned', renewedBodies.length >= 2 && lookBack.length >= 1 && lookBack.length <= 5 &&
		lookBack.every(r => r.ids.length <= 10 && r.ids.some(id => log[id] && roundIds.has(log[id].searchId))), J([renewedBodies.length, lookBack]));
	let renewedPeek = await c(`peek(${J(copies.sample.text)})`);
	check('what was learned about sales is kept across it', /looked at again were gone(, \d+ at another price)?\)\.$|^Not known yet what sells/.test(renewed.s.bp.text.split('\n')[4]) && /^(About|At most) /.test(renewed.s.bp.text) && renewedPeek.verdict.closer && renewedPeek.speed.gone >= speedNow.gone, J([renewed.s.bp.text, renewedPeek.speed, speedNow]));
	await close();

	// --- after a restart of the page everything is still there
	await open();
	check('after reopening the page nothing is simulated yet', (await t('market')).length === 0 && (await counts()).searches === 0);
	await pushMarket();
	await cdp.eval(`window.__t.clock = ${9 * HOUR}`);
	let reopened = await copy(copies.sample.text);
	check('after reopening: the market, the price, its range and grade, the better listings and what is known about sales come from the saved data, without a search', reopened.bp.text === renewed.s.bp.text.split('\n').filter(l => !/ failed: /.test(l)).join('\n') && (await counts()).searches === 0, J([reopened.bp.text, renewed.s.bp.text]));

	// --- what one as good costs the build, on request; and the test of those prices
	await openMore();
	let more = await card();
	check('the price data part offers to price it for the build, with its cost; the test of the build\'s prices is not offered without them', more.bp.forBuild.shown && /^What one as good costs your build \(up to [1-4] search(es)?\)$/.test(more.bp.forBuild.text) && !more.bp.test.shown && more.bp.learn.shown && fits(more), J([more.bp.forBuild, more.bp.test, more.bp.learn, more.innerHeight, more.contentHeight]));
	before = await counts();
	await click('#build-price-forbuild');
	let forBuild = await finished(s => !s.bp.button.disabled && !s.bp.forBuild.disabled && !/^(Searching|Asking)/.test(s.bp.note));
	let forBuildBodies = (await t('searches')).slice(before.searches);
	check('asked for, it searches for the build and adds what one as good costs to buy; the sale price stays the headline', forBuildBodies.length >= 1 && forBuildBodies.length <= 4 && forBuildBodies.every(body => isWeighted(body) && J(body.sort) === J({'statgroup.0': 'desc'})) &&
		/^To buy one as good for your build: /.test(line(forBuild.s.bp.text, 'To buy one as good for your build:')) && /^(About|At most) /.test(forBuild.s.bp.text) && /^(High|Medium|Low) confidence: (?!this is what)/.test(forBuild.s.bp.text.split('\n')[1]) && !forBuild.s.bp.forBuild.shown && forBuild.s.bp.test.shown && fits(forBuild.s),
		J([forBuildBodies.length, forBuild.s.bp.text, forBuild.s.bp.forBuild, forBuild.s.bp.test]));
	before = await counts();
	await click('#build-price-test');
	let test = await finished(s => /^Tested on|failed|too few/.test(s.bp.report) && !s.bp.test.disabled);
	check('the test of the build\'s prices runs from the price data part: 9 searches, and a report', test.notes.some(note => /^Testing: search \d of 9…$/.test(note)) && /^Tested on \d+ listings that suit your build/.test(test.s.bp.report) && (await counts()).searches === before.searches + 9 &&
		/^(About|At most) /.test(test.s.bp.text) && fits(test.s), J([test.s.bp.report.split('\n')[0], await counts(), test.s.bp.text.split('\n')[0], test.s.innerHeight, test.s.contentHeight]));
	await shot('8-for-build');
	await close();

	// --- the site refuses the search for better listings: the price stays
	await cdp.eval('window.__t.failBetter = "Query is too complex"');
	let problemsUntilHere = cdp.problems();
	let partly = await priceItem('a belt with more item rarity than any listing, with the search for better listings refused', copies.beyond, '9-guess');
	let problemsPartly = cdp.problems();
	check('if the search for better listings is refused, the price is shown all the same, with what failed and the offer to finish', partly.instant.ok && partly.closer.ok && /^About /.test(partly.s.bp.text) && partly.peek.verdict.closer && partly.peek.ceiling === null &&
		partly.s.bp.text.split('\n').pop() === 'The search for better listings failed: Query is too complex' && partly.s.bp.button.shown && partly.s.bp.button.text === 'Complete the check (up to 1 search)' && fits(partly.s), J([partly.s.bp.text, partly.s.bp.button]) + partly.closer.why);
	check('it has more item rarity than any listing the market was learned from: graded low, and the card says why', J(partly.peek.verdict.beyond) === J(['increased Rarity of Items found']) && partly.peek.verdict.grade === 'low' &&
		partly.s.bp.text.split('\n')[1] === 'Low confidence: it has more increased Rarity of Items found than any listing the market was learned from.', J([partly.s.bp.text.split('\n')[1], partly.peek.verdict]));
	await cdp.eval('window.__t.failBetter = ""');
	before = await counts();
	let completed = await runCheck();
	check('finishing it later takes that one search', (await counts()).searches === before.searches + 1 && !/failed/.test(completed.s.bp.text) && /in every mod/.test(completed.s.bp.text) && !/^Complete/.test(completed.s.bp.button.shown ? completed.s.bp.button.text : ''), J([completed.s.bp.text, completed.s.bp.button, await counts(), before]));
	await close();

	// --- a market learned by an earlier version of the price check is not used
	let curvesFile = JSON.parse((await c('files()')).curves);
	let keptModels = J(curvesFile.models);
	// that version sampled the cheapest listings of each price range, and did not say how it sampled
	Object.values(curvesFile.models).forEach(model => delete model.sampler);
	await c(`writeCurves(${J(J(curvesFile))})`);
	await open();
	await pushMarket();
	await cdp.eval(`window.__t.clock = ${9 * HOUR}`);
	let outdated = await copy(copies.rarity.text);
	let outdatedPeek = await c(`peek(${J(copies.rarity.text)})`);
	check('a market learned by the earlier version of the price check is not used: the item is priced for the build only, and the card says to learn the market again', outdatedPeek.basis === 'build' && !/^The price it should sell at/.test(outdated.bp.note) &&
		(outdated.bp.text === '' || outdated.bp.text.split('\n')[1] === LOW_BUILD) && outdated.bp.more.open && !outdated.bp.forBuild.shown &&
		/^Market learned from \d+ listings.*\.\nNot used: it was learned by an earlier version of the price check\. Learn it again\.$/.test(outdated.bp.market) && outdated.bp.learn.text === 'Learn the market (10 searches)' && (await counts()).searches === 0, J([outdated.bp, outdatedPeek.verdict]));
	// --- a price check while the market is sampled
	await openMore();
	let samplingFrom = await counts();
	await click('#build-price-learn');
	let sampling = await finished(s => /^Sampling the market: search/.test(s.bp.report), 20);
	check('while the market is sampled, the card says that it takes a few minutes, and its price check is off until then', /^Sampling the market: search \d+ of 10\. This takes a few minutes; the price follows\.$/.test(sampling.s.bp.report) &&
		(!sampling.s.bp.button.shown || sampling.s.bp.button.disabled) && sampling.s.bp.learn.disabled, J([sampling.s.bp.report, sampling.s.bp.button, sampling.s.bp.learn]));
	let meanwhile = await copy(belt(['Dusk Clasp', 'Heavy Belt'], 'Rare', ['+70 to maximum Life', '+18% to Cold Resistance']));
	check('another item copied meanwhile: its card says that the market is being sampled, and that price checks wait for it', /^The Belts market is being sampled: search \d+ of 10\. Price checks wait for it\.$/.test(meanwhile.bp.wait) &&
		meanwhile.bp.button.shown && !meanwhile.bp.button.disabled && /^(Check price|Complete the check) \(up to \d search(es)?\)$/.test(meanwhile.bp.button.text), J([meanwhile.bp.wait, meanwhile.bp.button, meanwhile.bp.note]));
	await click('#build-price-button');
	let queued = await finished(s => /^Waiting/.test(s.bp.wait), 10);
	check('a price check asked for meanwhile says that it waits for the sampling, and does not claim to be searching', /^Waiting for the market sampling to finish \(search \d+ of 10\)\.$/.test(queued.s.bp.wait) && queued.s.bp.button.disabled &&
		queued.s.bp.note === '', J([queued.s.bp.wait, queued.s.bp.note, queued.s.bp.button]));
	let through = await finished(s => !s.bp.button.disabled && !s.bp.wait && /^(The price it should sell at|Instant buyout)/.test(s.bp.note));
	let throughPeek = await c(`peek(${J(belt(['Dusk Clasp', 'Heavy Belt'], 'Rare', ['+70 to maximum Life', '+18% to Cold Resistance']))})`);
	check('when the sampling is done, the check has its turn, and the card shows what the item should sell at', /^About /.test(through.s.bp.text) && /^The price it should sell at within about a day\./.test(through.s.bp.note) && throughPeek.basis === 'market' &&
		through.notes.some(note => /^Searching the trade site/.test(note)) && (await counts()).searches - samplingFrom.searches >= 11 && !through.s.bp.wait, J([through.s.bp.text.split('\n').slice(0, 2), through.s.bp.note, through.notes, throughPeek.basis, (await counts()).searches - samplingFrom.searches]));
	await close();
	// --- a card opened while the market is sampled, and left alone
	await copy(copies.rarity.text);
	await openMore();
	await click('#build-price-learn');
	await finished(s => /^Sampling the market: search/.test(s.bp.report), 20);
	let onlooker = await copy(belt(['Rune Clasp', 'Heavy Belt'], 'Rare', ['+55 to maximum Life', '+22% to Fire Resistance']));
	let lookedOn = await finished(s => !s.bp.wait && /^The price it should sell at/.test(s.bp.note));
	check('a card that only looks on says that the market is being sampled; when that is done, the line goes and the price is as the new sample has it', /^The Belts market is being sampled: search \d+ of 10\. Price checks wait for it\.$/.test(onlooker.bp.wait) &&
		!lookedOn.s.bp.wait && /^About /.test(lookedOn.s.bp.text) && /market learned just now\.$/.test(lookedOn.s.bp.note) && fits(lookedOn.s), J([onlooker.bp.wait, lookedOn.s.bp.text.split('\n')[0], lookedOn.s.bp.note, lookedOn.s.innerHeight, lookedOn.s.contentHeight]));
	// --- a market whose listings are priced too far apart for their stats
	let wide = {...curvesFile, models: JSON.parse(keptModels)};
	Object.values(wide.models).forEach(model => model.market.spread = 2);
	await close();
	await c(`writeCurves(${J(J(wide))})`);
	await open();
	await pushMarket();
	await cdp.eval(`window.__t.clock = ${9 * HOUR}`);
	let tooWide = await copy(copies.rarity.text);
	let tooWidePeek = await c(`peek(${J(copies.rarity.text)})`);
	check('a market whose listings are priced too far apart for their stats is not priced by, and the card says so', tooWidePeek.basis === 'build' && !/^The price it should sell at/.test(tooWide.bp.note) &&
		/^Market learned from \d+ listings.*\.\nAsking prices are not used: for the same stats they are a factor of 7\.4 apart\. What sells will tell what an item is worth: follow the sampled listings below\. Until then the price here is what an item as good costs your build\.$/.test(tooWide.bp.market), J([tooWidePeek.basis, tooWide.bp.note, tooWide.bp.market]));
	await c(`writeCurves(${J(J({...curvesFile, models: JSON.parse(keptModels)}))})`);
	await close();
	await open();
	await pushMarket();
	await cdp.eval(`window.__t.clock = ${9 * HOUR}`);

	// --- items that are not priced this way, and an item class whose market is not learned
	let unique = await copy(copies.uniqueBelt.text);
	check('a unique belt has no price check', !unique.bp.shown, J(unique.bp));
	await close();
	let armour = await copy(samples.armourAdvanced);
	if (armour.bp.button.shown) {
		check('a body armour is priced for the build only: the price data part is closed and does not offer the market', /^Check price \(up to \d searches\)$/.test(armour.bp.button.text) && armour.bp.note === NOTE_BUILD && armour.bp.more.shown && !armour.bp.more.open, J(armour.bp));
		before = await counts();
		let checkedArmour = await runCheck();
		let armourBodies = (await t('searches')).slice(before.searches);
		let last = armourBodies[armourBodies.length - 1];
		console.log('INFO  body armour card:', J(checkedArmour.s.bp.text), 'last search:', J({type: last.query.type, stats: last.query.stats}));
		await openMore();
		let armourMore = await card();
		check('a body armour: better listings must be of the same base type, and the card says that what it sells for is not priced yet', !isWeighted(last) && last.query.type === 'Soldier Cuirass' && last.query.filters.type_filters.filters.category.option === consts.body && !armourMore.bp.learn.shown && !armourMore.bp.forBuild.shown &&
			armourMore.bp.market === 'What this item sells for is not priced yet: the market is only learned for rings, amulets, belts and quivers so far. The price here is what an item as good costs your build.', J([last.query.type, armourMore.bp.learn, armourMore.bp.market]));
		check('with no body armour listed it says so and grades nothing as high', /No listing is at least as good in every mod\./.test(checkedArmour.s.bp.text) && !/High confidence/.test(checkedArmour.s.bp.text), J(checkedArmour.s.bp.text));
		await shot('10-armour');
	} else
		check('a body armour can be price checked', false, J(armour.bp));
	await close();

	// --- a search the site refuses, and a rate limit
	let ring = await copy(copies.rareRing.text);
	check('a rare ring starts its own price data: its market is not learned, and the card offers to', ring.bp.shown && /^Check price \(up to \d searches\)$/.test(ring.bp.button.text) && ring.bp.more.open && ring.bp.market === NOT_LEARNED && ring.bp.learn.text === 'Learn the market (10 searches)', J(ring.bp));
	let problemsBefore = cdp.problems();
	await cdp.eval('window.__t.failSearch = "Invalid query"');
	let refused = (await runCheck()).s;
	check('a search the site refuses: the card shows the site\'s message and offers to try again', refused.bp.text === 'Price check failed: Invalid query' && refused.bp.button.shown && refused.bp.button.text === 'Try again' && !refused.bp.button.disabled && fits(refused), J(refused.bp));
	await cdp.eval('window.__t.failSearch = ""');
	await sleep(300);
	let problemsRefused = cdp.problems();
	await cdp.eval(`window.__t.rateHeaders = {'retry-after': '3'}`);
	let waitStarted = Date.now();
	let waited = await runCheck();
	check('when the site says to hold off, the next search waits, and the card says for how long', Date.now() - waitStarted > 8000 && waited.notes.includes('The trade site is refusing searches from this connection for another 0:00.') && waited.s.bp.wait === '' && fits(waited.s), J([Date.now() - waitStarted, waited.notes, waited.s.innerHeight, waited.s.contentHeight]));
	check('with no rings listed it says that nothing comparable is listed', waited.s.bp.text.startsWith('No price: nothing comparable is listed.') && !waited.s.bp.button.shown, J(waited.s.bp));
	await close();

	// --- following the sampled listings: off until it is turned on
	await c('clearFiles()');
	await open();
	market.forEach(entry => { delete entry.goneAt; delete entry.goneStyle; });
	await pushMarket();
	await cdp.eval(`window.__t.clock = ${9 * HOUR}`);
	const FOLLOW_COST = 'no searches, up to 3 requests for listings a minute';
	await copy(copies.sample.text);
	await openMore();
	let f0 = await card();
	check('following the sampled listings is off until it is turned on, and the card says what it would do and what it costs', f0.bp.follow.shown && !f0.bp.follow.checked &&
		f0.bp.follow.note === `Off. When on, Arevtur asks the trade site about the listings it sampled again about 1, 6, 24 and 72 hours after it saw them, for as long as it is open (${FOLLOW_COST}). That shows which sold and which got cheaper, and the prices here follow what sells.` &&
		f0.bp.market === NOT_LEARNED && fits(f0), J([f0.bp.follow, f0.innerHeight, f0.contentHeight]));

	// --- the trade site refuses to sort by the newest
	await cdp.eval('window.__t.failNewest = "Invalid sort"');
	await click('#build-price-learn');
	let learnDone = s => /^(The market is learned|Learning the market did not|It failed)/.test(s.bp.report) && !s.bp.learn.disabled;
	let refusedSort = await finished(learnDone);
	check('if the trade site refuses to put the newest first, learning the market stops and the card says so', refusedSort.s.bp.report === 'It failed: The search for the newest listings failed: Invalid sort' && refusedSort.s.bp.market === NOT_LEARNED &&
		(await t('searches')).length === 2, J([refusedSort.s.bp.report, refusedSort.s.bp.market, (await t('searches')).length]));
	await cdp.eval('window.__t.failNewest = ""; window.__t.ignoreNewest = true');
	await sleep(300);
	await click('#build-price-learn');
	let unsorted = await finished(learnDone);
	check('if the trade site answers in another order than the newest first, learning the market stops too, and the card says so', unsorted.s.bp.market === NOT_LEARNED &&
		unsorted.s.bp.report === 'It failed: The search for the newest listings failed: The trade site did not put the newest listings first', J([unsorted.s.bp.report, unsorted.s.bp.market]));
	await cdp.eval('window.__t.ignoreNewest = false');
	await sleep(300);

	// --- learned, and followed
	await click('#build-price-learn');
	let fLearned = await finished(learnDone);
	let fLog = await logOf();
	let fSample = Object.keys(fLog).filter(id => fLog[id].sampled);
	let fRequestsFor = Math.ceil(fSample.length / 9);
	before = await counts();
	check('while it is off, the step the timer takes asks the trade site nothing', /^The market is learned/.test(fLearned.s.bp.report) && fSample.length > 60 && await c('bpc().followTick()') === 0 && J(await counts()) === J(before) &&
		fLearned.s.bp.follow.note.startsWith(`Off. When on, Arevtur asks the trade site about the listings it sampled again about 1, 6, 24 and 72 hours after it saw them, for as long as it is open (${FOLLOW_COST}, about ${fRequestsFor} for one look at all of this item type).`),
		J([fLearned.s.bp.report, fSample.length, fLearned.s.bp.follow, await counts(), before]));
	await click('#build-price-follow');
	let fOn = await card();
	let fStored = JSON.parse((await c('files()')).curves);
	check('turned on, it is kept in the price data file, and the card says how many listings are followed and when the next is due; nothing is due yet', fOn.bp.follow.checked && fStored.settings.follow === true &&
		new RegExp(`^On, for as long as Arevtur is open \\(${FOLLOW_COST}, about ${fRequestsFor} for one look at all of this item type\\)\\. Following ${fSample.length} listings, none looked at again yet; the next is due in (59|60) min\\.$`).test(fOn.bp.follow.note) &&
		await c('bpc().followTick()') === 0 && J(await counts()) === J(before) && fits(fOn), J([fOn.bp.follow, fStored.settings, await counts(), fOn.innerHeight, fOn.contentHeight]));

	// half an hour on, every fourth is gone and three got cheaper; one of those is listed anew by the site
	let fThen = await pageNow();
	let fGone = fSample.filter((_, i) => i % 4 === 0);
	let fCheaper = fSample.filter((id, i) => i % 4 === 1 && !byId(id).currency).slice(0, 3);
	let fWas = Object.fromEntries(fCheaper.map(id => [id, byId(id).price]));
	fGone.forEach(id => byId(id).goneAt = fThen + .5 * HOUR);
	fCheaper.forEach((id, i) => { let l = byId(id); l.price = Math.round(l.price * 80) / 100; if (i === 0) l.listedAt = fThen + .5 * HOUR; });
	await pushMarket();
	await cdp.eval(`window.__t.clock = ${10.2 * HOUR}; window.__t.fetchRequests = []`);
	let fDueAt = await pageNow();
	before = await counts();
	let steps = [];
	for (let i = 0; i < 120; i++) {
		let asked = await c('bpc().followTick()');
		// the timer may be taking a step of its own just now
		if (!asked && !(await c(`bpc().followInfo('Belts')`)).due) break;
		if (asked) steps.push(asked); else await sleep(250);
	}
	let fRequests = await t('fetchRequests');
	let fNow = await pageNow();
	log = await logOf();
	let fAsked = new Set(fRequests.flatMap(r => r.ids));
	check('an hour after they were sampled, the listings are asked about a few at a time, without a search: 27 a step at most, in up to 3 requests for up to 9 listings and one more', steps.length >= Math.ceil(fSample.length / 27) - 1 && steps.every(n => n >= 1 && n <= 27) &&
		fSample.every(id => fAsked.has(id)) && fRequests.every(r => r.ids.length <= 10) && fRequests.length <= 3 * (steps.length + 1) && (await counts()).searches === before.searches,
		J([steps, fRequests.map(r => r.ids.length), fSample.length, await counts(), before]));
	// gone for sure: left out of an answer that has other listings in it
	let fExpectGone = fGone.filter(id => fRequests.some(r => r.ids.includes(id) && r.ids.some(other => there(byId(other), fNow))));
	let fGoneInLog = Object.keys(log).filter(id => log[id].gone);
	console.log(`INFO  followed ${fSample.length}: steps ${J(steps)}, requests ${fRequests.length}, gone ${fGoneInLog.length} of ${fGone.length}, cheaper ${J(fCheaper.map(id => [fWas[id], byId(id).price, log[id].offers]))}`);
	check('those that are gone are marked so; one that got cheaper keeps the price it did not sell at and is followed anew from its new price; the others were seen again', J(fGoneInLog.slice().sort()) === J(fExpectGone.slice().sort()) && fGoneInLog.length >= 10 &&
		fCheaper.length === 3 && fCheaper.every(id => log[id].price === byId(id).price && J(log[id].ask) === J({currency: 'exalted', amount: byId(id).price}) && log[id].offers.length === 1 && log[id].offers[0].price === fWas[id] &&
			log[id].first >= fDueAt && log[id].windowAt < fDueAt && log[id].offers[0].first === log[id].windowAt && !log[id].gone) &&
		log[fCheaper[0]].offers[0].until - log[fCheaper[0]].offers[0].first > .3 * HOUR && log[fCheaper[1]].offers[0].until === log[fCheaper[1]].offers[0].first &&
		fSample.filter(id => !fGone.includes(id) && !fCheaper.includes(id)).every(id => !log[id].offers && !log[id].gone && log[id].last >= fDueAt && log[id].first < fDueAt),
		J([fGoneInLog.length, fExpectGone.length, fCheaper.map(id => log[id])]));
	let fInfo = await c(`bpc().followInfo('Belts')`);
	let fAgain = fSample.filter(id => log[id].gone || log[id].offers || log[id].last - log[id].first >= HOUR).length;
	await close();
	await copy(copies.sample.text);
	await openMore();
	let fShown = await card();
	await shot('11-following');
	check('the card counts them: how many were looked at again, how many were gone and how many at another price, and when the next is due', fInfo.on && fInfo.listings === fSample.length && fInfo.again === fAgain && fInfo.gone === fGoneInLog.length && fInfo.repriced === 3 && fInfo.due === 0 &&
		new RegExp(`^On, for as long as Arevtur is open \\(${FOLLOW_COST}, about ${fRequestsFor} for one look at all of this item type\\)\\. Following ${fSample.length} listings, ${fAgain} looked at again: ${fGoneInLog.length} gone, 3 at another price; the next is due in (5\\d|60) min\\.$`).test(fShown.bp.follow.note) &&
		fShown.bp.follow.checked && fits(fShown), J([fInfo, fAgain, fShown.bp.follow, fShown.innerHeight, fShown.contentHeight]));
	let fShows = await shows(fShown, copies.sample, null);
	console.log('INFO  the sample belt after following:', J(fShows.peek.verdict), 'speed', J(fShows.peek.speed), 'fit', J(fShows.expected.speed.fit), 'card:', J(fShown.bp.text.split('\n').slice(0, 5)));
	check('what following found goes into how fast listings sell: the gone ones, and the cheaper ones as not sold at their first price; the price is what the same steps give outside the app', fShows.ok && fShows.peek.speed.gone === fGoneInLog.length &&
		fShows.peek.speed.repriced === 3 && fShows.peek.speed.followed === fAgain &&
		(!fShows.peek.verdict.levelKnown || fShown.bp.text.split('\n')[4].endsWith(`, ${fGoneInLog.length} of ${fAgain} looked at again were gone, 3 at another price).`)), fShows.why);

	// --- six hours after they were sampled the next look is due; the timer takes it by itself
	await cdp.eval(`window.__t.clock = ${15.3 * HOUR}; window.__t.fetchRequests = []`);
	let fDue6 = (await c(`bpc().followInfo('Belts')`)).due;
	before = await counts();
	let byTimer = [];
	for (let i = 0; i < 170 && !byTimer.length; i++) { await sleep(500); byTimer = await t('fetchRequests'); }
	await sleep(4000);
	byTimer = await t('fetchRequests');
	check('six hours after they were sampled all that are not gone are due again; within a minute the timer asks about some by itself, without a search',
		fDue6 <= fSample.length - fGoneInLog.length && fDue6 >= fSample.length - fGoneInLog.length - 27 && byTimer.length >= 1 && byTimer.length <= 3 && byTimer.every(r => r.ids.length <= 10) && (await counts()).searches === before.searches,
		J([fDue6, fSample.length, fGoneInLog.length, fAgain, byTimer.map(r => r.ids.length), await counts(), before]));

	// --- no request for listings gets through: following rests for an hour
	await sleep(4000);
	await cdp.eval('window.__t.failFetch = "test: no connection"; window.__t.fetchRequests = []');
	let lostRequests = 0;
	for (let i = 0; i < 20 && !lostRequests; i++) { await c('bpc().followTick()'); lostRequests = (await t('fetchRequests')).length; if (!lostRequests) await sleep(500); }
	await sleep(4000);
	lostRequests = (await t('fetchRequests')).length;
	let rested = await c('bpc().followTick()');
	await sleep(1000);
	let restInfo = await c(`bpc().followInfo('Belts')`);
	check('if no request for listings gets through, following rests: the next step asks nothing although listings are due, and nothing counts as gone or as unanswered', lostRequests >= 1 && lostRequests <= 6 && rested === 0 &&
		(await t('fetchRequests')).length === lostRequests && restInfo.due > 0 && restInfo.gone === fGoneInLog.length && restInfo.silent === 0 && Object.values(await logOf()).every(l => !l.silent),
		J([lostRequests, rested, (await t('fetchRequests')).length, restInfo]));
	await cdp.eval(`window.__t.failFetch = ''; window.__t.clock = ${16.5 * HOUR}; window.__t.fetchRequests = []`);
	let resumed = 0;
	for (let i = 0; i < 20 && !resumed; i++) { await c('bpc().followTick()'); resumed = (await t('fetchRequests')).length; if (!resumed) await sleep(500); }
	check('an hour later it goes on', resumed >= 1 && resumed <= 6, J(resumed));
	await sleep(3000);

	// --- turned off again
	await click('#build-price-follow');
	await sleep(300);
	let fOff = await card();
	fStored = JSON.parse((await c('files()')).curves);
	await cdp.eval('window.__t.fetchRequests = []');
	let offStep = await c('bpc().followTick()');
	check('turned off again, nothing more is asked, although listings are due', !fOff.bp.follow.checked && fStored.settings.follow === false && /^Off\. When on, /.test(fOff.bp.follow.note) && offStep === 0 && (await t('fetchRequests')).length === 0 &&
		(await c(`bpc().followInfo('Belts')`)).due > 0, J([fOff.bp.follow, fStored.settings, offStep, await c(`bpc().followInfo('Belts')`)]));
	await close();

	// --- a market where the same stats are asked wildly different prices
	market.forEach((entry, i) => { if (i % 2) entry.price = Math.round(entry.price * 6000) / 100; });
	await pushMarket();
	await copy(copies.sample.text);
	await openMore();
	await click('#build-price-learn');
	let noisy = await finished(s => /^(The market is learned|The newest listings are sampled|Learning the market did not|It failed)/.test(s.bp.report) && !s.bp.learn.disabled);
	let noisyLog = await logOf();
	check('where the same stats are asked wildly different prices, the card says that asking prices cannot price this item type, and points to following; the sample is kept to be followed',
		/^The newest listings are sampled, but what is asked for them can't price this item type: for the same stats, asking prices are a factor of \d+(\.\d)? apart\.\nTurn on following below: what sells will tell what an item is worth\. The first look at the sample comes about an hour later\.$/.test(noisy.s.bp.report) &&
		/^Market learned from \d+ listings.*\.\nAsking prices are not used: for the same stats they are a factor of \d+(\.\d)? apart\. What sells will tell what an item is worth: follow the sampled listings below\. Until then the price here is what an item as good costs your build\.$/.test(noisy.s.bp.market) &&
		noisy.s.bp.follow.shown && !noisy.s.bp.follow.checked && (await c(`bpc().followInfo('Belts')`)).listings >= fSample.length && Object.values(noisyLog).some(l => l.offers) && fits(noisy.s),
		J([noisy.s.bp.report, noisy.s.bp.market, noisy.s.bp.follow, noisy.s.innerHeight, noisy.s.contentHeight]));
	await close();

	// --- nothing else went out
	let unexpected = await t('unexpected');
	console.log('INFO  reference lists the popup asked the real site for (item types, stat names):', J(await t('passedThrough')));
	check('no request other than the simulated ones and those reference lists', unexpected.length === 0, J(unexpected.slice(0, 5)));
	let problems = [...problemsUntilHere, ...problemsBefore, ...cdp.problems()];
	console.log('INFO  during the refused search for better listings:', J([...new Set(problemsPartly)]));
	// the app's promise helper leaves rejections unhandled: for a listing that is gone, and for a refused search
	let helper = p => /^EXCEPTION Uncaught \(in promise\) ("?missing from response"?|Object)/.test(p);
	console.log(`INFO  console warnings and errors during the test (${problems.length}):`, J([...new Set(problems)].slice(0, 12)));
	console.log('INFO  during the refused search:', J(problemsRefused));
	check('no errors or exceptions on the page, other than the promise helper\'s unhandled rejections for gone listings and the refused searches', ![...problems, ...problemsRefused, ...problemsPartly].some(p => /^(ERROR|EXCEPTION)/.test(p) && !helper(p)), J([...problems, ...problemsRefused, ...problemsPartly].filter(p => /^(ERROR|EXCEPTION)/.test(p) && !helper(p)).slice(0, 5)));

	console.log(`\n${passed} passed, ${failed} failed`);
	process.exit(failed ? 1 : 0);
})().catch(e => { console.log('TEST CRASHED', e.stack || e); process.exit(2); });
