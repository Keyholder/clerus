/*\
title: $:/plugins/clerus/tests/core/planned-requests.js
type: application/javascript
module-type: library
\*/

"use strict";

var Plan = require("$:/plugins/clerus/core/plan.js").Plan;
var proposals = require(
	"$:/plugins/clerus/core/proposal-schema.js"
);
var proposalWork = require(
	"$:/plugins/clerus/core/proposal-work.js"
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
}

function newPlan() {
	return new Plan({
		materialized: [],
		shadows: []
	});
}

function request(suffix) {
	return {
		version: 1,
		id: "planned-request-" + suffix,
		outcomeEvent: "planned-outcome-" + suffix,
		platform: "node",

		recipient: {
			title: "$:/clerus/jobs/planned-requests",
			executor: "planned-requests-executor"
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
}

function proposal(plan) {
	var title = "$:/clerus/jobs/planned-requests";
	var executor = "planned-requests-executor";

	return {
		version: 1,

		owner: {
			title: title,
			executor: executor,

			state: {
				title: title,
				type: "application/json",
				"clerus-custody": "node",
				"clerus-executor": executor,

				text: JSON.stringify({
					charter: {
						form: "charter",
						status: {}
					}
				})
			}
		},

		plan: plan.export()
	};
}

function testRecordingAndIsolation() {
	var plan = newPlan();
	var value = request("0001");

	assert(plan.request(value) === "recorded");

	value.input.question = "Changed outside";

	var first = plan.export();

	assert(first.requests.length === 1);
	assert(first.requests[0].input.question === "Test question");

	first.requests[0].input.question = "Changed export";

	assert(
		plan.export().requests[0].input.question ===
			"Test question"
	);

	assert(plan.request(request("0001")) === "already-recorded");
	assert(plan.export().requests.length === 1);

	plan.request(request("0002"));

	assert(
		plan.export().requests.length === 2,
		"Independent requests must not coalesce"
	);
}

function testIdentityConflicts() {
	var plan = newPlan();
	plan.request(request("0001"));

	var changed = request("0001");
	changed.input.question = "Another question";

	throws(function () {
		plan.request(changed);
	}, "reused");

	var reusedEvent = request("0002");
	reusedEvent.outcomeEvent = request("0001").outcomeEvent;

	throws(function () {
		plan.request(reusedEvent);
	}, "collide");

	var crossed = request("0003");
	crossed.id = request("0001").outcomeEvent;

	throws(function () {
		plan.request(crossed);
	}, "collide");

	assert(plan.export().requests.length === 1);
}

function testBranchRollback() {
	var plan = newPlan();

	throws(function () {
		plan.transact(function (branch) {
			branch.request(request("0001"));
			throw new Error("Injected preparation failure");
		});
	}, "Injected");

	assert(plan.export().requests.length === 0);

	plan.transact(function (branch) {
		branch.request(request("0002"));
	});

	assert(plan.export().requests.length === 1);
	assert(
		plan.export().requests[0].id ===
			request("0002").id
	);
}

function testStaleBranch() {
	var plan = newPlan();
	var branch = plan.fork();

	branch.request(request("0001"));
	plan.request(request("0002"));

	throws(function () {
		plan.accept(branch);
	}, "stale");

	assert(plan.export().requests.length === 1);
	assert(
		plan.export().requests[0].id ===
			request("0002").id
	);

	branch.abort();
}

function testSealAndAbort() {
	var plan = newPlan();
	plan.request(request("0001"));

	var sealed = plan.seal();

	assert(sealed.requests.length === 1);
	assert(plan.export().requests.length === 1);

	sealed.requests[0].input.question = "Changed";

	assert(
		plan.export().requests[0].input.question ===
			"Test question"
	);

	throws(function () {
		plan.request(request("0002"));
	}, "not open");

	var aborted = newPlan();
	aborted.request(request("0003"));
	aborted.abort();

	throws(function () {
		aborted.export();
	}, "aborted");
}

function testProposalConversion() {
	var empty = newPlan();

	assert(
		!proposals.hasConsequences(proposal(empty)),
		"An empty plan must remain empty"
	);

	var plan = newPlan();
	plan.request(request("0001"));

	var value = proposals.validate(proposal(plan));

	assert(value.plan.requests.length === 1);
	assert(proposals.hasConsequences(value));

	var work = proposalWork.convert(
		value,
		"planned-request-work-0001",
		"node"
	);

	assert(work.version === 3);
	assert(work.transitions.length === 0);
	assert(work.emits.length === 0);
	assert(work.requests.length === 1);
	assert(work.checks.length === 1);
	assert(work.blocks[0] === value.owner.title);
	assert(work.requests[0].id === request("0001").id);

	throws(function () {
		proposalWork.convert(
			value,
			"planned-request-work-0002",
			"browser"
		);
	}, "foreign request");
}

function testOwnerAndEventIdentity() {
	var plan = newPlan();
	plan.request(request("0001"));

	var wrongOwner = proposal(plan);
	wrongOwner.plan.requests[0].recipient.executor = "another";

	throws(function () {
		proposals.validate(wrongOwner);
	}, "reacting owner");

	var collision = proposal(plan);

	collision.plan.deferred = [{
		version: 1,
		kind: "deferred-event",
		id: request("0001").outcomeEvent,
		platform: "node",

		recipient: {
			title: collision.owner.title,
			executor: collision.owner.executor
		}
	}];

	throws(function () {
		proposals.validate(collision);
	}, "identity");
}

exports.run = function () {
	var cases = [
		[
			"planned requests: independent isolated prescriptions",
			testRecordingAndIsolation
		],
		[
			"planned requests: identity conflicts",
			testIdentityConflicts
		],
		[
			"planned requests: atomic branch rollback",
			testBranchRollback
		],
		[
			"planned requests: stale branch rejection",
			testStaleBranch
		],
		[
			"planned requests: sealed and aborted plans",
			testSealAndAbort
		],
		[
			"planned requests: request-only proposal conversion",
			testProposalConversion
		],
		[
			"planned requests: owner and event identity binding",
			testOwnerAndEventIdentity
		]
	];

	var results = cases.map(function (item) {
		try {
			item[1]();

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