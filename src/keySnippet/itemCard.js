const itemReader = require('../services/itemReader');

const RARITY_CLASS = {Unique: 'orange', Rare: 'gold', Magic: 'blue'};
const KIND_LABEL = {prefix: 'P', suffix: 'S', implicit: 'implicit', enchant: 'enchant', rune: 'rune', unique: ''};
const POB_TIMEOUT = 20000;

let element = (tag, className = '', text = '') => {
	let el = document.createElement(tag);
	el.className = className;
	el.textContent = text;
	return el;
};

let count = (n, word) => `${n} ${word}${n === 1 ? '' : 'es'}`;
let plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

let ageText = at => {
	let minutes = Math.round((Date.now() - at) / 60000);
	if (minutes < 1)
		return 'just now';
	return minutes < 60 ? `${minutes} min ago` : `${plural(Math.round(minutes / 60), 'hour', 'hours')} ago`;
};

let hoursText = hours => hours < 1.5 ? 'an hour' : hours < 36 ? `${Math.round(hours)} hours` : `${Math.round(hours / 24)} days`;

// 'the last hour', 'the last 3 days'
let lastText = hours => hours < 1.5 ? 'the last hour' : `the last ${hoursText(hours)}`;

// in how long `at` comes: 'in 5 min', 'in 3 hours'
let inText = at => {
	let minutes = Math.max(Math.round((at - Date.now()) / 60000), 1);
	return minutes < 90 ? `in ${minutes} min` : `in ${plural(Math.round(minutes / 60), 'hour', 'hours')}`;
};

const GRADE_LINES = {
	high: '@bold,green High confidence',
	medium: '@bold,gold Medium confidence',
	low: '@bold,orange Low confidence',
};

// a factor as '12% more', '8% less' or 'about the same'
let moreText = factor => {
	let percent = Math.round((factor - 1) * 100);
	return Math.abs(percent) < 3 ? 'about the same' : percent > 0 ? `${percent}% more` : `${-percent}% less`;
};

// why the grade is what it is, in a few words
let gradeReason = ({basis, verdict}) => {
	if (basis === 'build')
		return 'this is what an item as good for your build costs to buy, not what yours sells for';
	if (verdict.beyond.length)
		return `it has more ${verdict.beyond.join(' and ')} than any listing the market was learned from`;
	if (verdict.grade === 'high')
		return 'listings of its kind are priced close together';
	if (verdict.thin)
		return 'few items of this type get listed';
	let apart = `listings of its kind are priced a factor of ${Math.round(verdict.spread * 10) / 10} apart`;
	if (!verdict.closer)
		return 'not compared with listings like it yet';
	if (verdict.spread >= 1.45)
		return apart;
	if (verdict.likeCount < 5)
		return 'hardly any listings are like it';
	if (!verdict.covered)
		return 'more listings are like it than a search shows';
	if (!verdict.levelKnown)
		return 'the listings seen do not tell yet what sells';
	return apart;
};

// what an item as good costs one kind of buyer (see priceCurve.estimate), as a sentence
let buyerText = (who, {kind, texts, found, rank}) => {
	if (kind === 'none')
		return found ?
			`${who}: hardly anything as good is listed, only ${found}, from ${texts.cheapest}.` :
			`${who}: nothing as good is listed.`;
	if (kind === 'floor')
		return `${who}: ${texts.high} or less (${found} as good are listed that cheap).`;
	return `${who}: about ${texts.price} (${rank} as good are listed for ${texts.bound} or less, fewer for ${texts.low} or less).`;
};

// what the card says while what it asked for waits its turn behind `running` (see
// BuildPriceCheck.running)
let aheadText = running =>
	!running ? '' :
		running.what === 'learn' ? `Waiting for the market sampling to finish (search ${running.done + 1} of ${running.of}).` :
			running.what === 'test' ? 'Waiting for the test of the prices to finish.' :
				running.what === 'follow' ? 'Waiting for a look at the followed listings to finish.' :
					'Waiting for another price check to finish.';

