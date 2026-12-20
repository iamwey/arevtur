// Makes, or brings up to date, the isolated copy of Arevtur that the suites in this folder drive.
//
// The copy is an installed Arevtur (for Electron and the dependencies) with this repository's
// `src` put in, changed in a few places so that it can run next to the real app without getting
// in its way: its own settings and profile folders, windows far off screen that never take the
// focus, no tray icon, no update check, no analytics. The item card's window starts on a blank
// page with overlay/testStubs.js loaded first, which stands in for the keyboard hook, the
// clipboard, the key sender and the network.
//
// usage: node test/e2e/prepare.js <installed Arevtur folder> <PoB folder> <PoB build file> [copy folder]
//   The copy folder defaults to the environment variable AREVTUR_TEST_COPY, else to .copy here.
const fs = require('fs');
const path = require('path');

const [installed, pobPath, buildPath, copyArg] = process.argv.slice(2);
if (!installed || !pobPath || !buildPath) {
	console.error('usage: node test/e2e/prepare.js <installed Arevtur folder> <PoB folder> <PoB build file> [copy folder]');
	process.exit(1);
}
const repo = path.resolve(__dirname, '..', '..');
const copy = path.resolve(copyArg || process.env.AREVTUR_TEST_COPY || path.join(__dirname, '.copy'));
const app = path.join(copy, 'app');
const src = path.join(app, 'resources', 'app', 'src');

if (!fs.existsSync(path.join(app, 'resources', 'app', 'package.json'))) {
	if (!fs.existsSync(path.join(installed, 'resources', 'app', 'package.json')))
		throw new Error(`'${installed}' is not an installed Arevtur: it has no resources/app/package.json`);
	console.log(`copying ${installed} to ${app}`);
	fs.cpSync(installed, app, {recursive: true});
}
fs.rmSync(src, {recursive: true, force: true});
fs.cpSync(path.join(repo, 'src'), src, {recursive: true});

// Replaces `old` with `replacement` in a file of the copy's src. Each `old` must be there exactly
// once, so that a change of the app that this does not fit is noticed here and not in a test.
let edit = (file, pairs) => {
	let full = path.join(src, file);
	let text = fs.readFileSync(full, 'utf8');
	let windows = text.includes('\r\n');
	text = text.replace(/\r\n/g, '\n');
	pairs.forEach(([old, replacement]) => {
		let count = text.split(old).length - 1;
		if (count !== 1)
			throw new Error(`${file}: expected once, found ${count} times: ${old.slice(0, 80)}`);
		text = text.replace(old, () => replacement);
	});
	fs.writeFileSync(full, windows ? text.replace(/\n/g, '\r\n') : text);
};

// its own profile folder; no update check; no tray icon
edit('main.js', [
	["const {app, ipcMain, dialog} = require('electron');\n",
		"const {app, ipcMain, dialog} = require('electron');\napp.setPath('userData', process.env.AREVTUR_TEST_PROFILE);\n"],
	["\trequire('./updateCheck/updateCheck'),\n", ''],
	['TrayHelper.createExitTray(iconPath,', '(() => 0)(iconPath,'],
]);
// the main window: off screen, and it never takes the focus
edit('arevtur/arevtur.js', [
	["let windowWrapper = new ElectronWindow('Arevtur', path.resolve(__dirname, 'arevtur.html'), 10000, 10000, true);\nwindowWrapper.showView();",
		"let windowWrapper = new ElectronWindow('Arevtur', path.resolve(__dirname, 'arevtur.html'), 1500, 1000, true, {x: 0, y: -6000, skipTaskbar: true, focusable: false});\nwindowWrapper.window.then(w => w.showInactive());"],
]);
// nothing is sent to analytics
edit('services/googleAnalytics/googleAnalyticsForMain.js', [
	['\tasync emit(eventName, eventParams = undefined) {\n', '\tasync emit(eventName, eventParams = undefined) {\n\t\treturn;\n'],
]);
// the trade site's log in window: off screen, and it never takes the focus
edit('services/tradeSite/tradeSiteForMain.js', [
	['\t\t\tthis.#logInWindow.show();\n\t\t\tthis.#logInWindow.focus();\n', ''],
	['\t\t\theight: 900,\n', '\t\t\theight: 900,\n\t\t\tx: 0, y: -6000, skipTaskbar: true, focusable: false, show: false,\n'],
	['\t\twindow.setMenu(null);\n', '\t\twindow.setMenu(null);\n\t\twindow.showInactive();\n'],
]);
// the item card's window: starts on a blank page with the stand-ins loaded first; a made-up mouse
// position and display far above the screen, and a way for a test to ask where the window is
edit('keySnippet/keySnippet.js', [
	["'keySnippet.html'", "'blank.html'"],
	['\t\tbackgroundThrottling: false,\n', "\t\tbackgroundThrottling: false,\n\t\tpreload: path.resolve(__dirname, 'testStubs.js'),\n"],
	['module.exports = windowWrapper;', `// test copy only
let testCursor = {x: 300, y: -5800};
const TEST_AREA = {x: 0, y: -6000, width: 1600, height: 900};
windowWrapper.placement = {cursor: () => testCursor, area: () => TEST_AREA};
ipcMain.handle('test-key-snippet', async (event, cursor) => {
	let window = await windowWrapper.window;
	if (cursor)
		testCursor = cursor;
	return {bounds: window.getBounds(), visible: window.isVisible(), focused: window.isFocused(), focusable: window.isFocusable(), onTop: window.isAlwaysOnTop(), area: TEST_AREA};
});

module.exports = windowWrapper;`],
]);
['testStubs.js', 'blank.html'].forEach(file =>
	fs.copyFileSync(path.join(__dirname, 'overlay', file), path.join(src, 'keySnippet', file)));

// where PoB and the build are, for use-config.js
fs.writeFileSync(path.join(copy, 'paths.json'), JSON.stringify({pobPath: path.resolve(pobPath), buildPath: path.resolve(buildPath)}, null, '\t'));
console.log(`test copy ready: ${copy}`);
