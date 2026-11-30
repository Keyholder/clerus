/*\
title: $:/plugins/clerus/tests/core/source-research.js
type: application/javascript
module-type: library
\*/

"use strict";

var Runtime = require("$:/plugins/clerus/core/runtime.js").Runtime;
var registries = require("$:/plugins/clerus/core/oracle-registry.js");
var definitions = require(
	"$:/plugins/clerus/core/research-oracles.js"
);
var executor = require(
	"$:/plugins/clerus/core/research-executor.js"
);

var EXECUTOR = "$:/plugins/clerus/core/research-executor.js";
var OWNER = "$:/clerus/jobs/source-research-test";
var PROJECT = "Source Research Test";
var CORE = "$:/plugins/example/core";
var TESTS = "$:/plugins/example/tests";
var CODE = "$:/plugins/example/core/retention.js";
var TEST = "$:/plugins/example/tests/retention.js";

function assert(condition, message) {
	if (!condition) {
		throw new Error(message || "Assertion failed");
	}
}

async function turn() {
	for (var index = 0; index < 16; index++) {
		await Promise.resolve();
	}
}

async function drive(runtime) {
	for (var index = 0; index < 8; index++) {
		runtime.runRequests({ recover: false });
		await turn();
		runtime.flushRequestFacts();
		await turn();
		runtime.drainMessages();
	}
}

function fixture(tw, invalidReference) {
	var wiki = new tw.Wiki();
	var platform = tw.browser ? "browser" : "node";
	var sequence = 0;

	function addPackage(title, entry, text) {
		var tiddlers = {};
		tiddlers[entry] = {
			title: entry,
			type: "application/javascript",
			text: text
		};

		wiki.addTiddler(new tw.Tiddler({
			title: title,
			type: "application/json",
			"plugin-type": "plugin",
			text: JSON.stringify({ tiddlers: tiddlers })
		}));
	}

	addPackage(CORE, CODE, "Original implementation");
	addPackage(TESTS, TEST, "Original test");

	wiki.addTiddler(new tw.Tiddler({
		title: PROJECT,
		type: "application/json",
		"clerus-custody": "user",
		text: JSON.stringify({
			task: {
				revision: "question-1",
				question: "How is the retention rule implemented?",
				normative: "Historical incidents alone do not retain jobs.",
				sources: [
					{ source: "core", title: CODE },
					{ source: "tests", title: TEST }
				]
			},
			parts: {}
		})
	}));

	wiki.addTiddler(new tw.Tiddler({
		title: OWNER,
		type: "application/json",
		"clerus-custody": platform,
		"clerus-executor": EXECUTOR,
		text: JSON.stringify({
			charter: { form: "charter", status: {} },
			mission: {
				form: "mission",
				project: PROJECT,
				role: [],
				link: "1",
				issued: "0",
				children: {}
			},
			core: { form: "plugin-source", plugin: CORE },
			tests: { form: "plugin-source", plugin: TESTS },
			oracle: {
				form: "oracle",
				binding: {
					project: PROJECT,
					role: [],
					link: "1"
				},
				services: [{
					name: "research",
					contract: "clerus-source-research-v1",
					profile: "clerus-source-research-local",
					revision: "1",
					parameters: { maxOutputTokens: 2000 }
				}]
			}
		})
	}));

	var defs = definitions[platform]();

	if (invalidReference) {
		defs.adapters[0].start = async function (context) {
			await context.complete({
				kind: "conclusion",
				data: {
					verdict: "supported",
					summary: "Test conclusion with an invalid reference.",
					evidence: [{
						material: "not-in-the-request",
						observation: "This reference must be rejected."
					}],
					limitations: []
				},
				provenance: {
					provider: "source-research-invalid-reference-test",
					execution: context.attempt.key
				}
			});
		};
	}

	var runtime = new Runtime({
		wiki: wiki,
		Tiddler: tw.Tiddler,
		platform: platform,
		oracleRegistry: registries.create(defs),

		newId: function () {
			sequence++;
			return "source-research-" +
				String(sequence).padStart(12, "0");
		},

		resolveExecutor: function (name) {
			return name === EXECUTOR
				? executor[platform]
				: undefined;
		}
	});

	var dispatch = runtime.dispatch(OWNER, { type: "tick" });
	assert(dispatch.status === "completed");

	function registry() {
		return JSON.parse(wiki.getTiddlerText(OWNER));
	}

	assert(registry().charter.status.phase === "waiting");

	return {
		wiki: wiki,
		runtime: runtime,
		registry: registry,
		addPackage: addPackage
	};
}

async function testWholeCycle(tw) {
	var f = fixture(tw);
	var pending = f.registry().pending.data;

	assert(pending.input.materials.length === 2);
	assert(pending.input.materials[0].fields.text ===
		"Original implementation");
	assert(pending.input.materials[1].fields.text ===
		"Original test");

	await drive(f.runtime);

	var registry = f.registry();

	assert(registry.charter.status.phase === "completed");
	assert(registry.charter.status.verdict === "undetermined");
	assert(registry.result.data.referencesValid);
	assert(registry.result.data.freshness.current);
	assert(!Object.prototype.hasOwnProperty.call(registry, "pending"));
	assert(f.runtime.inspect().requestService.failures.length === 0);
}

async function testChangedSource(tw) {
	var f = fixture(tw);

	f.addPackage(CORE, CODE, "Updated implementation");

	await drive(f.runtime);

	var registry = f.registry();
	var result = registry.result.data;

	assert(registry.charter.status.phase === "obsolete");
	assert(!result.freshness.current);
	assert(result.input.materials[0].fields.text ===
		"Original implementation");
}

async function testChangedTask(tw) {
	var f = fixture(tw);
	var stored = f.wiki.getTiddler(PROJECT);
	var tree = JSON.parse(stored.fields.text);

	tree.task.revision = "question-2";

	f.wiki.addTiddler(new tw.Tiddler(stored, {
		text: JSON.stringify(tree)
	}));

	await drive(f.runtime);

	assert(f.registry().charter.status.phase === "obsolete");
	assert(f.registry().result.data.input.revision === "question-1");
}

async function testInvalidReference(tw) {
	var f = fixture(tw, true);

	await drive(f.runtime);

	var registry = f.registry();

	assert(registry.charter.status.phase === "invalid");
	assert(!registry.result.data.referencesValid);
	assert(registry.result.data.freshness.current);
	assert(f.runtime.inspect().requestService.failures.length === 0);
}

exports.run = async function (tw) {
	var cases = [
		["source documents to preserved research conclusion", testWholeCycle],
		["changed source does not rewrite historical input", testChangedSource],
		["changed task makes the conclusion obsolete", testChangedTask],
		["unknown evidence reference prevents acceptance", testInvalidReference]
	];

	var results = [];

	for (var index = 0; index < cases.length; index++) {
		var item = cases[index];

		try {
			await item[1](tw);

			results.push({
				name: item[0],
				passed: true,
				error: null
			});
		} catch (error) {
			results.push({
				name: item[0],
				passed: false,
				error: String(error.stack || error)
			});
		}
	}

	return {
		passed: results.every(function (result) {
			return result.passed;
		}),
		results: results
	};
};