// a result of the price check (see buildPriceCheck.check) as formatted text
let priceText = result => {
	let {basis, verdict, build, ceiling, speed, texts} = result;
	let lines = [];
	if (verdict.price === null)
		lines.push('@bold No price: nothing comparable is listed.');
	else if (basis === 'market') {
		lines.push(`@bold,pink About ${texts.price}`);
		lines.push(`${GRADE_LINES[verdict.grade]}: ${gradeReason(result)}.`);
		lines.push(`Likely between ${texts.low} and ${texts.high} (8 times in 10).`);
		// the listings like it are the newest ones, of the last so many hours
		let last = lastText(verdict.likeHours || 72);
		let like = !verdict.closer ? '' :
			!verdict.likeTotal ? `None like it were put up in ${last}.` :
				verdict.likeCount < 5 ? `Only ${verdict.likeCount} like it ${verdict.likeCount === 1 ? 'was' : 'were'} put up in ${last}.` :
					verdict.likeTotal > verdict.likeCount ?
						`The newest ${verdict.likeCount} of ${verdict.likeTotal} like it, put up in ${last}, ask ${moreText(verdict.local)}.` :
						`The ${verdict.likeCount} like it put up in ${last} ask ${moreText(verdict.local)}.`;
		lines.push(`Listings with these stats ask ${texts.own}. ${like}`.trim());
		lines.push(verdict.levelKnown ?
			`To sell within a day it takes ${moreText(verdict.level)} than what is asked (${plural(speed.listings, 'listing', 'listings')} seen` +
			(speed.followed ? `, ${speed.gone} of ${speed.followed} looked at again were gone${speed.repriced ? `, ${speed.repriced} at another price` : ''}).` : ').') :
			'Not known yet what sells: the listings seen do not tell. The price is what is asked.');
	} else {
		let floor = !verdict.capped && build?.kind === 'floor';
		lines.push(`@bold,pink ${verdict.capped || floor ? 'At most' : 'About'} ${texts.price}`);
		// what is to be had for next to nothing gets no closer look, and so no grade
		lines.push(floor && !ceiling ?
			'Plenty as good are listed for next to nothing.' :
			`${GRADE_LINES[verdict.grade]}: ${gradeReason(result)}.`);
	}
	if (build)
		lines.push(buyerText(basis === 'market' ? 'To buy one as good for your build' : 'For your build', build));
	if (ceiling) {
		let line = !ceiling.count ?
			'No listing is at least as good in every mod.' :
			ceiling.price === null ?
				`Only ${plural(ceiling.count, 'listing is', 'listings are')} at least as good in every mod, from ${texts.cheapestBetter}.` :
				`${ceiling.rank} listings at least as good in every mod cost ${texts.ceiling} or less (${ceiling.total > ceiling.count ? `about ${ceiling.total}` : ceiling.count} found, from ${texts.cheapestBetter}).`;
		if (verdict.capped)
			line = `@orange ${line} ${basis === 'market' ? 'That holds the price of yours down.' : 'Yours won\'t sell above that.'}`;
		lines.push(line);
		if (ceiling.skipped.length)
			lines.push(`Not compared: ${ceiling.skipped.join('; ')}.`);
	}
	if (result.capWarnings)
		lines.push('@red Some listings cost far more than the price limit searched for. These prices may be off.');
	if (result.scoreWarnings)
		lines.push('@red A search for listings like an item returned mostly others. The trade site may weigh stats differently than assumed.');
	if (result.problem)
		lines.push(`@red ${result.problem}`);
	return lines.join('\n');
};

// what was learned about the market (see buildPriceCheck.marketInfo) as formatted text
let marketText = info => {
	if (!info)
		return 'The market of this item type was not learned yet. Until it is, the only price is what an item as good costs your build.';
	let from = info.window ? `, the newest put up in ${lastText(info.window)}` : '';
	let learned = `Market learned from ${plural(info.n, 'listing', 'listings')}${from}; ${ageText(info.at)}.`;
	// asking prices alone do not price this item type; what sells does
	if (!info.usable && info.apart)
		return `${learned}\n@orange Asking prices are not used: for the same stats they are a factor of ${Math.round(info.spread * 10) / 10} apart. What sells will tell what an item is worth: follow the sampled listings below. Until then the price here is what an item as good costs your build.`;
	if (!info.usable)
		return `${learned}\n@orange Not used: ${info.reason}. ${info.again === false ? 'The price here is what an item as good costs your build.' : 'Learn it again.'}`;
	if (info.stale)
		return `${learned}\n@orange Not used: it is older than a week. Learn it again.`;
	return [
		learned,
		`It ranks listings it has not seen ${Math.round(info.rank * 100)}% right (100% is perfect).`,
		info.spread ? `Listings of one kind are priced a factor of ${Math.round(info.spread * 10) / 10} apart.` : '',
		`Valued most: ${info.top.join(', ')}.`,
	].filter(line => line).join('\n');
};

