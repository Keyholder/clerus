/*\
title: $:/plugins/clerus/tests/core/oracle-requests.js
type: application/javascript
module-type: library
\*/

"use strict";

var Runtime = require("$:/plugins/clerus/core/runtime.js").Runtime;
var plannedReactions = require(
	"$:/plugins/clerus/core/planned-reaction.js"
);
var scopes = require("$:/plugins/clerus/core/scope.js");
var registries = require(
	"$:/plugins/clerus/core/oracle-registry.js"
);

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

	return caught;
}

function oracle(binding) {
	var result = {
		form: "oracle",

		services: [{
			name: "review",
			contract: "test-contract",
			profile: "test-profile",
			revision: "configuration-1",
			parameters: { limit: 100 }
		}]
	};

	if (binding) {
		result.binding = binding;
	}

	return result;
}

function fixture(tw, foreignCustody, bound) {
	var wiki = new tw.Wiki();
	var platform = tw.browser ? "browser" : "node";
	var foreign = platform === "node" ? "browser" : "node";
	var owner = "$:/clerus/jobs/oracle-requests";
	var authority = "$:/clerus/jobs/oracle-authority";
	var sequence = 0;
	var handler = function () {};
	var project = "Oracle Request Project";

	function addJob(title, registry, custody) {
		wiki.addTiddler(new tw.Tiddler({
			title: title,
			type: "application/json",
			"clerus-custody": custody,
			"clerus-executor": "oracle-requests",
			text: JSON.stringify(registry)
		}));
	}

	addJob(authority, {
		charter: { form: "charter", status: {} },

		root: {
			form: "mission",
			project: project,
			role: [],
			link: "10",
			issued: "0",
			children: {}
		}
	}, platform);

	addJob(owner, {
		charter: { form: "charter", status: {} },

		oracle: oracle(bound ? {
			project: project,
			role: [],
			link: "10"
		} : null)
	}, foreignCustody ? foreign : platform);

	function unchanged(value) {
		return value;
	}

	var oracleRegistry = registries.create({
		contracts: [{
			id: "test-contract",
			normalizeInput: unchanged,
			normalizeParameters: unchanged,
			normalizeOutcome: unchanged
		}],

		profiles: [{
			id: "test-profile",
			revision: "configuration-1",
			contract: "test-contract",
			adapter: "test-adapter",
			configuration: null
		}],

		adapters: [{
			id: "test-adapter",
			recovery: "manual",

			prepare: function () {
				throw new Error(
					"Ordering tests must not prepare external attempts"
				);
			},

			start: function () {
				throw new Error(
					"Ordering tests must not start external execution"
				);
			},

			recover: null
		}]
	});

	var runtime = new Runtime({
		wiki: wiki,
		Tiddler: tw.Tiddler,
		platform: platform,

		newId: function () {
			sequence++;

			return "oracle-request-identity-" +
				String(sequence).padStart(12, "0");
		},

		oracleRegistry: oracleRegistry,

		resolveExecutor: function () {
			return handler;
		}
	});

	return {
		wiki: wiki,
		platform: platform,
		owner: owner,
		authority: authority,
		runtime: runtime,

		setHandler: function (value) {
			handler = value;
		},

		prepare: function (value) {
			return plannedReactions.execute({
				store: runtime.store,
				title: owner,
				platform: platform,
				event: { type: "test" },
				handler: value,
				newId: runtime.newId,
				oracleRegistry: oracleRegistry
			});
		},

		journals: function () {
			return runtime.store.snapshot().materialized.filter(
				function (fields) {
					return fields.title.indexOf(
						"$:/clerus/wal/"
					) === 0;
				}
			);
		}
	};
}

function testRuntimeOrder(tw) {
	var f = fixture(tw);
	var receipt;
	var retainedInstrument;

	var before = f.wiki.getTiddlerText(f.owner);

	f.setHandler(function (event, operational) {
		retainedInstrument = operational.get("oracle");

		assert(retainedInstrument.inspect().active);

		var input = { material: "Original material" };

		receipt = retainedInstrument.request(
			"review",
			input,
			{ revision: 7 }
		);

		input.material = "Changed after preparation";
	});

	var result = f.runtime.dispatch(f.owner, { type: "test" });

	assert(result.status === "completed");
	assert(receipt.request !== receipt.event);
	assert(f.wiki.getTiddlerText(f.owner) === before);

	var journals = f.journals();

	assert(journals.length === 1);

	var record = JSON.parse(journals[0].text);
	var entry = record.requests[receipt.request];

	assert(record.work === null);
	assert(entry.prescription.outcomeEvent === receipt.event);
	assert(entry.prescription.input.material === "Original material");
	assert(entry.prescription.parameters.limit === 100);
	assert(entry.prescription.oracle.revision === "configuration-1");
	assert(entry.prescription.correlation.revision === 7);

	throws(function () {
		retainedInstrument.declaration();
	}, "closed");
}

