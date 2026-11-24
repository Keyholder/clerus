/*\
title: $:/plugins/clerus/core/request-state.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var requests = require("$:/plugins/clerus/core/request-schema.js");
var attempts = require(
	"$:/plugins/clerus/core/request-attempt.js"
);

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

/*
Validate request and attempt reservations together with existing
event identities.

Completed request evidence is not supported at this stage.
*/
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

	var occupied = new Set(Object.keys(options.identities));

	/*
	Accepted emissions reserve identities even before publication.
	An already registered emission may reuse its own event identity.
	*/
	(options.emits || []).forEach(function (effect) {
		occupied.add(effect.id);
	});

	var result = Object.create(null);
	var witnesses = Object.create(null);

	Object.keys(waiting).forEach(function (id) {
		requests.identity(id);

		var entry = waiting[id];

		fields(
			entry,
			["prescription", "mode", "attempt"],
			"waiting request"
		);

		if (
			entry.mode !== "ready" &&
			entry.mode !== "paused"
		) {
			throw new Error("Unsupported waiting request state");
		}

		var attempt = entry.attempt === null
			? null
			: attempts.validate(entry.attempt);

		var prescription = requests.assertPlatform(
			entry.prescription,
			options.platform
		);

		if (prescription.id !== id) {
			throw new Error("Waiting request identity mismatch");
		}

		if (!hasOwn(evidence, id)) {
			throw new Error("Request registration evidence is missing");
		}

		var witness = evidence[id];

		fields(witness, [
			"prescriptionFingerprint",
			"outcomeEvent",
			"completion"
		], "request evidence");

		if (
			witness.prescriptionFingerprint !==
				requests.fingerprint(prescription) ||
			witness.outcomeEvent !== prescription.outcomeEvent ||
			witness.completion !== null
		) {
			throw new Error("Request registration evidence mismatch");
		}

		if (
			occupied.has(id) ||
			occupied.has(prescription.outcomeEvent)
		) {
			throw new Error("Continuation request identity collision");
		}

		occupied.add(id);
		occupied.add(prescription.outcomeEvent);

		if (attempt !== null) {
			if (occupied.has(attempt.id)) {
				throw new Error(
					"Continuation attempt identity collision"
				);
			}

			occupied.add(attempt.id);
		}

		put(result, id, {
			prescription: prescription,
			mode: entry.mode,
			attempt: attempt
		});

		put(witnesses, id, {
			prescriptionFingerprint:
				witness.prescriptionFingerprint,
			outcomeEvent: witness.outcomeEvent,
			completion: null
		});
	});

	Object.keys(evidence).forEach(function (id) {
		if (!hasOwn(waiting, id)) {
			throw new Error("Unsupported completed request evidence");
		}
	});

	/*
	Accepted request prescriptions also reserve their identities.
	A matching published request is permitted for replay, but does
	not create a second obligation.
	*/
	(options.planned || []).forEach(function (value) {
		var prescription = requests.assertPlatform(
			value,
			options.platform
		);

		if (hasOwn(result, prescription.id)) {
			if (
				requests.fingerprint(
					result[prescription.id].prescription
				) !== requests.fingerprint(prescription)
			) {
				throw new Error("Planned request identity was reused");
			}

			return;
		}

		if (
			occupied.has(prescription.id) ||
			occupied.has(prescription.outcomeEvent)
		) {
			throw new Error("Planned request identity collision");
		}

		occupied.add(prescription.id);
		occupied.add(prescription.outcomeEvent);
	});

	return {
		requests: result,
		evidence: witnesses
	};
}

/*
Mutate a private continuation candidate, never the store directly.
The caller validates and publishes the whole continuation afterward.
*/
function publish(record, value) {
	var prescription = requests.assertPlatform(
		value,
		record.platform
	);

	if (hasOwn(record.requests, prescription.id)) {
		if (
			requests.fingerprint(
				record.requests[prescription.id].prescription
			) !== requests.fingerprint(prescription)
		) {
			throw new Error("Published request identity was reused");
		}

		return "already-published";
	}

	if (hasOwn(record.evidence.requests, prescription.id)) {
		throw new Error("Request identity already has evidence");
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