// what following the sampled listings costs and has to show (see buildPriceCheck.followInfo)
let followText = info => {
	let cost = `no searches, up to 3 requests for listings a minute${info.requests ? `, about ${info.requests} for one look at all of this item type` : ''}`;
	if (!info.on)
		return `Off. When on, Arevtur asks the trade site about the listings it sampled again about 1, 6, 24 and 72 hours after it saw them, for as long as it is open (${cost}). That shows which sold and which got cheaper, and the prices here follow what sells.`;
	if (!info.listings)
		return `On, for as long as Arevtur is open (${cost}). Nothing to follow yet: learn the market first.`;
	let seen = (info.again ?
		`${info.again} looked at again: ${info.gone} gone, ${info.repriced} at another price` :
		'none looked at again yet') +
		(info.silent ? `, ${info.silent} the trade site gives no answer about` : '');
	let next = info.due ? `${info.due} due now` : info.nextAt ? `the next is due ${inText(info.nextAt)}` : 'none is due anymore';
	return `On, for as long as Arevtur is open (${cost}). Following ${plural(info.listings, 'listing', 'listings')}, ${seen}; ${next}.`;
};

// a report of the back-test (see priceCurve.backTest) as formatted text
let backTestText = report => report.count ? [
	`@bold Tested on ${plural(report.count, 'listing', 'listings')} that suit your build, priced without looking at what they ask:`,
	`${plural(report.within, 'asks', 'ask')} within a factor of 2 of the estimate`,
	`${plural(report.above, 'asks', 'ask')} more than double: overpriced, or worth more to other builds`,
	`${plural(report.below, 'asks', 'ask')} less than half: a bargain, or the estimate is too high`,
	report.unmatched ? `${plural(report.unmatched, 'has', 'have')} too few listings as good to compare with` : '',
	report.typicalFactor ? `Typically off by a factor of ${Math.round(report.typicalFactor * 10) / 10}.` : '',
	'Saved as priceBackTest.json in Arevtur\'s settings folder.',
].filter(v => v).join('\n') : 'The searches returned too few listings to test on.';

// The card shown over the game for the item that was just copied: what it is, what it's worth,
// what it does for the build, and its mods with tiers and open slots.
// Fills the elements of `root` (see keySnippet.html). What it needs from the app is passed in:
//   getPrices: itemText => [promise of formatted text, ...]; a promise rejects if it has no price
//   evalItem: itemText => promise of {value, changesText, text} from PoB
//   onChange: called whenever the card's contents, and so its size, changed
//   priceCheck: optional, prices rare and magic items, see buildPriceCheck.js. It searches the
//     trade site, so the card only runs it when a button is clicked.
class ItemCard {
	constructor(root, {getPrices, evalItem, onChange = () => 0, priceCheck = null}) {
		this.root = root;
		this.getPrices = getPrices;
		this.evalItem = evalItem;
		this.onChange = onChange;
		this.priceCheck = priceCheck;
		this.$('#build-details').addEventListener('toggle', () => this.onChange());
		this.$('#build-price-more').addEventListener('toggle', () => this.onChange());
		this.$('#build-price-button').addEventListener('click', () => this.runBuildPrice());
		this.$('#build-price-forbuild').addEventListener('click', () => this.runBuildPrice(true));
		this.$('#build-price-test').addEventListener('click', () => this.runBackTest());
		this.$('#build-price-learn').addEventListener('click', () => this.runLearn());
		this.$('#build-price-follow').addEventListener('change', event => {
			this.priceCheck.setFollowing(event.target.checked);
			this.showFollow();
		});
	}

	$(selector) {
		return this.root.querySelector(selector);
	}

