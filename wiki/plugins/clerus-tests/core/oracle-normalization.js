/*\
title: $:/plugins/clerus/tests/core/oracle-normalization.js
type: application/javascript
module-type: library
\*/

"use strict";

var Runtime = require("$:/plugins/clerus/core/runtime.js").Runtime;
var registries = require("$:/plugins/clerus/core/oracle-registry.js");
var planned = require("$:/plugins/clerus/core/planned-reaction.js");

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

function fixture(tw) {
	var wiki = new tw.Wiki();
	var platform = tw.browser ? "browser" : "node";
	var owner = "$:/clerus/jobs/oracle-normalization";
	var identityCalls = 0;
	var inputCalls = 0;
	var parameterCalls = 0;
	var handler = function () {};

	var registry = registries.create({
		contracts: [{
			id: "normalization-contract",

			normalizeInput: function (value) {
				inputCalls++;

				if (
					!value ||
					typeof value.question !== "string"
				) {
					throw new Error("Question required");
				}

				return {
					question: value.question.trim(),
					format: "structured"
				};
			},

			normalizeParameters: function (value) {
				parameterCalls++;

				if (
					!value ||
					!Number.isSafeInteger(value.limit) ||
					value.limit < 1
				) {
					throw new Error("Positive limit required");
				}

				return {
					limit: value.limit,
					mode: "strict"
				};
			},

			normalizeOutcome: function (value) {
				return value;
			}
		}],

		profiles: [{
			id: "normalization-profile",
			revision: "configuration-1",
			contract: "normalization-contract",
			adapter: "normalization-adapter",
			configuration: null
		}],

		adapters: [{
			id: "normalization-adapter",
			recovery: "manual",

			prepare: function () {
				throw new Error("No external attempt expected");
			},

			start: function () {
				throw new Error("No external execution expected");
			},

			recover: null
		}]
	});

	wiki.addTiddler(new tw.Tiddler({
		title: owner,
		type: "application/json",
		"clerus-custody": platform,
		"clerus-executor": "oracle-normalization",

		text: JSON.stringify({
			charter: { form: "charter", status: {} },

			oracle: {
				form: "oracle",
				services: [{
					name: "review",
					contract: "normalization-contract",
					profile: "normalization-profile",
					revision: "configuration-1",
					parameters: { limit: 100 }
				}]
			}
		})
	}));

	function newId() {
		identityCalls++;

		return "oracle-normalization-" +
			String(identityCalls).padStart(12, "0");
	}

	var runtime = new Runtime({
		wiki: wiki,
		Tiddler: tw.Tiddler,
		platform: platform,
		oracleRegistry: registry,
		newId: newId,

		resolveExecutor: function () {
			return handler;
		}
	});

	return {
		wiki: wiki,
		platform: platform,
		owner: owner,
		runtime: runtime,

		counts: function () {
			return {
				identities: identityCalls,
				input: inputCalls,
				parameters: parameterCalls
			};
		},

		setHandler: function (value) {
			handler = value;
		},

		prepare: function (value, configured) {
			return planned.execute({
				store: runtime.store,
				title: owner,
				platform: platform,
				event: { type: "test" },
				handler: value,
				newId: newId,
				oracleRegistry: configured === false
					? undefined
					: registry
			});
		},

		changeService: function (change) {
			var current = wiki.getTiddler(owner);
			var data = JSON.parse(current.fields.text);

			change(data.oracle.services[0]);

			wiki.addTiddler(new tw.Tiddler(current, {
				text: JSON.stringify(data)
			}));
		}
	};
}

