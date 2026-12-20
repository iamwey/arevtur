// Reads the item text Path of Exile 2 puts on the clipboard with Ctrl+C, or with Ctrl+Alt+C,
// which adds a line like `{ Prefix Modifier "Hale" (Tier: 3) — Life }` above each mod and the
// roll range after each value, e.g. `+85(80-89) to maximum Life`.
// Has no dependencies, so that it can be used outside this app too.

const SEPARATOR = '--------';
const MARKERS = ['scourge', 'enchant', 'implicit', 'fractured', 'crafted', 'rune', 'added rune', 'desecrated'];
const MARKER_REGEX = new RegExp(` \\((${MARKERS.join('|')})\\)$`);
const UNSCALABLE_REGEX = / \u2014 Unscalable Value$/;
// a rolled value followed by its range: 85(80-89), 4.4(3.81-4.4), 14(15-10)
const RANGE_REGEX = /([+-]?\d+(?:\.\d+)?)\((-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)\)/g;
const FLAG_LINES = {
	'Corrupted': 'corrupted',
	'Twice Corrupted': 'corrupted',
	'Mirrored': 'mirrored',
	'Fractured Item': 'fracturedItem',
};
// [prefixes, suffixes] an item can hold
const AFFIX_LIMITS = {Rare: [3, 3], Magic: [1, 1], Normal: [0, 0]};
// assumed: rare jewels hold 2 and 2
const JEWEL_AFFIX_LIMITS = {Rare: [2, 2], Magic: [1, 1], Normal: [0, 0]};

let isHeader = line => line[0] === '{' && line[line.length - 1] === '}';

// `{ Fractured Suffix Modifier "of the Ice" (Tier: 2) — Elemental, Cold, Resistance }`
let parseHeader = line => {
	let [modText, tagsText = ''] = line.slice(1, -1).split('\u2014').map(part => part.trim());
	let words = modText
		.replace(/"[^"]*"/, '')
		.replace(/\([^)]*\)/, '')
		.toLowerCase()
		.split(/\s+/)
		.filter(word => word);
	let tier = modText.match(/\((?:Tier|Rank): (\d+)\)/);
	return {
		kind: ['prefix', 'suffix', 'implicit', 'unique', 'enchant'].find(kind => words.includes(kind)) || 'other',
		flags: ['fractured', 'desecrated', 'crafted', 'corrupted'].filter(flag => words.includes(flag)),
		name: modText.match(/"([^"]*)"/)?.[1] || '',
		tier: tier ? Number(tier[1]) : null,
		tags: tagsText ? tagsText.split(',').map(tag => tag.trim()).filter(tag => tag) : [],
		lines: [],
	};
};

// `+85(80-89) to maximum Life (fractured)` -> {text: '+85 to maximum Life', values, marker}
let parseStatLine = line => {
	line = line.replace(UNSCALABLE_REGEX, '');
	let marker = line.match(MARKER_REGEX)?.[1] || null;
	let values = [];
	let text = line
		.replace(MARKER_REGEX, '')
		.replace(UNSCALABLE_REGEX, '')
		.replace(RANGE_REGEX, (_, value, min, max) => {
			values.push({value: Number(value), min: Number(min), max: Number(max)});
			return value;
		});
	return {text, values, marker};
};

let applyMarker = (mod, marker) => {
	if (['fractured', 'desecrated', 'crafted'].includes(marker) && !mod.flags.includes(marker))
		mod.flags.push(marker);
	if (mod.kind !== 'other' && mod.kind !== 'explicit')
		return;
	if (marker === 'implicit' || marker === 'enchant')
		mod.kind = marker;
	if (marker === 'rune' || marker === 'added rune')
		mod.kind = 'rune';
};

// The text as plain Ctrl+C would have copied it; what PoB and the trade search understand.
let toPlainText = text => String(text)
	.split(/\r?\n/)
	.filter(line => !isHeader(line.trim()))
	.map(line => line.replace(UNSCALABLE_REGEX, '').replace(RANGE_REGEX, '$1'))
	.join('\n');

