/*\
title: $:/plugins/clerus/tests/core/request-publication.js
type: application/javascript
module-type: library
\*/

"use strict";

var Runtime = require("$:/plugins/clerus/core/runtime.js").Runtime;
var proposalWork = require("$:/plugins/clerus/core/proposal-work.js");

function assert(condition, message) {
	if (!condition) {
		throw new Error(message || "Assertion failed");
	}
}

function fixture(tw) {
	var wiki = new tw.Wiki();
	var platform = tw.browser ? "browser" : "node";
	var owner = "$:/clerus/jobs/request-publication";
	var sequence = 0;
	var resolverCalls = 0;

	wiki.addTiddler(new tw.Tiddler({
		title: owner,
		type: "application/json",
		"clerus-custody": platform,
		"clerus-executor": "request-publication",
		text: JSON.stringify({
			charter: {
				form: "charter",
				status: {}
			}
		})
	}));

	function runtime() {
		return new Runtime({
			wiki: wiki,
			Tiddler: tw.Tiddler,
			platform: platform,

			newId: function () {
				sequence++;
				return "request-publication-" +
					String(sequence).padStart(12, "0");
			},

			resolveExecutor: function () {
				resolverCalls++;
				throw new Error(
					"Request publication must not resolve executors"
				);
			}
		});
	}

	var current = runtime();

	var prescription = {
		version: 1,
		id: "request-publication-request-0001",
		outcomeEvent: "request-publication-outcome-0001",
		platform: platform,

		recipient: {
			title: owner,
			executor: "request-publication"
		},

		oracle: {
			contract: "test-contract",
			profile: "test-profile",
			revision: "configuration-1"
		},

		input: { question: "Test question" },
		parameters: null,
		correlation: null
	};

	var work = proposalWork.convert({
		version: 1,

		owner: {
			title: owner,
			executor: "request-publication",
			state: current.store.read(owner).fields
		},

		plan: {
			version: 1,
			effects: [],
			messages: [],
			deferred: [],
			requests: [prescription]
		}
	}, "request-publication-work-0001", platform);

	var journal = current.continuations.accept(work);

	function record() {
		return JSON.parse(wiki.getTiddlerText(journal));
	}

	function heldBy(kind) {
		return current.inspect().retention.retained.some(
			function (entry) {
				return entry.title === owner &&
					entry.reasons.some(function (reason) {
						return reason.kind === kind &&
							reason.wal === journal;
					});
			}
		);
	}

	return {
		wiki: wiki,
		platform: platform,
		owner: owner,
		runtime: current,
		restart: runtime,
		journal: journal,
		request: prescription,
		record: record,
		heldBy: heldBy,

		assertNoExecutor: function () {
			assert(resolverCalls === 0);
		},

		restore: function () {
			wiki.addTiddler(new tw.Tiddler(
				wiki.getTiddler(journal),
				{ "clerus-custody": platform }
			));
		}
	};
}

function testPublication(tw) {
	var f = fixture(tw);
	var before = f.record();

	assert(before.version === 3);
	assert(before.work !== null);
	assert(Object.keys(before.requests).length === 0);
	assert(f.heldBy("planned-request"));

	f.runtime.recover();

	var after = f.record();

	assert(after.work === null);
	assert(Object.keys(after.events).length === 0);
	assert(Object.keys(after.requests).length === 1);
	assert(after.requests[f.request.id].mode === "ready");
	assert(after.requests[f.request.id].attempt === null);
	assert(
		after.evidence.requests[f.request.id]
			.outcomeEvent === f.request.outcomeEvent
	);

	assert(f.heldBy("waiting-request"));
	assert(!f.heldBy("planned-request"));
	assert(
		f.wiki.getTiddler(f.journal)
			.fields["clerus-custody"] === f.platform
	);

	var summary = f.runtime.inspect().obligations;

	assert(summary.complete);
	assert(summary.materializations === 0);
	assert(summary.plannedRequests === 0);
	assert(summary.requests.ready === 1);

	/*
	No materialization remains to block the owner.
	Waiting is an obligation, not an active work.
	*/
	assert(!f.runtime.inspect().retention.unretained.includes(f.owner));

	var restarted = f.restart();
	restarted.recover();

	assert(f.wiki.tiddlerExists(f.journal));
	assert(Object.keys(f.record().requests).length === 1);
	f.assertNoExecutor();
}

function testPublicationInterruption(tw, afterWrite) {
	var f = fixture(tw);
	var originalApply = f.runtime.store.apply;
	var injected = false;
	var caught = null;

	f.runtime.store.apply = function (effect) {
		if (effect.title === f.journal && !injected) {
			injected = true;

			if (afterWrite) {
				originalApply.call(this, effect);
			}

			throw new Error("Injected request publication interruption");
		}

		return originalApply.call(this, effect);
	};

	try {
		f.runtime.continuations.resume(f.journal);
	} catch (error) {
		caught = error;
	} finally {
		f.runtime.store.apply = originalApply;
	}

	assert(injected);
	assert(caught);

	var record = f.record();

	assert(
		f.wiki.getTiddler(f.journal)
			.fields["clerus-custody"] === "user"
	);

	assert(
		(record.work === null) === afterWrite
	);

	assert(
		Object.keys(record.requests).length ===
			(afterWrite ? 1 : 0)
	);

	assert(
		f.heldBy(afterWrite ? "waiting-request" : "planned-request")
	);

	f.restore();
	f.restart().recover();

	assert(f.record().work === null);
	assert(Object.keys(f.record().requests).length === 1);
	assert(
		Object.keys(f.record().evidence.requests).length === 1
	);

	f.assertNoExecutor();
}

function testBeforePublicationWrite(tw) {
	testPublicationInterruption(tw, false);
}

function testAfterPublicationWrite(tw) {
	testPublicationInterruption(tw, true);
}

function testUserCustody(tw) {
	var f = fixture(tw);

	f.runtime.recover();

	f.wiki.addTiddler(new tw.Tiddler(
		f.wiki.getTiddler(f.journal),
		{ "clerus-custody": "user" }
	));

	var before = f.wiki.getTiddlerText(f.journal);
	var report = f.restart().recover();

	assert(report.entries.some(function (entry) {
		return entry.title === f.journal &&
			entry.status === "paused";
	}));

	assert(f.wiki.getTiddlerText(f.journal) === before);
	assert(f.heldBy("waiting-request"));
	f.assertNoExecutor();
}

exports.run = function (tw) {
	var cases = [
		[
			"requests: publication survives restart",
			testPublication
		],
		[
			"requests: interruption before publication write",
			testBeforePublicationWrite
		],
		[
			"requests: interruption after publication write",
			testAfterPublicationWrite
		],
		[
			"requests: user custody preserves waiting obligation",
			testUserCustody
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