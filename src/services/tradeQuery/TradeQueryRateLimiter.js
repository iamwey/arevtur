const {sleep} = require('../../util/util');

class TradeQueryRateLimiter {
	#nextReady = 0;
	#responseTimes = [];
	// for showing the user what a search is waiting for
	waitingUntil = 0;
	restricted = false;

	#calculateRateLimitRuleDelay(ruleStr, stateStr) {
		let rule = ruleStr.split(':');
		let state = stateStr.split(':');

		let now = Date.now();
		let maxHits = Number(rule[0]);
		let hits = Number(state[0]);
		let period = Number(rule[1]) * 1000;
		let timeout = Number(state[2]) * 1000;
		let periodResponses = this.#responseTimes.filter(r => now - r < period);

		if (timeout > 0)
			return timeout + 5000;

		if (periodResponses.length < hits)
			this.#responseTimes.push(...Array(hits - periodResponses.length).fill(now));

		let remaining = maxHits - hits;
		if (remaining > 1)
			return 500;

		return period - (periodResponses[0] ? now - periodResponses[0] : 0) + 1000;
	}

	static #extractRateLimitHeaders(headers) {
		// A header that is absent has no rules, e.g. the account's without a log in. An empty rule
		// would turn the delay into NaN, which is no delay at all.
		let list = name => (headers[name] || '').split(',').filter(value => value);
		let rules = [
			...list('x-rate-limit-account'),
			...list('x-rate-limit-ip'),
		];
		let states = [
			...list('x-rate-limit-account-state'),
			...list('x-rate-limit-ip-state'),
		];
		return {rules, states};
	}

	#calculateRateLimitHeaderDelays({rules, states}) {
		return rules.map((rule, i) => this.#calculateRateLimitRuleDelay(rule, states[i] || '0:0:0'));
	}

	async waitRateLimitDelay() {
		if (this.#nextReady === Infinity)
			console.error('TradeQueryRateLimiter waitRateLimitDelay() called while active request');
		let delay = this.#nextReady - Date.now();
		this.#nextReady = Infinity;
		if (delay > 0) {
			this.waitingUntil = Date.now() + delay;
			await sleep(delay);
			this.waitingUntil = 0;
		}
	}

	handleResponseHeaders(nodeFetchResponse) {
		if (this.#nextReady !== Infinity)
			console.error('TradeQueryRateLimiter handleResponseHeaders() called without active request');
		let now = Date.now();
		this.#responseTimes.push(now);
		this.#responseTimes = this.#responseTimes.filter(r => now - r <= 300 * 1000);
		let headers = Object.fromEntries(nodeFetchResponse.headers);
		let rateLimitHeaders = TradeQueryRateLimiter.#extractRateLimitHeaders(headers);
		let delays = this.#calculateRateLimitHeaderDelays(rateLimitHeaders);
		// a refusal can come with nothing but the time to wait
		let retryAfter = Number(headers['retry-after']) * 1000 || 0;
		if (retryAfter > 0)
			delays.push(retryAfter + 5000);
		// the trade site is refusing requests for a while, as opposed to a limit that is merely close
		this.restricted = retryAfter > 0 ||
			rateLimitHeaders.states.some(state => Number(state.split(':')[2]) > 0);
		let delay = Math.max(500, ...delays.filter(delay => !isNaN(delay)));
		this.#nextReady = Date.now() + delay;
	}

	cancel() {
		if (this.#nextReady !== Infinity)
			console.error('TradeQueryRateLimiter cancel() called without active request');
		this.#nextReady = 0;
	}
}

module.exports = TradeQueryRateLimiter;
