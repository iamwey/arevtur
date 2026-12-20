// Turns an item's mods into the trade site's stats, for a copied item (from its text) and for a
// listing (from the trade site's data), and compares items stat by stat.
//
// A trade site stat id looks like 'explicit.stat_3299347043': the number names the stat, the
// word says where on the item it sits. Here a stat is its number alone, called its hash, so
// that the same mod counts the same whether it is explicit, fractured or desecrated.
//
// Has no dependencies, so that it can be used outside this app too.

// where an item's own mods sit; rune mods are kept apart, as the buyer can replace them
const OWN_SOURCES = ['explicit', 'fractured', 'desecrated', 'crafted', 'implicit', 'enchant'];
const RUNE_SOURCES = ['augment', 'rune'];
// the sources a search has to ask for, by what kind of mod the copied item has
const SEARCH_SOURCES = {
	explicit: ['explicit', 'fractured', 'desecrated', 'crafted'],
	implicit: ['implicit'],
	enchant: ['enchant'],
};
// mod lists of a listing and the source each stands for
const LISTING_LISTS = [
	['explicitMods', 'explicit'],
	['fracturedMods', 'fractured'],
	['desecratedMods', 'desecrated'],
	['craftedMods', 'crafted'],
	['implicitMods', 'implicit'],
	['enchantMods', 'enchant'],
	['runeMods', 'rune'],
];
// Item classes whose defence mods apply to the item itself; the trade site lists those stats
// a second time, marked '(Local)'.
const ARMOUR_CLASSES = ['Body Armours', 'Helmets', 'Gloves', 'Boots', 'Shields', 'Bucklers', 'Foci'];
// the same for attack mods
const MARTIAL_CLASSES = ['Bows', 'Crossbows', 'Quarterstaves', 'Spears', 'Flails', 'One Hand Maces', 'Two Hand Maces',
	'One Hand Swords', 'Two Hand Swords', 'One Hand Axes', 'Two Hand Axes', 'Daggers', 'Claws'];
// Stats that most buyers take one for the other: [name, pseudo stat id of the trade site that
// adds them up, [[text of a stat in it, how often it counts]]].
const POOLS = [
	['elemental resistance', 'pseudo.pseudo_total_elemental_resistance', [
		['#% to Fire Resistance', 1],
		['#% to Cold Resistance', 1],
		['#% to Lightning Resistance', 1],
		['#% to all Elemental Resistances', 3],
	]],
];

const NUMBER = /[+-]?\d+(?:\.\d+)?/g;

// '[Resistances|Fire Resistance]' -> 'Fire Resistance', '[Cold]' -> 'Cold'
let plain = text => String(text).replace(/\[([^\]|]*)(?:\|([^\]]*))?\]/g, (_, tag, shown) => shown ?? tag);

// What a mod line and the trade site's name of its stat have in common:
// '+92 to maximum Life' and '# to maximum Life (Local)' -> '# to maximum life'
let key = text => plain(text)
	.replace(/ \(Local\)$/, '')
	.replace(NUMBER, '#')
	.replace(/\s+/g, ' ')
	.trim()
	.toLowerCase();

// The value the trade site searches a mod line by: its number, or the average of its numbers
// ('Adds 5 to 9 Fire Damage' is 7). A line without a number counts as 1.
let valueOf = text => {
	let numbers = (plain(text).match(NUMBER) || []).map(Number);
	return numbers.length ? numbers.reduce((sum, number) => sum + number, 0) / numbers.length : 1;
};

// `properties` is the trade site's stat list, [{id, originalText, type}]. The index finds a
// stat by a mod line's text.
let makeIndex = properties => {
	let index = {
		// key -> [{hash, local}]
		byKey: new Map(),
		// hash -> the sources the trade site has an id for
		sources: new Map(),
		// hash -> the stat's name
		texts: new Map(),
		pools: [],
	};
	properties.forEach(({id, originalText, type}) => {
		let match = /^(\w+)\.stat_(\d+)$/.exec(id || '');
		if (!match || !OWN_SOURCES.includes(type) && !RUNE_SOURCES.includes(type))
			return;
		let hash = match[2];
		let candidates = index.byKey.get(key(originalText)) || [];
		if (!candidates.some(candidate => candidate.hash === hash))
			candidates.push({hash, local: / \(Local\)$/.test(originalText)});
		index.byKey.set(key(originalText), candidates);
		index.sources.set(hash, (index.sources.get(hash) || new Set()).add(type));
		if (!index.texts.has(hash))
			index.texts.set(hash, originalText);
	});
	index.pools = POOLS
		.map(([name, pseudoId, members]) => ({
			name,
			pseudoId,
			// hash -> how often it counts
			hashes: Object.fromEntries(members.flatMap(([text, times]) =>
				(index.byKey.get(key(text)) || []).map(({hash}) => [hash, times]))),
		}))
		.filter(pool => Object.keys(pool.hashes).length && properties.some(({id}) => id === pool.pseudoId));
	return index;
};

