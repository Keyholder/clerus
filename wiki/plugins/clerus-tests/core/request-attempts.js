/*\
title: $:/plugins/clerus/tests/core/request-attempts.js
type: application/javascript
module-type: library
\*/

"use strict";

var Runtime = require("$:/plugins/clerus/core/runtime.js").Runtime;
var attempts = require(
	"$:/plugins/clerus/core/request-attempt.js"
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

function attempt() {
	return {
		version: 1,
		id: "request-attempt-registration-0001",
		adapter: "test-adapter-v1",
		recovery: "idempotent",
		key: "stable-request-key-0001",
		revision: 0,
		checkpoint: null
	};
}

function fixture(tw) {
	var wiki = new tw.Wiki();
	var platform = tw.browser ? "browser" : "node";
	var owner = "$:/clerus/jobs/request-attempts";
	var sequence = 0;
	var resolverCalls = 0;

	wiki.addTiddler(new tw.Tiddler({
		title: owner,
		type: "application/json",
		"clerus-custody": platform,
		"clerus-executor": "request-attempts",
		text: JSON.stringify({
			charter: { form: "charter", status: {} }
		})
	}));

	function runtime() {
		return new Runtime({
			wiki: wiki,
			Tiddler: tw.Tiddler,
			platform: platform,

			newId: function () {
				sequence++;

				return "request-attempt-infrastructure-" +
					String(sequence).padStart(12, "0");
			},

			resolveExecutor: function () {
				resolverCalls++;
				throw new Error("Executor must not be resolved");
			}
		});
	}

	var current = runtime();
	var requestId = "request-attempt-request-0001";

	var journal = current.continuations.accept({
		version: 3,
		id: "request-attempt-work-0001",
		checks: [],
		transitions: [],
		blocks: [],
		emits: [],

		requests: [{
			version: 1,
			id: requestId,
			outcomeEvent: "request-attempt-outcome-0001",
			platform: platform,

			recipient: {
				title: owner,
				executor: "request-attempts"
			},

			oracle: {
				contract: "test-contract",
				profile: "test-profile",
				revision: "configuration-1"
			},

			input: null,
			parameters: null,
			correlation: null
		}]
	});

	current.recover();

	return {
		wiki: wiki,
		platform: platform,
		owner: owner,
		runtime: current,
		restart: runtime,
		journal: journal,
		requestId: requestId,

		entry: function () {
			return JSON.parse(
				wiki.getTiddlerText(journal)
			).requests[requestId];
		},

		register: function (value) {
			return current.continuations.registerAttempt(
				journal,
				requestId,
				value
			);
		},

		assertNoExecutor: function () {
			assert(resolverCalls === 0);
		}
	};
}

function testSchema() {
	var value = attempt();
	var result = attempts.initial(value);

	assert(result !== value);
	assert(result.checkpoint === null);

	var checkpoint = attempt();
	checkpoint.checkpoint = { providerId: "unexpected" };

	throws(function () {
		attempts.initial(checkpoint);
	}, "null checkpoint");

	var revision = attempt();
	revision.revision = 1;

	throws(function () {
		attempts.initial(revision);
	}, "revision zero");

	var invalidMode = attempt();
	invalidMode.recovery = "retry-anyway";

	throws(function () {
		attempts.validate(invalidMode);
	}, "recovery mode");
}

function testRegistration(tw) {
	var f = fixture(tw);
	var value = attempt();

	var first = f.register(value);

	assert(first.status === "registered");
	assert(first.startAllowed === true);
	assert(f.entry().attempt.id === value.id);

	var before = f.wiki.getTiddlerText(f.journal);
	var repeated = f.register(value);

	assert(repeated.status === "already-registered");
	assert(repeated.startAllowed === false);
	assert(f.wiki.getTiddlerText(f.journal) === before);

	var restarted = f.restart();

	var confirmed = restarted.continuations.registerAttempt(
		f.journal,
		f.requestId,
		value
	);

	assert(confirmed.status === "already-registered");
	assert(confirmed.startAllowed === false);

	restarted.recover();

	assert(f.entry().attempt.id === value.id);
	f.assertNoExecutor();
}

function testDifferentAttempt(tw) {
	var f = fixture(tw);
	f.register(attempt());

	var changed = attempt();
	changed.id = "request-attempt-registration-0002";

	var before = f.wiki.getTiddlerText(f.journal);

	throws(function () {
		f.register(changed);
	}, "another attempt");

	changed = attempt();
	changed.key = "another-external-key";

	throws(function () {
		f.register(changed);
	}, "another attempt");

	assert(f.wiki.getTiddlerText(f.journal) === before);
}

function testIdentityCollision(tw) {
	var f = fixture(tw);
	var value = attempt();

	value.id = f.requestId;

	var before = f.wiki.getTiddlerText(f.journal);

	throws(function () {
		f.register(value);
	}, "identity collision");

	assert(f.entry().attempt === null);
	assert(f.wiki.getTiddlerText(f.journal) === before);
}

function testInterruptedWrite(tw, afterWrite) {
	var f = fixture(tw);
	var originalApply = f.runtime.store.apply;
	var injected = false;

	f.runtime.store.apply = function (effect) {
		if (effect.title === f.journal && !injected) {
			injected = true;

			if (afterWrite) {
				originalApply.call(this, effect);
			}

			throw new Error("Injected attempt registration failure");
		}

		return originalApply.call(this, effect);
	};

	var error;

	try {
		error = throws(function () {
			f.register(attempt());
		}, "Injected attempt registration failure");
	} finally {
		f.runtime.store.apply = originalApply;
	}

	assert(injected);
	assert(error.acceptanceUncertain);
	assert(error.obligationTitle === f.journal);

	assert(
		(f.entry().attempt !== null) === afterWrite
	);

	var restarted = f.restart();

	var result = restarted.continuations.registerAttempt(
		f.journal,
		f.requestId,
		attempt()
	);

	assert(
		result.status === (
			afterWrite ? "already-registered" : "registered"
		)
	);

	assert(result.startAllowed === !afterWrite);
	assert(f.entry().attempt.id === attempt().id);
	f.assertNoExecutor();
}

function testBeforeWrite(tw) {
	testInterruptedWrite(tw, false);
}

function testAfterWrite(tw) {
	testInterruptedWrite(tw, true);
}

function testUserCustody(tw) {
	var f = fixture(tw);

	f.wiki.addTiddler(new tw.Tiddler(
		f.wiki.getTiddler(f.journal),
		{ "clerus-custody": "user" }
	));

	var before = f.wiki.getTiddlerText(f.journal);

	throws(function () {
		f.register(attempt());
	}, "not locally owned");

	assert(f.wiki.getTiddlerText(f.journal) === before);
	assert(f.entry().attempt === null);
}

exports.run = function (tw) {
	var cases = [
		["attempts: strict initial state", testSchema],
		["attempts: only new registration permits start", testRegistration],
		["attempts: different execution is rejected", testDifferentAttempt],
		["attempts: reserved identity cannot be reused", testIdentityCollision],
		["attempts: interruption before registration write", testBeforeWrite],
		["attempts: interruption after registration write", testAfterWrite],
		["attempts: user custody forbids registration", testUserCustody]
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