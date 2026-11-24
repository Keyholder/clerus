/*\
title: $:/plugins/clerus/core/demo-oracles.js
type: application/javascript
module-type: clerus-oracles
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");

var CONTRACT = "clerus-demo-text-review-v1";
var PROFILE = "clerus-demo-text-review";
var ADAPTER = "clerus-demo-text-review-local-v1";

function normalizeInput(value) {
	var input = schemas.copyJSON(value);

	if (
		!schemas.isRecord(input) ||
		typeof input.text !== "string" ||
		input.text.length > 20000 ||
		!Array.isArray(input.requiredTerms) ||
		input.requiredTerms.length > 32
	) {
		throw new Error("Invalid demonstration review input");
	}

	var seen = new Set();

	var terms = input.requiredTerms.map(function (value) {
		if (typeof value !== "string" || value.trim().length === 0) {
			throw new Error("Review terms must be nonempty strings");
		}

		var term = value.trim();
		var identity = term.toLowerCase();

		if (seen.has(identity)) {
			throw new Error("Repeated demonstration review term");
		}

		seen.add(identity);
		return term;
	});

	return {
		text: input.text,
		requiredTerms: terms
	};
}

function normalizeParameters(value) {
	var parameters = schemas.copyJSON(value);

	if (
		!schemas.isRecord(parameters) ||
		Object.keys(parameters).length !== 1 ||
		typeof parameters.caseSensitive !== "boolean"
	) {
		throw new Error("Invalid demonstration review parameters");
	}

	return parameters;
}

function normalizeOutcome(outcome) {
	if (outcome.kind !== "conclusion") {
		return outcome;
	}

	var data = outcome.data;

	if (
		!schemas.isRecord(data) ||
		(data.verdict !== "accept" && data.verdict !== "revise") ||
		!Array.isArray(data.missing) ||
		!data.missing.every(function (term) {
			return typeof term === "string" && term.length > 0;
		}) ||
		new Set(data.missing).size !== data.missing.length ||
		(data.verdict === "accept") !== (data.missing.length === 0)
	) {
		throw new Error("Invalid demonstration review conclusion");
	}

	return outcome;
}

async function execute(context) {
	var prescription = context.prescription;
	var input = prescription.input;
	var parameters = prescription.parameters;

	var text = parameters.caseSensitive
		? input.text
		: input.text.toLowerCase();

	var missing = input.requiredTerms.filter(function (term) {
		var needle = parameters.caseSensitive
			? term
			: term.toLowerCase();

		return text.indexOf(needle) === -1;
	});

	/*
	This checkpoint is intentionally nonessential to recomputation.
	It exercises durable progress and acknowledgement.
	*/
	if (context.attempt.checkpoint === null) {
		await context.checkpoint({
			phase: "reviewed"
		});
	}

	await context.complete({
		kind: "conclusion",

		data: {
			verdict: missing.length === 0 ? "accept" : "revise",
			missing: missing
		},

		provenance: {
			provider: ADAPTER,
			execution: context.attempt.key
		}
	});
}

function definitions() {
	return {
		contracts: [{
			id: CONTRACT,
			normalizeInput: normalizeInput,
			normalizeParameters: normalizeParameters,
			normalizeOutcome: normalizeOutcome
		}],

		profiles: [{
			id: PROFILE,
			revision: "1",
			contract: CONTRACT,
			adapter: ADAPTER,
			configuration: null
		}],

		adapters: [{
			id: ADAPTER,
			recovery: "idempotent",

			prepare: function (prescription, attemptId) {
				return {
					version: 1,
					id: attemptId,
					adapter: ADAPTER,
					recovery: "idempotent",
					key: prescription.id,
					revision: 0,
					checkpoint: null
				};
			},

			start: execute,
			recover: execute
		}]
	};
}

exports.browser = definitions;
exports.node = definitions;