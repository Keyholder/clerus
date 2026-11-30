/*\
title: $:/plugins/clerus/core/research-contract.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");

var hasOwn = Function.call.bind(Object.prototype.hasOwnProperty);

var CONTRACT = "clerus-source-research-v1";

function record(value, names, description) {
	if (
		!schemas.isRecord(value) ||
		Object.keys(value).length !== names.length ||
		!names.every(function (name) {
			return hasOwn(value, name);
		})
	) {
		throw new Error("Invalid " + description);
	}
}

function text(value, limit, description) {
	if (
		typeof value !== "string" ||
		value.trim().length === 0 ||
		value.length > limit
	) {
		throw new Error("Invalid " + description);
	}

	return value;
}

function normalizeInput(value) {
	var input = schemas.copyJSON(value);

	record(input, [
		"revision",
		"question",
		"normative",
		"materials"
	], "research input");

	text(input.revision, 200, "research revision");
	text(input.question, 10000, "research question");
	text(input.normative, 30000, "normative statement");

	if (
		!Array.isArray(input.materials) ||
		input.materials.length === 0 ||
		input.materials.length > 32
	) {
		throw new Error("Invalid research materials");
	}

	var ids = new Set();

	input.materials.forEach(function (material) {
		record(material, [
			"id",
			"source",
			"plugin",
			"title",
			"fields"
		], "research material");

		text(material.id, 100, "material identity");
		text(material.source, 100, "material source");
		text(material.plugin, 1000, "material plugin");
		text(material.title, 1000, "material title");

		if (ids.has(material.id)) {
			throw new Error("Repeated research material identity");
		}

		ids.add(material.id);

		if (
			!schemas.isRecord(material.fields) ||
			material.fields.title !== material.title ||
			!Object.keys(material.fields).every(function (key) {
				return typeof material.fields[key] === "string";
			})
		) {
			throw new Error("Invalid research material fields");
		}
	});

	if (JSON.stringify(input).length > 400000) {
		throw new Error("Research input is too large");
	}

	return input;
}

function normalizeParameters(value) {
	var parameters = schemas.copyJSON(value);

	record(parameters, ["maxOutputTokens"], "research parameters");

	if (
		!Number.isSafeInteger(parameters.maxOutputTokens) ||
		parameters.maxOutputTokens < 256 ||
		parameters.maxOutputTokens > 16000
	) {
		throw new Error("Invalid research output token limit");
	}

	return parameters;
}

function normalizeOutcome(value) {
	var outcome = schemas.copyJSON(value);

	if (outcome.kind !== "conclusion") {
		return outcome;
	}

	var data = outcome.data;

	record(data, [
		"verdict",
		"summary",
		"evidence",
		"limitations"
	], "research conclusion");

	if (
		["supported", "discrepancy", "undetermined"]
			.indexOf(data.verdict) === -1
	) {
		throw new Error("Invalid research verdict");
	}

	text(data.summary, 30000, "research summary");

	if (
		!Array.isArray(data.evidence) ||
		data.evidence.length > 64 ||
		!Array.isArray(data.limitations) ||
		data.limitations.length > 32
	) {
		throw new Error("Invalid research conclusion lists");
	}

	data.evidence.forEach(function (entry) {
		record(entry, [
			"material",
			"observation"
		], "research evidence");

		text(entry.material, 100, "evidence material");
		text(entry.observation, 10000, "evidence observation");
	});

	data.limitations.forEach(function (entry) {
		text(entry, 10000, "research limitation");
	});

	if (
		data.verdict !== "undetermined" &&
		data.evidence.length === 0
	) {
		throw new Error("Research verdict requires evidence");
	}

	if (JSON.stringify(data).length > 100000) {
		throw new Error("Research conclusion is too large");
	}

	return outcome;
}

exports.CONTRACT = CONTRACT;
exports.normalizeInput = normalizeInput;
exports.normalizeParameters = normalizeParameters;
exports.normalizeOutcome = normalizeOutcome;