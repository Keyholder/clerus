/*\
title: $:/plugins/clerus/tests/core/continuations.js
type: application/javascript
module-type: library
\*/

"use strict";

var Runtime = require("$:/plugins/clerus/core/runtime.js").Runtime;
var stores = require("$:/plugins/clerus/core/store.js");
var barriers = require(
	"$:/plugins/clerus/core/materialization-barrier.js"
);
var retention = require("$:/plugins/clerus/core/retention.js");
var continuationSchema = require(
	"$:/plugins/clerus/core/continuation-schema.js"
);

function assert(condition, message) {
	if (!condition) {
		throw new Error(message || "Assertion failed");
	}
}

function fixture(tw, retention) {
	var wiki = new tw.Wiki();
	var platform = tw.browser ? "browser" : "node";
	var first = "$:/clerus/jobs/continuation-first";
	var second = "$:/clerus/jobs/continuation-second";
	var referenced = "$:/clerus/jobs/continuation-referenced";
	var sequence = 0;

	[first, second, referenced].forEach(function (title) {
		wiki.addTiddler(new tw.Tiddler({
			title: title,
			type: "application/json",
			"clerus-custody": platform,
			"clerus-executor": "continuation-test",
			text: JSON.stringify({
				charter: {
					form: "charter",
					status: { phase: "initial" }
				}
			})
		}));
	});

	function runtime() {
		return new Runtime({
			wiki: wiki,
			Tiddler: tw.Tiddler,
			platform: platform,
			newId: function () {
				sequence++;
				return "continuation-test-" +
					String(sequence).padStart(12, "0");
			},
			resolveExecutor: function () {
				return function () {
					throw new Error(
						"Material recovery must not invoke executors"
					);
				};
			},
			continuationRetention: retention
		});
	}

	var current = runtime();

	function work(id) {
		return {
			version: 3,
			id: id,
			checks: [],
			transitions: [first, second].map(function (title) {
				var before = current.store.read(title).fields;

				return stores.transition(
					title,
					before,
					Object.assign({}, before, {
						text: JSON.stringify({
							charter: {
								form: "charter",
								status: { phase: "completed" }
							},
							reference: referenced
						})
					})
				);
			}),
			blocks: [],
			emits: [],
			requests: []
		};
	}

	function publish(name, value, custody) {
		var title = "$:/clerus/wal/" + platform + "/" + name;

		var record = {
			version: 3,
			kind: "continuation",
			platform: platform,
			retainUntil: retention
				? retention.now() + retention.delay
				: 0,
			work: value,
			events: {},
			requests: {},
			evidence: {
				identities: {},
				requests: {},
				receipts: {}
			},
			diagnostics: []
		};

		wiki.addTiddler(new tw.Tiddler({
			title: title,
			type: "application/json",
			"clerus-custody": custody || platform,
			"clerus-wal-kind": "continuation",
			text: JSON.stringify(record)
		}));

		return title;
	}

	return {
		wiki: wiki,
		platform: platform,
		first: first,
		second: second,
		referenced: referenced,
		runtime: current,
		restart: runtime,
		work: work,
		publish: publish
	};
}

function testRuntimeRecovery(tw) {
	var f = fixture(tw);
	var title = f.publish(
		"completion",
		f.work("continuation-completion-0001")
	);

	var report = f.runtime.recover();
	var entry = report.entries.find(function (entry) {
		return entry.title === title;
	});

	assert(entry.status === "completed");
	assert(entry.results.length === 2);
	assert(!f.wiki.tiddlerExists(title));

	assert(
		JSON.parse(f.wiki.getTiddlerText(f.second))
			.charter.status.phase === "completed"
	);
}

function testUserCustodyPreservesPerspective(tw) {
	var f = fixture(tw);
	var title = f.publish(
		"paused",
		f.work("continuation-paused-000001"),
		"user"
	);

	var barrier = barriers.collect({
		store: f.runtime.store
	});

	assert(barrier.inspect().complete);
	assert(barrier.forJob(f.first).indexOf(title) !== -1);
	assert(barrier.forJob(f.second).indexOf(title) !== -1);

	var view = retention.evaluate({
		jobs: f.runtime.readJobs(),
		tiddlers: f.runtime.store.snapshot().materialized
	});

	assert(view.complete);
	assert(view.retained.some(function (entry) {
		return (
			entry.title === f.referenced &&
			entry.reasons.some(function (reason) {
				return (
					reason.kind === "planned-operational-reference" &&
					reason.wal === title
				);
			})
		);
	}));

	var report = f.runtime.recover();

	assert(report.entries.some(function (entry) {
		return entry.title === title && entry.status === "paused";
	}));

	assert(
		JSON.parse(f.wiki.getTiddlerText(f.first))
			.charter.status.phase === "initial"
	);
}