function testCaughtFailure(tw) {
	var f = fixture(tw);

	var proposal = f.prepare(function (event, operational) {
		var access = operational.get("oracle");

		throws(function () {
			access.request("missing", null, null);
		}, "Unknown oracle service");

		var calls = 0;
		var input = {};

		Object.defineProperty(input, "material", {
			enumerable: true,
			get: function () {
				calls++;
				return "Must not be read";
			}
		});

		throws(function () {
			access.request("review", input, null);
		});

		assert(calls === 0);

		access.request("review", { material: "Valid" }, null);
	});

	assert(proposal.plan.requests.length === 1);
	assert(proposal.plan.requests[0].input.material === "Valid");
	assert(f.journals().length === 0);
}

function testWholeReactionRollback(tw) {
	var f = fixture(tw);

	throws(function () {
		f.prepare(function (event, operational) {
			operational.get("oracle").request(
				"review",
				null,
				null
			);

			throw new Error("Injected later reaction failure");
		});
	}, "Injected later reaction failure");

	assert(f.journals().length === 0);
}

function testForeignCustody(tw) {
	var f = fixture(tw, true);

	var before = f.wiki.getTiddlerText(f.owner);

	f.setHandler(function (event, operational) {
		operational.get("oracle").request(
			"review",
			null,
			null
		);
	});

	var result = f.runtime.dispatch(f.owner, { type: "test" });

	assert(result.status === "completed");
	assert(f.wiki.getTiddlerText(f.owner) === before);
	assert(f.journals().length === 1);

	var record = JSON.parse(f.journals()[0].text);

	assert(Object.keys(record.requests).length === 1);
	assert(record.platform === f.platform);
}

function testBinding(tw) {
	var f = fixture(tw, false, true);

	var first = f.prepare(function (event, operational) {
		var access = operational.get("oracle");

		assert(access.inspect().active);
		access.request("review", null, null);
	});

	assert(first.plan.requests.length === 1);

	/*
	The binding is owned by another job.
	Replace its generation administratively.
	*/
	var authority = f.wiki.getTiddler(f.authority);
	var registry = JSON.parse(authority.fields.text);
	registry.root.link = "11";

	f.wiki.addTiddler(new tw.Tiddler(
		authority,
		{ text: JSON.stringify(registry) }
	));

	var second = f.prepare(function (event, operational) {
		var access = operational.get("oracle");

		assert(!access.inspect().active);

		throws(function () {
			access.request("review", null, null);
		});
	});

	assert(second.plan.requests.length === 0);
}

function testCopiesAndMovement(tw) {
	var f = fixture(tw);

	var proposal = f.prepare(function (event, operational) {
		var original = operational.get("oracle");

		operational.copy("oracle", operational, "copy");

		var copy = operational.get("copy");

		assert(copy !== original);

		operational.destroy("oracle");

		throws(function () {
			original.declaration();
		}, "no longer available");

		var outgoing = operational.outgoing();

		operational.move("copy", outgoing, "oracle");

		assert(outgoing.get("oracle") === copy);

		copy.request("review", null, null);

		outgoing.move("oracle", operational, "returned");

		assert(operational.get("returned") === copy);
	});

	assert(proposal.plan.requests.length === 1);
}

function testUnsupportedContext() {
	var scope = scopes.open({
		operational: {
			charter: { form: "charter", status: {} },
			oracle: oracle()
		}
	});

	try {
		var access = scope.operational.get("oracle");

		assert(access.inspect().active);

		throws(function () {
			access.request("review", null, null);
		}, "planned persistent context");

		assert(scope.snapshot().operational.oracle.form === "oracle");
	} finally {
		scope.close();
	}
}

exports.run = function (tw) {
	var cases = [
		[
			"oracle documents: runtime accepts an isolated request",
			testRuntimeOrder
		],
		[
			"oracle documents: caught calls leave no partial request",
			testCaughtFailure
		],
		[
			"oracle documents: later reaction failure discards requests",
			testWholeReactionRollback
		],
		[
			"oracle documents: foreign custody permits registry-free order",
			testForeignCustody
		],
		[
			"oracle documents: binding follows another job's generation",
			testBinding
		],
		[
			"oracle documents: copying and movement preserve document rules",
			testCopiesAndMovement
		],
		[
			"oracle documents: unsupported context rejects ordering",
			testUnsupportedContext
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