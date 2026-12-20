// What the rate limiter decides to wait after one answer of the trade site. Sends nothing.
// usage: node test/unit/limiter-check.js
// the limiter's helpers load Electron, which a plain node process does not have
const Module = require('module');
const load = Module._load;
Module._load = (request, ...rest) => request === 'electron' ? {} : load(request, ...rest);
const Limiter = require('../../src/services/tradeQuery/TradeQueryRateLimiter');
let passed = 0, failed = 0;
let check = (name, ok, detail = '') => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + detail}`); };

// [what the answer is, its headers, how long the next request waits in ms, whether the site is refusing requests]
let cases = [
	['no log in, far from the limit', {'x-rate-limit-ip': '5:10:60,15:60:300,30:300:1800', 'x-rate-limit-ip-state': '1:10:0,1:60:0,7:300:0'}, 500, false],
	['no log in, locked for 1800 s', {'x-rate-limit-ip': '5:10:60,15:60:300,30:300:1800', 'x-rate-limit-ip-state': '1:10:0,12:60:0,43:300:1800', 'retry-after': '1800'}, 1805000, true],
	['logged in, far from the limit', {'x-rate-limit-account': '60:300:1800', 'x-rate-limit-account-state': '3:300:0', 'x-rate-limit-ip': '5:10:60', 'x-rate-limit-ip-state': '1:10:0'}, 500, false],
	['logged in, locked for 1797 s', {'x-rate-limit-account': '60:300:1800', 'x-rate-limit-account-state': '3:300:0', 'x-rate-limit-ip': '30:300:1800', 'x-rate-limit-ip-state': '43:300:1797'}, 1802000, true],
	// without limit headers the delay used to come out as NaN, which is no delay at all
	['no limit headers, retry-after 435', {'retry-after': '435'}, 440000, true],
	['no headers at all', {}, 500, false],
	['one request left in 10 s', {'x-rate-limit-ip': '5:10:60', 'x-rate-limit-ip-state': '4:10:0'}, 11000, false],
];

(async () => {
	for (let [name, headers, wait, restricted] of cases) {
		let limiter = new Limiter();
		await limiter.waitRateLimitDelay();
		limiter.handleResponseHeaders({headers: Object.entries(headers)});
		// see how long it would sleep, without sleeping
		let slept = 0;
		let realSetTimeout = global.setTimeout;
		global.setTimeout = (handler, ms) => {
			slept = Math.round(ms);
			return realSetTimeout(handler, 0);
		};
		await limiter.waitRateLimitDelay();
		global.setTimeout = realSetTimeout;
		// the wait is counted from the answer, so a few ms of it may have passed
		check(name, Math.abs(slept - wait) <= 50 && limiter.restricted === restricted, `waits ${slept} ms, restricted ${limiter.restricted}`);
	}
	console.log(`\n${passed} passed, ${failed} failed`);
	process.exit(failed ? 1 : 0);
})();