function testInterruptedRecovery(tw) {
	var f = fixture(tw);
	var title = f.publish(
		"interrupted",
		f.work("continuation-interrupted-01")
	);
	var originalBody = f.wiki.getTiddlerText(title);
	var originalApply = f.runtime.store.apply;
	var injected = false;

	f.runtime.store.apply = function (effect) {
		var result = originalApply.call(this, effect);

		if (effect.title === f.first && !injected) {
			injected = true;
			throw new Error("Interrupted after first job write");
		}

		return result;
	};

	try {
		var report = f.runtime.recover();

		assert(report.entries.some(function (entry) {
			return entry.title === title && entry.status === "failed";
		}));
	} finally {
		f.runtime.store.apply = originalApply;
	}

	assert(injected);
	assert(f.wiki.getTiddlerText(title) === originalBody);
	assert(
		f.wiki.getTiddler(title).fields["clerus-custody"] === "user"
	);

	f.wiki.addTiddler(new tw.Tiddler(
		f.wiki.getTiddler(title),
		{ "clerus-custody": f.platform }
	));

	var restarted = f.restart();
	var recovered = restarted.recover();
	var entry = recovered.entries.find(function (entry) {
		return entry.title === title;
	});

	assert(entry.status === "completed");
	assert(entry.results[0] === "already-applied");
	assert(entry.results[1] === "applied");
	assert(!f.wiki.tiddlerExists(title));
}

function testConflictingJournalsHaveNoWinner(tw) {
	var f = fixture(tw);

	var firstWal = f.publish(
		"conflict-a",
		f.work("continuation-conflict-0001")
	);

	var secondWal = f.publish(
		"conflict-b",
		f.work("continuation-conflict-0002")
	);

	var report = f.runtime.recover();

	[firstWal, secondWal].forEach(function (title) {
		assert(report.entries.some(function (entry) {
			return entry.title === title && entry.status === "failed";
		}));

		assert(
			f.wiki.getTiddler(title).fields["clerus-custody"] === "user"
		);
	});

	assert(
		JSON.parse(f.wiki.getTiddlerText(f.first))
			.charter.status.phase === "initial"
	);
}

function testUnrelatedWorksCanComplete(tw) {
	var f = fixture(tw);
	var a = f.work("continuation-independent-01");
	var b = f.work("continuation-independent-02");

	a.transitions = [a.transitions[0]];
	b.transitions = [b.transitions[1]];

	var aTitle = f.publish("independent-a", a);
	var bTitle = f.publish("independent-b", b);

	var report = f.runtime.recover();

	[aTitle, bTitle].forEach(function (title) {
		assert(report.entries.some(function (entry) {
			return entry.title === title && entry.status === "completed";
		}));
		assert(!f.wiki.tiddlerExists(title));
	});
}

function testUnknownWalPreventsWrites(tw) {
	var f = fixture(tw);
	var title = f.publish(
		"known",
		f.work("continuation-with-unknown-01")
	);

	var other = f.platform === "browser" ? "node" : "browser";

	f.wiki.addTiddler(new tw.Tiddler({
		title: "$:/clerus/wal/" + other + "/unknown",
		type: "application/json",
		"clerus-custody": "user",
		"clerus-wal-kind": "future-kind",
		text: JSON.stringify({
			version: 99,
			kind: "future-kind",
			platform: other
		})
	}));

	var report = f.runtime.recover();

	assert(report.entries.some(function (entry) {
		return entry.title === title && entry.status === "failed";
	}));

	assert(
		JSON.parse(f.wiki.getTiddlerText(f.first))
			.charter.status.phase === "initial"
	);
}

function testRetainedEmptyJournal(tw) {
	var now = 1000000;

	var f = fixture(tw, {
		delay: 150000,
		now: function () {
			return now;
		}
	});

	var title = f.publish(
		"retained-empty",
		f.work("continuation-retained-0001")
	);

	f.runtime.recover();

	var tiddler = f.wiki.getTiddler(title);
	var record = JSON.parse(tiddler.fields.text);

	assert(record.work === null);
	assert(Object.keys(record.events).length === 0);
	assert(record.retainUntil === 1150000);

	// Repeated servicing must not move the deadline.
	now = 1100000;
	f.runtime.recover();

	assert(
		JSON.parse(f.wiki.getTiddlerText(title)).retainUntil === 1150000
	);

	// User custody forbids timed deletion.
	f.wiki.addTiddler(new tw.Tiddler(
		f.wiki.getTiddler(title),
		{ "clerus-custody": "user" }
	));

	now = 1200000;
	f.runtime.recover();

	assert(f.wiki.tiddlerExists(title));

	f.wiki.addTiddler(new tw.Tiddler(
		f.wiki.getTiddler(title),
		{ "clerus-custody": f.platform }
	));

	f.runtime.recover();

	assert(!f.wiki.tiddlerExists(title));
}

