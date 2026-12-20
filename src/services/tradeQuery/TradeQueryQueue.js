const Emitter = require('../../util/Emitter');
const TradeQuery = require('./TradeQuery');

class TradeQueryQueue extends Emitter {
	activeTradeQuerySet = [];
	#lastStatus = JSON.stringify({text: '', state: ''});

	constructor() {
		super();
		// keeps the countdown of a rate limit wait moving; such a wait starts without any progress
		setInterval(() => this.updateStatus(), 1000);
	}

	addQueries(tradeQueries) {
		tradeQueries.forEach(tradeQuery => {
			tradeQuery.itemStream.forEach(items => {
				if (this.activeTradeQuerySet.includes(tradeQuery))
					this.emit('items', items);
			});
			tradeQuery.progressStream.forEach(progress => {
				console.debug('TradeQueryQueue progress', progress);
				this.updateProgress();
				this.updateStatus();
			});
			tradeQuery.errorStream.forEach(error => this.emit('error', error));
			tradeQuery.start();
		});
	}

	setActiveTradeQueries(tradeQueries) {
		this.activeTradeQuerySet = tradeQueries;
		this.updateStatus();
	}

	get activeTradeQueriesItems() {
		return this.activeTradeQuerySet.map(tradeQuery => tradeQuery.itemStream.written).flat(2);
	}

	updateProgress() {
		let progresses = this.activeTradeQuerySet
			.map(tradeQuery => tradeQuery.progressStream)
			.map(progressStream => progressStream.written)
			.flat();
		let queriesComplete = progresses.reduce((sum, progress) => sum + progress.queriesComplete, 0);
		let queriesTotal = progresses.reduce((sum, progress) => sum + progress.queriesTotal, 0) || 1;
		let itemCount = progresses.reduce((sum, progress) => sum + progress.itemCount, 0);
		this.emit('progress', {ratio: queriesComplete / queriesTotal, itemCount});
	}

	// emits 'status' with {text, state} when what the active queries are doing has changed; state is
	// '', 'busy' or 'invalid'
	updateStatus() {
		let status = this.status;
		let statusString = JSON.stringify(status);
		if (statusString === this.#lastStatus)
			return;
		this.#lastStatus = statusString;
		this.emit('status', status);
	}

	get status() {
		let tradeQueries = this.activeTradeQuerySet || [];
		if (!tradeQueries.length)
			return {text: '', state: ''};

		let sum = key => tradeQueries.reduce((sum, tradeQuery) => sum + tradeQuery.status[key], 0);
		let searchesStarted = sum('searchesStarted');
		let searchesAnswered = sum('searchesAnswered');
		let searchesFailed = sum('searchesFailed');
		let listingsExpected = sum('listingsExpected');
		let listingsReceived = sum('listingsReceived');
		let listingsFailed = sum('listingsFailed');
		let errors = tradeQueries.flatMap(tradeQuery => tradeQuery.status.errors);
		let stopped = tradeQueries.some(tradeQuery => tradeQuery.stopObj.stop);
		let finished = tradeQueries.every(tradeQuery => tradeQuery.status.finishedAt);

		let counts = [];
		if (searchesStarted)
			counts.push(`${searchesAnswered} of ${searchesStarted} search requests answered`);
		if (searchesFailed && !stopped)
			counts.push(`${searchesFailed} failed`);
		if (listingsExpected)
			counts.push(`${listingsReceived} of ${listingsExpected} listings loaded`);
		else if (finished && searchesAnswered && !stopped)
			counts.push('the trade site found no listings');
		if (listingsFailed && !stopped)
			counts.push(`${listingsFailed} not loaded`);
		let countsText = counts.length ? `: ${counts.join(', ')}.` : '.';

		let sentences = [];
		if (stopped)
			sentences.push(`Stopped${countsText}`);
		else if (finished) {
			let finishedAt = Math.max(...tradeQueries.map(tradeQuery => tradeQuery.status.finishedAt));
			sentences.push(`Finished at ${new Date(finishedAt).toLocaleTimeString()}${countsText}`);
		} else {
			sentences.push(counts.length ? `Searching${countsText}` : 'Preparing the search.');
			let searchesPending = searchesStarted - searchesAnswered - searchesFailed;
			let listingsPending = listingsExpected - listingsReceived - listingsFailed;
			sentences.push(
				TradeQueryQueue.#waitText(searchesPending, TradeQuery.searcher.rateLimitWait, 'searches') ||
				TradeQueryQueue.#waitText(listingsPending, TradeQuery.itemGetter.rateLimitWait, 'listing requests'));
		}
		if (errors.length)
			sentences.push(`Error: ${errors[errors.length - 1]}${
				errors.length > 1 ? ` (and ${errors.length - 1} more)` : ''}`);

		return {
			text: sentences.filter(sentence => sentence).join(' '),
			state: errors.length || searchesFailed && !stopped ? 'invalid' : finished || stopped ? '' : 'busy',
		};
	}

	static #waitText(pending, rateLimitWait, requests) {
		let remaining = rateLimitWait.until - Date.now();
		// the usual half second between requests isn't worth a mention
		if (!pending || remaining < 1500)
			return '';
		let seconds = Math.ceil(remaining / 1000);
		let duration = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
		return rateLimitWait.restricted ?
			`The trade site is refusing ${requests} from this connection for another ${duration}.` :
			`Next request in ${duration}, to stay under the trade site's rate limit.`;
	}
}

module.exports = TradeQueryQueue;