	// Shows the item `text` describes; returns false if that isn't an item's text.
	show(text) {
		let item = itemReader.read(text);
		if (!item)
			return false;
		// answers for an item copied earlier must not land on this one
		let token = this.token = {};
		let plainText = itemReader.toPlainText(text);
		this.showHeader(item);
		this.showMods(item);
		this.showPrices(token, item, this.getPrices(plainText));
		this.resetBuildPrice(item);
		this.showMarketPrice(token, item);
		this.watchSampling(token, item);
		this.showBuild(token, item, this.evalItem(plainText));
		return true;
	}

	// whether the price check can price this item
	pricesForBuild(item) {
		return !!this.priceCheck && ['Rare', 'Magic'].includes(item.rarity) && !!this.priceCheck.type(item.itemClass);
	}

	showHeader(item) {
		let name = this.$('#name');
		name.textContent = item.name;
		name.className = RARITY_CLASS[item.rarity] || '';
		this.$('#base').textContent = item.base !== item.name ? item.base : '';
		let meta = this.$('#meta');
		meta.replaceChildren(element('span', '', [
			item.rarity,
			item.itemClass,
			item.itemLevel !== null ? `item level ${item.itemLevel}` : '',
			item.quality !== null ? `quality ${item.quality}%` : '',
			item.sockets ? `${item.sockets} ${item.sockets === 1 ? 'socket' : 'sockets'}` : '',
		].filter(v => v).join(' · ')));
		[
			item.corrupted ? 'corrupted' : '',
			item.mirrored ? 'mirrored' : '',
			item.unidentified ? 'unidentified' : '',
		].filter(v => v).forEach(flag => meta.appendChild(element('span', 'flag red', flag)));
	}

	showMods(item) {
		this.$('#mods-section').classList.toggle('hidden', !item.mods.length);

		let affixes = this.$('#affixes');
		affixes.replaceChildren();
		if (item.affixesKnown) {
			affixes.appendChild(element('span', '',
				`Prefixes ${item.prefixes} of ${item.maxPrefixes} · Suffixes ${item.suffixes} of ${item.maxSuffixes}`));
			let open = [
				item.openPrefixes ? count(item.openPrefixes, 'open prefix') : '',
				item.openSuffixes ? count(item.openSuffixes, 'open suffix') : '',
			].filter(v => v).join(', ');
			if (!item.modifiable)
				affixes.appendChild(element('span', 'open red', 'can\'t be changed'));
			else if (open)
				affixes.appendChild(element('span', 'open light-green', open));
			else
				affixes.appendChild(element('span', 'open', 'no open slot'));
		} else if (['Rare', 'Magic'].includes(item.rarity))
			affixes.appendChild(element('span', '', 'Copy with Ctrl+Alt+C to see tiers and open slots.'));

		this.$('#mods').replaceChildren(...item.mods.map(mod => {
			let row = element('div', `mod ${mod.kind}`);
			let label = KIND_LABEL[mod.kind] ?? '';
			if (mod.tier !== null && (mod.kind === 'prefix' || mod.kind === 'suffix'))
				label += mod.tier;
			row.appendChild(element('span', label ? 'badge' : 'badge empty', label));
			let lines = row.appendChild(element('div', 'mod-lines'));
			mod.lines.forEach(({text, values}) => {
				let line = lines.appendChild(element('div'));
				line.appendChild(element('span', '', text));
				if (values.length)
					line.appendChild(element('span', 'range',
						`[${values.map(({min, max}) => `${min} to ${max}`).join(', ')}]`));
			});
			mod.flags.forEach(flag => lines.lastChild.appendChild(element('span', 'flag', flag)));
			row.title = [mod.name, mod.tags.join(', ')].filter(v => v).join(' · ');
			return row;
		}));
	}

	async showPrices(token, item, promises) {
		let prices = this.$('#prices');
		let status = this.$('#price-status');
		prices.replaceChildren();
		status.textContent = 'Looking up the price…';
		status.classList.remove('hidden');
		let found = 0;
		await Promise.all(promises.map(async promise => {
			let text = await Promise.resolve(promise).catch(() => '');
			// the pricers start with the item's name, which the card already shows
			text = String(text || '').split('\n').filter((line, i) => i || line !== item.name).join('\n');
			if (token !== this.token || !text)
				return;
			found++;
			prices.appendChild(document.createElement('x-formatted-text')).text = text;
			status.classList.add('hidden');
			this.onChange();
		}));
		if (token !== this.token || found)
			return;
		// the price check's part of the card says what there is to say
		if (this.pricesForBuild(item))
			status.classList.add('hidden');
		else
			status.textContent = ['Rare', 'Magic'].includes(item.rarity) ?
				`${item.rarity} items of this type aren't priced yet.` :
				'No price found for this item.';
		this.onChange();
	}