function testPausedRemainderReturnsToUser(tw) {
	var f = fixture(tw);

	var recipient = {
		title: "$:/temp/clerus/jobs/" +
			f.platform + "/paused-remainder-recipient",
		executor: "paused-remainder-test"
	};

	var failedId = "paused-remainder-failed-0001";
	var successfulId = "paused-remainder-success-0001";

	function delivery() {
		return {
			kind: "delivery",
			type: "order",
			recipient: recipient,
			registry: {}
		};
	}

	var title = f.runtime.continuations.accept({
		version: 3,
		id: "paused-remainder-work-0001",
		checks: [],
		transitions: [],
		blocks: [],
		emits: [
			{ id: failedId, event: delivery() },
			{ id: successfulId, event: delivery() }
		],
		requests: []
	});

	f.runtime.recover();

	f.runtime.continuations.failEvent(
		title,
		failedId,
		recipient,
		new Error("One branch failed")
	);

	// A different ready branch still permits runtime service.
	assert(
		f.wiki.getTiddler(title)
			.fields["clerus-custody"] === f.platform
	);

	/*
	Simulate successful completion of the other ephemeral
	delivery at the continuation-manager boundary.
	*/
	assert(
		f.runtime.continuations.completeEphemeral(
			title,
			successfulId,
			recipient
		) === "completed"
	);

	f.runtime.continuations.resume(title);

	var tiddler = f.wiki.getTiddler(title);
	var record = JSON.parse(tiddler.fields.text);

	assert(tiddler.fields["clerus-custody"] === "user");
	assert(record.work === null);
	assert(Object.keys(record.events).length === 1);
	assert(record.events[failedId].mode === "paused");
	assert(record.diagnostics.some(function (entry) {
		return entry.event === failedId;
	}));

	// Recovery must not reclaim a user-owned obligation.
	var before = tiddler.fields.text;

	f.runtime.recover();

	assert(
		f.wiki.getTiddler(title)
			.fields["clerus-custody"] === "user"
	);
	assert(f.wiki.getTiddlerText(title) === before);
}

function testTerminationConfirmsInterruptedWrite(tw) {
	var f = fixture(tw);
	var eventId = "termination-interrupted-event-0001";
	var recipient = {
		title: f.first,
		executor: "continuation-test"
	};

	var title = f.runtime.continuations.accept({
		version: 3,
		id: "termination-interrupted-work-0001",
		checks: [],
		transitions: [],
		blocks: [],
		emits: [{
			id: eventId,
			event: {
				kind: "activation",
				recipient: recipient
			}
		}],
		requests: []
	});

	f.runtime.recover();

	f.runtime.continuations.failEvent(
		title,
		eventId,
		recipient,
		new Error("Synthetic paused activation")
	);

	var originalApply = f.runtime.store.apply;
	var injected = false;
	var caught = null;

	f.runtime.store.apply = function (effect) {
		var result = originalApply.call(this, effect);

		if (!injected && effect.title === title) {
			injected = true;
			throw new Error("Interrupted after termination write");
		}

		return result;
	};

	try {
		f.runtime.terminateEvent(title, eventId);
	} catch (error) {
		caught = error;
	} finally {
		f.runtime.store.apply = originalApply;
	}

	assert(injected);
	assert(caught);
	assert(caught.acceptanceUncertain);
	assert(caught.obligationTitle === title);
	assert(caught.eventId === eventId);
	assert(!f.runtime.executing);

	var before = f.wiki.getTiddlerText(title);

	/*
	The receipt survives runtime replacement. Repeating the
	request confirms it without another write or diagnostic.
	*/
	var restarted = f.restart();
	var result = restarted.terminateEvent(title, eventId);

	assert(result.status === "already-terminated");
	assert(f.wiki.getTiddlerText(title) === before);

	var record = JSON.parse(before);

	assert(Object.keys(record.events).length === 0);
	assert(record.diagnostics.filter(function (entry) {
		return entry.action === "user-terminated" &&
			entry.event === eventId;
	}).length === 1);
}

