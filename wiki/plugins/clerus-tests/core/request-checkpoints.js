/*\
title: $:/plugins/clerus/tests/core/request-checkpoints.js
type: application/javascript
module-type: library
\*/

"use strict";

var Runtime = require("$:/plugins/clerus/core/runtime.js").Runtime;
var works = require(
	"$:/plugins/clerus/core/work-schema.js"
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

function fixture(tw) {
	var wiki = new tw.Wiki();
	var platform = tw.browser ? "browser" : "node";
	var owner = "$:/clerus/jobs/request-checkpoints";
	var sequence = 0;
	var resolverCalls = 0;

	var requestId = "request-checkpoint-request-0001";
	var attemptId = "request-checkpoint-attempt-0001";

	wiki.addTiddler(new tw.Tiddler({
		title: owner,
		type: "application/json",
		"clerus-custody": platform,
		"clerus-executor": "request-checkpoints",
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

				return "request-checkpoint-infrastructure-" +
					String(sequence).padStart(12, "0");
			},

			resolveExecutor: function () {
				resolverCalls++;
				throw new Error("Executor must not be resolved");
			}
		});
	}

	var current = runtime();

	var journal = current.continuations.accept({
		version: 3,
		id: "request-checkpoint-work-0001",
		checks: [],
		transitions: [],
		blocks: [],
		emits: [],

		requests: [{
			version: 1,
			id: requestId,
			outcomeEvent: "request-checkpoint-outcome-0001",
			platform: platform,

			recipient: {
				title: owner,
				executor: "request-checkpoints"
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

	current.continuations.registerAttempt(
		journal,
		requestId,
		{
			version: 1,
			id: attemptId,
			adapter: "test-adapter-v1",
			recovery: "recoverable",
			key: "stable-checkpoint-key-0001",
			revision: 0,
			checkpoint: null
		}
	);

	function record() {
		return JSON.parse(wiki.getTiddlerText(journal));
	}

	return {
		wiki: wiki,
		platform: platform,
		owner: owner,
		runtime: current,
		restart: runtime,
		journal: journal,
		requestId: requestId,
		attemptId: attemptId,
		record: record,

		update: function (revision, checkpoint) {
			return current.continuations.checkpointAttempt(
				journal,
				requestId,
				attemptId,
				revision,
				checkpoint
			);
		},

		assertNoExecutor: function () {
			assert(resolverCalls === 0);
		}
	};
}

function testUpdateAndConfirmation(tw) {
	var f = fixture(tw);
	var source = { providerId: "job-17", cursor: [1, 2] };

	var first = f.update(0, source);

	assert(first.status === "updated");
	assert(first.revision === 1);

	source.cursor.push(3);

	var attempt = f.record().requests[f.requestId].attempt;

	assert(attempt.revision === 1);
	assert(attempt.checkpoint.cursor.length === 2);

	var before = f.wiki.getTiddlerText(f.journal);
	var originalApply = f.runtime.store.apply;

	f.runtime.store.apply = function () {
		throw new Error("Confirmation must not write");
	};

	try {
		var confirmed = f.update(0, {
			cursor: [1, 2],
			providerId: "job-17"
		});

		assert(confirmed.status === "already-updated");
		assert(confirmed.revision === 1);
	} finally {
		f.runtime.store.apply = originalApply;
	}

	assert(f.wiki.getTiddlerText(f.journal) === before);
	f.assertNoExecutor();
}

function testRevisionConflicts(tw) {
	var f = fixture(tw);

	f.update(0, { cursor: 1 });

	throws(function () {
		f.update(0, { cursor: 2 });
	}, "revision conflict");

	throws(function () {
		f.update(2, { cursor: 3 });
	}, "revision conflict");

	f.update(1, { cursor: 2 });

	var before = f.wiki.getTiddlerText(f.journal);

	/*
	No indefinite history is retained for old checkpoint updates.
	*/
	throws(function () {
		f.update(0, { cursor: 1 });
	}, "revision conflict");

	assert(f.wiki.getTiddlerText(f.journal) === before);
}

function testWrongAttemptAndInvalidRevision(tw) {
	var f = fixture(tw);
	var before = f.wiki.getTiddlerText(f.journal);

	throws(function () {
		f.runtime.continuations.checkpointAttempt(
			f.journal,
			f.requestId,
			"another-checkpoint-attempt-0001",
			0,
			null
		);
	}, "does not match");

	[-1, 0.5, Number.MAX_SAFE_INTEGER].forEach(function (revision) {
		throws(function () {
			f.update(revision, null);
		}, "expected attempt revision");
	});

	assert(f.wiki.getTiddlerText(f.journal) === before);
}

function testInterruptedWrite(tw, afterWrite) {
	var f = fixture(tw);
	var originalApply = f.runtime.store.apply;
	var injected = false;
	var checkpoint = { providerId: "job-17" };

	f.runtime.store.apply = function (effect) {
		if (effect.title === f.journal && !injected) {
			injected = true;

			if (afterWrite) {
				originalApply.call(this, effect);
			}

			throw new Error("Injected checkpoint interruption");
		}

		return originalApply.call(this, effect);
	};

	var error;

	try {
		error = throws(function () {
			f.update(0, checkpoint);
		}, "Injected checkpoint interruption");
	} finally {
		f.runtime.store.apply = originalApply;
	}

	assert(injected);
	assert(error.acceptanceUncertain);
	assert(error.obligationTitle === f.journal);

	assert(
		f.record().requests[f.requestId].attempt.revision ===
			(afterWrite ? 1 : 0)
	);

	var restarted = f.restart();

	var result = restarted.continuations.checkpointAttempt(
		f.journal,
		f.requestId,
		f.attemptId,
		0,
		checkpoint
	);

	assert(
		result.status === (
			afterWrite ? "already-updated" : "updated"
		)
	);

	assert(result.revision === 1);
	f.assertNoExecutor();
}

function testBeforeWrite(tw) {
	testInterruptedWrite(tw, false);
}

function testAfterWrite(tw) {
	testInterruptedWrite(tw, true);
}

function testPreservesActiveWork(tw) {
	var f = fixture(tw);
	var record = f.record();

	/*
	Administrative fixture: accepted independent work in the
	same continuation while the external attempt is pending.
	*/
	record.work = {
		version: 3,
		id: "checkpoint-concurrent-work-0001",
		checks: [],
		transitions: [],
		blocks: [],
		requests: [],

		emits: [{
			id: "checkpoint-concurrent-activation-0001",
			event: {
				kind: "activation",
				recipient: {
					title: f.owner,
					executor: "request-checkpoints"
				}
			}
		}]
	};

	f.wiki.addTiddler(new tw.Tiddler(
		f.wiki.getTiddler(f.journal),
		{ text: JSON.stringify(record) }
	));

	var before = f.record();

	f.update(0, { providerId: "job-17" });

	var after = f.record();

	assert(
		works.fingerprint(after.work) ===
			works.fingerprint(before.work),
		"Checkpoint update must preserve accepted work content"
	);

	assert(
		JSON.stringify(after.events) ===
			JSON.stringify(before.events)
	);

	assert(
		JSON.stringify(after.evidence) ===
			JSON.stringify(before.evidence)
	);

	assert(
		JSON.stringify(after.diagnostics) ===
			JSON.stringify(before.diagnostics)
	);

	assert(
		after.requests[f.requestId].attempt.revision === 1
	);

	f.assertNoExecutor();
}

function testUserCustody(tw) {
	var f = fixture(tw);

	f.wiki.addTiddler(new tw.Tiddler(
		f.wiki.getTiddler(f.journal),
		{ "clerus-custody": "user" }
	));

	var before = f.wiki.getTiddlerText(f.journal);

	throws(function () {
		f.update(0, { providerId: "job-17" });
	}, "not locally owned");

	assert(f.wiki.getTiddlerText(f.journal) === before);
}

function testNoAccessorExecution(tw) {
	var f = fixture(tw);
	var calls = 0;
	var value = {};

	Object.defineProperty(value, "providerId", {
		enumerable: true,
		get: function () {
			calls++;
			return "job-17";
		}
	});

	throws(function () {
		f.update(0, value);
	});

	assert(calls === 0);

	assert(
		f.record().requests[f.requestId].attempt.revision === 0
	);
}

exports.run = function (tw) {
	var cases = [
		[
			"checkpoints: isolated update and write-free confirmation",
			testUpdateAndConfirmation
		],
		[
			"checkpoints: stale and future revisions are rejected",
			testRevisionConflicts
		],
		[
			"checkpoints: attempt and revision validation",
			testWrongAttemptAndInvalidRevision
		],
		[
			"checkpoints: interruption before write",
			testBeforeWrite
		],
		[
			"checkpoints: interruption after write",
			testAfterWrite
		],
		[
			"checkpoints: active work and sibling state are preserved",
			testPreservesActiveWork
		],
		[
			"checkpoints: user custody forbids updates",
			testUserCustody
		],
		[
			"checkpoints: accessors are not invoked",
			testNoAccessorExecution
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