let add = (stats, hash, value) => stats[hash] = (stats[hash] || 0) + value;

// A line that says 'reduced' for a stat the trade site calls 'increased' has a negative value.
let signOf = (text, statText) =>
	/\breduced\b/i.test(plain(text)) && /\bincreased\b/i.test(statText || '') && !/\breduced\b/i.test(statText) ? -1 : 1;

// A listing as the trade site returns it -> {own: {hash: value}, runes: {hash: value}}.
// Mods the listing gives no stat id for are left out.
let readListing = (tradeApiItemData, index) => {
	let item = tradeApiItemData?.item || {};
	let stats = {own: {}, runes: {}};
	LISTING_LISTS.forEach(([list, source]) => (item[list] || []).forEach((mod, i) => {
		// each mod names its stat itself, or the list of hashes next to the mods does
		let id = typeof mod === 'object' && mod?.hash || item.extended?.hashes?.[source]?.[i]?.[0] || '';
		let hash = /stat_(\d+)$/.exec(id)?.[1];
		let text = typeof mod === 'string' ? mod : mod?.description || '';
		if (hash)
			add(source === 'rune' ? stats.runes : stats.own, hash, valueOf(text) * signOf(text, index.texts.get(hash)));
	}));
	return stats;
};

// which of a mod's possible stats an item of this class has: the one marked local, or the other
let pickCandidates = (candidates, lineKey, itemClass) => {
	if (!candidates.some(candidate => candidate.local))
		return candidates;
	let localClasses = /accuracy|attack speed/.test(lineKey) ? MARTIAL_CLASSES : ARMOUR_CLASSES;
	let wanted = candidates.filter(candidate => candidate.local === localClasses.includes(itemClass));
	return wanted.length ? wanted : candidates;
};

// A copied item as itemReader.read returns it -> {own, runes, parts}. `parts` has one entry per
// mod line, in the item's order: {text, kind, hashes, value, lower, resolved}.
//   kind: 'explicit', 'implicit', 'enchant' or 'rune'
//   hashes: the stats the line can be; more than one when the trade site has several stats of
//     that name and the item's class doesn't tell them apart
//   lower: the line says 'reduced' where the trade site's stat says 'increased', so `value` is
//     negative and lower is better
//   resolved: false when the trade site has no stat of that name; the line then counts nowhere
let readItem = (item, index) => {
	let read = {own: {}, runes: {}, parts: []};
	(item.mods || []).forEach(mod => {
		let kind = ['implicit', 'enchant', 'rune'].includes(mod.kind) ? mod.kind : 'explicit';
		mod.lines.forEach(line => {
			let lineKey = key(line.text);
			let value = valueOf(line.text);
			let lower = false;
			let candidates = index.byKey.get(lineKey);
			if (!candidates && /\breduced\b/.test(lineKey)) {
				candidates = index.byKey.get(lineKey.replace(/\breduced\b/, 'increased'));
				lower = !!candidates;
				if (lower)
					value = -value;
			}
			let hashes = candidates ? pickCandidates(candidates, lineKey, item.itemClass).map(({hash}) => hash) : [];
			read.parts.push({text: line.text, kind, hashes, value, lower, resolved: !!hashes.length});
			// with several possible stats, the first stands for the line
			if (hashes.length)
				add(kind === 'rune' ? read.runes : read.own, hashes[0], value);
		});
	});
	return read;
};

// how much of a pool an item or listing has; rune mods count, as the trade site counts them too
let pooled = (stats, pool) => [stats.own, stats.runes]
	.flatMap(part => Object.entries(part || {}))
	.reduce((sum, [hash, value]) => sum + value * (pool.hashes[hash] || 0), 0);

