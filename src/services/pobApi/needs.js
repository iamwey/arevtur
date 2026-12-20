// What a build needs (resistances up to their cap) and what its owner wants more of (damage v
// survival). Plain functions over PoB's stats and the config; nothing here talks to PoB or
// electron, so the main process and tests can use it too.

// key in the config, name in PoB's stats, the trade site's stat for the total on an item
const resists = [
	['fire', 'Fire', 'pseudo.pseudo_total_fire_resistance'],
	['cold', 'Cold', 'pseudo.pseudo_total_cold_resistance'],
	['lightning', 'Lightning', 'pseudo.pseudo_total_lightning_resistance'],
	['chaos', 'Chaos', 'pseudo.pseudo_total_chaos_resistance'],
];

// fill: missing resistance counts for what PoB says it's worth, resistance above the goal
//       counts for nothing
// must: like fill, and a PoB import asks the trade site for at least the missing amount
// ignore: items are valued as if the resistance were at its goal already
const modes = ['fill', 'must', 'ignore'];

// chaos resistance below this target has a lower goal than the cap; most builds don't cap it
const chaosCapTarget = 75;

const defaultNeeds = {
	fire: {mode: 'fill'},
	cold: {mode: 'fill'},
	lightning: {mode: 'fill'},
	chaos: {mode: 'fill', target: chaosCapTarget},
};

let clamp = (value, min, max) => Math.min(Math.max(value, min), max);
let round = (n, precision) => Math.round(n * 10 ** precision) / 10 ** precision;

// `stats` are PoB's output for the build, without the mods of `hiddenMods`
let status = (needs = {}, stats = {}) => resists.map(([key, name, tradeId]) => {
	let need = {...defaultNeeds[key], ...needs?.[key]};
	let mode = modes.includes(need.mode) ? need.mode : 'fill';
	let known = typeof stats[`${name}Resist`] === 'number';
	// as it applies, i.e. no higher than the cap
	let value = known ? stats[`${name}Resist`] : 0;
	let total = typeof stats[`${name}ResistTotal`] === 'number' ? stats[`${name}ResistTotal`] : value;
	let max = value + (stats[`Missing${name}Resist`] || 0);
	let target = key === 'chaos' ? clamp(Number(need.target ?? chaosCapTarget) || 0, 0, chaosCapTarget) : null;
	let goal = target !== null && target < chaosCapTarget ? Math.min(target, max) : max;
	return {
		key, name, tradeId, mode, target, known, value, total, max, goal,
		missing: known ? Math.max(0, goal - total) : 0,
		spare: known ? Math.max(0, total - goal) : 0,
	};
});

// Mod lines for a hidden item, which make PoB value items the way the needs ask. A resistance
// in the 'fill' or 'must' mode needs none, PoB's own numbers are what's wanted.
let hiddenMods = (needs, stats) => status(needs, stats).flatMap(({key, name, mode, known, total, max, goal}) => {
	if (!known)
		return [];
	if (key !== 'chaos')
		return mode === 'ignore' ? [`${name} Resistance is ${max}%`] : [];
	let lines = [];
	if (goal < max)
		lines.push(`-${max - goal}% to maximum Chaos Resistance`);
	// PoB has no 'Chaos Resistance is #%'; enough extra that no item swap gets below the goal
	if (mode === 'ignore')
		lines.push(goal > 0 ? `+${Math.max(0, goal - total) + 200}% to Chaos Resistance` : 'Chaos Resistance is zero');
	return lines;
});

// What an item has to bring for each 'must' resistance, given PoB's output with the item's
// slot emptied (and the hidden mods applied).
let minimums = (needs, emptySlotStats) => status(needs, emptySlotStats)
	.map(({key, tradeId, mode, known, missing}) => ({key, id: tradeId, min: mode === 'must' && known ? missing : 0}));

let isDamageStat = name => /DPS$/.test(name || '');

let balanceRows = weights => ({
	survival: weights.find(weight => weight.name === 'TotalEHP'),
	damage: weights.find(weight => isDamageStat(weight.name) && weight.percentWeight > 0) ||
		weights.find(weight => isDamageStat(weight.name)),
});

