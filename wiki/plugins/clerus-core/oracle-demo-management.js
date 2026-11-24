/*\
title: $:/plugins/clerus/core/oracle-demo-management.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var continuations = require(
	"$:/plugins/clerus/core/continuation-schema.js"
);

var EXECUTOR = "$:/plugins/clerus/core/demo-oracle-executor.js";

function prepare(options) {
	schemas.assertPlatform(options.platform);

	var project = "Clerus Oracle Demo/" + options.newId();
	var job = "$:/clerus/jobs/oracle-demo-" + options.newId();
	var journal = "$:/clerus/wal/" + options.platform +
		"/oracle-demo-" + options.newId();

	[project, job, journal].forEach(function (title) {
		if (
			options.wiki.tiddlerExists(title) ||
			options.wiki.isShadowTiddler(title)
		) {
			throw new Error("Demonstration title is occupied");
		}
	});

	var task = {
		text: "В записке указан источник.",
		requiredTerms: ["источник", "дата"]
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

					registry: {
						contract: {
							form: "contract",
							executor: EXECUTOR,
							temp: false,
							book: {
								demonstration: "oracle-review"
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

						oracle: {
							form: "oracle",

							binding: {
								project: project,
								role: [],
								link: "1"
							},

							services: [{
								name: "review",
								contract: "clerus-demo-text-review-v1",
								profile: "clerus-demo-text-review",
								revision: "1",
								parameters: {
									caseSensitive: false
								}
							}]
						}
					}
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
	Preparation is administrative and is not a multi-tiddler
	transaction. The project is written first; the journal remains
	under user custody until explicitly released.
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
		"clerus-custody": "user",
		"clerus-wal-kind": "continuation",
		text: JSON.stringify(record, null, 2)
	}));

	return {
		project: project,
		job: job,
		journal: journal
	};
}

exports.prepare = prepare;