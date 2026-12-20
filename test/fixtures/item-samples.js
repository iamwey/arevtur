// Item texts for tests. The first two are the advanced-copy fixtures of Exiled Exchange 2's parser tests
// (renderer/specs/Parser/items.ts), the rest are written after them.
const armourAdvanced = `Item Class: Body Armours
Rarity: Rare
Hate Pelt
Soldier Cuirass
--------
Quality: +20% (augmented)
Armour: 3075 (augmented)
--------
Requires: Level 65, 121 (unmet) Str
--------
Sockets: S S S
--------
Item Level: 80
--------
54% increased Armour, Evasion and Energy Shield (rune)
--------
{ Prefix Modifier "Impenetrable" (Tier: 1) \u2014 Defences }
103(101-110)% increased Armour
{ Prefix Modifier "Hardened" (Tier: 1) \u2014 Defences }
+70(70-86) to Armour
41(39-42)% increased Armour
{ Prefix Modifier "Unmoving" (Tier: 2) \u2014 Defences }
+256(226-256) to Armour (desecrated)
{ Suffix Modifier "of the Titan" (Tier: 1) \u2014 Attribute }
+32(31-33) to Strength
{ Suffix Modifier "of Allaying" (Tier: 3) \u2014 Physical, Ailment }
48(50-46)% reduced Duration of Bleeding on You
{ Suffix Modifier "of the Essence" (Tier: 1) }
Hits against you have 44(40-50)% reduced Critical Damage Bonus
--------
Note: ~b/o 10 divine`;

const bowAdvanced = `Item Class: Bows
Rarity: Rare
Oblivion Strike
Rider Bow
--------
Physical Damage: 36-61
Elemental Damage: 27-36 (fire), 9-13 (cold), 5-82 (lightning)
Critical Hit Chance: 5.00%
Attacks per Second: 1.20
--------
Requires: Level 51, 103 (augmented) Dex
--------
Item Level: 80
--------
{ Prefix Modifier "Shocking" (Tier: 4) \u2014 Damage, Elemental, Lightning, Attack }
Adds 5(1-5) to 82(62-89) Lightning Damage
{ Prefix Modifier "Scorching" (Tier: 5) \u2014 Damage, Elemental, Fire, Attack }
Adds 27(20-30) to 36(31-46) Fire Damage
{ Prefix Modifier "Icy" (Tier: 8) \u2014 Damage, Elemental, Cold, Attack }
Adds 9(6-9) to 13(10-15) Cold Damage
{ Suffix Modifier "of Radiance" (Tier: 1) \u2014 Attack }
+57(41-60) to Accuracy Rating
15% increased Light Radius`;

// a belt with open slots, a fractured mod and an implicit; values a belt can have
const beltAdvanced = `Item Class: Belts
Rarity: Rare
Storm Cord
Heavy Belt
--------
Requires: Level 50
--------
Item Level: 79
--------
{ Implicit Modifier }
25(20-30)% increased Stun Threshold (implicit)
--------
{ Prefix Modifier "Robust" (Tier: 4) \u2014 Life }
+92(85-99) to maximum Life
{ Fractured Suffix Modifier "of the Lightning" (Tier: 3) \u2014 Elemental, Lightning, Resistance }
+31(31-35)% to Lightning Resistance (fractured)
{ Suffix Modifier "of the Furnace" (Tier: 5) \u2014 Elemental, Fire, Resistance }
+24(21-25)% to Fire Resistance`;

// the same belt as plain Ctrl+C copies it
const beltPlain = `Item Class: Belts
Rarity: Rare
Storm Cord
Heavy Belt
--------
Requires: Level 50
--------
Item Level: 79
--------
25% increased Stun Threshold (implicit)
--------
+92 to maximum Life
+31% to Lightning Resistance (fractured)
+24% to Fire Resistance`;

const magicRing = `Item Class: Rings
Rarity: Magic
Hale Gold Ring
--------
Requires: Level 40
--------
Item Level: 62
--------
{ Implicit Modifier }
12(6-15)% increased Rarity of Items found (implicit)
--------
{ Prefix Modifier "Hale" (Tier: 8) \u2014 Life }
+18(10-19) to maximum Life`;

const corruptedUnique = `Item Class: Amulets
Rarity: Unique
Eyes of the Greatwolf
Greatwolf Talisman
--------
Requirements:
Level: 52
--------
Item Level: 85
--------
Talisman Tier: 4
--------
66% increased Damage (implicit)
+32% to Chaos Resistance (implicit)
--------
Implicit Modifier magnitudes are doubled
--------
As the wolf pack circles, the prey falters.
--------
Corrupted`;

const currency = `Item Class: Stackable Currency
Rarity: Currency
Divine Orb
--------
Stack Size: 3/10
--------
Randomises the numeric values of modifiers on an item
--------
Right click this item then left click an item to apply it.`;

module.exports = {armourAdvanced, bowAdvanced, beltAdvanced, beltPlain, magicRing, corruptedUnique, currency, notAnItem: 'https://example.com/some copied link'};