function terminationFixture(tw) {
	var f = fixture(tw);
	var firstId = "termination-first-event-0001";
	var secondId = "termination-second-event-0001";
	var readyId = "termination-ready-event-0001";

	function activation(title) {
		return {
			kind: "activation",
			recipient: {
				title: title,
				executor: "continuation-test"
			}
		};
	}

	var title = f.runtime.continuations.accept({
		version: 3,
		id: "termination-boundaries-work-0001",
		checks: [],
		transitions: [],
		blocks: [],
		emits: [
			{ id: firstId, event: activation(f.first) },
			{ id: secondId, event: activation(f.second) },
			{ id: readyId, event: activation(f.referenced) }
		],
		requests: []
	});

	f.runtime.recover();

	f.runtime.continuations.failEvent(
		title,
		firstId,
		{
			title: f.first,
			executor: "continuation-test"
		},
		new Error("First synthetic failure")
	);

	f.runtime.continuations.failEvent(
		title,
		secondId,
		{
			title: f.second,
			executor: "continuation-test"
		},
		new Error("Second synthetic failure")
	);

	/*
	The third event remains ready, so failEvent() has not
	automatically handed the journal to the user.
	*/
	f.wiki.addTiddler(new tw.Tiddler(
		f.wiki.getTiddler(title),
		{ "clerus-custody": "user" }
	));

	f.journal = title;
	f.firstId = firstId;
	f.secondId = secondId;
	f.readyId = readyId;

	f.record = function () {
		return JSON.parse(f.wiki.getTiddlerText(title));
	};

	return f;
}

function testTerminationPreservesSiblingEvents(tw) {
	var f = terminationFixture(tw);
	var before = f.record();

	var firstJobBefore = f.wiki.getTiddlerText(f.first);
	var secondJobBefore = f.wiki.getTiddlerText(f.second);

	var result = f.runtime.terminateEvent(
		f.journal,
		f.firstId
	);

	assert(result.status === "terminated");

	var after = f.record();

	assert(!Object.prototype.hasOwnProperty.call(
		after.events,
		f.firstId
	));

	assert(
		JSON.stringify(after.events[f.secondId]) ===
			JSON.stringify(before.events[f.secondId])
	);
	assert(
		JSON.stringify(after.events[f.readyId]) ===
			JSON.stringify(before.events[f.readyId])
	);
	assert(
		JSON.stringify(after.evidence) ===
			JSON.stringify(before.evidence)
	);
	assert(
		JSON.stringify(after.diagnostics.slice(0, -1)) ===
			JSON.stringify(before.diagnostics)
	);
	assert(after.diagnostics.length === before.diagnostics.length + 1);

	assert(
		f.wiki.getTiddler(f.journal)
			.fields["clerus-custody"] === "user"
	);
	assert(f.wiki.getTiddlerText(f.first) === firstJobBefore);
	assert(f.wiki.getTiddlerText(f.second) === secondJobBefore);

	var view = f.runtime.inspect().retention;

	assert(view.complete);
	assert(view.valid);

	function heldByThisJournal(title) {
		return view.retained.some(function (entry) {
			return entry.title === title &&
				entry.reasons.some(function (reason) {
					return reason.kind === "waiting-event" &&
						reason.wal === f.journal;
				});
		});
	}

	assert(!heldByThisJournal(f.first));
	assert(heldByThisJournal(f.second));
	assert(heldByThisJournal(f.referenced));

	/*
	Publishing the journal for further work must preserve both
	the paused sibling and the ready sibling.
	Recovery does not execute activations.
	*/
	f.wiki.addTiddler(new tw.Tiddler(
		f.wiki.getTiddler(f.journal),
		{ "clerus-custody": f.platform }
	));

	f.runtime.recover();

	var recovered = f.record();

	assert(!Object.prototype.hasOwnProperty.call(
		recovered.events,
		f.firstId
	));
	assert(recovered.events[f.secondId].mode === "paused");
	assert(recovered.events[f.readyId].mode === "ready");
	assert(
		f.wiki.getTiddler(f.journal)
			.fields["clerus-custody"] === f.platform
	);
}

function testTerminationRejectsActiveMaterialization(tw) {
	var f = terminationFixture(tw);
	var current = f.wiki.getTiddler(f.journal);
	var record = f.record();

	record.work = f.work("termination-active-material-work-0001");

	f.wiki.addTiddler(new tw.Tiddler(current, {
		text: JSON.stringify(record)
	}));

	var before = f.wiki.getTiddlerText(f.journal);
	var firstBefore = f.wiki.getTiddlerText(f.first);
	var secondBefore = f.wiki.getTiddlerText(f.second);
	var caught = null;

	try {
		f.runtime.terminateEvent(f.journal, f.firstId);
	} catch (error) {
		caught = error;
	}

	assert(caught);
	assert(
		String(caught.message).indexOf(
			"during active materialization"
		) !== -1
	);
	assert(!caught.acceptanceUncertain);
	assert(f.wiki.getTiddlerText(f.journal) === before);
	assert(f.wiki.getTiddlerText(f.first) === firstBefore);
	assert(f.wiki.getTiddlerText(f.second) === secondBefore);
	assert(!f.runtime.executing);
}

