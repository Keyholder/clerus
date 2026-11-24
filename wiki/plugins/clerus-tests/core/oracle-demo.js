/*\
title: $:/plugins/clerus/tests/core/oracle-demo.js
type: application/javascript
module-type: library
\*/

"use strict";

var Runtime = require("$:/plugins/clerus/core/runtime.js").Runtime;
var registries = require("$:/plugins/clerus/core/oracle-registry.js");
var demo = require("$:/plugins/clerus/core/oracle-demo-management.js");
var definitions = require("$:/plugins/clerus/core/demo-oracles.js");
var executor = require(
	"$:/plugins/clerus/core/demo-oracle-executor.js"
);

var EXECUTOR = "$:/plugins/clerus/core/demo-oracle-executor.js";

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

function fixture(tw) {
	var wiki = new tw.Wiki();
	var platform = tw.browser ? "browser" : "node";
	var sequence = 0;

	function newId() {
		sequence++;

		return "oracle-demo-test-" +
			String(sequence).padStart(12, "0");
	}

	var registry = registries.create(
		definitions[platform]({ platform: platform })
	);

	function runtime() {
		return new Runtime({
			wiki: wiki,
			Tiddler: tw.Tiddler,
			platform: platform,
			newId: newId,
			oracleRegistry: registry,

			continuationRetention: {
				delay: 100000,
				now: function () {
					return 1000;
				}
			},

			resolveExecutor: function (name) {
				return name === EXECUTOR
					? executor[platform]
					: undefined;
			}
		});
	}

	var prepared = demo.prepare({
		wiki: wiki,
		Tiddler: tw.Tiddler,
		platform: platform,
		newId: newId,
		now: function () {
			return 1000;
		},
		retentionDelay: 100000
	});

	var current = runtime();

	assert(!wiki.tiddlerExists(prepared.job));

	current.recover();

	assert(!wiki.tiddlerExists(prepared.job));

	wiki.addTiddler(new tw.Tiddler(
		wiki.getTiddler(prepared.journal),
		{ "clerus-custody": platform }
	));

	current.recover();
	current.drainMessages();

	function jobRegistry() {
		return JSON.parse(wiki.getTiddlerText(prepared.job));
	}

	assert(jobRegistry().charter.status.phase === "waiting");

	return {
		wiki: wiki,
		platform: platform,
		runtime: current,
		restart: runtime,
		registry: registry,
		newId: newId,
		prepared: prepared,
		jobRegistry: jobRegistry
	};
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

async function testWholeCycle(tw) {
	var f = fixture(tw);

	await drive(f.runtime);

	var registry = f.jobRegistry();
	var status = registry.charter.status;

	assert(status.phase === "completed");
	assert(status.verdict === "revise");
	assert(status.missing.length === 1);
	assert(status.missing[0] === "дата");

	assert(!Object.prototype.hasOwnProperty.call(registry, "pending"));
	assert(registry.result.data.applicable);
	assert(registry.result.data.outcome.kind === "conclusion");

	var summary = f.runtime.inspect().obligations;

	assert(summary.complete);
	assert(summary.requests.ready === 0);
	assert(summary.waiting.outcomes.ready === 0);
	assert(f.runtime.inspect().requestService.failures.length === 0);
}

async function testChangedTask(tw) {
	var f = fixture(tw);
	var tiddler = f.wiki.getTiddler(f.prepared.project);
	var tree = JSON.parse(tiddler.fields.text);

	/*
	The request is already accepted. Modify the current task,
	not the fixed input of the pending request.
	*/
	tree.task.text = "Теперь указаны источник и дата.";

	f.wiki.addTiddler(new tw.Tiddler(tiddler, {
		text: JSON.stringify(tree)
	}));

	await drive(f.runtime);

	var registry = f.jobRegistry();

	assert(registry.charter.status.phase === "obsolete");
	assert(registry.result.data.applicable === false);

	/*
	The saved conclusion still belongs to the old question.
	*/
	assert(
		registry.result.data.outcome.data.missing[0] === "дата"
	);
}

async function testExistingAttemptRecovery(tw) {
	var f = fixture(tw);
	var record = JSON.parse(
		f.wiki.getTiddlerText(f.prepared.journal)
	);

	var requestId = Object.keys(record.requests)[0];
	var prescription =
		record.requests[requestId].prescription;

	var binding = f.registry.resolve(prescription.oracle);

	var attempt = binding.prepare(
		prescription,
		f.newId()
	);

	f.runtime.continuations.registerAttempt(
		f.prepared.journal,
		requestId,
		attempt
	);

	var restarted = f.restart();
	var report = restarted.runRequests();

	assert(report.started.length === 0);
	assert(report.recovered.length === 1);

	await turn();
	await drive(restarted);

	assert(f.jobRegistry().charter.status.phase === "completed");
	assert(restarted.inspect().requestService.failures.length === 0);
}

exports.run = async function (tw) {
	var cases = [
		[
			"oracle demo: project to reviewed working status",
			testWholeCycle
		],
		[
			"oracle demo: changed task makes the old conclusion inapplicable",
			testChangedTask
		],
		[
			"oracle demo: registered attempt continues through recovery",
			testExistingAttemptRecovery
		]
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