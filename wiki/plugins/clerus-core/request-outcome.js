/*\
title: $:/plugins/clerus/core/request-outcome.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var requests = require("$:/plugins/clerus/core/request-schema.js");
var jobTitles = require("$:/plugins/clerus/core/job-titles.js");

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

function validate(value) {
	var outcome = schemas.copyJSON(value);

	fields(outcome, [
		"kind", "data", "provenance"
	], "request outcome");

	if (
		outcome.kind !== "conclusion" &&
		outcome.kind !== "failure" &&
		outcome.kind !== "cancelled"
	) {
		throw new Error("Unsupported request outcome kind");
	}

	if (!schemas.isRecord(outcome.provenance)) {
		throw new Error("Outcome provenance must be a record");
	}

	return outcome;
}

function event(value) {
	var source = schemas.copyJSON(value);

	fields(source, [
		"kind",
		"recipient",
		"request",
		"attempt",
		"outcome",
		"correlation"
	], "oracle outcome event");

	fields(source.recipient, [
		"title", "executor"
	], "oracle outcome recipient");

	var space = jobTitles.classify(source.recipient.title);

	if (
		source.kind !== "oracle-outcome" ||
		!space ||
		!space.persistent ||
		typeof source.recipient.executor !== "string" ||
		source.recipient.executor.length === 0
	) {
		throw new Error(
			"Oracle outcome requires a persistent recipient"
		);
	}

	requests.identity(source.request);
	requests.identity(source.attempt);

	if (source.request === source.attempt) {
		throw new Error("Request and attempt identities must differ");
	}

	source.outcome = validate(source.outcome);

	return source;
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

function fingerprint(value) {
	return JSON.stringify(canonical(validate(value)));
}

exports.validate = validate;
exports.event = event;
exports.fingerprint = fingerprint;