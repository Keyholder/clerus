/*\
title: $:/plugins/clerus/core/source-research-management.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var continuations = require(
	"$:/plugins/clerus/core/continuation-schema.js"
);
var Store = require("$:/plugins/clerus/core/store.js").Store;
var sourceReaders = require(
	"$:/plugins/clerus/core/plugin-source-reader.js"
);

var EXECUTOR = "$:/plugins/clerus/core/research-executor.js";
var CORE = "$:/plugins/clerus/core";
var TESTS = "$:/plugins/clerus/tests";

var hasOwn = Function.call.bind(Object.prototype.hasOwnProperty);

function prepare(options) {
	schemas.assertPlatform(options.platform);

	var mode = options.mode === undefined ? "local" : options.mode;

	if (mode !== "local" && mode !== "openrouter") {
		throw new Error("Research mode must be local or openrouter");
	}

	if (mode === "openrouter" && options.platform !== "node") {
		throw new Error("OpenRouter research must be prepared on Node.js");
	}

	if (
		!options.oracleRegistry ||
		typeof options.oracleRegistry.resolve !== "function"
	) {
		throw new Error("Research requires a configured oracle registry");
	}

	var revision = mode === "openrouter"
		? options.openrouterRevision
		: "1";

	var selector = {
		contract: "clerus-source-research-v1",
		profile: mode === "openrouter"
			? "clerus-source-research-openrouter"
			: "clerus-source-research-local",
		revision: revision
	};

	/*
	Resolve before allocating identities or creating tiddlers.
	This checks availability, not provider connectivity.
	*/
	options.oracleRegistry.resolve(selector);

	var task = {
		revision: "retention-question-1",

		question:
			"Чем в реализации Clerus различаются удержания должности " +
			"приостановленным событием и историческим инцидентом? " +
			"Найди обеспечивающие это механизмы и тестовые проверки. " +
			"Отдельно укажи границы предоставленных свидетельств.",

		normative:
			"Ожидающее или приостановленное событие является " +
			"незавершённым обязательством и сохраняет соответствующие " +
			"основания удержания. Исторический инцидент сам по себе " +
			"не является обязательством и не удерживает должность. " +
			"Наличие ошибки не определяет категорию сохранённой записи.",

		sources: [
			{
				source: "core",
				title: "$:/plugins/clerus/core/retention.js"
			},
			{
				source: "core",
				title: "$:/plugins/clerus/core/incidents.js"
			},
			{
				source: "core",
				title: "$:/plugins/clerus/core/continuation-schema.js"
			},
			{
				source: "tests",
				title: "$:/plugins/clerus/tests/core/retention.js"
			},
			{
				source: "tests",
				title: "$:/plugins/clerus/tests/core/retention-integration.js"
			}
		]
	};

	var store = new Store({
		wiki: options.wiki,
		Tiddler: options.Tiddler
	});

	var declarations = {
		core: { form: "plugin-source", plugin: CORE },
		tests: { form: "plugin-source", plugin: TESTS }
	};

	var corpora = Object.create(null);

	Object.keys(declarations).forEach(function (key) {
		var view = sourceReaders.read(
			store.read.bind(store),
			declarations[key]
		);

		if (!view.readable) {
			throw new Error(view.reason);
		}

		corpora[key] = view.tiddlers;
	});

	task.sources.forEach(function (entry) {
		if (!hasOwn(corpora[entry.source], entry.title)) {
			throw new Error(
				"Research source is absent from package: " + entry.title
			);
		}
	});

	var project = "Clerus Source Research/" + options.newId();
	var job = "$:/clerus/jobs/source-research-" + options.newId();
	var journal = "$:/clerus/wal/" + options.platform +
		"/source-research-" + options.newId();

	[project, job, journal].forEach(function (title) {
		if (store.read(title).kind !== "absent") {
			throw new Error("Research title is occupied");
		}
	});

	var root = {
		project: project,
		role: [],
		link: "1"
	};

	var registry = {
		contract: {
			form: "contract",
			executor: EXECUTOR,
			temp: false,
			book: {
				purpose: "source-research",
				mode: mode
			}
		},

		mission: {
			form: "mission",
			project: project,
			role: [],
			link: "1",
			issued: "0",
			children: {}
		},

		core: declarations.core,
		tests: declarations.tests,

		oracle: {
			form: "oracle",
			binding: root,

			services: [{
				name: "research",
				contract: selector.contract,
				profile: selector.profile,
				revision: selector.revision,
				parameters: {
					maxOutputTokens: 6000
				}
			}]
		}
	};

	var record = continuations.validate({
		version: 3,
		kind: "continuation",
		platform: options.platform,
		retainUntil: options.now() + options.retentionDelay,

		work: {
			version: 3,
			id: options.newId(),
			checks: [],
			transitions: [],
			blocks: [],
			requests: [],

			emits: [{
				id: options.newId(),

				event: {
					kind: "delivery",
					type: "order",
					establishing: true,

					recipient: {
						title: job,
						executor: EXECUTOR
					},

					registry: registry
				}
			}]
		},

		events: {},
		requests: {},

		evidence: {
			identities: {},
			requests: {},
			receipts: {}
		},

		diagnostics: []
	}, options.platform, journal);

	/*
	Administrative preparation, not a multi-tiddler transaction.
	The project is created first; the journal is held by the user.
	*/
	options.wiki.addTiddler(new options.Tiddler({
		title: project,
		type: "application/json",
		"clerus-custody": "user",

		text: JSON.stringify({
			task: task,
			parts: {}
		}, null, 2)
	}));

	options.wiki.addTiddler(new options.Tiddler({
		title: journal,
		type: "application/json",
		"clerus-wal-kind": "continuation",
		"clerus-custody": "user",
		text: JSON.stringify(record, null, 2)
	}));

	return {
		project: project,
		job: job,
		journal: journal,
		mode: mode,
		oracle: selector,
		selectedMaterials: task.sources.length,

		disclosure: mode === "openrouter"
			? "Selected source fields will be sent to OpenRouter " +
				"after release and request execution."
			: "Local deterministic adapter; no external disclosure."
	};
}

exports.prepare = prepare;