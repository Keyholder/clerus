/*\
title: $:/plugins/clerus/core/oracle-schema.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var warrants = require("$:/plugins/clerus/core/warrant-schema.js");

var hasOwn = Function.call.bind(Object.prototype.hasOwnProperty);

function fields(record, required, optional, description) {
	if (!schemas.isRecord(record)) {
		throw new Error("Invalid " + description);
	}

	var allowed = required.concat(optional);

	if (
		Object.keys(record).some(function (key) {
			return allowed.indexOf(key) === -1;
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

function service(value) {
	fields(value, [
		"name",
		"contract",
		"profile",
		"revision",
		"parameters"
	], [], "oracle service");

	return {
		name: nonempty(value.name, "oracle service name"),
		contract: nonempty(value.contract, "oracle contract"),
		profile: nonempty(value.profile, "oracle profile"),
		revision: nonempty(
			value.revision,
			"oracle profile revision"
		),
		parameters: value.parameters
	};
}

function validate(value) {
	/*
	Copy before inspecting any supplied properties.
	*/
	var record = schemas.copyJSON(value);

	fields(
		record,
		["form", "services"],
		["binding"],
		"oracle document"
	);

	if (
		record.form !== "oracle" ||
		!Array.isArray(record.services)
	) {
		throw new Error("Invalid oracle document");
	}

	var names = new Set();

	var services = record.services.map(function (value) {
		var result = service(value);

		if (names.has(result.name)) {
			throw new Error("Repeated oracle service name");
		}

		names.add(result.name);

		return result;
	});

	var result = {
		form: "oracle",
		services: services
	};

	if (hasOwn(record, "binding")) {
		result.binding = warrants.validateBinding(record.binding);
	}

	return result;
}

/*
Select a declared service, without asserting contextual authority
or adapter availability.
*/
function select(value, name) {
	nonempty(name, "oracle service name");

	var document = validate(value);

	var selected = document.services.find(function (entry) {
		return entry.name === name;
	});

	if (!selected) {
		throw new Error("Unknown oracle service: " + name);
	}

	return selected;
}

exports.validate = validate;
exports.select = select;