/*\
title: $:/plugins/clerus/tests/core/request-service.js
type: application/javascript
module-type: library
\*/

"use strict";

var Runtime = require("$:/plugins/clerus/core/runtime.js").Runtime;
var registries = require("$:/plugins/clerus/core/oracle-registry.js");

function assert(condition, message) {
	if (!condition) {
		throw new Error(message || "Assertion failed");
	}
}

/*
Let promise continuations reach the explicit service queue.
No timers or external I/O are involved.
*/
async function turn() {
	for (var index = 0; index < 12; index++) {
		await Promise.resolve();
	}
}

function identity(value) {
	return value;
}

function fixture(tw, behavior) {
	var wiki = new tw.Wiki();
	var platform = tw.browser ? "browser" : "node";
	var owner = "$:/clerus/jobs/request-service";
	var sequence = 0;
	var starts = 0;
	var recoveries = 0;
	var deliveries = 0;

	var registry = registries.create({
		contracts: [{
			id: "test-contract",
			normalizeInput: identity,
			normalizeParameters: identity,
			normalizeOutcome: identity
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
			recovery: "idempotent",

			prepare: function (request, id) {
				return {
					version: 1,
					id: id,
					adapter: "test-adapter",
					recovery: "idempotent",
					key: request.id,
					revision: 0,
					checkpoint: null
				};
			},

			start: function (context) {
				starts++;
				return behavior(context, false);
			},

			recover: function (context) {
				recoveries++;
				return behavior(context, true);
			}
		}]
	});

	wiki.addTiddler(new tw.Tiddler({
		title: owner,
		type: "application/json",
		"clerus-custody": platform,
		"clerus-executor": "request-service",
		text: JSON.stringify({
			charter: { form: "charter", status: {} }
		})
	}));

	function runtime() {
		return new Runtime({
			wiki: wiki,
			Tiddler: tw.Tiddler,
			platform: platform,
			oracleRegistry: registry,

			newId: function () {
				sequence++;
				return "request-service-identity-" +
					String(sequence).padStart(12, "0");
			},

			resolveExecutor: function () {
				return function (event) {
					if (event.type === "oracle-outcome") {
						deliveries++;
					}
				};
			}
		});
	}

	var current = runtime();
	var requestId = "request-service-request-0001";

	var journal = current.continuations.accept({
		version: 3,
		id: "request-service-work-0001",
		checks: [],
		transitions: [],
		blocks: [],
		emits: [],

		requests: [{
			version: 1,
			id: requestId,
			outcomeEvent: "request-service-outcome-0001",
			platform: platform,

			recipient: {
				title: owner,
				executor: "request-service"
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
		runtime: current,
		restart: runtime,
		journal: journal,
		requestId: requestId,

		record: function () {
			return JSON.parse(wiki.getTiddlerText(journal));
		},

		counts: function () {
			return {
				starts: starts,
				recoveries: recoveries,
				deliveries: deliveries
			};
		}
	};
}

function outcome() {
	return {
		kind: "conclusion",
		data: { answer: 42 },
		provenance: {}
	};
}

async function testSequence(tw) {
	var f = fixture(tw, async function (context) {
		await context.checkpoint({ providerId: "job-17" });
		await context.complete(outcome());
	});

	var report = f.runtime.runRequests();

	assert(report.started.length === 1);

	await turn();

	assert(f.counts().starts === 1);
	assert(f.runtime.inspect().requestService.queuedFacts === 1);

	var repeated = f.runtime.runRequests();

	assert(repeated.started.length === 0);
	assert(repeated.recovered.length === 0);
	assert(repeated.blocked.length === 1);

	f.runtime.flushRequestFacts();
	await turn();

	assert(
		f.record().requests[f.requestId].attempt.revision === 1
	);

	f.runtime.flushRequestFacts();
	await turn();

	assert(Object.keys(f.record().requests).length === 0);
	assert(f.runtime.inspect().requestService.active.length === 0);

	f.runtime.drainMessages();

	assert(f.counts().deliveries === 1);
	assert(!f.wiki.tiddlerExists(f.journal));
}

async function testRecoveryDoesNotStart(tw) {
	var f = fixture(tw, function () {
		// Leave a durable attempt without a terminal outcome.
	});

	f.runtime.runRequests();
	await turn();

	assert(f.counts().starts === 1);

	var restarted = f.restart();
	var report = restarted.runRequests();

	assert(report.started.length === 0);
	assert(report.recovered.length === 1);

	await turn();

	assert(f.counts().starts === 1);
	assert(f.counts().recoveries === 1);
}

async function testUncertainCompletionKeepsEvidence(tw) {
	var f = fixture(tw, function (context) {
		return context.complete(outcome());
	});

	f.runtime.runRequests();
	await turn();

	var originalApply = f.runtime.store.apply;
	var injected = false;

	f.runtime.store.apply = function (effect) {
		var result = originalApply.call(this, effect);

		if (effect.title === f.journal && !injected) {
			injected = true;
			throw new Error("Interrupted after outcome registration");
		}

		return result;
	};

	var report;

	try {
		report = f.runtime.flushRequestFacts();
	} finally {
		f.runtime.store.apply = originalApply;
	}

	assert(injected);
	assert(report.errors.length === 1);
	assert(report.errors[0].acceptanceUncertain);

	/*
	The outcome is authoritative and may be processed, but the
	service still needs its completion evidence for confirmation.
	*/
	f.runtime.drainMessages();

	assert(f.counts().deliveries === 1);
	assert(f.wiki.tiddlerExists(f.journal));
	assert(Object.keys(f.record().events).length === 0);

	assert(
		f.runtime.collectionBarriers().indexOf(
			"request-facts-pending"
		) !== -1
	);

	var confirmed = f.runtime.flushRequestFacts();

	assert(confirmed.accepted.length === 1);
	assert(
		confirmed.accepted[0].result.status ===
			"already-completed"
	);

	await turn();

	assert(!f.runtime.requestService.hasPendingFacts());

	f.runtime.recover();

	assert(!f.wiki.tiddlerExists(f.journal));
	assert(f.counts().deliveries === 1);
}

async function testAdapterErrorIsNotOutcome(tw) {
	var f = fixture(tw, function () {
		throw new Error("External result is unknown");
	});

	f.runtime.runRequests();
	await turn();

	var record = f.record();

	assert(Object.keys(record.requests).length === 1);
	assert(Object.keys(record.events).length === 0);
	assert(record.requests[f.requestId].attempt !== null);

	var view = f.runtime.inspect().requestService;

	assert(view.active.length === 0);
	assert(view.failures.length === 1);
	assert(f.counts().deliveries === 0);
}

async function testFirstAttemptsOnly(tw) {
	var f = fixture(tw, function () {
		// The adapter returns without a terminal outcome.
	});

	var first = f.runtime.runRequests({ recover: false });

	assert(first.started.length === 1);

	await turn();

	assert(f.counts().starts === 1);
	assert(f.counts().recoveries === 0);

	var second = f.runtime.runRequests({ recover: false });

	assert(second.started.length === 0);
	assert(second.recovered.length === 0);
	assert(second.blocked.some(function (entry) {
		return entry.reason === "recovery-not-requested";
	}));

	await turn();

	assert(f.counts().starts === 1);
	assert(f.counts().recoveries === 0);

	/*
	Recovery remains an explicit available operation.
	*/
	var manual = f.runtime.runRequests({ recover: true });

	assert(manual.recovered.length === 1);

	await turn();

	assert(f.counts().starts === 1);
	assert(f.counts().recoveries === 1);
}

exports.run = async function (tw) {
	var cases = [
		[
			"service: ordered facts and single local invocation",
			testSequence
		],
		[
			"service: existing attempt uses recovery rather than start",
			testRecoveryDoesNotStart
		],
		[
			"service: uncertain completion protects consumed-event evidence",
			testUncertainCompletionKeepsEvidence
		],
		[
			"service: adapter exception is not a terminal outcome",
			testAdapterErrorIsNotOutcome
		],
		[
			"service: first-attempt policy never repeats saved attempts",
			testFirstAttemptsOnly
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