// Returns null if `text` isn't an item's text.
let read = text => {
	if (typeof text !== 'string')
		return null;
	let lines = text.split(/\r?\n/).map(line => line.trim());
	while (lines.length && !lines[0])
		lines.shift();
	if (!/^Item Class: ./.test(lines[0] || ''))
		return null;

	let sections = [[]];
	lines.forEach(line => {
		if (line === SEPARATOR)
			sections.push([]);
		else if (line)
			sections[sections.length - 1].push(line);
	});
	sections = sections.filter(section => section.length);

	let plate = sections[0];
	let rarityLine = plate.find(line => line.startsWith('Rarity: '));
	let names = plate.slice(1).filter(line => line !== rarityLine);
	let item = {
		itemClass: plate[0].slice('Item Class: '.length),
		rarity: rarityLine ? rarityLine.slice('Rarity: '.length) : '',
		name: names[0] || '',
		// magic and normal items have 1 line for both
		base: names[1] || names[0] || '',
		itemLevel: null,
		quality: null,
		sockets: 0,
		requires: '',
		note: '',
		corrupted: false,
		mirrored: false,
		unidentified: false,
		fracturedItem: false,
		// [{name, value}], e.g. Armour, Physical Damage
		properties: [],
		// [{kind, flags, name, tier, tags, lines: [{text, values: [{value, min, max}], marker}]}]
		// kind is prefix, suffix, implicit, unique, enchant, rune, or explicit when the text doesn't say
		mods: [],
		// lines after the mods that aren't mods, e.g. a unique's flavour text
		other: [],
		// whether the text has the Ctrl+Alt+C details
		advanced: lines.some(isHeader),
	};

	let headerlessMod = line => {
		let stat = parseStatLine(line);
		let mod = {kind: 'explicit', flags: [], name: '', tier: null, tags: [], lines: [stat]};
		applyMarker(mod, stat.marker);
		return mod;
	};

	let seenItemLevel = false;
	// [{at: index in item.mods, lines}]
	let proseSections = [];
	sections.slice(1).forEach(section => {
		let mod = null;
		// A block of text without numbers: a unique's flavour text, or mods like 'Cannot be Frozen'.
		let prose = !section.some(line => isHeader(line) || MARKER_REGEX.test(line) || /\d/.test(line) || FLAG_LINES[line]);
		if (prose && seenItemLevel && !item.advanced) {
			proseSections.push({at: item.mods.length, lines: section});
			return;
		}
		section.forEach(line => {
			let match;
			if (isHeader(line)) {
				mod = parseHeader(line);
				item.mods.push(mod);
			} else if (mod) {
				let stat = parseStatLine(line);
				mod.lines.push(stat);
				applyMarker(mod, stat.marker);
			} else if ((match = line.match(/^Item Level: (\d+)/))) {
				item.itemLevel = Number(match[1]);
				seenItemLevel = true;
			} else if ((match = line.match(/^Quality: \+?(\d+)%/)))
				item.quality = Number(match[1]);
			else if ((match = line.match(/^Sockets: (.*)/)))
				item.sockets = match[1].split(/\s+/).filter(socket => socket).length;
			else if ((match = line.match(/^Requires:? (.+)/)))
				item.requires = match[1];
			else if ((match = line.match(/^Note: (.*)/)))
				item.note = match[1];
			else if (FLAG_LINES[line])
				item[FLAG_LINES[line]] = true;
			else if (/^Unidentified/.test(line))
				item.unidentified = true;
			else if ((match = line.match(/^([A-Z][A-Za-z' ]*): (.+)/)) && match[1] !== 'Grants Skill')
				// e.g. Armour, Physical Damage, Talisman Tier
				item.properties.push({name: match[1], value: match[2]});
			else if (!seenItemLevel) {
				// e.g. the 'Requirements:' heading, a currency item's description
			} else if (prose || item.advanced && !MARKER_REGEX.test(line))
				item.other.push(line);
			else
				// a mod without a header: every mod of a plain copy, and e.g. rune mods of a detailed one
				item.mods.push(headerlessMod(line));
		});
	});

	// A plain copy doesn't tell a unique's flavour text from mods without numbers. The flavour
	// text comes last; other items have none.
	if (item.rarity === 'Unique' && proseSections.length)
		item.other.push(...proseSections.pop().lines);
	proseSections.reverse().forEach(({at, lines}) =>
		item.mods.splice(at, 0, ...lines.map(headerlessMod)));

	let limits = (/Jewel/.test(item.itemClass) ? JEWEL_AFFIX_LIMITS : AFFIX_LIMITS)[item.rarity];
	item.prefixes = item.mods.filter(mod => mod.kind === 'prefix').length;
	item.suffixes = item.mods.filter(mod => mod.kind === 'suffix').length;
	// a plain copy doesn't say which mods are prefixes
	item.affixesKnown = item.advanced && !!limits;
	item.maxPrefixes = limits ? limits[0] : null;
	item.maxSuffixes = limits ? limits[1] : null;
	item.openPrefixes = item.affixesKnown ? Math.max(0, limits[0] - item.prefixes) : null;
	item.openSuffixes = item.affixesKnown ? Math.max(0, limits[1] - item.suffixes) : null;
	item.modifiable = !item.corrupted && !item.mirrored;
	return item;
};

module.exports = {read, toPlainText};