	async showBuild(token, item, promise) {
		let section = this.$('#build-section');
		let status = this.$('#build-status');
		let result = this.$('#build-result');
		this.$('#build-details').open = false;
		section.classList.remove('hidden');
		status.classList.remove('hidden');
		result.classList.add('hidden');
		let timeout = new Promise(resolve => setTimeout(resolve, POB_TIMEOUT));
		let answer = await Promise.race([Promise.resolve(promise).catch(() => null), timeout]);
		if (token !== this.token)
			return;
		status.classList.add('hidden');
		// PoB can't equip it, or no build is loaded
		if (!answer?.changesText)
			section.classList.add('hidden');
		else {
			this.$('#build-changes').text = answer.changesText;
			this.$('#build-value').textContent = `Build value ${Math.round(answer.value * 10) / 10}`;
			this.$('#build-text').text = answer.text || '';
			result.classList.remove('hidden');
		}
		this.onChange();
		this.showBuildPrice(token, item, answer);
	}

	resetBuildPrice(item) {
		this.buildPrice = null;
		this.$('#build-price').classList.toggle('hidden', !this.pricesForBuild(item));
		this.$('#build-price-text').text = '';
		this.$('#build-price-note').textContent = 'Waiting for PoB to value it…';
		this.$('#build-price-wait').textContent = '';
		this.$('#build-price-button').classList.add('hidden');
		this.$('#build-price-forbuild').classList.add('hidden');
		this.$('#build-price-more').classList.add('hidden');
		this.$('#build-price-more').open = false;
		this.$('#build-price-test').disabled = false;
		this.$('#build-price-learn').disabled = false;
		this.$('#build-price-report').text = '';
	}

	// Where the market of the item's type was learned, the item has a price at once: it needs
	// neither PoB nor a search.
	async showMarketPrice(token, item) {
		if (!this.pricesForBuild(item) || !this.priceCheck.hasMarket(item.itemClass))
			return;
		let job = this.buildPrice = {token, item, value: null};
		let result = await this.peekBuildPrice(job);
		// PoB may have answered meanwhile
		if (this.buildPrice === job)
			this.renderBuildPrice(result);
	}

	// `answer` is PoB's for the item. Shows what earlier searches say it costs; searching is
	// left to the buttons.
	async showBuildPrice(token, item, answer) {
		if (!this.pricesForBuild(item))
			return;
		// without `changes`, PoB could not equip the item; the market's price needs no PoB
		if (!answer?.changes) {
			if (!this.priceCheck.hasMarket(item.itemClass)) {
				this.$('#build-price-note').textContent = 'Not priced: PoB could not value this item for your build.';
				this.onChange();
			}
			return;
		}
		let job = this.buildPrice = {token, item, value: answer.value};
		let result = await this.peekBuildPrice(job);
		if (this.buildPrice === job)
			this.renderBuildPrice(result);
	}

	// what is known about the item's price without searching
	peekBuildPrice(job) {
		return this.priceCheck.peek(job.item, job.value)
			.catch(e => ({state: 'error', message: e?.message || String(e)}));
	}