function testNormalizedPrescription(tw) {
	var f = fixture(tw);

	var proposal = f.prepare(function (event, operational) {
		operational.get("oracle").request(
			"review",
			{ question: "  Review this  ", ignored: true },
			null
		);
	});

	var request = proposal.plan.requests[0];

	assert(request.input.question === "Review this");
	assert(request.input.format === "structured");
	assert(!Object.prototype.hasOwnProperty.call(
		request.input,
		"ignored"
	));

	assert(request.parameters.limit === 100);
	assert(request.parameters.mode === "strict");

	var declaration = JSON.parse(
		f.wiki.getTiddlerText(f.owner)
	).oracle;

	assert(
		!Object.prototype.hasOwnProperty.call(
			declaration.services[0].parameters,
			"mode"
		),
		"Normalization must not rewrite the authority document"
	);

	assert(f.counts().identities === 2);
}

function testRejectedInputConsumesNoIdentity(tw) {
	var f = fixture(tw);

	var proposal = f.prepare(function (event, operational) {
		var oracle = operational.get("oracle");

		throws(function () {
			oracle.request("review", {}, null);
		}, "Question required");

		assert(f.counts().identities === 0);

		oracle.request("review", { question: "Valid" }, null);
	});

	assert(proposal.plan.requests.length === 1);
	assert(f.counts().identities === 2);
}

function testRejectedParameters(tw) {
	var f = fixture(tw);

	f.changeService(function (service) {
		service.parameters.limit = 0;
	});

	var proposal = f.prepare(function (event, operational) {
		throws(function () {
			operational.get("oracle").request(
				"review",
				{ question: "Valid" },
				null
			);
		}, "Positive limit required");
	});

	assert(proposal.plan.requests.length === 0);
	assert(f.counts().identities === 0);
}

function testMissingRegistryAndRevisionMismatch(tw) {
	var f = fixture(tw);

	var missing = f.prepare(function (event, operational) {
		var oracle = operational.get("oracle");

		assert(oracle.inspect().active);

		throws(function () {
			oracle.request("review", { question: "Valid" }, null);
		}, "configured registry");
	}, false);

	assert(missing.plan.requests.length === 0);
	assert(f.counts().identities === 0);

	f.changeService(function (service) {
		service.revision = "configuration-2";
	});

	var mismatch = f.prepare(function (event, operational) {
		assert(operational.get("oracle").inspect().active);

		throws(function () {
			operational.get("oracle").request(
				"review",
				{ question: "Valid" },
				null
			);
		}, "mismatch");
	});

	assert(mismatch.plan.requests.length === 0);
	assert(f.counts().identities === 0);
}

function testRecoveryDoesNotRenormalize(tw) {
	var f = fixture(tw);

	f.setHandler(function (event, operational) {
		operational.get("oracle").request(
			"review",
			{ question: "  Accepted question  " },
			null
		);
	});

	var result = f.runtime.dispatch(f.owner, { type: "test" });

	assert(result.status === "completed");

	var before = f.counts();

	f.runtime.recover();
	f.runtime.recover();

	var after = f.counts();

	assert(before.input === 1);
	assert(before.parameters === 1);
	assert(after.input === before.input);
	assert(after.parameters === before.parameters);
	assert(after.identities === before.identities);
}

exports.run = function (tw) {
	var cases = [
		[
			"normalization: accepted prescription contains normalized data",
			testNormalizedPrescription
		],
		[
			"normalization: rejected input allocates no identity",
			testRejectedInputConsumesNoIdentity
		],
		[
			"normalization: invalid fixed parameters reject ordering",
			testRejectedParameters
		],
		[
			"normalization: registry and exact revision are required",
			testMissingRegistryAndRevisionMismatch
		],
		[
			"normalization: recovery does not repeat preparation",
			testRecoveryDoesNotRenormalize
		]
	];

	var results = cases.map(function (item) {
		try {
			item[1](tw);

			return {
				name: item[0],
				passed: true,
				error: null
			};
		} catch (error) {
			return {
				name: item[0],
				passed: false,
				error: String(error.stack || error)
			};
		}
	});

	return {
		passed: results.every(function (result) {
			return result.passed;
		}),
		results: results
	};
};