// Checks the redesigned build panel in the isolated test copy: resistances as needs, the damage v survival
// slider, Must have minimums in PoB Import, and the "what changes" line on results.
// PoB is real (the build file given in the test config). Every answer of the trade site is simulated: no search,
// fetch or whisper request goes out.
// The numbers it expects (e.g. lightning resistance 30%, 45 short of the cap) are those of the build it was
// written against, which is not part of the repository: with another build those checks fail.
// usage: node needs-test.js <port> <fixtures/canned-listings.json> [screenshot folder]   (see run.ps1)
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
				{ let ex = msg.params.exceptionDetails.exception; return ['EXCEPTION ' + (msg.params.exceptionDetails.text + ' ' + (ex?.value !== undefined ? JSON.stringify(ex.value) : ex?.description || '')).slice(0, 300)]; }
			if (msg.method === 'Runtime.consoleAPICalled' && ['warning', 'error'].includes(msg.params.type))
				return [msg.params.type.toUpperCase() + ' ' + msg.params.args.map(a => a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : a.preview ? '{' + a.preview.properties.map(p => p.name + ': ' + p.value).join(', ') + '}' : (a.description || a.type)).join(' ').slice(0, 300)];
			return [];
		});
		this.events = [];
		return out;
	}
}
let passed = 0, failed = 0;
const check = (name, ok, detail = '') => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + String(detail).slice(0, 400) + ']' : ''}`); };

const setup = canned => `(() => {
	let path = require('path'); let src = path.join(process.resourcesPath, 'app', 'src');
	let tradeSite = require(path.join(src, 'services', 'tradeSite', 'tradeSiteForRenderer.js'));
	let config = require(path.join(src, 'services', 'config', 'configForRenderer.js'));
	let pob = require(path.join(src, 'services', 'pobApi', 'pobApi.js'));
	let canned = ${JSON.stringify(canned)};
	let all = selector => { let out = [], queue = [document]; while (queue.length) { let root = queue.shift(); out.push(...root.querySelectorAll(selector)); root.querySelectorAll('*').forEach(el => { if (el.shadowRoot) queue.push(el.shadowRoot); }); } return out; };
	let g = window.__g = {all, pob, mode: 'empty', bodies: [], fetches: 0, other: []};
	let respond = (status, json, headers = {}) => ({status, headers: Object.entries({...headers, 'x-rate-limit-account': '60:300:1800', 'x-rate-limit-account-state': '1:300:0', 'x-rate-limit-rules': 'Account,Ip'}), json: async () => json});
	tradeSite.fetch = async (sessionId, endpoint, options) => {
		let p = endpoint.replace('https://www.pathofexile.com', '');
		if (p.includes('/search/')) {
			g.bodies.push(JSON.parse(options.body));
			if (g.mode === 'listings' && g.bodies.length === 1)
				return respond(200, {id: 'canned', result: canned.search.result, total: canned.search.result.length}, canned.headers.search);
			return respond(200, {id: 'empty' + g.bodies.length, result: [], total: 0}, canned.headers.search);
		}
		if (p.includes('/fetch/')) {
			g.fetches++;
			let asked = p.split('/fetch/')[1].split('?')[0].split(',');
			return respond(200, {result: asked.map(id => { let it = JSON.parse(JSON.stringify(canned.items[id])); delete it.listing.whisper; return it; })}, canned.headers.fetch);
		}
		g.other.push(p.slice(0, 80));
		throw new Error('test: unexpected request');
	};
	let panel = () => all('x-input-build')[0].shadowRoot;
	// false too for what a closed <details> hides
	let shown = el => !!el && el.checkVisibility();
	g.panel = () => {
		let root = panel();
		let cells = [...root.querySelectorAll('#needs > *')];
		let rows = [];
		for (let i = 0; i + 5 < cells.length + 1 && cells[i]; i += 6) {
			let [name, value, bar, status, mode, target] = cells.slice(i, i + 6);
			rows.push({name: name.textContent, value: value.textContent, fill: bar.querySelector('.need-fill').style.width, fillReached: bar.querySelector('.need-fill').classList.contains('reached'),
				goalMark: !bar.querySelector('.need-goal').classList.contains('hidden') ? bar.querySelector('.need-goal').style.left : '', barTitle: bar.title,
				status: status.textContent, statusClass: [...status.classList].filter(c => c !== 'need-status').join(','), mode: mode.value, modeTexts: [...mode.options].map(o => o.textContent).join('/'),
				target: target.querySelector('x-numeric-input') ? target.querySelector('x-numeric-input').shadowRoot.querySelector('input').value : null});
		}
		return {rows, cells: cells.length,
			balance: root.querySelector('#balance').value, balanceText: root.querySelector('#balance-text').textContent,
			balanceStats: root.querySelector('#balance-stats').textContent, balanceStatsInvalid: root.querySelector('#balance-stats').classList.contains('invalid'), balanceStatsTitle: root.querySelector('#balance-stats').title,
			advancedOpen: root.querySelector('#advanced').open, weightRows: root.querySelectorAll('#weights x-input-build-weight').length, weightsShown: shown(root.querySelector('#weights')),
			equalBoxes: root.querySelectorAll('#equal-elemental-resists-check, #equal-chaos-resist-check').length,
			ignoreEs: !!root.querySelector('#ignore-es-check'), infiniteLeech: !!root.querySelector('#infinite-leech-check'),
			panelShown: shown(root.querySelector('#needs')), sliderShown: shown(root.querySelector('#balance'))};
	};
	g.config = () => { let b = config.config.buildParams; return {pobPath: b.pobPath, buildPath: b.buildPath, weights: b.weights2.map(w => [w.name, w.percentWeight, w.flatWeightType]), needs: b.needs, extraMods: b.extraMods, removed: (b.removedResistWeights || []).map(w => w.name)}; };
	g.setMode = (key, mode) => { let select = panel().querySelectorAll('#needs select')[['fire', 'cold', 'lightning', 'chaos'].indexOf(key)]; select.value = mode; select.dispatchEvent(new Event('change')); return true; };
	g.setTarget = value => { let input = panel().querySelector('#needs x-numeric-input').shadowRoot.querySelector('input'); input.value = value; input.dispatchEvent(new Event('input')); return true; };
	g.setBalance = value => { let slider = panel().querySelector('#balance'); slider.value = value; slider.dispatchEvent(new Event('input')); let text = panel().querySelector('#balance-text').textContent; slider.dispatchEvent(new Event('change')); return text; };
	g.mod = async (mod, n, type = 'Belt') => { let r = await pob.evalItemModSummary(type, mod, n); return {value: Math.round(r.value * n * 1000) / 1000, changesText: (r.changesText || '').replace(/@[-\\w,]* /g, '')}; };
	g.pobBusy = () => { let el = all('#loaded-pob-status')[0]; return el.classList.contains('busy') || el.classList.contains('invalid'); };
	g.andEntries = () => all('x-input-trade-params')[0].unifiedQueryParams.andEntries.map(e => [e.propertyText, e.weight, e.enabled]);
	g.weightEntries = () => all('x-input-trade-params')[0].unifiedQueryParams.weightEntries.length;
	g.cards = () => all('x-item-listing').map(card => ({name: card.shadowRoot.querySelector('#name-text').textContent, build: card.shadowRoot.querySelector('#build-value').text, changes: card.shadowRoot.querySelector('#build-changes').shadowRoot.querySelector('#container').textContent,
		colors: [...card.shadowRoot.querySelector('#build-changes').shadowRoot.querySelectorAll('#container span')].map(s => [...s.classList].join('+') || '-').join(' ')}));
	g.rect = selector => { let el = all(selector)[0]; el.scrollIntoView({block: 'start'}); let r = el.getBoundingClientRect(); return {x: Math.max(0, r.x - 6), y: Math.max(0, r.y - 6), width: r.width + 12, height: r.height + 12}; };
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
	let g = expression => cdp.eval(`window.__g.${expression}`);
	// PoB has loaded the build and answered everything asked of it
	let settle = async (ms = 1200) => { await sleep(ms); for (let i = 0; i < 160 && await g('pobBusy()'); i++) await sleep(250); await sleep(600); };
	let shot = async (name, selector) => {
		if (!shotDir) return;
		let clip = selector ? {...await g(`rect(${JSON.stringify(selector)})`), scale: 1} : undefined;
		await sleep(200);
		let r = await cdp.send('Page.captureScreenshot', {format: 'png', ...(clip ? {clip} : {})});
		fs.mkdirSync(shotDir, {recursive: true});
		fs.writeFileSync(path.join(shotDir, name + '.png'), Buffer.from(r.data, 'base64'));
	};
	await settle(6000);
	console.log('problems during start:', JSON.stringify(cdp.problems().slice(0, 8)));
	await cdp.eval(`window.__g.all('x-input-set')[0].click(); true`);
	await settle();
	// the saved search of the test profile may be for another slot; the checks below are for a belt
	await cdp.eval(`(() => { let input = window.__g.all('x-input-trade-params')[0].shadowRoot.querySelector('#type-input'); input.value = 'Belt'; input.dispatchEvent(new CustomEvent('change')); return true; })()`);
	await settle();
	console.log('selected type:', await cdp.eval(`window.__g.all('x-input-trade-params')[0].unifiedQueryParams.typeText`), '/', await cdp.eval(`window.__g.all('x-input-trade-params')[0].type`));

	// --- settings of the old version are carried over
	let c = await g('config()');
	console.log('config after start:', JSON.stringify(c));
	check('old resist weights are gone from the weights', !c.weights.some(([n]) => /ResistTotal/.test(n)), c.weights.map(w => w[0]).join());
	check('they are kept aside in the settings file', c.removed.length === 4, c.removed.join());
	check('survival and damage weights now add up to 1, same proportion as before (0.5 : 0.35)', JSON.stringify(c.weights.filter(([n, w]) => w)) === JSON.stringify([['TotalEHP', .59, false], ['TotalDPS', .41, false]]), JSON.stringify(c.weights.filter(([n, w]) => w)));
	check('needs default to Fill to cap, chaos target 75', JSON.stringify(c.needs) === JSON.stringify({fire: {mode: 'fill'}, cold: {mode: 'fill'}, lightning: {mode: 'fill'}, chaos: {mode: 'fill', target: 75}}), JSON.stringify(c.needs));
	check('PoB path and build are unchanged', /Path of Building/.test(c.pobPath) && /\.xml$/.test(c.buildPath), c.buildPath);

	// --- the panel
	let p = await g('panel()');
	console.log('panel:', JSON.stringify(p, null, 1));
	check('panel: 4 resistance rows, shown', p.rows.length === 4 && p.cells === 24 && p.panelShown, `${p.rows.length} rows, ${p.cells} cells`);
	check('panel: the two Equal checkboxes are gone, Ignore ES and Infinite leech stay', p.equalBoxes === 0 && p.ignoreEs && p.infiniteLeech);
	let row = name => p.rows.find(r => r.name === name);
	check('fire: 43%, 32 short of the cap', row('Fire').value === '43%' && row('Fire').status === '32 short of the cap' && row('Fire').statusClass === 'short', JSON.stringify(row('Fire')));
	check('cold: 59%, 16 short', row('Cold').value === '59%' && row('Cold').status === '16 short of the cap', JSON.stringify(row('Cold')));
	check('lightning: 30%, 45 short', row('Lightning').value === '30%' && row('Lightning').status === '45 short of the cap', JSON.stringify(row('Lightning')));
	check('chaos: 0%, 75 short, target box shows 75', row('Chaos').value === '0%' && row('Chaos').status === '75 short of the cap' && row('Chaos').target === '75', JSON.stringify(row('Chaos')));
	check('bars are filled in proportion (fire 43 of 75)', Math.abs(parseFloat(row('Fire').fill) - 57.33) < .1 && parseFloat(row('Chaos').fill) === 0 && !row('Fire').fillReached, row('Fire').fill);
	check('every row offers the three modes, all on the first', p.rows.every(r => r.mode === 'fill') && row('Fire').modeTexts === 'Fill to cap/Must have/Ignore' && row('Chaos').modeTexts === 'Fill to target/Must have/Ignore', row('Chaos').modeTexts);
	check('slider at 59% survival, says what that means', p.balance === '59' && p.balanceText === '1% damage is worth 0.7% hit pool' && p.sliderShown, `${p.balance} ${p.balanceText}`);
	check('slider names the PoB stats and their values', /^Total DPS [\d,]+ · Total EHP 1,416$/.test(p.balanceStats) && !p.balanceStatsInvalid, p.balanceStats);
	check('the weights table is folded away under Advanced', !p.advancedOpen && p.weightRows >= 3 && !p.weightsShown, `${p.weightRows} rows, open ${p.advancedOpen}, shown ${p.weightsShown}`);
	await shot('needs-panel', 'x-input-build');
	await cdp.eval(`window.__g.all('x-input-build')[0].shadowRoot.querySelector('#advanced').open = true`);
	await sleep(300);
	check('opening Advanced shows the weights table', (await g('panel()')).weightsShown);
	await shot('needs-panel-advanced', 'x-input-build');
	await cdp.eval(`window.__g.all('x-input-build')[0].shadowRoot.querySelector('#advanced').open = false`);

	// --- what PoB makes of it
	let fire = await g(`mod('+#% to Fire Resistance', 30)`), cold = await g(`mod('+#% to Cold Resistance', 30)`), life = await g(`mod('+# to maximum Life', 100)`);
	console.log('fill:', JSON.stringify({fire, cold, life}));
	check('fill: +30% fire resistance is worth its hit pool gain (0.59 x 10.6%)', Math.abs(fire.value - 6.25) < .1, fire.value);
	check('fill: cold counts less, only 16 of 30 points fit under the cap', Math.abs(cold.value - 3.17) < .1, cold.value);
	check('fill: the change is put in words', fire.changesText.startsWith('+10.6% hit pool') && /fire 43% → 73%/.test(fire.changesText) && /cold 59% → 75%/.test(cold.changesText), fire.changesText + ' / ' + cold.changesText);
	let lifeValue = life.value;

	await g(`setMode('fire', 'ignore')`);
	await settle();
	c = await g('config()'); p = await g('panel()');
	check('Ignore is saved', c.needs.fire.mode === 'ignore' && c.needs.cold.mode === 'fill', JSON.stringify(c.needs));
	check('Ignore: the row still shows the real 43%', p.rows[0].value === '43%' && p.rows[0].status === '32 short of the cap' && p.rows[0].mode === 'ignore', JSON.stringify(p.rows[0]));
	fire = await g(`mod('+#% to Fire Resistance', 30)`); cold = await g(`mod('+#% to Cold Resistance', 30)`); life = await g(`mod('+# to maximum Life', 100)`);
	let maxFire = await g(`mod('+#% to maximum Fire Resistance', 2)`);
	console.log('fire ignored:', JSON.stringify({fire, cold, life, maxFire}));
	check('Ignore: fire resistance on an item is worth nothing', fire.value === 0 && !/fire/.test(fire.changesText), JSON.stringify(fire));
	check('Ignore: neither is maximum fire resistance', maxFire.value === 0, JSON.stringify(maxFire));
	check('Ignore: other resistances and life still count', cold.value > 2 && life.value > 3, `${cold.value} ${life.value}`);
	await g(`setMode('fire', 'fill')`);
	await settle();

	// --- chaos target
	let chaos20 = await g(`mod('+#% to Chaos Resistance', 20)`);
	await g('setTarget(40)');
	await settle();
	c = await g('config()'); p = await g('panel()');
	check('chaos target is saved', c.needs.chaos.target === 40, JSON.stringify(c.needs.chaos));
	check('chaos target: the row measures against the target', p.rows[3].status === '40 short of the target' && p.rows[3].goalMark !== '', JSON.stringify(p.rows[3]));
	let chaos20b = await g(`mod('+#% to Chaos Resistance', 20)`), chaos40 = await g(`mod('+#% to Chaos Resistance', 40)`), chaos60 = await g(`mod('+#% to Chaos Resistance', 60)`);
	console.log('chaos:', JSON.stringify({chaos20, chaos20b, chaos40, chaos60}));
	check('chaos target 40: points below the target count as before', chaos20.value > 0 && Math.abs(chaos20b.value - chaos20.value) < .01, `${chaos20.value} ${chaos20b.value}`);
	check('chaos target 40: points above it count for nothing', chaos40.value > chaos20b.value && Math.abs(chaos60.value - chaos40.value) < .001, `${chaos40.value} ${chaos60.value}`);
	await g('setTarget(0)');
	await settle();
	let chaos0 = await g(`mod('+#% to Chaos Resistance', 20)`);
	p = await g('panel()');
	check('chaos target 0: chaos resistance counts for nothing, the row says the target is reached', chaos0.value === 0 && p.rows[3].status === 'target reached' && p.rows[3].statusClass === 'reached', `${chaos0.value} ${JSON.stringify(p.rows[3])}`);
	await g('setTarget(75)');
	await settle();

	// --- slider
	let whileDragging = await g('setBalance(80)');
	await settle();
	c = await g('config()'); p = await g('panel()');
	check('slider: text follows while dragging', whileDragging === '1% damage is worth 0.3% hit pool', whileDragging);
	check('slider: sets the two weights (0.8 survival, 0.2 damage)', JSON.stringify(c.weights.filter(([n, w]) => w)) === JSON.stringify([['TotalEHP', .8, false], ['TotalDPS', .2, false]]) && p.balance === '80', JSON.stringify(c.weights.filter(([n, w]) => w)));
	let life80 = await g(`mod('+# to maximum Life', 100)`);
	check('slider: values follow (life counts 0.8 / 0.59 as much)', Math.abs(life80.value / lifeValue - .8 / .59) < .02, `${lifeValue} -> ${life80.value}`);
	await g('setBalance(59)');
	await settle();

	// --- Must have
	await g(`setMode('lightning', 'must')`);
	await settle();
	let minimums = await cdp.eval(`window.__g.pob.queryMinimums('Belt')`);
	console.log('minimums for a belt:', JSON.stringify(minimums));
	let lightningMin = minimums?.find(m => m.key === 'lightning')?.min;
	check('Must have: PoB says what a belt has to bring (45 missing + what the current belt gives)', lightningMin >= 45 && minimums.filter(m => m.min).length === 1, JSON.stringify(minimums));
	let andBefore = await g('andEntries()');
	await cdp.eval(`window.__g.all('#build-import-for-type-button')[0].click(); true`);
	for (let i = 0; i < 200; i++) { await sleep(300); if (!await cdp.eval(`window.__g.all('#build-import-for-type-button')[0].classList.contains('busy')`) && i > 2) break; }
	await settle();
	let andAfter = await g('andEntries()');
	console.log('and entries before import:', JSON.stringify(andBefore), 'after:', JSON.stringify(andAfter), 'weights:', await g('weightEntries()'));
	let lightningEntry = andAfter.find(([text]) => /total to Lightning Resistance/i.test(text));
	check('Must have: PoB Import adds the minimum to the search', !!lightningEntry && lightningEntry[1] === lightningMin && andAfter.length === andBefore.length + 1, JSON.stringify(andAfter));
	check('PoB Import still brings the weights', await g('weightEntries()') > 5, await g('weightEntries()'));
	check('the import button shows no failure', !await cdp.eval(`window.__g.all('#build-import-for-type-button')[0].classList.contains('invalid')`), await cdp.eval(`window.__g.all('#build-import-for-type-button')[0].title`));
	await shot('needs-must-have', 'x-input-build');

	// --- a search carries the minimum, and results say what they change
	await cdp.eval(`window.__g.mode = 'listings'; window.__g.bodies = []; window.__g.all('#search-button')[0].click(); true`);
	let last = -1, same = 0;
	for (let i = 0; i < 160 && same < 10; i++) { await sleep(500); let n = await cdp.eval('window.__g.bodies.length + window.__g.fetches + window.__g.all("x-item-listing").length'); same = n === last ? same + 1 : 0; last = n; }
	await settle();
	let bodies = await g('bodies');
	let andGroup = bodies[0]?.query.stats.find(s => s.type === 'and');
	check('search: every request asks for the minimum', bodies.length > 0 && bodies.every(b => b.query.stats.find(s => s.type === 'and')?.filters.some(f => f.id === 'pseudo.pseudo_total_lightning_resistance' && f.value.min === lightningMin)), JSON.stringify(andGroup));
	check('search: resistances are among the weights (through the hit pool)', ['explicit.stat_3372524247', 'explicit.stat_1671376347'].every(id => bodies[0].query.stats.find(s => s.type === 'weight').filters.some(f => f.id === id && f.value.weight > 0)), bodies[0]?.query.stats.find(s => s.type === 'weight').filters.length + ' weights');
	let cards = await g('cards()');
	console.log('result cards:', JSON.stringify(cards.slice(0, 3)));
	check('results: 6 listings shown', cards.length === 6, cards.length);
	check('results: each says what it changes, in percent', cards.length > 0 && cards.every(card => /^[+-]?[\d.]+% hit pool · [+-]?[\d.]+% damage/.test(card.changes)), cards[0]?.changes);
	check('results: gains green, losses red', cards.some(card => /light-green|red/.test(card.colors)), cards[0]?.colors);
	check('results: the Build value is still there', cards.every(card => /^Build: -?[\d.]+$/.test(card.build)), cards[0]?.build);
	check('nothing unexpected was requested', (await g('other')).length === 0, JSON.stringify(await g('other')));
	await shot('needs-results');
	await shot('needs-result-card', 'x-item-listing');

	// --- back to Fill to cap: the minimum goes away with the next import
	await g(`setMode('lightning', 'fill')`);
	await settle();
	await cdp.eval(`window.__g.all('#build-import-for-type-button')[0].click(); true`);
	for (let i = 0; i < 200; i++) { await sleep(300); if (!await cdp.eval(`window.__g.all('#build-import-for-type-button')[0].classList.contains('busy')`) && i > 2) break; }
	await settle();
	let andGone = await g('andEntries()');
	check('back on Fill to cap: the next import removes the minimum, other filters stay', andGone.length === andBefore.length && !andGone.some(([text]) => /total to Lightning Resistance/i.test(text)), JSON.stringify(andGone));

	// --- reset
	await cdp.eval(`window.__g.all('#reset')[0].click(); true`);
	await settle(2500);
	c = await g('config()'); p = await g('panel()');
	console.log('after reset:', JSON.stringify(c), JSON.stringify({balance: p.balance, stats: p.balanceStats, invalid: p.balanceStatsInvalid, title: p.balanceStatsTitle}));
	check('Reset: weights and needs back to defaults', JSON.stringify(c.weights.filter(([n, w]) => w)) === JSON.stringify([['TotalEHP', .6, false], ['FullDPS', .4, false]]) && c.needs.lightning.mode === 'fill' && p.balance === '60', JSON.stringify(c.weights.filter(([n, w]) => w)));
	check('Reset: keeps the PoB path and the build', /Path of Building/.test(c.pobPath) && /\.xml$/.test(c.buildPath), `${c.pobPath} | ${c.buildPath}`);
	check('Reset: resistances still read from the build', p.rows[0].value === '43%', p.rows[0].value);
	check('Reset: a damage stat PoB reports 0 for is said in red', p.balanceStatsInvalid && p.balanceStats === 'Full DPS is 0 for this build: pick another damage stat under Advanced', p.balanceStats);
	await shot('needs-after-reset', 'x-input-build');

	let problems = cdp.problems();
	console.log('console warnings and errors during the test:', JSON.stringify(problems.slice(0, 20), null, 1));
	check('no exceptions in the window', !problems.some(text => text.startsWith('EXCEPTION')), problems.filter(text => text.startsWith('EXCEPTION')).join(' | '));
	console.log(`\n${passed} passed, ${failed} failed`);
	process.exit(failed ? 1 : 0);
})().catch(e => { console.error('test stopped:', e.message); console.log(`\n${passed} passed, ${failed} failed (stopped early)`); process.exit(1); });
