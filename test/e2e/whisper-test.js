// Tests the Travel hideout / Direct whisper buttons in the isolated test copy.
// Cases 1-6 use simulated answers of the trade site (no requests leave this machine).
// With "real" as 2nd argument, one request with a made-up token goes to the trade site, logged out.
// usage: node whisper-test.js <port> [real]
const [port, real] = process.argv.slice(2);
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
const check = (label, ok, detail = '') => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  [' + detail + ']' : ''}`); };
const setup = `(() => {
	let path = require('path'); let src = path.join(process.resourcesPath, 'app', 'src');
	let tradeSite = require(path.join(src, 'services', 'tradeSite', 'tradeSiteForRenderer.js'));
	let w = window.__w = {calls: [], answers: [], refreshes: 0, tradeSite, realFetch: tradeSite.fetch.bind(tradeSite),
		configData: require(path.join(src, 'services', 'config', 'configData.js')),
		TradeQuery: require(path.join(src, 'services', 'tradeQuery', 'TradeQuery.js'))};
	tradeSite.fetch = async (sessionId, endpoint, options) => {
		let call = {sessionIdLength: (sessionId || '').length, endpoint, method: options.method, body: options.body};
		w.calls.push(call);
		let a = w.answers.shift();
		if (a === 'real') {
			let response = await w.realFetch(sessionId, endpoint, options);
			let headers = Object.fromEntries(response.headers);
			call.status = response.status; call.retryAfter = headers['retry-after']; call.policy = headers['x-rate-limit-policy']; call.rules = headers['x-rate-limit-rules'];
			return response;
		}
		if (!a) throw new Error('test: no answer prepared');
		if (a.throw) throw new Error(a.throw);
		return {status: a.status, headers: [], json: async () => a.json};
	};
	let el = w.el = document.createElement('x-item-listing');
	document.body.appendChild(el);
	el.itemData_ = {whisperText: '', travelHideoutToken: 'TOKEN-A', directWhisperToken: 'TOKEN-W', pricePromise: {resolved: {price: 5}}};
	// stands in for fetching the listing again: new token, same price, buttons reset like setItemData does
	el.refresh = async () => {
		w.refreshes++;
		el.itemData_.travelHideoutToken = 'TOKEN-B';
		['#direct-whisper', '#travel-hideout'].forEach(id => el.setButtonColor(el.shadowRoot.querySelector(id), ''));
		el.setButtonColor(el.shadowRoot.querySelector('#refresh-button'), 'busy');
	};
	w.state = () => { let b = id => { let e = el.shadowRoot.querySelector(id); return {classes: [...e.classList].filter(c => ['busy', 'valid', 'invalid'].includes(c)).join(','), title: e.title}; };
		return {travel: b('#travel-hideout'), whisper: b('#direct-whisper'), refresh: b('#refresh-button'), calls: w.calls, refreshes: w.refreshes, left: w.answers.length}; };
	w.reset = () => { w.calls = []; w.refreshes = 0; el.itemData_.travelHideoutToken = 'TOKEN-A'; el.continueTokens = {}; ['#direct-whisper', '#travel-hideout', '#refresh-button'].forEach(id => el.setButtonColor(el.shadowRoot.querySelector(id), '')); };
	return {loginFlag: w.configData.config.tradeSiteLogIn, sessionIdLength: (w.configData.config.sessionId || '').length, version2: w.configData.config.version2};
})()`;
(async () => {
	let target;
	for (let i = 0; i < 80 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.url.endsWith('arevtur.html')); } catch (e) {} if (!target) await sleep(500); }
	if (!target) throw new Error('arevtur window not found');
	let cdp = await Cdp.connect(target.webSocketDebuggerUrl);
	await sleep(5000);
	let config = await cdp.eval(setup);
	console.log(`test copy: log in flag ${config.loginFlag}, session id length ${config.sessionIdLength}, PoE 2 ${config.version2}`);
	let click = async (id, answers, calls) => {
		await cdp.eval(`window.__w.answers = ${JSON.stringify(answers)}; window.__w.el.shadowRoot.querySelector('${id}').click(); true`);
		let s;
		for (let i = 0; i < 40; i++) { await sleep(150); s = await cdp.eval('window.__w.state()'); if (s.calls.length >= calls && !s.left) break; }
		await sleep(300);
		return cdp.eval('window.__w.state()');
	};
	const ok = {status: 200, json: {success: true}};
	const refused = {status: 401, json: {error: {code: 8, message: 'Unauthorized'}}};

	let s = await click('#travel-hideout', [ok], 1);
	check('1 travel accepted: one request to the travel address, with the token', s.calls.length === 1 && s.calls[0].endpoint === 'https://www.pathofexile.com/api/trade2/whisper' && s.calls[0].method === 'post' && s.calls[0].body === '{"token":"TOKEN-A"}', `${s.calls[0]?.endpoint} ${s.calls[0]?.body}`);
	check('1 it goes the log in route (no session id passed)', s.calls[0].sessionIdLength === 0 && config.loginFlag === true);
	check('1 button shows it as sent, no tooltip, no refresh', s.travel.classes === 'busy' && s.travel.title === '' && s.refreshes === 0, `${s.travel.classes}`);

	await cdp.eval('window.__w.reset()');
	s = await click('#travel-hideout', [{status: 200, json: {continue: 'C-1'}}], 1);
	check('2 listing in demand: button asks for a second click, nothing refreshed or re-sent', s.travel.classes === 'valid' && /second click/.test(s.travel.title) && s.calls.length === 1 && s.refreshes === 0, `${s.travel.classes} | ${s.travel.title}`);
	s = await click('#travel-hideout', [ok], 2);
	check('2 second click sends the value the site asked for', s.calls[1]?.body === '{"token":"TOKEN-A","continue":"C-1"}' && s.travel.classes === 'busy' && s.travel.title === '', `${s.calls[1]?.body}`);
	s = await click('#travel-hideout', [ok], 3);
	check('2 a later click starts fresh', s.calls[2]?.body === '{"token":"TOKEN-A"}', `${s.calls[2]?.body}`);

	await cdp.eval('window.__w.reset()');
	s = await click('#travel-hideout', [refused, refused], 2);
	check('3 refused: listing refreshed once, retried once with the new token', s.calls.length === 2 && s.refreshes === 1 && s.calls[1].body === '{"token":"TOKEN-B"}', `${s.calls.length} requests, ${s.refreshes} refresh, ${s.calls[1]?.body}`);
	check('3 button turns red and says what the site said', s.travel.classes === 'invalid' && /Unauthorized/.test(s.travel.title) && s.refresh.classes === 'valid', `${s.travel.classes} | ${s.travel.title.replace(/\n/g, ' / ')}`);

	await cdp.eval('window.__w.reset()');
	s = await click('#travel-hideout', [{throw: 'socket hang up'}, {status: 200, json: {}}], 2);
	check('4 no answer / unexpected answer: red with a reason, no crash', s.travel.classes === 'invalid' && s.travel.title.length > 0 && s.calls.length === 2, `${s.travel.title.replace(/\n/g, ' / ')}`);

	await cdp.eval('window.__w.reset()');
	s = await click('#direct-whisper', [ok], 1);
	check('5 Direct whisper button: same route, its own token, only that button marked', s.calls[0]?.body === '{"token":"TOKEN-W"}' && s.whisper.classes === 'busy' && s.travel.classes === '' && s.travel.title === '', `${s.calls[0]?.body} | whisper: ${s.whisper.classes} | travel: '${s.travel.classes}'`);

	await cdp.eval(`window.__w.reset(); window.__w.saved = window.__w.configData.config.sessionId; window.__w.configData.config.sessionId = 'dummy-session-id'; true`);
	s = await click('#travel-hideout', [ok], 1);
	await cdp.eval(`window.__w.configData.config.sessionId = window.__w.saved; true`);
	check('6 with a session id entered, that id is used as before', s.calls[0]?.sessionIdLength === 16, `length ${s.calls[0]?.sessionIdLength}`);

	if (real === 'real') {
		await cdp.eval('window.__w.reset()');
		let answer = await cdp.eval(`(async () => { window.__w.answers = ['real']; return window.__w.TradeQuery.directWhisper(true, '', 'not-a-real-token'); })()`);
		let call = (await cdp.eval('window.__w.state()')).calls[0];
		console.log(`REAL  trade site, logged out, made-up token: http ${call.status} | policy ${call.policy} | rules ${call.rules} | retry-after ${call.retryAfter} | answer handed to the button: ${JSON.stringify(answer)}`);
		check('7 a real answer of the trade site comes back through the app session as a refusal with its message', !!answer.error?.message && call.status >= 400, `${call.status}`);
	}
	console.log(`\n${passed} passed, ${failed} failed`);
	process.exit(failed ? 1 : 0);
})().catch(e => { console.error('test stopped:', e.message); process.exit(1); });
