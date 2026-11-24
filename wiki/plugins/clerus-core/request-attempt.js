/*\
title: $:/plugins/clerus/core/request-attempt.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var requests = require("$:/plugins/clerus/core/request-schema.js");

var hasOwn = Function.call.bind(Object.prototype.hasOwnProperty);

function validate(value) {
	var record = schemas.copyJSON(value);

	var names = [
		"version",
		"id",
		"adapter",
		"recovery",
		"key",
		"revision",
		"checkpoint"
	];

	if (
		!schemas.isRecord(record) ||
		Object.keys(record).some(function (key) {
			return names.indexOf(key) === -1;
		}) ||
		names.some(function (key) {
			return !hasOwn(record, key);
		})
	) {
		throw new Error("Invalid request attempt fields");
	}

	if (record.version !== 1) {
		throw new Error("Unsupported request attempt version");
	}

	requests.identity(record.id);

	if (
		typeof record.adapter !== "string" ||
		record.adapter.length === 0 ||
		typeof record.key !== "string" ||
		record.key.length === 0
	) {
		throw new Error("Invalid request attempt adapter or key");
	}

	if (
		record.recovery !== "idempotent" &&
		record.recovery !== "recoverable" &&
		record.recovery !== "manual"
	) {
		throw new Error("Invalid request attempt recovery mode");
	}

	if (
		!Number.isSafeInteger(record.revision) ||
		record.revision < 0
	) {
		throw new Error("Invalid request attempt revision");
	}

	return record;
}

/*
Initial registration cannot pretend that an external checkpoint
was already obtained.

Provider execution identifiers belong to later checkpoint updates.
*/
function initial(value) {
	var attempt = validate(value);

	if (attempt.revision !== 0 || attempt.checkpoint !== null) {
		throw new Error(
			"Initial request attempt requires revision zero and null checkpoint"
		);
	}

	return attempt;
}

function canonical(value) {
	if (Array.isArray(value)) {
		return value.map(canonical);
	}

	if (schemas.isRecord(value)) {
		var result = Object.create(null);

		Object.keys(value).sort().forEach(function (key) {
			Object.defineProperty(result, key, {
				value: canonical(value[key]),
				enumerable: true,
				writable: true,
				configurable: true
			});
		});

		return result;
	}

	return value;
}

/*
Identity of the immutable execution configuration.
Checkpoint and its revision are deliberately excluded.
*/
function configuration(value) {
	var attempt = validate(value);

	return JSON.stringify(canonical({
		version: attempt.version,
		id: attempt.id,
		adapter: attempt.adapter,
		recovery: attempt.recovery,
		key: attempt.key
	}));
}

/*
Compare checkpoint content without depending on object field order.
The shared copier rejects accessors and other non-JSON input.
*/
function checkpointFingerprint(value) {
	return JSON.stringify(canonical(schemas.copyJSON(value)));
}

exports.validate = validate;
exports.initial = initial;
exports.configuration = configuration;
exports.checkpointFingerprint = checkpointFingerprint;