	renderBuildPrice(result) {
		if (this.buildPrice?.token !== this.token)
			return;
		let text = this.$('#build-price-text');
		let note = this.$('#build-price-note');
		let button = this.$('#build-price-button');
		let more = this.$('#build-price-more');
		this.buildPrice.result = result;
		button.disabled = false;
		button.classList.toggle('hidden', result.state !== 'error' && !result.pending && !result.due);
		more.classList.toggle('hidden', result.state === 'error');
		let forBuild = this.$('#build-price-forbuild');
		forBuild.disabled = false;
		forBuild.classList.toggle('hidden', result.state === 'error' || result.basis !== 'market' || !result.buildSearches || this.buildPrice.value === null);
		if (result.state === 'error') {
			text.text = `@red Price check failed: ${result.message}`;
			note.textContent = '';
			button.textContent = 'Try again';
		} else {
			let market = result.basis === 'market';
			if (result.state === 'search') {
				text.text = '';
				note.textContent = 'Compares it with instant buyout listings: ones as good for your build, and ones better in every mod. That says what one as good costs to buy.';
				button.textContent = `Check price (up to ${plural(result.pending, 'search', 'searches')})`;
			} else {
				text.text = priceText(result);
				note.textContent = market ?
					`The price it should sell at within about a day. Instant buyout listings, ${result.verdict.closer ? 'checked' : 'market learned'} ${ageText(result.at)}.` :
					`Instant buyout listings, checked ${ageText(result.at)}. Other builds may pay more.`;
				button.textContent = result.pending ?
					`${market && !result.verdict.closer ? 'Look closer' : 'Complete the check'} (up to ${plural(result.pending, 'search', 'searches')})` :
					`Look again at ${plural(result.due, 'listing', 'listings')} seen earlier (no search)`;
			}
			let {itemClass} = this.buildPrice.item;
			let learnable = this.priceCheck.type(itemClass).market;
			// Without the market there is no sale price: its part of the card is open to say so.
			if (learnable && !market && !this.buildPrice.opened)
				more.open = this.buildPrice.opened = true;
			this.$('#build-price-learn').classList.toggle('hidden', !learnable);
			this.$('#build-price-test').classList.toggle('hidden', result.state !== 'done' || !result.build);
			this.$('#build-price-market').text = learnable ?
				marketText(this.priceCheck.marketInfo(itemClass)) :
				'What this item sells for is not priced yet: the market is only learned for rings, amulets, belts and quivers so far. The price here is what an item as good costs your build.';
			this.showFollow();
			forBuild.textContent = `What one as good costs your build (up to ${plural(result.buildSearches, 'search', 'searches')})`;
			this.$('#build-price-test').textContent =
				`Test the prices for your build on real listings (${plural(this.priceCheck.backTestSearches, 'search', 'searches')})`;
			this.$('#build-price-learn').textContent =
				`${market ? 'Learn the market again' : 'Learn the market'} (${plural(this.priceCheck.learnSearches, 'search', 'searches')})`;
		}
		this.onChange();
	}

	// the switch for following the sampled listings, with what it costs and has to show
	showFollow() {
		let itemClass = this.buildPrice?.item.itemClass;
		let learnable = !!itemClass && !!this.priceCheck.type(itemClass)?.market;
		this.$('#build-price-follow-row').classList.toggle('hidden', !learnable);
		this.$('#build-price-follow-note').classList.toggle('hidden', !learnable);
		if (learnable) {
			let info = this.priceCheck.followInfo(itemClass);
			this.$('#build-price-follow').checked = info.on;
			this.$('#build-price-follow-note').textContent = followText(info);
		}
		this.onChange();
	}

	// A card shown while the market is sampled for an earlier one says so, as a price check would
	// wait for it, and shows the item's price when the sampling is done.
	watchSampling(token, item) {
		if (this.priceCheck.running?.what !== 'learn' || !this.pricesForBuild(item))
			return;
		let wait = this.$('#build-price-wait');
		let timer;
		let tick = () => {
			if (token !== this.token)
				return clearInterval(timer);
			let running = this.priceCheck.running;
			let sampling = running?.what === 'learn';
			if (!sampling)
				clearInterval(timer);
			// what the card itself waits for, `showWaits` says
			if (token.active)
				return;
			let text = sampling ?
				`The ${running.itemClass} market is being sampled: search ${running.done + 1} of ${running.of}. Price checks wait for it.` : '';
			if (text !== wait.textContent) {
				wait.textContent = text;
				this.onChange();
			}
			if (sampling)
				return;
			if (this.buildPrice?.token === token) {
				let job = this.buildPrice;
				this.peekBuildPrice(job).then(result => this.buildPrice === job && !token.active && this.renderBuildPrice(result));
			} else
				this.showMarketPrice(token, item);
		};
		timer = setInterval(tick, 500);
		tick();
	}

