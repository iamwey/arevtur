// Runs every check in this folder, each in its own process, and prints one line per check.
// They load the app's modules directly and need neither Electron nor the trade site.
// usage: node test/unit/run.js   (or: npm test)
const {spawnSync} = require('child_process');
const fs = require('fs');
const path = require('path');

let failed = 0;
fs.readdirSync(__dirname)
	.filter(file => file.endsWith('-check.js'))
	.sort()
	.forEach(file => {
		let run = spawnSync(process.execPath, [path.join(__dirname, file)], {encoding: 'utf8'});
		let lines = (run.stdout || '').trim().split(/\r?\n/);
		console.log(`${run.status === 0 ? 'ok  ' : 'FAIL'}  ${file.padEnd(26)} ${lines[lines.length - 1] || ''}`);
		if (run.status === 0)
			return;
		failed++;
		lines.filter(line => line.startsWith('FAIL')).forEach(line => console.log(`      ${line}`));
		if (run.stderr)
			console.log(run.stderr.trim().split(/\r?\n/).map(line => `      ${line}`).join('\n'));
	});
process.exit(failed ? 1 : 0);
