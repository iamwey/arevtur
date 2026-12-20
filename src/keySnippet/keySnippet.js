const {ipcMain, screen} = require('electron');
const path = require('path');
const ElectronWindow = require('../services/ElectronWindow');

const WIDTH = 420;
const MIN_HEIGHT = 60;
const CURSOR_GAP = 12;

// the item card shown over the game, see keySnippet.html
let windowWrapper = new ElectronWindow('', path.resolve(__dirname, 'keySnippet.html'), WIDTH, 400, false, {
	frame: false,
	thickFrame: false,
	alwaysOnTop: true,
	skipTaskbar: true,
	// clicking the card doesn't take the keyboard away from the game
	focusable: false,
	webPreferences: {
		nodeIntegration: true,
		contextIsolation: false,
		backgroundThrottling: false,
	},
});

windowWrapper.window.then(window => window.setAlwaysOnTop(true, 'screen-saver'));

// where the mouse is, and the usable area of the display a point is on
windowWrapper.placement = {
	cursor: () => screen.getCursorScreenPoint(),
	area: point => screen.getDisplayNearestPoint(point).workArea,
};

// Sizes the card to its contents and keeps it on its display; `atCursor` first moves it next
// to the mouse.
let place = (window, contentHeight, atCursor) => {
	let {x, y} = atCursor ? windowWrapper.placement.cursor() : window.getBounds();
	let area = windowWrapper.placement.area({x, y});
	if (atCursor) {
		x += CURSOR_GAP;
		y += CURSOR_GAP;
	}
	let height = Math.round(Math.max(MIN_HEIGHT, Math.min(Number(contentHeight) || 200, area.height * .8)));
	x = Math.round(Math.max(area.x, Math.min(x, area.x + area.width - WIDTH)));
	y = Math.round(Math.max(area.y, Math.min(y, area.y + area.height - height)));
	window.setBounds({x, y, width: WIDTH, height});
};

ipcMain.handle('key-snippet', async (event, arg, contentHeight) => {
	console.debug('keySnippet received ipc:', arg, contentHeight);
	let window = await windowWrapper.window;
	switch (arg) {
		case 'show':
			place(window, contentHeight, true);
			// shown without taking the keyboard away from the game
			window.showInactive();
			break;
		case 'resize':
			if (window.isVisible())
				place(window, contentHeight, false);
			break;
		case 'close':
			window.hide();
			break;
		default:
			console.error('Unknown window message:', arg);
	}
});

module.exports = windowWrapper;