	// While `promise` is pending, shows what it waits for: its turn, until `started()`, and then
	// what the trade site's rate limit holds back.
	async showWaits(job, promise, started = () => true) {
		let wait = this.$('#build-price-wait');
		let update = () => {
			let text = job.token !== this.token ? '' : started() ? this.priceCheck.waitText : aheadText(this.priceCheck.running);
			if (job.token !== this.token || text === wait.textContent)
				return;
			let resized = !text !== !wait.textContent;
			wait.textContent = text;
			if (resized)
				this.onChange();
		};
		let timer = setInterval(update, 500);
		update();
		try {
			return await promise;
		} finally {
			clearInterval(timer);
			if (job.token === this.token && wait.textContent) {
				wait.textContent = '';
				this.onChange();
			}
		}
	}

	// `forBuild` also searches for what an item as good costs the build
	async runBuildPrice(forBuild = false) {
		let job = this.buildPrice;
		if (!job)
			return;
		let note = this.$('#build-price-note');
		this.$('#build-price-button').disabled = true;
		this.$('#build-price-forbuild').disabled = true;
		let working = job.result?.state === 'done' && !job.result.pending && !forBuild ?
			'Asking the trade site about listings seen earlier…' :
			'Searching the trade site…';
		// while it waits its turn, the line below the note says what for
		let started = false;
		note.textContent = this.priceCheck.running ? '' : working;
		job.token.active = (job.token.active || 0) + 1;
		let result = await this.showWaits(job, this.priceCheck
			.check(job.item, job.value, ({done, left}) => {
				if (job.token === this.token)
					note.textContent = `Searching the trade site: search ${done + 1} of up to ${done + left}…`;
			}, {
				forBuild,
				onTurn: () => {
					started = true;
					if (job.token === this.token)
						note.textContent = working;
				},
			})
			.catch(e => ({state: 'error', message: e?.message || String(e)})), () => started);
		job.token.active--;
		// PoB may have answered meanwhile, and the card moved on to a job with its value
		if (this.buildPrice?.token === job.token)
			this.buildPrice.opened ||= job.opened;
		this.renderBuildPrice(result);
	}

	// Runs one of the jobs of the 'Price data' part, with its progress and outcome in the report.
	async runPriceData(button, start, progress, run, done) {
		let job = this.buildPrice;
		if (!job)
			return;
		let report = this.$('#build-price-report');
		// a price check would only wait for this; the card shows the price when this is done
		let buttons = [this.$('#build-price-test'), this.$('#build-price-learn'), this.$('#build-price-button'), this.$('#build-price-forbuild')];
		buttons.forEach(button => button.disabled = true);
		report.text = start;
		this.onChange();
		let started = false;
		job.token.active = (job.token.active || 0) + 1;
		let text = await this.showWaits(job, run(job, (...args) => {
			started = true;
			if (job.token === this.token)
				report.text = progress(...args);
		}).then(done, e => `@red It failed: ${e?.message || e}`), () => started);
		job.token.active--;
		if (job.token !== this.token)
			return;
		// the searches added to what is known about this item too
		this.renderBuildPrice(await this.peekBuildPrice(job));
		if (job.token !== this.token)
			return;
		buttons.forEach(button => button.disabled = false);
		report.text = text;
		this.onChange();
	}

	runBackTest() {
		return this.runPriceData(this.$('#build-price-test'), 'Testing…',
			({done, of}) => `Testing: search ${done + 1} of ${of}…`,
			(job, onProgress) => this.priceCheck.backTest(job.item.itemClass, onProgress),
			backTestText);
	}

	runLearn() {
		return this.runPriceData(this.$('#build-price-learn'), 'Sampling the market…',
			({done, of}) => `Sampling the market: search ${done + 1} of ${of}. This takes a few minutes; the price follows.`,
			(job, onProgress) => this.priceCheck.learnMarket(job.item.itemClass, onProgress),
			info => info.usable ?
				'@bold The market is learned. The price above is now what the item should sell at.' +
				(this.priceCheck.following ? '' : '\nIt goes by what is asked. Turn on following to learn what sells.') :
				info.apart ?
					`@bold The newest listings are sampled, but what is asked for them can't price this item type: for the same stats, asking prices are a factor of ${Math.round(info.spread * 10) / 10} apart.\n` +
					(this.priceCheck.following ?
						'Following is on: it will show what sells. The first look at the sample is due in about an hour.' :
						'Turn on following below: what sells will tell what an item is worth. The first look at the sample comes about an hour later.') :
					`@bold Learning the market did not work out: ${info.reason}.`);
	}
}

module.exports = ItemCard;
