/*\
title: $:/plugins/clerus/tests/core/request-outcomes.js
type: application/javascript
module-type: library
\*/

"use strict";

var Runtime = require("$:/plugins/clerus/core/runtime.js").Runtime;
var works = require("$:/plugins/clerus/core/work-schema.js");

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

function outcome() {
	return {
		kind: "conclusion",
		data: { answer: 42 },
		provenance: {
			provider: "test-provider",
			execution: "provider-job-17"
		}
	};
}

function fixture(tw) {
	var wiki = new tw.Wiki();
	var platform = tw.browser ? "browser" : "node";
	var owner = "$:/clerus/jobs/request-outcomes";
	var requestId = "request-outcome-request-0001";
	var attemptId = "request-outcome-attempt-0001";
	var eventId = "request-outcome-event-0001";
	var sequence = 0;
	var calls = 0;
	var failHandler = false;
	var received = null;

	wiki.addTiddler(new tw.Tiddler({
		title: owner,
		type: "application/json",
		"clerus-custody": platform,
		"clerus-executor": "request-outcomes",
		text: JSON.stringify({
			charter: { form: "charter", status: {} }
		})
	}));

	function runtime() {
		return new Runtime({
			wiki: wiki,
			Tiddler: tw.Tiddler,
			platform: platform,

			continuationRetention: {
				delay: 100000,
				now: function () {
					return 1000;
				}
			},

			newId: function () {
				sequence++;
				return "request-outcome-infrastructure-" +
					String(sequence).padStart(12, "0");
			},

			resolveExecutor: function () {
				return function (event) {
					if (event.type !== "oracle-outcome") {
						return;
					}

					calls++;
					received = event;

					if (failHandler) {
						throw new Error("Injected outcome handler failure");
					}
				};
			}
		});
	}

	var current = runtime();

	var journal = current.continuations.accept({
		version: 3,
		id: "request-outcome-work-0001",
		checks: [],
		transitions: [],
		blocks: [],
		emits: [],

		requests: [{
			version: 1,
			id: requestId,
			outcomeEvent: eventId,
			platform: platform,

			recipient: {
				title: owner,
				executor: "request-outcomes"
			},

			oracle: {
				contract: "test-contract",
				profile: "test-profile",
				revision: "configuration-1"
			},

			input: null,
			parameters: null,
			correlation: { case: "case-17" }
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
			recovery: "idempotent",
			key: "request-outcome-external-key",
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
		requestId: requestId,
		attemptId: attemptId,
		eventId: eventId,
		journal: journal,
		runtime: current,
		restart: runtime,
		record: record,

		complete: function (value) {
			return current.continuations.completeAttempt(
				journal,
				requestId,
				attemptId,
				value
			);
		},

		calls: function () {
			return calls;
		},

		received: function () {
			return received;
		},

		failHandler: function () {
			failHandler = true;
		}
	};
}

function testCompletionAndDelivery(tw) {
	var f = fixture(tw);

	assert(f.complete(outcome()).status === "completed");

	var record = f.record();

	assert(Object.keys(record.requests).length === 0);
	assert(record.events[f.eventId].mode === "ready");
	assert(
		record.evidence.requests[f.requestId]
			.completion.attempt === f.attemptId
	);
	assert(f.calls() === 0);

	var summary = f.runtime.inspect().obligations;

	assert(summary.complete);
	assert(summary.requests.ready === 0);
	assert(summary.waiting.outcomes.ready === 1);

	var held = f.runtime.inspect().retention.retained.find(
		function (entry) {
			return entry.title === f.owner;
		}
	);

	assert(held);
	assert(held.reasons.some(function (reason) {
		return reason.kind === "waiting-event";
	}));
	assert(!held.reasons.some(function (reason) {
		return reason.kind === "waiting-request";
	}));

	f.runtime.drainMessages();

	assert(f.calls() === 1);
	assert(f.received().type === "oracle-outcome");
	assert(f.received().request === f.requestId);
	assert(f.received().outcome.data.answer === 42);
	assert(f.received().correlation.case === "case-17");
	assert(Object.isFrozen(f.received().outcome.data));

	assert(Object.keys(f.record().events).length === 0);

	var restarted = f.restart();

	var repeated = restarted.continuations.completeAttempt(
		f.journal,
		f.requestId,
		f.attemptId,
		outcome()
	);

	assert(repeated.status === "already-completed");

	restarted.drainMessages();

	assert(f.calls() === 1);
}

function testConflictingOutcome(tw) {
	var f = fixture(tw);
	f.complete(outcome());

	var before = f.wiki.getTiddlerText(f.journal);
	var changed = outcome();
	changed.data.answer = 43;

	throws(function () {
		f.complete(changed);
	}, "another outcome");

	assert(f.wiki.getTiddlerText(f.journal) === before);
}

function testInterruptedCompletion(tw, afterWrite) {
	var f = fixture(tw);
	var originalApply = f.runtime.store.apply;
	var injected = false;

	f.runtime.store.apply = function (effect) {
		if (effect.title === f.journal && !injected) {
			injected = true;

			if (afterWrite) {
				originalApply.call(this, effect);
			}

			throw new Error("Injected outcome registration failure");
		}

		return originalApply.call(this, effect);
	};

	var error;

	try {
		error = throws(function () {
			f.complete(outcome());
		}, "Injected outcome registration failure");
	} finally {
		f.runtime.store.apply = originalApply;
	}

	assert(injected);
	assert(error.acceptanceUncertain);

	var record = f.record();

	assert(
		Object.keys(record.requests).length ===
			(afterWrite ? 0 : 1)
	);
	assert(
		Object.keys(record.events).length ===
			(afterWrite ? 1 : 0)
	);

	var restarted = f.restart();

	var result = restarted.continuations.completeAttempt(
		f.journal,
		f.requestId,
		f.attemptId,
		outcome()
	);

	assert(
		result.status === (
			afterWrite ? "already-completed" : "completed"
		)
	);

	restarted.drainMessages();

	assert(f.calls() === 1);
}

function testBeforeWrite(tw) {
	testInterruptedCompletion(tw, false);
}

function testAfterWrite(tw) {
	testInterruptedCompletion(tw, true);
}

function testActiveWork(tw) {
	var f = fixture(tw);
	var record = f.record();

	record.work = {
		version: 3,
		id: "request-outcome-concurrent-work-0001",
		checks: [],
		transitions: [],
		blocks: [],
		requests: [],

		emits: [{
			id: "request-outcome-activation-0001",
			event: {
				kind: "activation",
				recipient: {
					title: f.owner,
					executor: "request-outcomes"
				}
			}
		}]
	};

	f.wiki.addTiddler(new tw.Tiddler(
		f.wiki.getTiddler(f.journal),
		{ text: JSON.stringify(record) }
	));

	var before = works.fingerprint(record.work);

	f.complete(outcome());

	assert(
		works.fingerprint(f.record().work) === before
	);
	assert(f.record().events[f.eventId].mode === "ready");

	f.runtime.drainMessages();
	assert(f.calls() === 0);

	f.runtime.recover();
	f.runtime.drainMessages();

	assert(f.calls() === 1);
}

function testHandlerFailure(tw) {
	var f = fixture(tw);
	f.failHandler();
	f.complete(outcome());

	f.runtime.drainMessages();

	var record = f.record();

	assert(f.calls() === 1);
	assert(Object.keys(record.requests).length === 0);
	assert(record.events[f.eventId].mode === "paused");
	assert(
		record.evidence.requests[f.requestId]
			.completion !== null
	);
	assert(
		f.wiki.getTiddler(f.journal)
			.fields["clerus-custody"] === "user"
	);
}

exports.run = function (tw) {
	var cases = [
		[
			"outcomes: durable delivery and consumed-event deduplication",
			testCompletionAndDelivery
		],
		[
			"outcomes: conflicting completion is rejected",
			testConflictingOutcome
		],
		[
			"outcomes: interruption before completion write",
			testBeforeWrite
		],
		[
			"outcomes: interruption after completion write",
			testAfterWrite
		],
		[
			"outcomes: active work delays delivery but not registration",
			testActiveWork
		],
		[
			"outcomes: handler failure preserves the outcome event",
			testHandlerFailure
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