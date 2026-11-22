/*\
title: $:/plugins/clerus/core/request-schema.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var jobTitles = require("$:/plugins/clerus/core/job-titles.js");

var hasOwn = Function.call.bind(Object.prototype.hasOwnProperty);

function fields(record, required, description) {
	if (!schemas.isRecord(record)) {
		throw new Error("Invalid " + description);
	}

	if (
		Object.keys(record).some(function (key) {
			return required.indexOf(key) === -1;
		}) ||
		required.some(function (key) {
			return !hasOwn(record, key);
		})
	) {
		throw new Error(
			"Unsupported or missing fields in " + description
		);
	}
}

function nonempty(value, description) {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error("Invalid " + description);
	}

	return value;
}

function identity(value) {
	if (
		typeof value !== "string" ||
		!/^[A-Za-z0-9_-]{16,128}$/.test(value)
	) {
		throw new Error("Invalid request identity");
	}

	return value;
}

function recipient(value) {
	fields(value, ["title", "executor"], "request recipient");

	var space = jobTitles.classify(value.title);

	if (!space || !space.persistent) {
		throw new Error(
			"Request requires a persistent recipient"
		);
	}

	return {
		title: value.title,
		executor: nonempty(
			value.executor,
			"request recipient executor"
		)
	};
}

function oracle(value) {
	fields(
		value,
		["contract", "profile", "revision"],
		"request oracle"
	);

	return {
		contract: nonempty(
			value.contract,
			"oracle contract"
		),
		profile: nonempty(
			value.profile,
			"oracle profile"
		),
		revision: nonempty(
			value.revision,
			"oracle profile revision"
		)
	};
}

function validate(value) {
	/*
	Copy before reading properties.

	The shared copier rejects accessors, hidden properties,
	symbol keys, sparse arrays, cycles and non-JSON values.
	It does not invoke getters or toJSON().
	*/
	var record = schemas.copyJSON(value);

	fields(record, [
		"version",
		"id",
		"outcomeEvent",
		"platform",
		"recipient",
		"oracle",
		"input",
		"parameters",
		"correlation"
	], "request prescription");

	if (record.version !== 1) {
		throw new Error("Unsupported request prescription version");
	}

	schemas.assertPlatform(record.platform);

	var id = identity(record.id);
	var outcomeEvent = identity(record.outcomeEvent);

	if (id === outcomeEvent) {
		throw new Error(
			"Request and outcome event must have different identities"
		);
	}

	return {
		version: 1,
		id: id,
		outcomeEvent: outcomeEvent,
		platform: record.platform,
		recipient: recipient(record.recipient),
		oracle: oracle(record.oracle),
		input: record.input,
		parameters: record.parameters,
		correlation: record.correlation
	};
}

function assertPlatform(value, platform) {
	schemas.assertPlatform(platform);

	var request = validate(value);

	if (request.platform !== platform) {
		throw new Error(
			"Cannot publish a foreign request"
		);
	}

	return request;
}

function assertOwner(value, owner) {
	var request = validate(value);

	if (
		!owner ||
		request.recipient.title !== owner.title ||
		request.recipient.executor !== owner.executor
	) {
		throw new Error(
			"Request must address the reacting owner"
		);
	}

	return request;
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
An immutable-content fingerprint.

It does not prove authority, acceptance, provider execution
or successful completion.
*/
function fingerprint(value) {
	return JSON.stringify(canonical(validate(value)));
}

exports.identity = identity;
exports.validate = validate;
exports.assertPlatform = assertPlatform;
exports.assertOwner = assertOwner;
exports.fingerprint = fingerprint;