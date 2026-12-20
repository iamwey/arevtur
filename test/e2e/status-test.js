// Checks the search status line in the isolated test copy.
// Every answer of the trade site is simulated: no search, fetch or whisper request goes out.
// usage: node status-test.js <port> <fixtures/canned-listings.json> [screenshot folder]   (see run.ps1)
const fs = require('fs');
const path = require('path');
const [port, cannedFile, shotDir] = process.argv.slice(2);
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
			if (msg.method === 'Runtime.exceptionThrown')
				{ let ex = msg.params.exceptionDetails.exception; return ['EXCEPTION ' + (msg.params.exceptionDetails.text + ' ' + (ex?.value !== undefined ? JSON.stringify(ex.value) : ex?.preview ? '{' + ex.preview.properties.map(p => p.name + ': ' + p.value).join(', ') + '}' : ex?.description || '')).slice(0, 200)]; }
			if (msg.method === 'Runtime.consoleAPICalled' && ['warning', 'error'].includes(msg.params.type))
				return [msg.params.type.toUpperCase() + ' ' + msg.params.args.map(a => a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : a.preview ? '{' + a.preview.properties.map(p => p.name + ': ' + p.value).join(', ') + '}' : (a.description || a.type)).join(' ').slice(0, 200)];
			return [];
		});
		this.events = [];
		return out;
	}
}
let passed = 0, failed = 0;
const check = (name, ok, detail = '') => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`); };

const setup = canned => `(() => {
	let path = require('path'); let src = path.join(process.resourcesPath, 'app', 'src');
	let tradeSite = require(path.join(src, 'services', 'tradeSite', 'tradeSiteForRenderer.js'));
	let canned = ${JSON.stringify(canned)};
	let sleep = ms => new Promise(r => setTimeout(r, ms));
	let all = selector => { let out = [], queue = [document]; while (queue.length) { let root = queue.shift(); out.push(...root.querySelectorAll(selector)); root.querySelectorAll('*').forEach(el => { if (el.shadowRoot) queue.push(el.shadowRoot); }); } return out; };
	let g = window.__g = {all, mode: 'empty', suffix: '', anonymous: false, searches: 0, fetches: 0, statuses: [], other: [], samples: []};
	let account = {'x-rate-limit-account': '60:300:1800', 'x-rate-limit-account-state': '1:300:0', 'x-rate-limit-rules': 'Account,Ip'};
	let respond = (status, json, headers = {}, bare = false) => ({status, headers: Object.entries(bare || g.anonymous ? headers : {...headers, ...account}), json: async () => json});
	let state = (third, hits = 43) => ({...canned.headers.search, 'x-rate-limit-ip-state': '1:10:0,12:60:0,' + hits + ':300:' + third + ',61:21600:0'});
	tradeSite.fetch = async (sessionId, endpoint, options) => {
		let p = endpoint.replace('https://www.pathofexile.com', '');
		if (p.includes('/search/')) {
			let n = ++g.searches;
			g.statuses.push(JSON.parse(options.body).query.status.option);
			if (g.mode === 'slow') await sleep(3000);
			if (g.mode === 'network') throw new Error('getaddrinfo ENOTFOUND www.pathofexile.com (simulated)');
			if (g.mode === 'pacing' && n === 1)
				return respond(200, {id: 'empty' + n, result: [], total: 0}, {...canned.headers.search, 'x-rate-limit-ip-state': '4:10:0,4:60:0,10:300:0,195:21600:0'});
			if ((g.mode === 'shortlock' || g.mode === 'lock') && n === 1) {
				let t = g.mode === 'lock' ? 1800 : 4;
				return respond(429, {error: {code: 3, message: 'Rate limit exceeded; Please wait ' + t + ' seconds before trying again.'}}, state(t));
			}
			if (g.mode === 'retryonly' && n === 1)
				return respond(429, {error: {code: 3, message: 'Rate limit exceeded (simulated answer without limit headers)'}}, {'retry-after': '3'}, true);
			if (g.mode === 'nonsense' && n === 1) return respond(200, {unexpected: true}, canned.headers.search);
			if (['listings', 'missing', 'fetcherror', 'fetchnetwork'].includes(g.mode) && n === 1)
				return respond(200, {id: 'canned', result: canned.search.result.map(id => id + g.suffix), total: canned.search.result.length}, canned.headers.search);
			return respond(200, {id: 'empty' + n, result: [], total: 0}, canned.headers.search);
		}
		if (p.includes('/fetch/')) {
			g.fetches++;
			let asked = p.split('/fetch/')[1].split('?')[0].split(',');
			if (g.mode === 'fetchnetwork') throw new Error('socket hang up (simulated)');
			if (g.mode === 'fetcherror')
				return respond(429, {error: {code: 3, message: 'Rate limit exceeded (simulated answer to a listing request)'}}, canned.headers.fetch);
			let result = asked.map((id, i) => {
				if (g.mode === 'missing' && i === 0) return undefined;
				let it = JSON.parse(JSON.stringify(canned.items[id.slice(0, id.length - g.suffix.length)]));
				it.id = id; delete it.listing.whisper; return it;
			}).filter(entry => entry);
			return respond(200, {result}, canned.headers.fetch);
		}
		g.other.push(p.slice(0, 80));
		throw new Error('test: unexpected request');
	};
	g.status = () => {
		let el = all('x-results')[0].shadowRoot.querySelector('#results-status');
		if (!el) return {missing: true};
		let style = getComputedStyle(el);
		return {text: el.textContent, classes: [...el.classList].sort().join(','), shown: style.display !== 'none', count: all('x-results')[0].shadowRoot.querySelector('#results-count').textContent, listings: all('x-item-listing').length};
	};
	// every change of the status line, with the time since the last click
	setInterval(() => { let s = g.status(); let key = s.text + '|' + s.classes; if (key !== g.lastKey) { g.lastKey = key; g.samples.push({t: Date.now() - (g.clickedAt || Date.now()), ...s}); } }, 100);
	g.click = (id, mode, suffix, anonymous) => { if (mode) { g.anonymous = !!anonymous; g.mode = mode; g.suffix = suffix || ''; g.searches = 0; g.fetches = 0; g.statuses = []; } g.samples = []; g.lastKey = null; g.clickedAt = Date.now(); all(id)[0].click(); return true; };
	return true;
})()`;

(async () => {
	let canned = JSON.parse(fs.readFileSync(cannedFile, 'utf8'));
	let target;
	for (let i = 0; i < 80 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.url.endsWith('arevtur.html')); } catch (e) {} if (!target) await sleep(500); }
	if (!target) throw new Error('arevtur window not found');
	let cdp = await Cdp.connect(target.webSocketDebuggerUrl);
	await cdp.send('Runtime.enable');
	await sleep(1500);
	await cdp.eval(setup(canned));
	console.log('trade site answers are simulated from here on');
	await sleep(7000);
	console.log('problems during start:', JSON.stringify(cdp.problems().slice(0, 8)));

	let status = () => cdp.eval('window.__g.status()');
	let samples = () => cdp.eval('window.__g.samples');
	let shot = async name => {
		if (!shotDir) return;
		let r = await cdp.send('Page.captureScreenshot', {format: 'png'});
		fs.mkdirSync(shotDir, {recursive: true});
		fs.writeFileSync(path.join(shotDir, name + '.png'), Buffer.from(r.data, 'base64'));
	};
	// clicks Search in the given mode and waits until the status line says the search has ended
	let search = async (mode, suffix, {until = /^(Finished|Stopped)/, timeout = 60000, anonymous = false} = {}) => {
		await cdp.eval(`window.__g.click('#search-button', ${JSON.stringify(mode)}, ${JSON.stringify(suffix || '')}, ${anonymous})`);
		let started = Date.now(), s;
		do { await sleep(200); s = await status(); } while (!until.test(s.text) && Date.now() - started < timeout);
		await sleep(400);
		s = await status();
		let seen = await samples();
		console.log(`\n--- ${mode}: status line over time`);
		seen.forEach(x => console.log(`    ${String(x.t).padStart(6)} ms  [${x.classes || '-'}]  ${x.text}`));
		return {final: s, seen, took: seen[seen.length - 1].t, statuses: await cdp.eval('window.__g.statuses'), requests: await cdp.eval('({searches: window.__g.searches, fetches: window.__g.fetches, other: window.__g.other})')};
	};

	// the copy's profile keeps the saved searches of earlier runs; always work on the first one, and make it a search
	// for belts with a price that is searched in two steps (100 and 10), so 2 requests for each kind of seller
	await cdp.eval(`window.__g.all('x-input-set')[0].click(); true`);
	await sleep(1500);
	await cdp.eval(`(() => { let p = window.__g.all('x-input-trade-params')[0].shadowRoot; let set = (id, value) => { let el = p.querySelector(id); el.value = value; el.dispatchEvent(new CustomEvent('change')); }; set('#type-input', 'Belt'); set('#price-input', 100); return true; })()`);
	await sleep(1500);
	cdp.problems();
	console.log('saved searches in the test profile:', await cdp.eval(`window.__g.all('x-input-set').length`), '- selected type:', await cdp.eval(`window.__g.all('x-input-trade-params')[0].unifiedQueryParams.typeText`));
	let before = await status();
	check('status line exists and is hidden before any search', before.text === '' && !before.shown, JSON.stringify(before));

	// 1. nothing found
	let r = await search('empty');
	check('empty: goes through a busy "Searching" state', r.seen.some(x => /^Searching: \d of \d search requests answered\.$/.test(x.text) && x.classes === 'busy'));
	check('empty: ends with "found no listings", not busy, not red', /^Finished at .+: 6 of 6 search requests answered, the trade site found no listings\.$/.test(r.final.text) && r.final.classes === '' && r.final.shown, r.final.text);
	check('empty: 6 search requests, no listing requests, nothing unexpected', r.requests.searches === 6 && r.requests.fetches === 0 && !r.requests.other.length, JSON.stringify(r.requests));
	check('empty: the 6 search requests are spaced out (0.5 s apart)', r.took >= 2400, r.took + ' ms');
	await shot('status-empty');
	check('without Instant Buyout: instant buyout, online and any sellers are searched', r.statuses.join() === 'securable,online,any,securable,online,any' || [...new Set(r.statuses)].sort().join() === 'any,online,securable', r.statuses.join());

	// 2. another saved search has its own status
	await cdp.eval(`window.__g.all('#add-input-set-button')[0].click(); true`);
	await sleep(1300);
	let other = await status();
	check('a saved search that was never run shows no status', other.text === '' && !other.shown, JSON.stringify(other));
	await cdp.eval(`window.__g.all('x-input-set')[0].click(); true`);
	await sleep(1300);
	let back = await status();
	check('going back shows the first search\'s status again', back.text === r.final.text, back.text);

	// 2b. the Instant Buyout option
	let box = () => cdp.eval(`(() => { let el = window.__g.all('#instant-buyout-check')[0]; return el ? {checked: el.checked, label: el.parentElement.textContent.trim(), shown: getComputedStyle(el.parentElement).display !== 'none'} : null; })()`);
	let stored = () => cdp.eval(`JSON.parse(localStorage.getItem('input-sets'))[0].unifiedQueryParams.instantBuyout`);
	let b = await box();
	check('Instant Buyout checkbox exists, visible, off for the saved search', b && b.label === 'Instant Buyout' && b.shown && !b.checked, JSON.stringify(b));
	await cdp.eval(`window.__g.all('#instant-buyout-check')[0].click(); true`);
	await sleep(500);
	check('ticking it is saved with the search', (await box()).checked && await stored() === true, String(await stored()));
	let rb = await search('empty');
	check('with Instant Buyout: only instant buyout is searched, with a third of the requests', rb.statuses.join() === 'securable,securable' && rb.requests.searches === 2, rb.statuses.join());
	check('with Instant Buyout: status line counts 2 requests', /2 of 2 search requests answered, the trade site found no listings\.$/.test(rb.final.text), rb.final.text);
	await cdp.eval(`window.__g.all('x-input-set')[1].click(); true`);
	await sleep(1300);
	let otherBox = await box();
	await cdp.eval(`window.__g.all('x-input-set')[0].click(); true`);
	await sleep(1300);
	check('the tick belongs to its saved search: off on the other one, back on when returning', !otherBox.checked && (await box()).checked, JSON.stringify(otherBox));
	rb = await search('listings', '-buyout');
	check('with Instant Buyout: listings load', /6 of 6 listings loaded\.$/.test(rb.final.text) && rb.final.listings === 6 && [...new Set(rb.statuses)].join() === 'securable', rb.final.text + ' | cards ' + rb.final.listings + ' | searched ' + rb.statuses.join());
	await shot('instant-buyout');
	await cdp.eval(`window.__g.all('#instant-buyout-check')[0].click(); true`);
	await sleep(500);
	check('unticking it is saved too', !(await box()).checked && await stored() === false, String(await stored()));
	rb = await search('empty');
	check('after unticking: all three kinds of sellers again', [...new Set(rb.statuses)].sort().join() === 'any,online,securable' && rb.requests.searches === 6, rb.statuses.join());

	// 3. listings found
	r = await search('listings', '-a');
	check('listings: counts listings while loading or at the end', r.seen.some(x => /\d of 6 listings loaded/.test(x.text)));
	check('listings: ends with all loaded', /^Finished at .+: \d of \d search requests answered, 6 of 6 listings loaded\.$/.test(r.final.text) && r.final.classes === '', r.final.text);
	check('listings: 6 listings shown', r.final.listings === 6, `${r.final.listings} shown, count ${r.final.count}`);
	await shot('status-listings');

	// 4. a listing left out of the answer
	r = await search('missing', '-b');
	check('missing: says 1 was not loaded, without an error', /5 of 6 listings loaded, 1 not loaded\.$/.test(r.final.text) && r.final.classes === '', r.final.text);

	// 5. the site refuses a listing request; afterwards listings load again
	r = await search('fetcherror', '-c');
	check('fetch error: red, with the site\'s message', /0 of 6 listings loaded, 6 not loaded\. Error: Rate limit exceeded \(simulated answer to a listing request\)/.test(r.final.text) && r.final.classes === 'invalid', r.final.text);
	r = await search('fetchnetwork', '-d');
	check('fetch network failure: red, says the request failed', /6 not loaded\. Error: The trade site request failed: socket hang up/.test(r.final.text) && r.final.classes === 'invalid', r.final.text);
	r = await search('listings', '-e');
	check('listings load again after failed listing requests', /6 of 6 listings loaded\.$/.test(r.final.text) && r.final.classes === '' && r.final.listings === 6, r.final.text);

	// 6. waiting for an answer, then Cancel
	await cdp.eval(`window.__g.click('#search-button', 'slow', '')`);
	await sleep(1500);
	let waiting = await status();
	check('slow: while waiting it says 0 answered and is busy', /^Searching: 0 of 3 search requests answered\.$/.test(waiting.text) && waiting.classes === 'busy', waiting.text);
	await cdp.eval(`window.__g.all('#cancel-button')[0].click(); true`);
	await sleep(300);
	let stopped = await status();
	check('cancel: says Stopped at once', /^Stopped: 0 of 3 search requests answered\.$/.test(stopped.text) && stopped.classes === '', stopped.text);
	await sleep(8000);
	let stoppedLater = await status();
	check('cancel: still Stopped later, no error', /^Stopped/.test(stoppedLater.text) && stoppedLater.classes === '', stoppedLater.text);

	// 7. no connection; afterwards searches work again
	r = await search('network');
	check('network failure: red, all failed', /^Finished at .+: 0 of 3 search requests answered, 3 failed\. Error: The trade site request failed: getaddrinfo ENOTFOUND .+ \(and 2 more\)$/.test(r.final.text) && r.final.classes === 'invalid', r.final.text);
	r = await search('nonsense');
	check('answer without a result list: reported as an error', /1 failed.*Error: The trade site answered without a result list\./.test(r.final.text) && r.final.classes === 'invalid', r.final.text);
	r = await search('empty');
	check('searches work again after the failures', /6 of 6 search requests answered, the trade site found no listings\.$/.test(r.final.text) && r.final.classes === '', r.final.text);

	// without a log in the answers carry no account limits; the shipped limiter then did not wait at all
	r = await search('empty', '', {anonymous: true});
	check('no log in: requests are spaced out too', r.took >= 2400 && /6 of 6 search requests answered/.test(r.final.text), r.took + ' ms');
	r = await search('retryonly');
	let retryLines = r.seen.filter(x => /refusing searches from this connection for another 0:0\d\./.test(x.text));
	check('refusal with only a retry-after: countdown shown, then the rest runs', retryLines.length >= 3 && /^Finished at .+: 4 of 5 search requests answered, 1 failed/.test(r.final.text), retryLines.length + ' countdown lines; ' + r.final.text);

	// 8. close to the limit: the app waits by itself
	r = await search('pacing');
	check('pacing: says when the next request goes out', r.seen.some(x => /Next request in 0:\d\d, to stay under the trade site's rate limit\./.test(x.text) && x.classes === 'busy'));
	check('pacing: finishes afterwards', /^Finished at .+the trade site found no listings\.$/.test(r.final.text) && r.final.classes === '', r.final.text);

	// 9. a short lock: error + countdown, then the remaining searches go out
	r = await search('shortlock');
	let lockLines = r.seen.filter(x => /refusing searches from this connection for another 0:0\d\./.test(x.text));
	check('short lock: red, error and countdown shown', lockLines.length >= 3 && lockLines.every(x => x.classes === 'invalid') && lockLines.every(x => /Error: Rate limit exceeded; Please wait 4 seconds/.test(x.text)), `${lockLines.length} countdown lines`);
	check('short lock: the other searches run after the wait', /^Finished at .+: 4 of 5 search requests answered, 1 failed, the trade site found no listings\. Error: Rate limit exceeded/.test(r.final.text), r.final.text);

	// 10. the 30 minute lock
	await cdp.eval(`window.__g.click('#search-button', 'lock', '')`);
	await sleep(2500);
	let lock1 = await status();
	await shot('status-lock');
	await sleep(3000);
	let lock2 = await status();
	let minutes = s => { let m = /another (\d+):(\d\d)\./.exec(s.text); return m ? Number(m[1]) * 60 + Number(m[2]) : NaN; };
	console.log('\n--- lock:\n    ' + lock1.text + '\n    ' + lock2.text);
	check('lock: says the site is refusing searches for about 30 minutes, in red', /^Searching: 0 of 3 search requests answered, 1 failed\. The trade site is refusing searches from this connection for another (30:0\d|29:5\d)\. Error: Rate limit exceeded; Please wait 1800 seconds before trying again\.$/.test(lock1.text) && lock1.classes === 'invalid', lock1.text);
	check('lock: the countdown moves', minutes(lock1) - minutes(lock2) >= 2 && minutes(lock1) - minutes(lock2) <= 4, `${minutes(lock1)} -> ${minutes(lock2)}`);
	// a new Search during the lock
	await cdp.eval(`window.__g.click('#search-button', 'empty', '')`);
	await sleep(1500);
	let during = await status();
	check('a Search clicked during the lock shows the wait instead of looking dead', /^Searching: 0 of 3 search requests answered\. The trade site is refusing searches from this connection for another \d\d:\d\d\.$/.test(during.text) && during.classes === 'busy', during.text);
	await shot('status-lock-new-search');

	let problems = cdp.problems();
	let unexpected = problems.filter(p => !/^ERROR TradeQuery error/.test(p) && !/XPromise|Uncaught \(in promise\)|stopped|missing from response/.test(p));
	console.log(`\nconsole warnings/errors during the test: ${problems.length}, of which not from the simulated failures: ${unexpected.length}`);
	unexpected.slice(0, 12).forEach(p => console.log('    ' + p));
	console.log(`\n${passed} passed, ${failed} failed`);
	process.exit(failed ? 1 : 0);
})().catch(e => { console.error('test stopped:', e.message); process.exit(1); });