function testTerminationRetriesAfterPreWriteFailure(tw) {
	var f = terminationFixture(tw);
	var before = f.wiki.getTiddlerText(f.journal);
	var originalApply = f.runtime.store.apply;
	var injected = false;
	var caught = null;

	f.runtime.store.apply = function (effect) {
		if (effect.title === f.journal) {
			injected = true;
			throw new Error("Termination write unavailable");
		}

		return originalApply.call(this, effect);
	};

	try {
		f.runtime.terminateEvent(f.journal, f.firstId);
	} catch (error) {
		caught = error;
	} finally {
		f.runtime.store.apply = originalApply;
	}

	assert(injected);
	assert(caught);
	assert(caught.acceptanceUncertain);
	assert(caught.obligationTitle === f.journal);
	assert(caught.eventId === f.firstId);
	assert(f.wiki.getTiddlerText(f.journal) === before);
	assert(f.record().events[f.firstId].mode === "paused");
	assert(!f.runtime.executing);

	var restarted = f.restart();

	var result = restarted.terminateEvent(
		f.journal,
		f.firstId
	);

	assert(result.status === "terminated");

	var after = f.record();

	assert(!Object.prototype.hasOwnProperty.call(
		after.events,
		f.firstId
	));
	assert(after.diagnostics.filter(function (entry) {
		return entry.action === "user-terminated" &&
			entry.event === f.firstId;
	}).length === 1);

	var terminatedText = f.wiki.getTiddlerText(f.journal);

	result = restarted.terminateEvent(f.journal, f.firstId);

	assert(result.status === "already-terminated");
	assert(
		f.wiki.getTiddlerText(f.journal) === terminatedText
	);
}

function testDeadlineIsRequired(tw) {
	var f = fixture(tw);
	var title = f.publish(
		"required-deadline",
		f.work("required-deadline-work-0001")
	);

	var record = JSON.parse(f.wiki.getTiddlerText(title));
	delete record.retainUntil;

	var caught = false;

	try {
		continuationSchema.validate(record, f.platform, title);
	} catch (error) {
		caught = true;
	}

	assert(caught, "Continuation without retainUntil must be rejected");
}

function testZeroDelayStillRecordsDeadline(tw) {
	var now = 2000000;

	var f = fixture(tw, {
		delay: 0,
		now: function () {
			return now;
		}
	});

	var title = f.runtime.continuations.accept(
		f.work("zero-delay-deadline-work-0001")
	);

	var record = JSON.parse(f.wiki.getTiddlerText(title));

	assert(record.retainUntil === now);
	assert(record.work !== null);

	/*
	Deadline expiry does not discard accepted work.
	The material effects still have to be completed.
	*/
	now++;

	f.runtime.recover();

	assert(
		JSON.parse(f.wiki.getTiddlerText(f.first))
			.charter.status.phase === "completed"
	);
	assert(!f.wiki.tiddlerExists(title));
}

exports.run = function (tw) {
	var cases = [
		["runtime recovers a material continuation", testRuntimeRecovery],
		["user custody preserves barriers and retention", testUserCustodyPreservesPerspective],
		["partial materialization survives restart", testInterruptedRecovery],
		["conflicting journals have no automatic winner", testConflictingJournalsHaveNoWinner],
		["unrelated works can complete", testUnrelatedWorksCanComplete],
		["unknown WAL prevents writes", testUnknownWalPreventsWrites],
		["exhausted journal retention survives repeated servicing", testRetainedEmptyJournal],
		["paused remainder returns to user after another branch completes", testPausedRemainderReturnsToUser],
		["termination confirms an interrupted write after restart", testTerminationConfirmsInterruptedWrite],
		["termination preserves sibling events and their retention", testTerminationPreservesSiblingEvents],
		["termination rejects active materialization", testTerminationRejectsActiveMaterialization],
		["termination retries safely after a pre-write failure", testTerminationRetriesAfterPreWriteFailure],
		[
			"continuation deadline is mandatory",
			testDeadlineIsRequired
		],
		[
			"zero retention delay still records an authoritative deadline",
			testZeroDelayStillRecordsDeadline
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