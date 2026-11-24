/*\
title: $:/plugins/clerus/core/demo-oracle-executor.js
type: application/javascript
module-type: clerus-executor
\*/

"use strict";

var signatures = require(
	"$:/plugins/clerus/core/observation-signature.js"
);

function establish(operational, incoming) {
	if (
		!incoming ||
		incoming.keys().length !== 3 ||
		["contract", "mission", "oracle"].some(function (key) {
			return incoming.keys().indexOf(key) === -1;
		})
	) {
		throw new Error("Unexpected demonstration establishment order");
	}

	incoming.get("contract").accept("charter", {
		phase: "preparing"
	});

	incoming.move("mission", operational, "mission");
	incoming.move("oracle", operational, "oracle");

	var mission = operational.get("mission").inspect();

	if (!mission.active || !mission.readable) {
		throw new Error("Demonstration task is unavailable");
	}

	var receipt = operational.get("oracle").request(
		"review",
		mission.task,
		null
	);

	var charter = operational.get("charter");

	charter.createMemo({
		request: receipt.request,
		event: receipt.event,
		taskFingerprint: signatures.signature(mission.task)
	}, operational, "pending");

	charter.setStatus({
		phase: "waiting",
		request: receipt.request
	});
}

function complete(event, operational) {
	if (operational.keys().indexOf("pending") === -1) {
		throw new Error("Demonstration has no pending review");
	}

	var pending = operational.get("pending").data();

	if (
		event.request !== pending.request ||
		event.id !== pending.event
	) {
		throw new Error("Unexpected demonstration review outcome");
	}

	var mission = operational.get("mission").inspect();

	var applicable =
		mission.active &&
		mission.readable &&
		signatures.signature(mission.task) ===
			pending.taskFingerprint;

	var charter = operational.get("charter");

	charter.createMemo({
		request: event.request,
		attempt: event.attempt,
		applicable: applicable,
		outcome: event.outcome
	}, operational, "result");

	operational.destroy("pending");

	if (!applicable) {
		charter.setStatus({
			phase: "obsolete",
			request: event.request
		});

		return;
	}

	if (event.outcome.kind !== "conclusion") {
		charter.setStatus({
			phase: "failed",
			request: event.request,
			outcome: event.outcome.kind
		});

		return;
	}

	charter.setStatus({
		phase: "completed",
		request: event.request,
		verdict: event.outcome.data.verdict,
		missing: event.outcome.data.missing
	});
}

function execute(event, operational, incoming) {
	if (event.type === "order") {
		establish(operational, incoming);
		return;
	}

	if (event.type === "oracle-outcome") {
		complete(event, operational);
	}
}

exports.browser = execute;
exports.node = execute;