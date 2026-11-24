/*\
title: $:/plugins/clerus/tests/core/runtime.js
type: application/javascript
module-type: library
\*/

"use strict";

var Runtime = require("$:/plugins/clerus/core/runtime.js").Runtime;
var publicApi = require("$:/plugins/clerus/core/api.js");

function assert(condition, message) {
	if (!condition) {
		throw new Error(message || "Assertion failed");
	}
}

function fixture(tw, handler, publicOnly) {
	var wiki = new tw.Wiki();
	var platform = tw.browser ? "browser" : "node";
	var title =
		"$:/temp/clerus/jobs/" + platform + "/assembled-runtime";

	var sequence = 0;

	var createRuntime = publicOnly
		? publicApi.create
		: function (options) {
			return new Runtime(options);
		};

	var runtime = createRuntime({
		wiki: wiki,
		Tiddler: tw.Tiddler,
		platform: platform,

		newId: function () {
			sequence++;

			return "runtime-test-" +
				String(sequence).padStart(12, "0");
		},

		resolveExecutor: function (name) {
			return name === "runtime-test" ? handler : undefined;
		}
	});

	return {
		wiki: wiki,
		title: title,
		platform: platform,
		runtime: runtime,

		writeJob: function (extra) {
			var registry = {
				charter: {
					form: "charter",
					status: { phase: "initial" }
				}
			};

			Object.keys(extra || {}).forEach(function (key) {
				Object.defineProperty(registry, key, {
					value: extra[key],
					enumerable: true,
					writable: true,
					configurable: true
				});
			});

			wiki.addTiddler(new tw.Tiddler({
				title: title,
				type: "application/json",
				"clerus-custody": platform,
				"clerus-executor": "runtime-test",
				text: JSON.stringify(registry)
			}));
		}
	};
}

function testPersistentIncidentAndUntouchedRegistry(tw) {
	var notifications = 0;

	var f = fixture(tw, function (event) {
		if (event.type === "dismissed") {
			notifications++;
			return;
		}

		throw new Error("Assembled executor failure");
	});

	f.writeJob();

	var before = f.wiki.getTiddler(f.title).fields.text;

	var result = f.runtime.dispatch(
		f.title,
		{ type: "test" }
	);

	assert(result.errors.length === 1);
	assert(notifications === 1);

	var transition = result.errors[0].lifecycle;

	assert(transition.dismissed);
	assert(transition.incident);

	var incident = f.wiki.getTiddler(transition.incident);
	var body = JSON.parse(incident.fields.text);

	assert(incident.fields["clerus-custody"] === "user");
	assert(incident.fields["clerus-incident-kind"] === "executor-failure");
	assert(
		transition.incident.indexOf(
			"$:/clerus/incidents/" + f.platform + "/"
		) === 0
	);
	assert(
		!Object.prototype.hasOwnProperty.call(
			incident.fields,
			"clerus-wal-kind"
		)
	);
	assert(body.kind === "incident");
	assert(body.incident.owner.title === f.title);
	assert(
		body.incident.error.message ===
			"Assembled executor failure"
	);

	assert(f.wiki.getTiddler(f.title).fields.text === before);
	assert(
		f.wiki.getTiddler(f.title)
			.fields["clerus-custody"] === "user"
	);

	// Service tiddlers must not enter the organizational projection.
	assert(f.runtime.readJobs().length === 1);
}

function testObservationUsesRealReactions(tw) {
	var observed = [];
	var target = "Core2 Assembled Observation Target";

	var f = fixture(tw, function (event, operational) {
		assert(event.type === "document-change");
		assert(event.keys.length === 2);

		var document = operational.get(event.keys[0]);

		observed.push(document.text());

		operational.get("charter").setStatus({
			last: document.text()
		});
	});

	f.writeJob({
		first: target,
		second: target
	});

	assert(f.runtime.observe().length === 0);

	f.wiki.addTiddler(new tw.Tiddler({
		title: target,
		text: "changed"
	}));

	var passes = f.runtime.observe();

	assert(passes.length === 1);
	assert(passes[0].errors.length === 0);
	assert(observed.join(",") === "changed");

	assert(f.runtime.observe().length === 0);

	var registry = JSON.parse(
		f.wiki.getTiddler(f.title).fields.text
	);

	assert(registry.charter.status.last === "changed");
}

function testUnreadableJobRemainsVisible(tw) {
	var f = fixture(tw, function () {});

	f.writeJob();

	f.wiki.addTiddler(new tw.Tiddler(
		f.wiki.getTiddler(f.title),
		{ text: "null" }
	));

	var jobs = f.runtime.readJobs();
	var report = f.runtime.inspect();

	assert(jobs.length === 1);
	assert(jobs[0].registry === null);
	assert(!report.hierarchy.complete);
	assert(!report.missions.complete);
}

function testInspectionIsIsolated(tw) {
	var f = fixture(tw, function () {});

	f.writeJob();

	var report = f.runtime.inspect();

	report.jobs[0].registry.charter.status.phase = "local";

	var current = f.runtime.inspect();

	assert(
		current.jobs[0].registry.charter.status.phase === "initial"
	);
}

