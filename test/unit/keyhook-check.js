// Feeds made-up key events to the app's real key hook class (no PowerShell hook is started) to see which of the
// popup's shortcuts fire. Needs the app's dependencies (npm ci); without them it is skipped.
// usage: node test/unit/keyhook-check.js
let KeyHookWindows;
try {
	KeyHookWindows = require('js-desktop-base/src/base/osScripts/keyHook/KeyHookWindows.js');
} catch (e) {
	console.log('skipped: js-desktop-base is not installed (npm ci)');
	process.exit(0);
}
// same class, but with a stand-in for the PowerShell process
class FakeHook extends KeyHookWindows {
	async spawnProcess() { return {stdout: {on: () => 0}, stderr: {on: () => 0}, on: () => 0}; }
}
let passed = 0, failed = 0;
const check = (name, ok, detail = '') => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`); };
const run = events => {
	let hook = new FakeHook();
	let fired = [];
	// as the popup registers them
	hook.addShortcut('{ctrl}{shift}', 'h', () => fired.push('hideout'));
	hook.addShortcut('{ctrl}', 'c', () => fired.push('ctrl+c'));
	hook.addShortcut('{ctrl}{alt}', 'c', () => fired.push('ctrl+alt+c'));
	// the hook script prints "<key code> <message> " per key event: 256 key down, 257 key up, 260/261 the same with Alt held
	events.forEach(line => hook.listener({out: line + ' \n'}));
	return fired.join(',');
};
const CTRL = 162, ALT = 164, RALT = 165, RCTRL = 163, C = 67, SHIFT = 160, H = 72;
check('Ctrl+C fires only the plain copy', run([`${CTRL} 256`, `${C} 256`, `${C} 257`, `${CTRL} 257`]) === 'ctrl+c', run([`${CTRL} 256`, `${C} 256`, `${C} 257`, `${CTRL} 257`]));
check('Ctrl+Alt+C fires only the detailed copy', run([`${CTRL} 256`, `${ALT} 260`, `${C} 260`, `${C} 261`, `${ALT} 257`, `${CTRL} 257`]) === 'ctrl+alt+c', run([`${CTRL} 256`, `${ALT} 260`, `${C} 260`, `${C} 261`, `${ALT} 257`, `${CTRL} 257`]));
check('Alt first, then Ctrl, then C: the detailed copy', run([`${ALT} 260`, `${CTRL} 260`, `${C} 256`]) === 'ctrl+alt+c', run([`${ALT} 260`, `${CTRL} 260`, `${C} 256`]));
check('right Ctrl and right Alt work too', run([`${RCTRL} 256`, `${RALT} 260`, `${C} 256`]) === 'ctrl+alt+c', run([`${RCTRL} 256`, `${RALT} 260`, `${C} 256`]));
check('holding C does not fire again', run([`${CTRL} 256`, `${ALT} 260`, `${C} 256`, `${C} 256`, `${C} 256`]) === 'ctrl+alt+c', run([`${CTRL} 256`, `${ALT} 260`, `${C} 256`, `${C} 256`, `${C} 256`]));
check('after Ctrl+Alt+C, a plain Ctrl+C fires the plain copy', run([`${CTRL} 256`, `${ALT} 260`, `${C} 256`, `${C} 257`, `${ALT} 257`, `${C} 256`]) === 'ctrl+alt+c,ctrl+c', run([`${CTRL} 256`, `${ALT} 260`, `${C} 256`, `${C} 257`, `${ALT} 257`, `${C} 256`]));
check('Alt+C alone fires nothing', run([`${ALT} 260`, `${C} 260`]) === '', run([`${ALT} 260`, `${C} 260`]));
check('Ctrl+Shift+C fires nothing', run([`${CTRL} 256`, `${SHIFT} 256`, `${C} 256`]) === '', run([`${CTRL} 256`, `${SHIFT} 256`, `${C} 256`]));
check('Ctrl+Shift+H still fires the hideout macro', run([`${CTRL} 256`, `${SHIFT} 256`, `${H} 256`]) === 'hideout', run([`${CTRL} 256`, `${SHIFT} 256`, `${H} 256`]));
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
