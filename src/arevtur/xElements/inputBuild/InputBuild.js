const {ipcRenderer} = require('electron');
const fs = require('fs');
const path = require('path');
const {XElement, importUtil} = require('xx-element');
const {template, name} = importUtil(__filename);
const pobApi = require('../../../services/pobApi/pobApi');
const Needs = require('../../../services/pobApi/needs');
const appData = require('../../../services/appData');
const configForRenderer = require('../../../services/config/configForRenderer');
const defaultConfig = require('../../../services/config/defaultConfig.json');
const {updateElementChildren, round, clamp} = require('../../../util/util');

const modeTexts = {
	fill: 'Fill to cap',
	must: 'Must have',
	ignore: 'Ignore',
};
const modeTooltip = [
	'Fill to cap: resistance you are missing counts for what PoB says it is worth to your hit pool, resistance above the cap counts for nothing.',
	'Must have: as Fill to cap, and PoB Import adds a minimum to the search, so that the item covers what is missing with its slot empty.',
	'Ignore: items are valued as if this resistance were capped already.',
].join('\n');

customElements.define(name, class extends XElement {
	static get attributeTypes() {
		return {};
	}

	static get htmlTemplate() {
		return template;
	}

	connectedCallback() {
		this.$('#pob-path').defaultPath = appData.defaultPobPath;
		this.$('#build-path').defaultPath = appData.defaultPobBuildsPath;
		this.$('#pob-path').addEventListener('selected', () => this.saveConfig());
		this.$('#build-path').addEventListener('selected', () => this.saveConfig());
		this.$('#reload').addEventListener('click', () => {
			pobApi.restart();
			ipcRenderer.invoke('arevtur', 'restart-pob');
		});
		this.$('#reset').addEventListener('click', () => this.resetConfig());

		this.needRows = Needs.resists.map(([key, name]) => this.addNeedRow(key, name));

		this.$('#balance').addEventListener('input', () => this.showBalanceText());
		this.$('#balance').addEventListener('change', () =>
			this.saveConfig(Needs.setBalance(this.rowWeights, Number(this.$('#balance').value))));

		this.$('#weights').addEventListener('arrange', () => this.saveConfig());

		this.$('#weights').addEventListener('keydown', e => {
			if (e.key === 'Tab' && e.ctrlKey && !e.shiftKey)
				this.shadowRoot.activeElement.nextElementSibling?.focus();
			if (e.key === 'Tab' && e.ctrlKey && e.shiftKey)
				this.shadowRoot.activeElement.previousElementSibling?.focus();
		});

		[
			this.$('#include-eldritch-check'),
			this.$('#include-influence-check'),
			this.$('#include-talisman-check'),
			this.$('#ignore-es-check'),
			this.$('#infinite-leech-check'),
		].forEach(weight => weight.addEventListener('change', () => this.saveConfig()));

		configForRenderer.addListener('change', config => this.loadConfig());
		pobApi.addListener('change', async () => this.loadConfig());
	}

	// name, bar, where it is, how far from the goal, how to count it, [chaos: target]
	addNeedRow(key, name) {
		let add = (tag, className, parent = this.$('#needs')) => {
			let el = document.createElement(tag);
			el.className = className;
			parent.appendChild(el);
			return el;
		};
		let row = {key};
		add('span', 'need-name').textContent = name;
		row.value = add('span', 'need-value');
		row.bar = add('span', 'need-bar');
		row.fill = add('span', 'need-fill', row.bar);
		row.goal = add('span', 'need-goal hidden', row.bar);
		row.status = add('span', 'need-status');
		row.mode = add('select', 'need-mode');
		row.mode.title = modeTooltip;
		Needs.modes.forEach(mode => {
			let option = add('option', '', row.mode);
			option.value = mode;
			option.textContent = modeTexts[mode];
		});
		row.mode.addEventListener('change', () => this.saveConfig());
		let targetWrap = add('span', 'need-target');
		if (key === 'chaos') {
			targetWrap.title = `What chaos resistance should get to; most builds don't cap it. ${Needs.chaosCapTarget} is the cap. Chaos resistance above the target counts for nothing.`;
			targetWrap.append('target ');
			row.target = add('x-numeric-input', '', targetWrap);
			row.target.setAttribute('min', 0);
			row.target.setAttribute('max', Needs.chaosCapTarget);
			row.target.setAttribute('step', 5);
			row.target.addEventListener('change', () => this.saveConfig());
			targetWrap.append('%');
		}
		return row;
	}

	async loadConfig() {
		let buildParams = configForRenderer.config.buildParams;
		this.$('#pob-path').path = buildParams.pobPath;
		this.$('#build-path').path = buildParams.buildPath;

		await this.loadConfigWeights();

		this.$('#include-eldritch-check').value = buildParams.options.includeInfluence;
		this.$('#include-influence-check').value = buildParams.options.includeInfluence;
		this.$('#include-talisman-check').value = buildParams.options.includeTalisman;
		this.$('#ignore-es-check').checked = buildParams.extraMods.ignoreEs;
		this.$('#infinite-leech-check').checked = buildParams.extraMods.infiniteLeech;
		this.needRows.forEach(row => {
			let need = {...Needs.defaultNeeds[row.key], ...buildParams.needs?.[row.key]};
			row.mode.value = need.mode;
			if (row.target)
				row.target.value = need.target;
		});

		pobApi.setParams(configForRenderer.config.buildParams);
		this.loadNeeds();

		this.$('#pob-path').valid = true;

		fs.promises.stat(path.join(this.$('#pob-path').path, 'Launch.lua'))
			.catch(() => this.$('#pob-path').valid = false);

		pobApi.version()
			.then(version => {
				if (version === 2 !== configForRenderer.config.version2)
					this.$('#pob-path').valid = false;
			})
			.catch((e) => 0);
	}

	async loadConfigWeights() {
		let weights = configForRenderer.config.buildParams.weights2;
		await this.syncWeights(weights);
		if (!weights.length || weights[weights.length - 1].name)
			weights.push({name: '', percentWeight: 0, flatWeight: 0, flatWeightType: false});

		let buildStats = await pobApi.queryBuildStats();

		updateElementChildren(this.$('#weights'), weights,
			(i, values) => {
				let el = document.createElement('x-input-build-weight');
				el.slot = 'list';
				el.addEventListener('change', () => {
					this.saveConfig();
				});
				el.addEventListener('remove', () => {
					el.remove();
					this.saveConfig();
				});
				return el;
			}, (inputBuildWeight, i, value) =>
				inputBuildWeight.update(Object.keys(buildStats), value));

		this.showBalance(weights);
	}

	// where each resistance of the build is
	async loadNeeds() {
		let request = this.needsRequest = pobApi.queryNeeds();
		let statuses = await request;
		// a later call's answer is the one to show
		if (request !== this.needsRequest)
			return;
		statuses.forEach((status, i) => {
			let row = this.needRows[i];
			let goalText = row.target && status.goal < status.max ? 'target' : 'cap';
			let reached = status.known && !status.missing;
			row.value.textContent = status.known ? `${Math.min(status.total, status.max)}%` : '';
			row.fill.style.width = `${status.max ? clamp(status.total / status.max, 0, 1) * 100 : 0}%`;
			row.fill.classList.toggle('reached', reached);
			row.goal.classList.toggle('hidden', !(status.known && status.goal < status.max));
			row.goal.style.left = `${status.max ? status.goal / status.max * 100 : 0}%`;
			row.bar.title = status.known ?
				`${status.total}% ${status.name.toLowerCase()} resistance, the cap is ${status.max}%${status.goal < status.max ? `, the target is ${status.goal}%` : ''}.` :
				'PoB has not loaded a build.';
			row.status.textContent = !status.known ? '' :
				status.missing ? `${status.missing} short of the ${goalText}` :
					status.spare ? `${goalText} reached, ${status.spare} spare` : `${goalText} reached`;
			row.status.classList.toggle('short', status.known && !reached);
			row.status.classList.toggle('reached', reached);
			row.mode.options[0].textContent = row.target ? 'Fill to target' : modeTexts.fill;
		});
	}

	// the slider is a view of the survival and damage weights
	showBalance(weights) {
		this.$('#balance').value = Needs.getBalance(weights);
		this.showBalanceText();
		let {survival, damage} = Needs.balanceRows(weights);
		let addSpace = string => string.replaceAll(/([a-z])([A-Z])/g, '$1 $2');
		let statText = weight => weight ?
			`${addSpace(weight.name)} ${Math.round(weight.currentValue || 0).toLocaleString('en-US')}` : '';
		// a build that PoB has loaded, and a damage stat that's 0 for it
		let noDamage = !!survival?.currentValue && !!damage && !damage.currentValue;
		this.$('#balance-stats').textContent = noDamage ?
			`${addSpace(damage.name)} is 0 for this build: pick another damage stat under Advanced` :
			[statText(damage), statText(survival)].filter(v => v).join(' · ');
		this.$('#balance-stats').classList.toggle('invalid', noDamage);
		this.$('#balance-stats').title = noDamage ?
			`PoB reports 0 for ${addSpace(damage.name)}, so damage counts for nothing. Pick another damage stat under Advanced, e.g. Total DPS.` :
			'The PoB stats the slider weighs, and what they are for this build. They can be changed under Advanced.';
	}

	showBalanceText() {
		let survival = Number(this.$('#balance').value);
		let ratio = (100 - survival) / survival;
		this.$('#balance-text').textContent =
			`1% damage is worth ${round(ratio, ratio < 10 ? 1 : 0)}% hit pool`;
	}

	get rowWeights() {
		return [...this.$('#weights').children]
			.map(inputBuildWeight => inputBuildWeight.toConfig());
	}

	async saveConfig(weights = this.rowWeights) {
		await this.syncWeights(weights);

		configForRenderer.config = {
			buildParams: {
				pobPath: this.$('#pob-path').path,
				buildPath: this.$('#build-path').path,
				weights2: weights,
				options: {
					includeEldritch: this.$('#include-eldritch-check').checked,
					includeInfluence: this.$('#include-influence-check').checked,
					includeTalisman: this.$('#include-talisman-check').checked,
				},
				extraMods: {
					ignoreEs: this.$('#ignore-es-check').checked,
					infiniteLeech: this.$('#infinite-leech-check').checked,
				},
				needs: Object.fromEntries(this.needRows.map(row => [
					row.key,
					row.target ?
						{mode: row.mode.value, target: Number(row.target.value)} :
						{mode: row.mode.value},
				])),
			},
		};
	}

	resetConfig() {
		configForRenderer.config = {
			buildParams: {
				...defaultConfig.buildParams,
				// resets the settings, not which build they are for
				pobPath: this.$('#pob-path').path,
				buildPath: this.$('#build-path').path,
			},
		};
	}

	async syncWeights(weights) {
		let buildStats = await pobApi.queryBuildStats();
		weights.forEach(weight => {
			weight.currentValue = buildStats[weight.name] || 0;
			let percent = .01 * weight.currentValue;
			if (weight.flatWeightType)
				// PoB weighs a stat that's 0 as if it were 1; a 0 here would drop the weight
				weight.percentWeight = weight.flatWeight * (percent || .01);
			else
				weight.flatWeight = weight.currentValue ? weight.percentWeight / percent : 0;
		});
	}
});