// share of survival in percent, [0, 100]; the rest is damage
let getBalance = weights => {
	let {survival, damage} = balanceRows(weights);
	let s = survival?.percentWeight || 0, d = damage?.percentWeight || 0;
	return s + d > 0 ? Math.round(100 * s / (s + d)) : 50;
};

// Sets the survival and damage weights to add up to 1, so that a value of 1 is a 1% better
// build by that blend. Adds the rows if they're missing.
let setBalance = (weights, survivalPercent) => {
	let {survival, damage} = balanceRows(weights);
	let row = name => {
		let row = {name, percentWeight: 0, flatWeight: 0, flatWeightType: false};
		let emptyIndex = weights.findIndex(weight => !weight.name);
		weights.splice(emptyIndex < 0 ? weights.length : emptyIndex, 0, row);
		return row;
	};
	survival ||= row('TotalEHP');
	damage ||= row('FullDPS');
	survival.percentWeight = round(clamp(survivalPercent, 0, 100) / 100, 2);
	damage.percentWeight = round(1 - survival.percentWeight, 2);
	survival.flatWeightType = damage.flatWeightType = false;
	return weights;
};

// Resistances used to be 4 weights and 2 'equal resists' options; they're needs now.
let migrateWeights = weights => {
	let resistStats = resists.map(([_, name]) => `${name}ResistTotal`);
	let migrated = weights.filter(weight => !resistStats.includes(weight.name));
	let {survival, damage} = balanceRows(migrated);
	if (survival?.percentWeight > 0 && damage?.percentWeight > 0 && !survival.flatWeightType && !damage.flatWeightType) {
		// the other weights keep their proportion to these two
		let scale = 1 / (survival.percentWeight + damage.percentWeight);
		migrated
			.filter(weight => weight !== survival && weight !== damage)
			.forEach(weight => {
				weight.percentWeight = round(weight.percentWeight * scale, 3);
				weight.flatWeight = round(weight.flatWeight * scale, 3);
			});
		setBalance(migrated, getBalance(migrated));
	}
	return migrated;
};

// What equipping an item changes, in the build's own units.
let changes = (baseStats, newStats, weights = []) => {
	let percent = name => (newStats[name] - baseStats[name]) / baseStats[name] * 100;
	let has = name => baseStats[name] > 0 && typeof newStats[name] === 'number';
	let damageStat = [balanceRows(weights).damage?.name, 'FullDPS', 'TotalDPS'].find(name => name && has(name));
	return {
		hitPool: has('TotalEHP') ? percent('TotalEHP') : null,
		damage: damageStat ? percent(damageStat) : null,
		damageStat,
		resists: resists
			.map(([key, name]) => ({key, name, from: baseStats[`${name}Resist`], to: newStats[`${name}Resist`]}))
			.filter(({from, to}) => typeof from === 'number' && typeof to === 'number' && from !== to),
	};
};

// for `x-formatted-text`; e.g. '+10.6% hit pool · +0% damage · lightning 30% → 60%'
let changesText = ({hitPool, damage, resists}) => {
	let color = diff => diff > 0 ? '@light-green ' : diff < 0 ? '@red ' : '@ ';
	let signed = value => `${value > 0 ? '+' : ''}${value}`;
	let percentPart = (value, name) => {
		if (value === null || !isFinite(value))
			return null;
		let rounded = round(value, Math.abs(value) < 100 ? 1 : 0);
		return `${color(rounded)}${signed(rounded)}% ${name}`;
	};
	return [
		percentPart(hitPool, 'hit pool'),
		percentPart(damage, 'damage'),
		...resists.map(({name, from, to}) => `${color(to - from)}${name.toLowerCase()} ${from}% → ${to}%`),
	].filter(v => v).join('@  · ');
};

module.exports = {
	resists,
	modes,
	chaosCapTarget,
	defaultNeeds,
	status,
	hiddenMods,
	minimums,
	isDamageStat,
	balanceRows,
	getBalance,
	setBalance,
	migrateWeights,
	changes,
	changesText,
};
