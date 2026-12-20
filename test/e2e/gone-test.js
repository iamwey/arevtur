// Clicks Travel hideout on listings that have since gone, in the isolated test copy.
// Every answer of the trade site is simulated from listings saved earlier (fixtures/canned-listings.json): no request goes out.
// usage: node gone-test.js <port> <fixtures/canned-listings.json> <label> [screenshot file]   (see run.ps1)
const fs = require('fs');
const [port, cannedFile, label, shotFile] = process.argv.slice(2);
const sleep = ms => new Promise(r => setTimeout(r, ms));
class Cdp {
	constructor(ws) {
		this.ws = ws; this.id = 0; this.pending = new Map();
		ws.addEventListener('message', e => { let msg = JSON.parse(e.data); if (msg.id) { let {resolve, reject} = this.pending.get(msg.id); this.pending.delete(msg.id); msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result); } });
	}
	static async connect(url) { let ws = new WebSocket(url); await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); }); return new Cdp(ws); }
	send(method, params = {}) { let id = ++this.id; this.ws.send(JSON.stringify({id, method, params})); return new Promise((resolve, reject) => this.pending.set(id, {resolve, reject})); }
	async eval(expression) {
		let r = await this.send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
		if (r.exceptionDetails) throw new Error('page exception: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
		return r.result.value;
	}
}
let passed = 0, failed = 0;
const check = (name, ok, detail = '') => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`); };
const setup = canned => `(() => {
	let path = require('path'); let src = path.join(process.resourcesPath, 'app', 'src');
	let tradeSite = require(path.join(src, 'services', 'tradeSite', 'tradeSiteForRenderer.js'));
	let canned = ${JSON.stringify(canned)};
	let ids = canned.search.result;
	let all = selector => { let out = [], queue = [document]; while (queue.length) { let root = queue.shift(); out.push(...root.querySelectorAll(selector)); root.querySelectorAll('*').forEach(el => { if (el.shadowRoot) queue.push(el.shadowRoot); }); } return out; };
	let text = el => { if (!el) return ''; let parts = []; let walk = node => { if (node.nodeType === 3) parts.push(node.textContent); else if (node.nodeType === 1 || node.nodeType === 11) { if (node.shadowRoot) walk(node.shadowRoot); node.childNodes.forEach(walk); } }; walk(el); return parts.join(' ').replace(/\\s+/g, ' ').trim(); };
	let short = id => id.slice(0, 8);
	let g = window.__g = {all, text, ids, searches: 0, fetches: [], whispers: [], other: [], refreshing: false, errors: [],
		scen: {nullEntry: ids[0], goneFlag: ids[1], leftOut: ids[2], stillThere: ids[3], untouched: ids[4]}};
	window.addEventListener('unhandledrejection', e => g.errors.push(String(e.reason?.message || e.reason).slice(0, 90)));
	window.addEventListener('error', e => g.errors.push(String(e.message).slice(0, 90)));
	// a saved listing, with a travel token as a logged in fetch would carry; no whisper text, so the clipboard is left alone
	let item = (id, refreshed) => { let it = JSON.parse(JSON.stringify(canned.items[id])); delete it.listing.whisper; it.listing.hideout_token = (refreshed ? 'TOKEN2-' : 'TOKEN-') + short(id); return it; };
	let respond = (status, json, headers = {}) => ({status, headers: Object.entries(headers), json: async () => json});
	tradeSite.fetch = async (sessionId, endpoint, options) => {
		let p = endpoint.replace('https://www.pathofexile.com', '');
		if (p.includes('/search/')) {
			g.searches++;
			return respond(200, g.searches === 1 ? canned.search : {id: 'empty' + g.searches, result: [], total: 0}, canned.headers.search);
		}
		if (p.includes('/fetch/')) {
			let asked = p.split('/fetch/')[1].split('?')[0].split(',');
			g.fetches.push(asked.map(short).join(','));
			let result = asked.map(id => {
				if (!g.refreshing) return item(id, false);
				if (id === g.scen.nullEntry) return null;
				if (id === g.scen.goneFlag) { let it = item(id, true); it.gone = true; it.item.verified = false; delete it.listing.hideout_token; return it; }
				if (id === g.scen.leftOut) return undefined;
				return item(id, true);
			}).filter(entry => entry !== undefined);
			return respond(200, {result}, canned.headers.fetch);
		}
		if (p.includes('/whisper')) {
			let body = JSON.parse(options.body);
			g.whispers.push({clicked: g.clicked, token: body.token === undefined ? 'NO-TOKEN' : body.token});
			if (body.token === 'TOKEN2-' + short(g.scen.stillThere)) return respond(200, {success: true});
			return respond(404, {error: {code: 1, message: 'Resource not found (simulated answer)'}});
		}
		g.other.push(p.slice(0, 60));
		throw new Error('test: unexpected request');
	};
	g.listing = id => all('x-item-listing').find(el => el.itemData?.id === id);
	g.state = id => { let el = g.listing(id); if (!el) return null; let s = el.shadowRoot; let b = sel => { let e = s.querySelector(sel); return {hidden: e.classList.contains('hidden'), classes: [...e.classList].filter(c => ['busy', 'valid', 'invalid'].includes(c)).join(','), title: e.title}; };
		return {gone: el.classList.contains('gone'), dimmed: getComputedStyle(s.querySelector('#name-text')).opacity, statusLine: text(s.querySelector('#account-text')), statusClasses: [...(s.querySelector('#account-text').shadowRoot.querySelector('#container').lastElementChild?.classList || [])].join(','), travel: b('#travel-hideout'), refresh: b('#refresh-button'),
			whispers: g.whispers.filter(w => w.clicked === id).map(w => w.token), fetches: g.fetches.length, errors: g.errors.length}; };
	return ids.length;
})()`;
(async () => {
	let canned = JSON.parse(fs.readFileSync(cannedFile, 'utf8'));
	let target;
	for (let i = 0; i < 80 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.url.endsWith('arevtur.html')); } catch (e) {} if (!target) await sleep(500); }
	if (!target) throw new Error('arevtur window not found');
	let cdp = await Cdp.connect(target.webSocketDebuggerUrl);
	await sleep(6000);
	console.log(`##### ${label}: ${await cdp.eval(setup(canned))} saved listings, all trade site answers simulated`);
	await cdp.eval(`(() => { let p = window.__g.all('x-input-trade-params')[0].shadowRoot; let set = (id, value) => { let el = p.querySelector(id); el.value = value; el.dispatchEvent(new CustomEvent('change')); }; set('#type-input', 'Any Weapon'); set('#name-input', 'Agnar'); return true; })()`);
	await sleep(1500);
	for (let i = 0; i < 60 && (await cdp.eval(`window.__g.all('#loaded-pob-status')[0].className`)).includes('busy'); i++) await sleep(500);
	await cdp.eval(`window.__g.all('#search-button')[0].click(); true`);
	// wait until the listings are shown with their travel button (it appears once the build values are in)
	let shown = 0;
	for (let i = 0; i < 120; i++) { await sleep(500); shown = await cdp.eval(`window.__g.ids.filter(id => { let s = window.__g.state(id); return s && !s.travel.hidden; }).length`); if (shown === canned.search.result.length) break; }
	let before = await cdp.eval(`({searches: window.__g.searches, fetches: window.__g.fetches, other: window.__g.other})`);
	console.log(`listings shown with a Travel hideout button: ${shown} of ${canned.search.result.length} | simulated: ${before.searches} searches, ${before.fetches.length} fetches | unexpected requests: ${before.other.length}`);
	if (shown < 5) throw new Error('listings did not show');
	await cdp.eval(`window.__g.refreshing = true; window.__g.fetches = []; true`);
	let click = async (id, selector = '#travel-hideout') => {
		await cdp.eval(`window.__g.clicked = ${JSON.stringify(id)}; window.__g.listing(${JSON.stringify(id)}).shadowRoot.querySelector('${selector}').click(); true`);
		let last = '', same = 0, s;
		for (let i = 0; i < 60 && same < 8; i++) { await sleep(400); s = JSON.stringify(await cdp.eval(`window.__g.state(${JSON.stringify(id)})`)); same = s === last ? same + 1 : 0; last = s; }
		return JSON.parse(last);
	};
	let scen = await cdp.eval('window.__g.scen');
	let show = (name, s) => console.log(`  ${name}: marked gone ${s.gone} (name opacity ${s.dimmed}) | status line "...${s.statusLine.slice(-34)}" (${s.statusClasses || 'plain'}) | travel button ${s.travel.hidden ? 'hidden' : 'shown ' + (s.travel.classes || 'plain')}${s.travel.title ? ' "' + s.travel.title.replace(/\n/g, ' / ') + '"' : ''} | travel requests sent: ${s.whispers.length}${s.whispers.includes('NO-TOKEN') ? ' (one without a token)' : ''} | errors so far: ${s.errors}`);
	let isGone = s => s.gone && / gone$/.test(s.statusLine) && s.statusClasses === 'bold,red' && s.travel.hidden && s.whispers.length === 1 && s.dimmed === '0.4';

	let s = await click(scen.goneFlag); show('gone, still returned with a gone flag', s);
	check('listing returned as gone: says gone, dimmed, no travel button, no second travel request', isGone(s));
	s = await click(scen.leftOut); show('gone, left out of the answer', s);
	check('listing left out of the answer: says gone, dimmed, no travel button, no second travel request', isGone(s));
	s = await click(scen.nullEntry); show('gone, returned as an empty entry', s);
	check('listing returned as an empty entry: says gone, dimmed, no travel button, no second travel request', isGone(s));
	s = await click(scen.stillThere); show('still there, first token refused', s);
	check('listing still there: refreshed and retried once with the new token, shown as sent, not gone', !s.gone && !/ gone$/.test(s.statusLine) && s.whispers.length === 2 && s.whispers[1].startsWith('TOKEN2-') && s.travel.classes === 'busy' && !s.travel.hidden, s.whispers.join(' then '));
	let fetchesBefore = (await cdp.eval('window.__g.fetches.length'));
	s = await click(scen.untouched, '#refresh-button'); show('another listing, Refresh clicked', s);
	check('after all that, Refresh on another listing still fetches it and leaves it as it was', s.fetches === fetchesBefore + 1 && !s.gone && !s.travel.hidden && s.whispers.length === 0, `fetches ${fetchesBefore} -> ${s.fetches}`);
	let end = await cdp.eval(`({errors: window.__g.errors, other: window.__g.other})`);
	// the promise helper (js-desktop-base XPromise) itself leaves 2 uncaught rejections per rejected promise; 2 listings are rejected as missing here
	let own = end.errors.filter(e => e !== 'missing from response');
	check('no uncaught errors besides the promise helper\'s own two per missing listing', own.length === 0 && end.errors.length === 4, `${end.errors.length} x missing from response, other: ${own.join(' | ') || 'none'}`);
	check('nothing went to the real trade site through the stubbed route', end.other.length === 0);
	if (shotFile) {
		await cdp.eval(`window.__g.listing(${JSON.stringify(scen.goneFlag)}).scrollIntoView({block: 'start'}); true`);
		await sleep(800);
		let shot = await Promise.race([cdp.send('Page.captureScreenshot', {format: 'png'}), sleep(8000).then(() => ({}))]);
		if (shot.data) { fs.writeFileSync(shotFile, Buffer.from(shot.data, 'base64')); console.log('screenshot:', shotFile); }
	}
	console.log(`${passed} passed, ${failed} failed`);
	process.exit(0);
})().catch(e => { console.error('test stopped:', e.message); process.exit(1); });
