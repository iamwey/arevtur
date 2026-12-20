// Checks the item card (the popup for a copied item) in the isolated test copy.
// The keyboard hook, the clipboard and the key sender are stand-ins (overlay/testStubs.js): nothing listens
// to the real keyboard and the real clipboard is never read or written. Price data is simulated; any other request
// is refused and counted. PoB is real, on the build file of the test config. The card's window is placed far above
// the screen, on a made-up display of 1600 x 900.
// usage: node card-test.js <port> [screenshot folder]   (see run.ps1)
const fs = require('fs');
const path = require('path');
const samples = require('../fixtures/item-samples.js');
const [port, shotDir] = process.argv.slice(2);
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
const check = (name, ok, detail = '') => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? '  [' + String(detail).slice(0, 420) + ']' : ''}`); };
const J = JSON.stringify;

const setup = `(() => {
	let t = window.__t;
	let $ = s => document.querySelector(s);
	let shown = el => !!el && el.checkVisibility();
	let ft = el => el && el.shadowRoot ? [...el.shadowRoot.querySelectorAll('#container span')].map(s => s.textContent).join('') : '';
	let c = window.__c = {};
	// the key press reaches the app first, the game fills the clipboard a moment later
	c.press = (index, text, delay = 30) => { t.shortcuts[index].handler(); if (text !== undefined) setTimeout(() => t.clipboard = text, delay); return true; };
	c.card = () => ({
		name: $('#name').textContent, nameClass: $('#name').className, base: $('#base').textContent, meta: $('#meta').firstChild?.textContent || '',
		flags: [...$('#meta').querySelectorAll('.flag')].map(f => f.textContent + ':' + f.className).join(' '),
		priceStatus: shown($('#price-status')) ? $('#price-status').textContent : '',
		prices: [...$('#prices').children].map(ft),
		buildShown: shown($('#build-section')), buildStatus: shown($('#build-status')) ? $('#build-status').textContent : '', buildResultShown: shown($('#build-result')),
		bp: {shown: shown($('#build-price')), text: ft($('#build-price-text')), note: $('#build-price-note').textContent, button: shown($('#build-price-button')) ? $('#build-price-button').textContent : '', test: shown($('#build-price-test'))},
		buildChanges: ft($('#build-changes')), buildValue: $('#build-value').textContent, buildTextLength: ft($('#build-text')).length, detailsOpen: $('#build-details').open,
		modsShown: shown($('#mods-section')), affixes: [...$('#affixes').children].map(e => e.textContent + (e.className ? ':' + e.className : '')).join(' | '),
		mods: [...$('#mods').children].map(row => ({badge: row.querySelector('.badge').textContent, kind: row.className, lines: [...row.querySelectorAll('.mod-lines > div')].map(d => [...d.children].map(s => s.textContent).join(' ')), title: row.title})),
		footer: $('#footer').textContent, pinned: document.body.classList.contains('pinned'),
		contentHeight: Math.ceil($('#content').getBoundingClientRect().height), innerHeight: window.innerHeight, innerWidth: window.innerWidth,
		scrollHeight: $('#card').scrollHeight, clientHeight: $('#card').clientHeight, scrollWidth: $('#card').scrollWidth, clientWidth: $('#card').clientWidth,
		focus: document.hasFocus(), dark: document.documentElement.classList.contains('dark'),
	});
	c.win = cursor => require('electron').ipcRenderer.invoke('test-key-snippet', cursor);
	c.mouse = type => { document.documentElement.dispatchEvent(new MouseEvent(type)); return true; };
	c.center = selector => { let r = $(selector).getBoundingClientRect(); return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)}; };
	c.shows = () => t.ipc.filter(args => args[0] === 'show').length;
	// price data that an earlier test run left would answer in place of the button
	c.clearPriceFiles = () => { let b = require(require('path').join(process.resourcesPath, 'app', 'src', 'services', 'priceCurve', 'buildPriceCheck.js')); require('fs').rmSync(b.file, {force: true}); require('fs').rmSync(b.backTestFile, {force: true}); return b.file; };
	c.pob = () => require(require('path').join(process.resourcesPath, 'app', 'src', 'services', 'pobApi', 'pobApi.js'));
	c.base = () => { let base = require('js-desktop-base'); return {hook: base.keyHook === base.keyHook_ && !base.keyHook.constructor.name.startsWith('KeyHook'), sender: !!base.keySender.strings && base.keySender.TYPE === 'TYPE', title: typeof base.frontWindowTitle.get === 'function'}; };
	return true;
})()`;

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
	let started = Date.now();
	await cdp.send('Page.navigate', {url: target.url.replace(/blank\.html$/, 'keySnippet.html')});
	let registered = -1;
	for (let i = 0; i < 60 && registered < 3; i++) { await sleep(250); try { registered = await cdp.eval('window.__t ? window.__t.shortcuts.length : -1'); } catch (e) {} }
	await cdp.eval(setup);
	let c = expression => cdp.eval(`window.__c.${expression}`);
	let t = expression => cdp.eval(`window.__t.${expression}`);
	let card = () => c('card()');
	let win = () => c('win()');
	console.log('INFO  price data cleared:', (await c('clearPriceFiles()')).slice(-70));
	let press = (index, text) => c(`press(${index}, ${J(text)})`);
	let shot = async name => {
		if (!shotDir) return;
		await sleep(250);
		let r = await cdp.send('Page.captureScreenshot', {format: 'png'});
		fs.mkdirSync(shotDir, {recursive: true});
		fs.writeFileSync(path.join(shotDir, name + '.png'), Buffer.from(r.data, 'base64'));
	};
	// prices and PoB have answered
	let settle = async (ms = 400) => {
		await sleep(ms);
		for (let i = 0; i < 120; i++) {
			let s = await card();
			if (!/Looking up/.test(s.priceStatus) && !s.buildStatus) break;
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

	// --- start: nothing real is hooked
	let shortcuts = await cdp.eval(`window.__t.shortcuts.map(s => s.modifiers + ' ' + s.key)`);
	check('the page registers its 3 shortcuts with the stand-in hook: hideout, Ctrl+C, Ctrl+Alt+C', J(shortcuts) === J(['{ctrl}{shift} h', '{ctrl} c', '{ctrl}{alt} c']), J(shortcuts));
	let base = await c('base()');
	check('keyboard hook, key sender and window title are the stand-ins', base.hook && base.sender && base.title, J(base));
	check('the card is hidden and not focusable before any copy', await win().then(w => !w.visible && !w.focusable && w.onTop), J(await win()));

	// PoB starts with the page; how long until it can answer
	let first = await cdp.eval(`window.__c.pob().evalItem(${J(samples.beltPlain)}).then(r => ({value: r.value, changes: (r.changesText || '').replace(/@[-\\w,]* /g, '')}), e => ({error: String(e)}))`);
	console.log(`INFO  PoB answered its first item ${Math.round((Date.now() - started) / 100) / 10}s after the page was opened: ${J(first)}`);
	check('PoB values the sample belt for the test build', typeof first.value === 'number' && first.value !== 0 && !!first.changes, J(first));
	console.log('INFO  problems during start:', J(cdp.problems().slice(0, 8)));

	// --- Ctrl+Alt+C on a rare body armour (Exiled Exchange 2's sample text)
	await press(2, samples.armourAdvanced);
	await sleep(700);
	let early = await card();
	let w = await win();
	check('detailed copy: the card comes up within 0.7s, before prices and PoB have answered', w.visible && early.name === 'Hate Pelt', J({visible: w.visible, name: early.name, price: early.priceStatus, build: early.buildStatus}));
	check('it is shown without taking the keyboard: not focused, cannot be focused, stays on top', !w.focused && !w.focusable && w.onTop && !early.focus, J({focused: w.focused, focusable: w.focusable, onTop: w.onTop, pageFocus: early.focus}));
	check('it is placed next to the mouse (300, -5800 in the test)', w.bounds.x === 312 && w.bounds.y === -5788 && w.bounds.width === 420, J(w.bounds));
	let a = await settle();
	w = await win();
	check('header: name in the rare colour, base, class, item level, quality, sockets', a.name === 'Hate Pelt' && a.nameClass === 'gold' && a.base === 'Soldier Cuirass' && a.meta === 'Rare · Body Armours · item level 80 · quality 20% · 3 sockets', J([a.name, a.nameClass, a.base, a.meta]));
	check('affix line: 3 of 3 and 3 of 3, no open slot', a.affixes === 'Prefixes 3 of 3 · Suffixes 3 of 3 | no open slot:open', a.affixes);
	check('7 mods with their kind and tier', a.mods.map(m => m.badge).join(' ') === 'rune P1 P1 P2 S1 S3 S1', a.mods.map(m => m.badge).join(' '));
	check('mod lines show the value and its roll range', a.mods[1].lines[0] === '103% increased Armour [101 to 110]' && a.mods[2].lines.length === 2 && a.mods[5].lines[0] === '48% reduced Duration of Bleeding on You [50 to 46]', J([a.mods[1].lines, a.mods[2].lines, a.mods[5].lines]));
	check('a desecrated mod is marked; mod name and tags are in the tooltip', a.mods[3].lines[0] === '+256 to Armour [226 to 256] desecrated' && a.mods[1].title === 'Impenetrable · Defences', J([a.mods[3].lines, a.mods[1].title]));
	check('price: a rare item offers the price check for the build, with its cost, and has searched nothing', a.priceStatus === '' && a.prices.length === 0 && a.bp.shown && a.bp.button === 'Check price (up to 5 searches)' && a.bp.text === '' && !a.bp.test && (await t('searches')).length === 0, J([a.priceStatus, a.prices, a.bp]));
	check('to your build: what PoB says it changes, and a value', a.buildShown && a.buildResultShown && a.buildChanges.length > 3 && /^Build value -?[\d.]+$/.test(a.buildValue) && !a.detailsOpen, J([a.buildChanges, a.buildValue, a.detailsOpen]));
	check('the window is as tall as the card and nothing is cut off or scrolls', w.bounds.height === a.contentHeight + 2 && a.innerHeight === w.bounds.height && a.scrollHeight <= a.clientHeight && a.scrollWidth <= a.clientWidth, J({window: w.bounds.height, content: a.contentHeight, inner: a.innerHeight, scroll: [a.scrollHeight, a.clientHeight, a.scrollWidth, a.clientWidth]}));
	check('it stayed where it was while it grew', w.bounds.x === 312 && w.bounds.y === -5788, J(w.bounds));
	check('footer tells how to pin and close', a.footer === 'Click to pin, right-click to close.' && !a.pinned, a.footer);
	console.log(`INFO  theme of the test copy: ${a.dark ? 'dark' : 'light'}`);
	await shot('card-armour');

	// --- it goes away by itself
	let since = Date.now();
	await press(2, samples.bowAdvanced);
	await sleep(2600);
	let midVisible = (await win()).visible;
	await sleep(2600);
	check('untouched, the card stays about 4s and then hides', midVisible && !(await win()).visible, J({at2_6s: midVisible, at5_2s: (await win()).visible}));
	let b = await card();
	check('bow: 3 of 3 prefixes, 1 of 3 suffixes, 2 open suffixes in green', b.affixes === 'Prefixes 3 of 3 · Suffixes 1 of 3 | 2 open suffixes:open light-green', b.affixes);
	check('bow: a line with two values shows both ranges', b.mods[0].lines[0] === 'Adds 5 to 82 Lightning Damage [1 to 5, 62 to 89]' && b.mods[3].lines[1] === '15% increased Light Radius', J([b.mods[0].lines, b.mods[3].lines]));

	// --- the same belt copied both ways gives PoB the same item
	await press(2, samples.beltAdvanced);
	let beltDetailed = await settle();
	await shot('card-belt-detailed');
	check('belt, detailed: implicit, P4, S3, S5; 2 open prefixes and 1 open suffix', beltDetailed.mods.map(m => m.badge).join(' ') === 'implicit P4 S3 S5' && beltDetailed.affixes === 'Prefixes 1 of 3 · Suffixes 2 of 3 | 2 open prefixes, 1 open suffix:open light-green', J([beltDetailed.mods.map(m => m.badge), beltDetailed.affixes]));
	check('belt, detailed: the fractured mod is marked', beltDetailed.mods[2].lines[0] === '+31% to Lightning Resistance [31 to 35] fractured', J(beltDetailed.mods[2].lines));
	await press(1, samples.beltPlain);
	let beltPlain = await settle();
	await shot('card-belt-plain');
	check('belt, plain Ctrl+C: mods listed without tiers, and a hint to use Ctrl+Alt+C', beltPlain.mods.map(m => m.badge).join('|') === 'implicit|||' && beltPlain.affixes === 'Copy with Ctrl+Alt+C to see tiers and open slots.' && beltPlain.mods[1].lines[0] === '+92 to maximum Life', J([beltPlain.mods.map(m => m.badge), beltPlain.affixes, beltPlain.mods[1].lines]));
	check('PoB says the same for the detailed and the plain copy of the belt', beltDetailed.buildChanges === beltPlain.buildChanges && beltDetailed.buildValue === beltPlain.buildValue && beltPlain.buildChanges === first.changes, J([beltDetailed.buildChanges, beltDetailed.buildValue, beltPlain.buildChanges, beltPlain.buildValue]));

	// --- hover keeps it, leaving lets it go
	await press(2, samples.beltAdvanced);
	await sleep(900);
	await c(`mouse('mouseenter')`);
	await sleep(5200);
	let hoverVisible = (await win()).visible;
	await c(`mouse('mouseleave')`);
	await sleep(400);
	let justLeft = (await win()).visible;
	await sleep(1300);
	check('with the mouse on it the card stays past 4s; 1s after the mouse leaves it hides', hoverVisible && justLeft && !(await win()).visible, J({hovered6s: hoverVisible, left0_4s: justLeft, left1_7s: (await win()).visible}));

	// --- pin, PoB details, unpin, right-click
	await press(2, samples.beltAdvanced);
	await settle();
	await c(`mouse('mouseenter')`);
	await click('#name');
	let pinned = await card();
	check('a click pins the card', pinned.pinned && pinned.footer === 'Pinned. Click to unpin, right-click to close.', J([pinned.pinned, pinned.footer]));
	await c(`mouse('mouseleave')`);
	await sleep(2500);
	check('pinned, it stays after the mouse leaves', (await win()).visible);
	let before = await win();
	await c(`mouse('mouseenter')`);
	await click('#build-details summary');
	await sleep(500);
	let open = await card();
	w = await win();
	check('opening "PoB details" shows PoB\'s full text and keeps the card pinned', open.detailsOpen && open.buildTextLength > 200 && open.pinned, J({open: open.detailsOpen, text: open.buildTextLength, pinned: open.pinned}));
	check('the window grows for it, to at most 80% of the display height, and scrolls if that is not enough', w.bounds.height > before.bounds.height && w.bounds.height <= 720 && (open.contentHeight + 2 <= 720 ? w.bounds.height === open.contentHeight + 2 : w.bounds.height === 720 && open.scrollHeight > open.clientHeight), J({before: before.bounds.height, after: w.bounds.height, content: open.contentHeight, scroll: [open.scrollHeight, open.clientHeight]}));
	check('and stays on the display', w.bounds.y >= w.area.y && w.bounds.y + w.bounds.height <= w.area.y + w.area.height, J(w.bounds));
	await shot('card-belt-pob-details');
	let barX = await cdp.eval(`(() => { let el = document.querySelector('#card'); return el.clientLeft + el.clientWidth + 4; })()`);
	await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', x: barX, y: 300, button: 'left', buttons: 1, clickCount: 1});
	await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: barX, y: 300, button: 'left', buttons: 0, clickCount: 1});
	await sleep(150);
	check('a click on the scroll bar does not unpin the card', (await card()).pinned && barX < 420, J({barX, pinned: (await card()).pinned}));
	await click('#build-details summary');
	await click('#name');
	let unpinned = await card();
	await c(`mouse('mouseleave')`);
	await sleep(1700);
	check('a second click unpins; then it hides 1s after the mouse leaves', !unpinned.pinned && !(await win()).visible, J([unpinned.pinned, (await win()).visible]));
	await press(2, samples.beltAdvanced);
	await sleep(800);
	await c(`mouse('mouseenter')`);
	await click('#name');
	await click('#name', 'right');
	await sleep(300);
	check('right-click closes the card, also when pinned', !(await win()).visible);
	await press(2, samples.bowAdvanced);
	await sleep(900);
	let afterClose = await card();
	await sleep(4600);
	check('the next copy comes up unpinned and hides by itself again', afterClose.name === 'Oblivion Strike' && !afterClose.pinned && !(await win()).visible, J([afterClose.name, afterClose.pinned, (await win()).visible]));

	// --- a second copy before the first one's answers are in
	await press(2, samples.armourAdvanced);
	await sleep(120);
	await press(2, samples.beltAdvanced);
	let second = await settle(900);
	check('copying a second item at once: the card shows only the second one', second.name === 'Storm Cord' && second.buildChanges === beltDetailed.buildChanges && second.buildValue === beltDetailed.buildValue && second.mods.length === 4 && second.prices.length === 0, J([second.name, second.buildChanges, second.buildValue, second.mods.length, second.prices]));

	// --- other kinds of item
	await press(1, samples.corruptedUnique);
	let u = await settle();
	await shot('card-unique');
	check('unique: name in the unique colour, marked corrupted, no affix counts', u.name === 'Eyes of the Greatwolf' && u.nameClass === 'orange' && u.flags === 'corrupted:flag red' && u.affixes === '' && u.mods.length === 3, J([u.name, u.nameClass, u.flags, u.affixes, u.mods.map(m => m.badge + m.lines.join())]));
	check('unique: the price from the (simulated) price site, without the name repeated', u.prices.length === 1 && /^[\d.]+ (divine|exalt)\nfrom poe2scout: uniques, accessory$/.test(u.prices[0]) && u.priceStatus === '', J([u.prices, u.priceStatus]));
	await press(1, samples.magicRing);
	let ring = await settle();
	check('magic ring, detailed: 1 of 1 prefix, 0 of 1 suffix, 1 open suffix; not priced yet', ring.name === 'Hale Gold Ring' && ring.base === '' && ring.nameClass === 'blue' && ring.affixes === 'Prefixes 1 of 1 · Suffixes 0 of 1 | 1 open suffix:open light-green' && ring.priceStatus === '' && ring.bp.shown && (ring.bp.button === 'Check price (up to 5 searches)' || /^Not priced: PoB/.test(ring.bp.note)), J([ring.name, ring.base, ring.nameClass, ring.affixes, ring.priceStatus, ring.bp]));
	await press(1, samples.currency);
	let cur = await settle();
	w = await win();
	await shot('card-currency');
	check('currency: priced, no mods section, no build section', cur.name === 'Divine Orb' && cur.prices.length === 1 && /^[\d.]+ (divine|exalt)\nfrom poe2scout: currencies, currency$/.test(cur.prices[0]) && !cur.modsShown && !cur.buildShown, J([cur.name, cur.prices, cur.modsShown, cur.buildShown]));
	check('the window shrinks to the smaller card', w.bounds.height === cur.contentHeight + 2 && w.bounds.height < 160, J({window: w.bounds.height, content: cur.contentHeight}));

	// --- what must not bring the card up
	await sleep(4500);
	let shows = await c('shows()');
	await press(1, samples.notAnItem);
	await sleep(700);
	check('text that is not an item (the clipboard kept something else): no card', await c('shows()') === shows && !(await win()).visible && (await card()).name === 'Divine Orb', J([await c('shows()'), shows]));
	await press(1, '');
	await sleep(500);
	check('an empty clipboard: no card', await c('shows()') === shows);
	let reads = await t('clipboardReads');
	await cdp.eval(`window.__t.frontTitle = 'Untitled - Notepad'; true`);
	await press(1, samples.beltPlain);
	await press(2, samples.beltAdvanced);
	await sleep(700);
	check('Ctrl+C in another program: the clipboard is not read and no card comes up', await c('shows()') === shows && await t('clipboardReads') === reads, J([await c('shows()'), shows, await t('clipboardReads'), reads]));
	await cdp.eval(`window.__t.frontTitle = 'Path of Exile 2'; true`);
	await press(1);
	await sleep(700);
	check('copying the same item again (clipboard unchanged) brings the card up again', await c('shows()') === shows + 1 && (await win()).visible && (await card()).name === 'Storm Cord', J([await c('shows()'), shows, (await card()).name]));

	// --- placement at the edge of the display
	await sleep(4500);
	await c('win({x: 1590, y: -5110})');
	await press(2, samples.armourAdvanced);
	let edge = await settle();
	w = await win();
	check('near the bottom right corner the card is moved to stay on the display', w.bounds.x === 1180 && w.bounds.y + w.bounds.height === -5100 && w.bounds.height === edge.contentHeight + 2, J(w.bounds));
	await c('win({x: 300, y: -5800})');

	// --- the old macro is untouched
	await press(0);
	await sleep(300);
	let sent = await t('sent');
	check('Ctrl+Shift+H still types /hideout (into the stand-in key sender)', sent.length === 1 && J(sent[0]) === J([['TYPE', '{ctrl}{shift}{enter}/hideout{enter}']]), J(sent));

	// --- nothing else went out
	let requests = await t('requests');
	let unexpected = await t('unexpected');
	check('no trade site search was made', (await t('searches')).length === 0 && (await t('fetches')) === 0);
	check('only the simulated price site and the trade site\'s currency list were asked; nothing else', unexpected.length === 0 && requests.every(url => url.startsWith('https://api.poe2scout.com/') || /\/data\/static$/.test(url)), J({count: requests.length, unexpected: unexpected.slice(0, 5), hosts: [...new Set(requests.map(url => new URL(url).host))]}));
	let problems = cdp.problems();
	console.log(`INFO  console warnings and errors during the test (${problems.length}):`, J([...new Set(problems)].slice(0, 12)));
	check('no errors or exceptions on the page', !problems.some(p => /^(ERROR|EXCEPTION)/.test(p)), J(problems.filter(p => /^(ERROR|EXCEPTION)/.test(p)).slice(0, 5)));

	console.log(`\n${passed} passed, ${failed} failed`);
	process.exit(failed ? 1 : 0);
})().catch(e => { console.log('TEST CRASHED', e.stack || e); process.exit(2); });