// What another item must have to be at least as good as the copied one in every mod:
// {requirements, skipped}. A requirement is
//   {text, kind, hashes, min} or {text, kind, hashes, max}: one of the stats at that value or
//     better, or
//   {text, pool, min}: that much of a pool, e.g. of elemental resistance of any kind.
// `skipped` are the mod lines that can't be asked for, as texts. Rune mods are neither.
let requirementsOf = (read, index) => {
	let requirements = [];
	let skipped = [];
	let inPool = hash => index.pools.find(pool => pool.hashes[hash]);
	read.parts.filter(part => part.kind !== 'rune').forEach(part => {
		if (!part.resolved)
			return skipped.push(part.text);
		if (inPool(part.hashes[0]))
			return;
		// Two mods can give the same stat. An item shows them as one line, and so does a listing.
		let same = requirements.find(requirement =>
			requirement.kind === part.kind && requirement.hashes.join() === part.hashes.join() && 'max' in requirement === part.lower);
		if (same) {
			same[part.lower ? 'max' : 'min'] += part.value;
			same.text += ` and ${part.text}`;
		} else
			requirements.push({
				text: part.text,
				kind: part.kind,
				hashes: part.hashes,
				[part.lower ? 'max' : 'min']: part.value,
			});
	});
	index.pools.forEach(pool => {
		let total = pooled(read, pool);
		if (read.parts.some(part => part.kind !== 'rune' && part.resolved && pool.hashes[part.hashes[0]]) && total > 0)
			requirements.push({text: `${total}% ${pool.name}`, pool: pool.name, min: total});
	});
	return {requirements, skipped};
};

// Whether a listing's stats meet every requirement. A listing's stats are added up over where
// they sit, so a stat the copied item has in two places, e.g. as implicit and as explicit, has
// to be there in full.
let meets = (stats, requirements, index) => requirements.every(requirement => {
	if (requirement.pool)
		return pooled(stats, index.pools.find(pool => pool.name === requirement.pool)) >= requirement.min;
	return requirement.hashes.some(hash => {
		let value = stats.own[hash];
		if (value === undefined)
			return false;
		if ('max' in requirement)
			return value <= requirement.max;
		return value >= requirements
			.filter(other => !other.pool && 'min' in other && other.hashes.includes(hash))
			.reduce((sum, other) => sum + other.min, 0);
	});
});

// The requirements as the stat groups of a trade site search: one 'and' group for those that
// are a single stat id, and a 'count' group (at least 1 of) for each that can sit in several
// places on an item.
let toStatGroups = (requirements, index) => {
	let and = [];
	let groups = [];
	requirements.forEach(requirement => {
		if (requirement.pool) {
			let pool = index.pools.find(pool => pool.name === requirement.pool);
			and.push({id: pool.pseudoId, value: {min: requirement.min}});
			return;
		}
		let value = 'max' in requirement ? {max: requirement.max} : {min: requirement.min};
		let ids = requirement.hashes.flatMap(hash => {
			let known = index.sources.get(hash) || new Set();
			let sources = SEARCH_SOURCES[requirement.kind].filter(source => known.has(source));
			// e.g. a mod that the copied text calls implicit and the trade site only knows as explicit
			if (!sources.length)
				sources = OWN_SOURCES.filter(source => known.has(source));
			return sources.map(source => `${source}.stat_${hash}`);
		});
		if (ids.length === 1)
			and.push({id: ids[0], value});
		else if (ids.length)
			groups.push({type: 'count', value: {min: 1}, filters: ids.map(id => ({id, value}))});
	});
	if (and.length)
		groups.unshift({type: 'and', filters: and});
	return groups;
};

// a short text that is the same for two items asking for the same things
let signature = requirements => requirements
	.map(requirement => [requirement.pool || requirement.hashes.join('/'), requirement.kind || '',
		'max' in requirement ? `<=${requirement.max}` : `>=${requirement.min}`].join(' '))
	.sort()
	.join(', ');

module.exports = {
	ARMOUR_CLASSES,
	MARTIAL_CLASSES,
	plain,
	key,
	valueOf,
	makeIndex,
	readListing,
	readItem,
	pooled,
	requirementsOf,
	meets,
	toStatGroups,
	signature,
};