function testPublicManagementSurface(tw) {
	var f = fixture(tw, function () {}, true);
	var api = f.runtime;

	var expected = [
		"dispatch",
		"observe",
		"observationStatus",
		"resetObservation",
		"runDeferred",
		"drainMessages",
		"recover",
		"resume",
		"collect",
		"inspect",
		"recordWalDeletion",
		"terminateEvent",
		"resolveEvent",
		"runRequests",
		"flushRequestFacts"
	].sort();

	assert(Object.isFrozen(api));
	assert(Object.getPrototypeOf(api) === null);
	assert(
		Object.getOwnPropertyNames(api).sort().join(",") ===
			expected.join(",")
	);
	assert(Object.getOwnPropertySymbols(api).length === 0);

	expected.forEach(function (name) {
		assert(typeof api[name] === "function");
	});

	[
		"store",
		"wiki",
		"scheduler",
		"flowScheduler",
		"observer",
		"lifecycle",
		"readJobs",
		"executePersistentIngress",
		"drainMessageQueues",
		"passDepth"
	].forEach(function (name) {
		assert(api[name] === undefined, "Exposed internal member: " + name);
	});
}

function testPublicDispatchAndInspection(tw) {
	var f = fixture(tw, function (event, operational) {
		assert(event.type === "public-test");

		operational.get("charter").setStatus({
			phase: "completed"
		});
	}, true);

	f.writeJob();

	// Methods do not depend on the caller's receiver.
	var dispatch = f.runtime.dispatch;
	var inspect = f.runtime.inspect;

	var result = dispatch(f.title, { type: "public-test" });

	assert(result.errors.length === 0);

	var view = inspect();

	assert(
		view.jobs[0].registry.charter.status.phase === "completed"
	);

	view.jobs[0].registry.charter.status.phase = "local";

	assert(
		inspect().jobs[0].registry.charter.status.phase === "completed"
	);
}

function testPublicEntryKeepsRuntimeGuards(tw) {
	var f;
	var rejected = 0;

	f = fixture(tw, function () {
		[
			function () {
				f.runtime.dispatch(f.title, { type: "nested" });
			},
			function () {
				f.runtime.observe();
			},
			function () {
				f.runtime.recover();
			}
		].forEach(function (enter) {
			try {
				enter();
			} catch (error) {
				rejected++;
			}
		});
	}, true);

	f.writeJob();

	var result = f.runtime.dispatch(f.title, { type: "test" });

	assert(result.errors.length === 0);
	assert(rejected === 3);

	assert(f.runtime.recover().entries.length === 0);
}

function testRecoveryPreservesUnsupportedJournals(tw) {
	var f = fixture(tw, function () {}, true);

	["user", f.platform].forEach(function (custody, index) {
		var title =
			"$:/clerus/wal/" + f.platform +
			"/runtime-future-flow-" + index;

		var body = JSON.stringify({
			version: 2,
			kind: "flow",
			platform: f.platform
		});

		f.wiki.addTiddler(new tw.Tiddler({
			title: title,
			type: "application/json",
			"clerus-custody": custody,
			"clerus-wal-kind": "flow",
			text: body
		}));
	});

	var report = f.runtime.recover();

	assert(report.entries.length === 2);
	assert(!report.summary.complete);
	assert(report.summary.unreadable.length === 2);
	assert(report.summary.materializations === 0);
	assert(report.summary.waiting.deliveries.ready === 0);
	assert(report.summary.waiting.notifications.ready === 0);

	var seen = new Set();

	report.entries.forEach(function (entry) {
		assert(!seen.has(entry.title), "Journal was reported twice");
		seen.add(entry.title);

		assert(entry.status === "unsupported");
		assert(entry.error.indexOf("Unsupported WAL version") !== -1);

		var current = f.wiki.getTiddler(entry.title);

		assert(current.fields["clerus-custody"] === "user");
		assert(JSON.parse(current.fields.text).version === 2);
	});

	var before = report.entries.map(function (entry) {
		return [
			entry.title,
			JSON.stringify(f.wiki.getTiddler(entry.title).fields)
		];
	});

	var repeated = f.runtime.recover();

	assert(repeated.entries.length === 2);
	assert(!repeated.summary.complete);

	before.forEach(function (entry) {
		assert(
			JSON.stringify(f.wiki.getTiddler(entry[0]).fields) === entry[1]
		);
	});
}

exports.run = function (tw) {
	var cases = [
		["runtime: incident survives outside the registry", testPersistentIncidentAndUntouchedRegistry],
		["runtime: observation invokes real reactions", testObservationUsesRealReactions],
		["runtime: unreadable job remains in the perspective", testUnreadableJobRemainsVisible],
		["runtime: inspection exposes isolated data", testInspectionIsIsolated],
		["public runtime: explicit frozen management surface", testPublicManagementSurface],
		["public runtime: detached dispatch and isolated inspection", testPublicDispatchAndInspection],
		["public runtime: internal entry guards remain effective", testPublicEntryKeepsRuntimeGuards],
		[
			"public runtime: recovery preserves unsupported journals without duplicate entries",
			testRecoveryPreservesUnsupportedJournals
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