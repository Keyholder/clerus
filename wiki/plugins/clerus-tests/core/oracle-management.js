/*\
title: $:/plugins/clerus/tests/core/oracle-management.js
type: application/javascript
module-type: library
\*/

"use strict";

var loaders = require("$:/plugins/clerus/core/oracle-modules.js");
var management = require("$:/plugins/clerus/core/management.js");
var Runtime = require("$:/plugins/clerus/core/runtime.js").Runtime;

function assert(condition, message) {
	if (!condition) {
		throw new Error(message || "Assertion failed");
	}
}

function throws(fn, fragment) {
	var caught = null;

	try {
		fn();
	} catch (error) {
		caught = error;
	}

	assert(caught, "Expected an exception");

	if (fragment) {
		assert(
			String(caught.message).indexOf(fragment) !== -1,
			"Unexpected exception: " + caught.message
		);
	}
}

function identity(value) {
	return value;
}

function definitions() {
	return {
		contracts: [{
			id: "management-contract",
			normalizeInput: identity,
			normalizeParameters: identity,
			normalizeOutcome: identity
		}],

		profiles: [{
			id: "management-profile",
			revision: "configuration-1",
			contract: "management-contract",
			adapter: "management-adapter",
			configuration: null
		}],

		adapters: [{
			id: "management-adapter",
			recovery: "idempotent",

			prepare: function (request, id) {
				return {
					version: 1,
					id: id,
					adapter: "management-adapter",
					recovery: "idempotent",
					key: request.id,
					revision: 0,
					checkpoint: null
				};
			},

			start: function (context) {
				return context.complete({
					kind: "conclusion",
					data: { answer: 42 },
					provenance: {}
				});
			},

			recover: function (context) {
				return context.complete({
					kind: "conclusion",
					data: { answer: 42 },
					provenance: {}
				});
			}
		}]
	};
}

function moduleEnvironment(tw, factories) {
	var titles = Object.create(null);

	Object.keys(factories).forEach(function (title) {
		titles[title] = {
			moduleType: "clerus-oracles"
		};
	});

	return {
		browser: tw.browser,
		Tiddler: tw.Tiddler,

		modules: {
			titles: titles,

			execute: function (title) {
				return factories[title];
			}
		}
	};
}

function testPlatformLoading(tw) {
	var calls = [];
	var env = moduleEnvironment(tw, {
		"$:/test/oracles/b": {
			node: function (context) {
				calls.push("b:" + context.platform);

				return {
					contracts: [],
					profiles: [],
					adapters: []
				};
			}
		},

		"$:/test/oracles/a": {
			node: function () {
				calls.push("a");
				return definitions();
			}
		},

		"$:/test/oracles/browser-only": {
			browser: function () {
				throw new Error("Wrong platform factory");
			}
		}
	});

	var loaded = loaders.load(env, "node");

	assert(calls.join(",") === "a,b:node");
	assert(loaded.modules.length === 2);

	var binding = loaded.registry.resolve({
		contract: "management-contract",
		profile: "management-profile",
		revision: "configuration-1"
	});

	assert(binding.adapter === "management-adapter");
}

function testDuplicateDefinitions(tw) {
	var env = moduleEnvironment(tw, {
		"$:/test/oracles/a": { node: definitions },
		"$:/test/oracles/b": { node: definitions }
	});

	throws(function () {
		loaders.load(env, "node");
	}, "Duplicate");
}

function testAsynchronousFactoryRejected(tw) {
	var env = moduleEnvironment(tw, {
		"$:/test/oracles/async": {
			node: function () {
				return Promise.resolve(definitions());
			}
		}
	});

	throws(function () {
		loaders.load(env, "node");
	}, "synchronous definition record");
}

async function turn() {
	for (var index = 0; index < 16; index++) {
		await Promise.resolve();
	}
}

async function testManagementCommands(tw) {
	var wiki = new tw.Wiki();
	var platform = tw.browser ? "browser" : "node";
	var sequence = 0;
	var delivered = 0;
	var owner = "$:/clerus/jobs/oracle-management";

	var factoryModule = {};
	factoryModule[platform] = definitions;

	var env = moduleEnvironment(tw, {
		"$:/test/oracles/configuration": factoryModule
	});

	env.modules.titles["management-executor"] = {
		moduleType: "clerus-executor"
	};

	var execute = env.modules.execute;

	env.modules.execute = function (title) {
		if (title === "management-executor") {
			var module = {};

			module[platform] = function (event) {
				if (event.type === "oracle-outcome") {
					delivered++;
				}
			};

			return module;
		}

		return execute(title);
	};

	function newId() {
		sequence++;

		return "oracle-management-identity-" +
			String(sequence).padStart(12, "0");
	}

	wiki.addTiddler(new tw.Tiddler({
		title: owner,
		type: "application/json",
		"clerus-custody": platform,
		"clerus-executor": "management-executor",
		text: JSON.stringify({
			charter: { form: "charter", status: {} }
		})
	}));

	var seed = new Runtime({
		wiki: wiki,
		Tiddler: tw.Tiddler,
		platform: platform,
		newId: newId,
		resolveExecutor: function () {
			return undefined;
		}
	});

	seed.continuations.accept({
		version: 3,
		id: "oracle-management-work-0001",
		checks: [],
		transitions: [],
		blocks: [],
		emits: [],

		requests: [{
			version: 1,
			id: "oracle-management-request-0001",
			outcomeEvent: "oracle-management-outcome-0001",
			platform: platform,

			recipient: {
				title: owner,
				executor: "management-executor"
			},

			oracle: {
				contract: "management-contract",
				profile: "management-profile",
				revision: "configuration-1"
			},

			input: null,
			parameters: null,
			correlation: null
		}]
	});

	var adapter = management.create({
		tw: env,
		wiki: wiki,
		platform: platform,
		newId: newId,
		now: function () {
			return 1000;
		},
		prototypeWalReceipts: false,
		oracleRegistry: loaders.load(env, platform).registry
	});

	try {
		adapter.command("service");

		assert(adapter.command("oracle-status").configured);

		var started = adapter.command("requests-run");

		assert(started.started.length === 1);

		await turn();

		var flushed = adapter.command("requests-flush");

		assert(flushed.accepted.length === 1);

		await turn();

		adapter.command("service");

		assert(delivered === 1);
		assert(
			adapter.command("oracle-status")
				.service.active.length === 0
		);
	} finally {
		adapter.dispose();
	}
}

exports.run = async function (tw) {
	var cases = [
		["oracle loading: ordered platform factories", testPlatformLoading],
		["oracle loading: duplicate definitions reject the registry", testDuplicateDefinitions],
		["oracle loading: asynchronous factories are rejected", testAsynchronousFactoryRejected],
		["oracle management: explicit run, flush and delivery", testManagementCommands]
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