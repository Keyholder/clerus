/*\
title: $:/plugins/clerus/core/research-executor.js
type: application/javascript
module-type: clerus-executor
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var signatures = require(
	"$:/plugins/clerus/core/observation-signature.js"
);
var contract = require(
	"$:/plugins/clerus/core/research-contract.js"
);

function has(registry, key) {
	return registry.keys().indexOf(key) !== -1;
}

function assemble(operational, task) {
	if (
		!schemas.isRecord(task) ||
		Object.keys(task).length !== 4 ||
		typeof task.revision !== "string" ||
		typeof task.question !== "string" ||
		typeof task.normative !== "string" ||
		!Array.isArray(task.sources) ||
		task.sources.length === 0 ||
		task.sources.length > 32
	) {
		throw new Error("Invalid research task");
	}

	var materials = task.sources.map(function (entry, index) {
		if (
			!schemas.isRecord(entry) ||
			Object.keys(entry).length !== 2 ||
			typeof entry.source !== "string" ||
			entry.source.length === 0 ||
			typeof entry.title !== "string" ||
			entry.title.length === 0
		) {
			throw new Error("Invalid research source selection");
		}

		var source = operational.get(entry.source);
		var declaration = source.declaration();

		if (declaration.form !== "plugin-source") {
			throw new Error("Research requires a plugin source");
		}

		var fields = source.read(entry.title);

		if (fields === null) {
			throw new Error(
				"Research material does not exist: " + entry.title
			);
		}

		return {
			id: "m" + (index + 1),
			source: entry.source,
			plugin: declaration.plugin,
			title: entry.title,
			fields: fields
		};
	});

	return contract.normalizeInput({
		revision: task.revision,
		question: task.question,
		normative: task.normative,
		materials: materials
	});
}

function start(operational) {
	if (has(operational, "pending") || has(operational, "result")) {
		throw new Error("Research has already been started");
	}

	var mission = operational.get("mission").inspect();

	if (!mission.active || !mission.readable) {
		throw new Error("Research task is unavailable");
	}

	var input = assemble(operational, mission.task);
	var taskFingerprint = signatures.signature(mission.task);

	var receipt = operational.get("oracle").request(
		"research",
		input,
		{ revision: input.revision }
	);

	var charter = operational.get("charter");

	charter.createMemo({
		request: receipt.request,
		event: receipt.event,
		taskFingerprint: taskFingerprint,
		input: input
	}, operational, "pending");

	charter.setStatus({
		phase: "waiting",
		request: receipt.request
	});
}

function freshness(operational, pending) {
	var mission = operational.get("mission").inspect();

	if (
		!mission.active ||
		!mission.readable ||
		signatures.signature(mission.task) !== pending.taskFingerprint
	) {
		return {
			current: false,
			reason: "Task or appointment changed"
		};
	}

	/*
	An unreadable current source does not invalidate the historical
	outcome, but prevents confirming its current applicability.
	*/
	try {
		var current = assemble(operational, mission.task);

		if (
			signatures.signature(current) !==
			signatures.signature(pending.input)
		) {
			return {
				current: false,
				reason: "Selected source materials changed"
			};
		}
	} catch (error) {
		return {
			current: false,
			reason: "Current materials could not be confirmed: " +
				String(error && error.message || error)
		};
	}

	return {
		current: true,
		reason: null
	};
}

function complete(event, operational) {
	var pending = operational.get("pending").data();

	if (
		event.request !== pending.request ||
		event.id !== pending.event
	) {
		throw new Error("Unexpected research outcome");
	}

	var checked = contract.normalizeOutcome(event.outcome);
	var referencesValid = true;

	if (checked.kind === "conclusion") {
		var ids = new Set(pending.input.materials.map(function (entry) {
			return entry.id;
		}));

		referencesValid = checked.data.evidence.every(function (entry) {
			return ids.has(entry.material);
		});
	}

	var current = freshness(operational, pending);
	var phase;

	if (checked.kind !== "conclusion") {
		phase = "failed";
	} else if (!referencesValid) {
		phase = "invalid";
	} else if (!current.current) {
		phase = "obsolete";
	} else {
		phase = "completed";
	}

	var charter = operational.get("charter");

	charter.createMemo({
		request: event.request,
		attempt: event.attempt,
		input: pending.input,
		outcome: checked,
		referencesValid: referencesValid,
		freshness: current
	}, operational, "result");

	operational.destroy("pending");

	charter.setStatus({
		phase: phase,
		request: event.request,
		verdict: checked.kind === "conclusion"
			? checked.data.verdict
			: null,
		materialsCurrent: current.current,
		referencesValid: referencesValid
	});
}

function establish(operational, incoming) {
	if (!incoming) {
		throw new Error("Research establishment requires documents");
	}

	var keys = incoming.keys();

	["contract", "mission", "oracle"].forEach(function (key) {
		if (keys.indexOf(key) === -1) {
			throw new Error("Missing research establishment document: " + key);
		}
	});

	/*
	Additional documents must be source capabilities.
	Check everything before consuming the contract.
	*/
	keys.forEach(function (key) {
		if (["contract", "mission", "oracle"].indexOf(key) !== -1) {
			return;
		}

		if (
			["charter", "pending", "result"].indexOf(key) !== -1 ||
			incoming.get(key).declaration().form !== "plugin-source"
		) {
			throw new Error("Unexpected research establishment document");
		}
	});

	incoming.get("contract").accept("charter", {
		phase: "preparing"
	});

	keys.forEach(function (key) {
		if (key !== "contract") {
			incoming.move(key, operational, key);
		}
	});

	start(operational);
}

function execute(event, operational, incoming) {
	if (event.type === "order") {
		establish(operational, incoming);
	} else if (event.type === "tick") {
		/*
		Also permits starting an administratively prepared job.
		Completed work is not implicitly repeated.
		*/
		if (!has(operational, "pending") && !has(operational, "result")) {
			start(operational);
		}
	} else if (event.type === "oracle-outcome") {
		complete(event, operational);
	}
}

exports.browser = execute;
exports.node = execute;