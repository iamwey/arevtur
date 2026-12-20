// Gives the isolated copy its settings for the next suite: one of the files in fixtures, with the
// PoB folder and the build that prepare.js was told. Price data left by an earlier suite is removed.
// usage: node test/e2e/use-config.js <copy folder> <config or config-premigration>
const fs = require('fs');
const path = require('path');

const [copy, name] = process.argv.slice(2);
let config = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', `${name}.json`), 'utf8'));
let paths = JSON.parse(fs.readFileSync(path.join(copy, 'paths.json'), 'utf8'));
Object.assign(config.buildParams, paths);
// the suites never log in
config.sessionId = '';
let folder = path.join(copy, 'appdata', 'arevtur', 'Config');
fs.mkdirSync(folder, {recursive: true});
fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify(config));
['priceCurves.json', 'priceListings.json', 'priceBackTest.json'].forEach(file =>
	fs.rmSync(path.join(folder, file), {force: true}));
