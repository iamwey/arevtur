// Checks the item reader against sample item texts. usage: node test/unit/item-reader-check.js
const reader = require('../../src/services/itemReader');
const s = require('../fixtures/item-samples.js');
let passed = 0, failed = 0;
const check = (name, ok, detail = '') => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + String(detail).slice(0, 300) + ']' : ''}`); };
const kinds = item => item.mods.map(m => m.kind[0].toUpperCase() + (m.tier ?? '')).join(' ');

let a = reader.read(s.armourAdvanced);
check('armour: name plate', a.itemClass === 'Body Armours' && a.rarity === 'Rare' && a.name === 'Hate Pelt' && a.base === 'Soldier Cuirass', JSON.stringify([a.itemClass, a.rarity, a.name, a.base]));
check('armour: level, quality, sockets, note, requirements', a.itemLevel === 80 && a.quality === 20 && a.sockets === 3 && a.note === '~b/o 10 divine' && a.requires === 'Level 65, 121 (unmet) Str', JSON.stringify([a.itemLevel, a.quality, a.sockets, a.note, a.requires]));
check('armour: properties', JSON.stringify(a.properties) === JSON.stringify([{name: 'Armour', value: '3075 (augmented)'}]), JSON.stringify(a.properties));
check('armour: 1 rune mod, 3 prefixes, 3 suffixes with tiers', kinds(a) === 'R P1 P1 P2 S1 S3 S1', kinds(a));
check('armour: no open slots', a.affixesKnown && a.prefixes === 3 && a.suffixes === 3 && a.openPrefixes === 0 && a.openSuffixes === 0, JSON.stringify([a.prefixes, a.suffixes, a.openPrefixes, a.openSuffixes]));
check('armour: a mod with 2 lines keeps both', a.mods[2].name === 'Hardened' && a.mods[2].lines.map(l => l.text).join('|') === '+70 to Armour|41% increased Armour', JSON.stringify(a.mods[2].lines));
check('armour: roll ranges are read', JSON.stringify(a.mods[1].lines[0].values) === JSON.stringify([{value: 103, min: 101, max: 110}]) && JSON.stringify(a.mods[5].lines[0].values) === JSON.stringify([{value: 48, min: 50, max: 46}]), JSON.stringify(a.mods[5].lines[0]));
check('armour: desecrated is taken from the line marker', a.mods[3].flags.join() === 'desecrated' && a.mods[3].lines[0].text === '+256 to Armour', JSON.stringify(a.mods[3]));
check('armour: tags, also when there are none', a.mods[5].tags.join() === 'Physical,Ailment' && a.mods[6].tags.length === 0 && a.mods[6].name === 'of the Essence', JSON.stringify([a.mods[5].tags, a.mods[6].tags]));

let b = reader.read(s.bowAdvanced);
check('bow: 3 prefixes, 1 suffix, 2 open suffixes', kinds(b) === 'P4 P5 P8 S1' && b.openPrefixes === 0 && b.openSuffixes === 2, kinds(b) + ' open ' + b.openPrefixes + '/' + b.openSuffixes);
check('bow: two values on one line', b.mods[0].lines[0].text === 'Adds 5 to 82 Lightning Damage' && b.mods[0].lines[0].values.length === 2, JSON.stringify(b.mods[0].lines[0]));
check('bow: 4 properties, a line without a range is kept', b.properties.length === 4 && b.mods[3].lines[1].text === '15% increased Light Radius' && b.mods[3].lines[1].values.length === 0, JSON.stringify(b.properties.map(p => p.name)));

let belt = reader.read(s.beltAdvanced);
check('belt: implicit, 1 prefix, 2 suffixes; 2 open prefixes, 1 open suffix', kinds(belt) === 'I P4 S3 S5' && belt.openPrefixes === 2 && belt.openSuffixes === 1, kinds(belt) + ' open ' + belt.openPrefixes + '/' + belt.openSuffixes);
check('belt: fractured is read from the header', belt.mods[2].flags.join() === 'fractured' && belt.mods[2].kind === 'suffix' && belt.mods[2].name === 'of the Lightning', JSON.stringify(belt.mods[2]));
check('belt: can be changed', belt.modifiable === true);

let plain = reader.read(s.beltPlain);
check('plain copy: mods are read, but not which are prefixes', !plain.advanced && !plain.affixesKnown && plain.openPrefixes === null && kinds(plain) === 'I E E E', kinds(plain));
check('plain copy: markers still read', plain.mods[2].flags.join() === 'fractured' && plain.mods[2].lines[0].text === '+31% to Lightning Resistance', JSON.stringify(plain.mods[2]));
check('detailed text turned plain equals the plain copy', reader.toPlainText(s.beltAdvanced) === s.beltPlain.replace('25% increased Stun Threshold (implicit)\n--------', '25% increased Stun Threshold (implicit)\n--------'), '\n' + reader.toPlainText(s.beltAdvanced));
check('plain text has no braces or ranges left', !/[{}]|\d\(/.test(reader.toPlainText(s.armourAdvanced)) && reader.toPlainText(s.armourAdvanced).includes('48% reduced Duration of Bleeding on You'));

let ring = reader.read(s.magicRing);
check('magic ring: one name line, 1 prefix, 1 open suffix', ring.name === 'Hale Gold Ring' && ring.base === 'Hale Gold Ring' && kinds(ring) === 'I P8' && ring.openPrefixes === 0 && ring.openSuffixes === 1, JSON.stringify([ring.name, kinds(ring), ring.openPrefixes, ring.openSuffixes]));

let u = reader.read(s.corruptedUnique);
check('unique: corrupted, cannot be changed, no affix counts', u.rarity === 'Unique' && u.corrupted && !u.modifiable && !u.affixesKnown, JSON.stringify([u.rarity, u.corrupted, u.modifiable, u.affixesKnown]));
check('unique: implicits and a mod without numbers read, flavour text kept apart', kinds(u) === 'I I E' && u.mods[2].lines[0].text === 'Implicit Modifier magnitudes are doubled' && JSON.stringify(u.other) === JSON.stringify(['As the wolf pack circles, the prey falters.']), kinds(u) + ' | other: ' + JSON.stringify(u.other));
check('unique: a property after the item level is a property', u.properties.some(p => p.name === 'Talisman Tier' && p.value === '4'), JSON.stringify(u.properties));
check('unique: item level under the older Requirements block', u.itemLevel === 85 && u.properties.some(p => p.name === 'Level'), JSON.stringify(u.properties));

let c = reader.read(s.currency);
check('currency: read as an item with no mods', c && c.itemClass === 'Stackable Currency' && c.name === 'Divine Orb' && c.mods.length === 0, JSON.stringify(c && [c.itemClass, c.name, c.mods.length]));
let noNumbers = reader.read(s.beltPlain + '\n--------\nCannot be Frozen');
check('rare, plain copy: a mod without numbers is still a mod', kinds(noNumbers) === 'I E E E E' && noNumbers.other.length === 0, kinds(noNumbers) + ' ' + JSON.stringify(noNumbers.other));
check('not an item: null', reader.read(s.notAnItem) === null && reader.read('') === null && reader.read(undefined) === null);
check('windows line endings and a leading blank line', reader.read('\r\n' + s.bowAdvanced.replace(/\n/g, '\r\n')).mods.length === 4);
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
