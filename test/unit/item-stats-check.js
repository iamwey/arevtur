// Checks itemStats.js against the trade site's real stat list (test/fixtures/trade-stats.json.gz, the stats of
// /api/trade2/data/stats as the app keeps them: {properties: [{id, text, type}]}) and the sample items.
// usage: node test/unit/item-stats-check.js
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const stats = require('../../src/services/priceCurve/itemStats');
const reader = require('../../src/services/itemReader');
const samples = require('../fixtures/item-samples.js');
const tradeStats = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '../fixtures/trade-stats.json.gz'))));
const index = stats.makeIndex(tradeStats.properties.map(p => ({...p, originalText: p.text})));
const J = JSON.stringify;
let passed = 0, failed = 0;
const check = (name, ok, detail = '') => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + String(detail).slice(0, 400) + ']' : ''}`); };
const LIFE = '3299347043', FIRE = '3372524247', LIGHTNING = '1671376347', COLD = '4220027924', ALL = '2901986750', STUN = '680068163', ARMOUR_PCT_LOCAL = '1062208444', ARMOUR_LOCAL = '3484657501', ARMOUR_GLOBAL = '809229260';

check('markup is read as the shown text', stats.plain('+31% to [Resistances|Lightning Resistance] and [Cold] damage') === '+31% to Lightning Resistance and Cold damage');
check('a mod line and the stat name share a key', stats.key('+92 to maximum Life') === stats.key('# to maximum Life') && stats.key('103% increased Armour') === stats.key('#% increased Armour (Local)') && stats.key('Adds 5 to 9 Fire Damage') === stats.key('Adds # to # Fire Damage'), J([stats.key('+92 to maximum Life'), stats.key('#% increased Armour (Local)')]));
check('a line with two numbers is worth their average, one without a number 1', stats.valueOf('Adds 5 to 9 Fire Damage') === 7 && stats.valueOf('Cannot be Frozen') === 1 && stats.valueOf('+6.5% to [Critical|Critical Hit] Chance') === 6.5);
check('the pool of elemental resistance has fire, cold, lightning once and all resistances 3 times', J(index.pools.map(p => p.hashes)) === J([{[LIGHTNING]: 1, [ALL]: 3, [FIRE]: 1, [COLD]: 1}]), J(index.pools));

let belt = stats.readItem(reader.read(samples.beltAdvanced), index);
check('belt: every line finds its stat', belt.parts.every(p => p.resolved) && J(belt.parts.map(p => [p.kind, p.hashes[0], p.value])) === J([['implicit', STUN, 25], ['explicit', LIFE, 92], ['explicit', LIGHTNING, 31], ['explicit', FIRE, 24]]), J(belt.parts));
check('belt: the plain copy reads the same', J(stats.readItem(reader.read(samples.beltPlain), index).own) === J(belt.own));
let beltNeeds = stats.requirementsOf(belt, index);
check('belt: asks for the implicit, the life, and the resistances as one total', J(beltNeeds.requirements.map(r => [r.pool || r.hashes[0], r.kind, r.min])) === J([[STUN, 'implicit', 25], [LIFE, 'explicit', 92], ['elemental resistance', undefined, 55]]) && !beltNeeds.skipped.length, J(beltNeeds));
let groups = stats.toStatGroups(beltNeeds.requirements, index);
check('belt: the search has the implicit and the total as plain minimums, the life in any place it can sit', J(groups) === J([
	{type: 'and', filters: [{id: `implicit.stat_${STUN}`, value: {min: 25}}, {id: 'pseudo.pseudo_total_elemental_resistance', value: {min: 55}}]},
	{type: 'count', value: {min: 1}, filters: ['explicit', 'fractured', 'desecrated', 'crafted'].map(source => ({id: `${source}.stat_${LIFE}`, value: {min: 92}}))},
]), J(groups));

// listings as the trade site returns them
let listing = (explicit, more = {}) => ({item: {explicitMods: explicit.map(([hash, description]) => ({description, hash: `stat.explicit.stat_${hash}`})), ...more}});
let better = stats.readListing(listing([[LIFE, '+99 to maximum Life'], [COLD, '+40% to [Resistances|Cold Resistance]'], [FIRE, '+15% to [Resistances|Fire Resistance]']],
	{implicitMods: [{description: '28% increased [StunThreshold|Stun Threshold]', hash: `stat.implicit.stat_${STUN}`}]}), index);
check('a listing is read from the stat ids it names', J(better) === J({own: {[LIFE]: 99, [COLD]: 40, [FIRE]: 15, [STUN]: 28}, runes: {}}), J(better));
check('more life and as much resistance of another kind: at least as good', stats.meets(better, beltNeeds.requirements, index));
let cases = {
	'less life': listing([[LIFE, '+91 to maximum Life'], [COLD, '+40% to Cold Resistance'], [FIRE, '+15% to Fire Resistance']], {implicitMods: [{description: '28% increased Stun Threshold', hash: `stat.implicit.stat_${STUN}`}]}),
	'less resistance': listing([[LIFE, '+99 to maximum Life'], [COLD, '+39% to Cold Resistance'], [FIRE, '+15% to Fire Resistance']], {implicitMods: [{description: '28% increased Stun Threshold', hash: `stat.implicit.stat_${STUN}`}]}),
	'no implicit': listing([[LIFE, '+99 to maximum Life'], [COLD, '+40% to Cold Resistance'], [FIRE, '+15% to Fire Resistance']]),
	'a weaker implicit': listing([[LIFE, '+99 to maximum Life'], [COLD, '+60% to Cold Resistance']], {implicitMods: [{description: '20% increased Stun Threshold', hash: `stat.implicit.stat_${STUN}`}]}),
};
check('less life, less resistance, no or a weaker implicit: not as good', Object.values(cases).every(c => !stats.meets(stats.readListing(c, index), beltNeeds.requirements, index)), J(Object.entries(cases).map(([name, c]) => [name, stats.meets(stats.readListing(c, index), beltNeeds.requirements, index)])));
let fractured = {item: {fracturedMods: [{description: '+95 to maximum Life', hash: `stat.fractured.stat_${LIFE}`}], explicitMods: [{description: '+19% to all [ElementalDamage|Elemental] Resistances', hash: `stat.explicit.stat_${ALL}`}], implicitMods: [{description: '25% increased Stun Threshold', hash: `stat.implicit.stat_${STUN}`}]}};
check('fractured life counts as life, all resistances count 3 times', stats.meets(stats.readListing(fractured, index), beltNeeds.requirements, index) && stats.pooled(stats.readListing(fractured, index), index.pools[0]) === 57);
let runes = {item: {explicitMods: [{description: '+95 to maximum Life', hash: `stat.explicit.stat_${LIFE}`}, {description: '+30% to Fire Resistance', hash: `stat.explicit.stat_${FIRE}`}], runeMods: [{description: '+26% to Cold Resistance', hash: `stat.rune.stat_${COLD}`}], implicitMods: [{description: '25% increased Stun Threshold', hash: `stat.implicit.stat_${STUN}`}]}};
check('resistance from runes counts towards the total, as on the trade site', stats.meets(stats.readListing(runes, index), beltNeeds.requirements, index) && J(stats.readListing(runes, index).runes) === J({[COLD]: 26}));
let old = {item: {explicitMods: ['+99 to maximum Life', '+60% to Cold Resistance'], implicitMods: ['25% increased Stun Threshold'], extended: {hashes: {explicit: [[`explicit.stat_${LIFE}`, [0]], [`explicit.stat_${COLD}`, [1]]], implicit: [[`implicit.stat_${STUN}`, [0]]]}}}};
check('mods given as plain texts are read through the list of hashes', stats.meets(stats.readListing(old, index), beltNeeds.requirements, index));

let armour = stats.readItem(reader.read(samples.armourAdvanced), index);
let armourNeeds = stats.requirementsOf(armour, index);
check('armour: its armour mods are the ones marked local, rune mods are left out', armour.parts.filter(p => /Armour$/.test(p.text) && p.kind === 'explicit').every(p => [ARMOUR_PCT_LOCAL, ARMOUR_LOCAL].includes(p.hashes[0])) && !armourNeeds.requirements.some(r => /Evasion/.test(r.text)), J(armour.parts.map(p => [p.kind, p.hashes[0], p.text])));
check('armour: two mods of the same stat are asked for as their sum', J(armourNeeds.requirements.filter(r => [ARMOUR_PCT_LOCAL, ARMOUR_LOCAL].includes(r.hashes[0])).map(r => [r.hashes[0], r.min])) === J([[ARMOUR_PCT_LOCAL, 144], [ARMOUR_LOCAL, 326]]), J(armourNeeds.requirements.map(r => [r.hashes?.[0], r.min ?? r.max])));
let bleed = armourNeeds.requirements.find(r => /Bleeding/.test(r.text));
check('armour: "reduced" for a stat the site calls "increased" is asked for as a maximum', bleed && bleed.max === -48 && !('min' in bleed), J(bleed));
let bleedHash = bleed.hashes[0];
let shorter = stats.readListing(listing([[bleedHash, '55% reduced [Bleeding|Duration of Bleeding] on You']]), index);
let longer = stats.readListing(listing([[bleedHash, '40% reduced Duration of Bleeding on You']]), index);
check('a listing with more of the reduction meets it, one with less does not', stats.meets(shorter, [bleed], index) && !stats.meets(longer, [bleed], index) && shorter.own[bleedHash] === -55, J([shorter, longer]));
let ring = stats.readItem(reader.read(samples.magicRing), index);
check('on a ring, armour would be the stat that is not local', stats.readItem({itemClass: 'Rings', mods: [{kind: 'suffix', lines: [{text: '+70 to Armour'}]}]}, index).parts[0].hashes[0] === ARMOUR_GLOBAL && ring.parts.every(p => p.resolved));
let unique = stats.readItem(reader.read(samples.corruptedUnique), index);
let uniqueNeeds = stats.requirementsOf(unique, index);
check('a line the trade site has no stat for is reported, not guessed', J(uniqueNeeds.skipped) === J(['Implicit Modifier magnitudes are doubled']), J(uniqueNeeds.skipped));
check('the signature is the same for the same needs and differs with a value', stats.signature(beltNeeds.requirements) === stats.signature(stats.requirementsOf(stats.readItem(reader.read(samples.beltPlain), index), index).requirements) && stats.signature(beltNeeds.requirements) !== stats.signature(beltNeeds.requirements.map(r => r.pool ? {...r, min: 56} : r)));
let bow = stats.readItem(reader.read(samples.bowAdvanced), index);
console.log('INFO  bow:', J(bow.parts.map(p => [p.kind, p.hashes.join('/'), p.value, p.text])));
check('bow: every line finds its stat', bow.parts.every(p => p.resolved), J(bow.parts.filter(p => !p.resolved)));

// a stat the item has as implicit and as explicit mod: a listing must have it in full
let twice = stats.readItem(reader.read(['Item Class: Belts', 'Rarity: Rare', 'Twice Tie', 'Heavy Belt', '--------', 'Item Level: 80', '--------', '25% increased Stun Threshold (implicit)', '--------', '40% increased Stun Threshold', '+50 to maximum Life'].join('\n')), index);
let twiceNeeds = stats.requirementsOf(twice, index).requirements;
let stun = (implicit, explicit) => stats.readListing({item: {implicitMods: [{description: `${implicit}% increased Stun Threshold`, hash: `stat.implicit.stat_${STUN}`}],
	explicitMods: [{description: '+50 to maximum Life', hash: `stat.explicit.stat_${LIFE}`}, ...explicit ? [{description: `${explicit}% increased Stun Threshold`, hash: `stat.explicit.stat_${STUN}`}] : []]}}, index);
check('a stat that the item has as implicit and as explicit mod is asked for in both places, and a listing needs the sum', twiceNeeds.filter(r => r.hashes && r.hashes[0] === STUN).length === 2 &&
	stats.meets(stun(25, 40), twiceNeeds, index) && stats.meets(stun(30, 36), twiceNeeds, index) && !stats.meets(stun(30, 0), twiceNeeds, index) && !stats.meets(stun(25, 20), twiceNeeds, index), J(twiceNeeds));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
