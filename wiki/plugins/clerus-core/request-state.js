/*\
title: $:/plugins/clerus/core/request-state.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var requests = require("$:/plugins/clerus/core/request-schema.js");
var attempts = require("$:/plugins/clerus/core/request-attempt.js");

var hasOwn = Function.call.bind(Object.prototype.hasOwnProperty);

function fields(record, names, description) {
	if (
		!schemas.isRecord(record) ||
		Object.keys(record).some(function (key) {
			return names.indexOf(key) === -1;
		}) ||
		names.some(function (key) {
			return !hasOwn(record, key);
		})
	) {
		throw new Error("Invalid " + description);
	}
}

function put(record, key, value) {
	Object.defineProperty(record, key, {
		value: value,
		enumerable: true,
		writable: true,
		configurable: true
	});
}

function nonempty(value, description) {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error("Invalid " + description);
	}
}

function validate(options) {
	schemas.assertPlatform(options.platform);

	var waiting = schemas.copyJSON(options.requests);
	var evidence = schemas.copyJSON(options.evidence);

	if (
		!schemas.isRecord(waiting) ||
		!schemas.isRecord(evidence) ||
		!schemas.isRecord(options.identities)
	) {
		throw new Error("Invalid continuation requests or evidence");
	}

	var eventIds = new Set(Object.keys(options.identities));

	(options.emits || []).forEach(function (effect) {
		eventIds.add(effect.id);
	});

	var reserved = new Set();
	var result = Object.create(null);
	var witnesses = Object.create(null);

	function reserve(id) {
		requests.identity(id);

		if (eventIds.has(id) || reserved.has(id)) {
			throw new Error("Continuation request identity collision");
		}

		reserved.add(id);
	}

	Object.keys(evidence).forEach(function (id) {
		var witness = evidence[id];

		fields(witness, [
			"prescriptionFingerprint",
			"outcomeEvent",
			"completion"
		], "request evidence");

		nonempty(
			witness.prescriptionFingerprint,
			"request prescription fingerprint"
		);

		requests.identity(witness.outcomeEvent);
		reserve(id);

		if (witness.completion === null) {
			if (!hasOwn(waiting, id)) {
				throw new Error(
					"Unfinished request evidence has no waiting request"
				);
			}

			reserve(witness.outcomeEvent);
		} else {
			if (hasOwn(waiting, id)) {
				throw new Error(
					"Completed request is still waiting"
				);
			}

			fields(witness.completion, [
				"attempt",
				"outcomeFingerprint",
				"eventFingerprint"
			], "request completion evidence");

			nonempty(
				witness.completion.outcomeFingerprint,
				"outcome fingerprint"
			);

			nonempty(
				witness.completion.eventFingerprint,
				"outcome event fingerprint"
			);

			if (
				!hasOwn(
					options.identities,
					witness.outcomeEvent
				) ||
				options.identities[witness.outcomeEvent] !==
					witness.completion.eventFingerprint ||
				reserved.has(witness.outcomeEvent)
			) {
				throw new Error(
					"Completed request event evidence mismatch"
				);
			}

			/*
			This identity legitimately belongs to the registered
			outcome event, but remains reserved against requests.
			*/
			reserved.add(witness.outcomeEvent);
			reserve(witness.completion.attempt);
		}

		put(witnesses, id, witness);
	});

	Object.keys(waiting).forEach(function (id) {
		var entry = waiting[id];

		fields(entry, [
			"prescription", "mode", "attempt"
		], "waiting request");

		if (
			entry.mode !== "ready" &&
			entry.mode !== "paused"
		) {
			throw new Error("Unsupported waiting request state");
		}

		var prescription = requests.assertPlatform(
			entry.prescription,
			options.platform
		);

		if (
			prescription.id !== id ||
			!hasOwn(witnesses, id)
		) {
			throw new Error("Waiting request registration mismatch");
		}

		var witness = witnesses[id];

		if (
			witness.completion !== null ||
			witness.prescriptionFingerprint !==
				requests.fingerprint(prescription) ||
			witness.outcomeEvent !== prescription.outcomeEvent
		) {
			throw new Error("Request registration evidence mismatch");
		}

		var attempt = entry.attempt === null
			? null
			: attempts.validate(entry.attempt);

		if (attempt !== null) {
			reserve(attempt.id);
		}

		put(result, id, {
			prescription: prescription,
			mode: entry.mode,
			attempt: attempt
		});
	});

	(options.planned || []).forEach(function (value) {
		var prescription = requests.assertPlatform(
			value,
			options.platform
		);

		if (hasOwn(witnesses, prescription.id)) {
			var witness = witnesses[prescription.id];

			if (
				witness.prescriptionFingerprint !==
					requests.fingerprint(prescription) ||
				witness.outcomeEvent !== prescription.outcomeEvent
			) {
				throw new Error("Planned request identity was reused");
			}

			return;
		}

		reserve(prescription.id);
		reserve(prescription.outcomeEvent);
	});

	return {
		requests: result,
		evidence: witnesses
	};
}

function publish(record, value) {
	var prescription = requests.assertPlatform(
		value,
		record.platform
	);

	/*
	Registration evidence prevents resurrection even when the
	request has already become an outcome event or been consumed.
	*/
	if (hasOwn(record.evidence.requests, prescription.id)) {
		var witness = record.evidence.requests[prescription.id];

		if (
			witness.prescriptionFingerprint !==
				requests.fingerprint(prescription) ||
			witness.outcomeEvent !== prescription.outcomeEvent
		) {
			throw new Error("Published request identity was reused");
		}

		return "already-published";
	}

	if (hasOwn(record.requests, prescription.id)) {
		throw new Error("Request registration evidence is missing");
	}

	put(record.requests, prescription.id, {
		prescription: prescription,
		mode: "ready",
		attempt: null
	});

	put(record.evidence.requests, prescription.id, {
		prescriptionFingerprint: requests.fingerprint(prescription),
		outcomeEvent: prescription.outcomeEvent,
		completion: null
	});

	return "published";
}

function hasReady(record) {
	return Object.keys(record.requests).some(function (id) {
		return record.requests[id].mode === "ready";
	});
}

exports.validate = validate;
exports.publish = publish;
exports.hasReady = hasReady;