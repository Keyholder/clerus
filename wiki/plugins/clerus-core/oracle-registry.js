/*\
title: $:/plugins/clerus/core/oracle-registry.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var requests = require("$:/plugins/clerus/core/request-schema.js");
var attempts = require("$:/plugins/clerus/core/request-attempt.js");
var outcomes = require("$:/plugins/clerus/core/request-outcome.js");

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

function nonempty(value, description) {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error("Invalid " + description);
	}

	return value;
}

function callable(value, description) {
	if (typeof value !== "function") {
		throw new Error(description + " must be a function");
	}

	return value;
}

/*
Definitions contain trusted executable functions, so copyJSON()
does not apply to the definition itself.

Read only explicit enumerable data properties.
*/
function definition(value, names, description) {
	if (!schemas.isRecord(value)) {
		throw new Error("Invalid " + description);
	}

	if (Object.getOwnPropertySymbols(value).length !== 0) {
		throw new Error("Invalid " + description + " symbol fields");
	}

	var result = Object.create(null);
	var keys = Object.getOwnPropertyNames(value);

	if (
		keys.length !== names.length ||
		keys.some(function (key) {
			return names.indexOf(key) === -1;
		})
	) {
		throw new Error("Invalid " + description + " fields");
	}

	keys.forEach(function (key) {
		var descriptor = Object.getOwnPropertyDescriptor(value, key);

		if (
			!descriptor.enumerable ||
			!hasOwn(descriptor, "value")
		) {
			throw new Error(
				"Invalid " + description + " property"
			);
		}

		result[key] = descriptor.value;
	});

	return result;
}

function unique(target, id, value, description) {
	nonempty(id, description + " identity");

	if (target.has(id)) {
		throw new Error("Duplicate " + description + ": " + id);
	}

	target.set(id, value);
}

/*
Normalize through an explicitly synchronous trusted function.

Both boundaries are isolated JSON trees. Promises, thenables
containing functions, accessors and other non-JSON results fail
the ordinary JSON contract.
*/
function normalize(fn, value) {
	var input = schemas.copyJSON(value);
	return schemas.copyJSON(fn(input));
}

function create(options) {
	var source = definition(options, [
		"contracts", "profiles", "adapters"
	], "oracle registry");

	if (
		!Array.isArray(source.contracts) ||
		!Array.isArray(source.profiles) ||
		!Array.isArray(source.adapters)
	) {
		throw new Error("Oracle registry requires definition arrays");
	}

	var contracts = new Map();
	var profiles = new Map();
	var adapters = new Map();

	source.contracts.forEach(function (value) {
		var contract = definition(value, [
			"id",
			"normalizeInput",
			"normalizeParameters",
			"normalizeOutcome"
		], "oracle contract");

		unique(contracts, contract.id, Object.freeze({
			id: contract.id,

			normalizeInput: callable(
				contract.normalizeInput,
				"Contract normalizeInput"
			),

			normalizeParameters: callable(
				contract.normalizeParameters,
				"Contract normalizeParameters"
			),

			normalizeOutcome: callable(
				contract.normalizeOutcome,
				"Contract normalizeOutcome"
			)
		}), "oracle contract");
	});

	source.adapters.forEach(function (value) {
		var adapter = definition(value, [
			"id", "recovery", "prepare", "start", "recover"
		], "oracle adapter");

		if (
			adapter.recovery !== "idempotent" &&
			adapter.recovery !== "recoverable" &&
			adapter.recovery !== "manual"
		) {
			throw new Error("Invalid adapter recovery mode");
		}

		if (
			adapter.recovery === "manual"
				? adapter.recover !== null
				: typeof adapter.recover !== "function"
		) {
			throw new Error("Invalid adapter recovery function");
		}

		unique(adapters, adapter.id, Object.freeze({
			id: adapter.id,
			recovery: adapter.recovery,
			prepare: callable(adapter.prepare, "Adapter prepare"),
			start: callable(adapter.start, "Adapter start"),
			recover: adapter.recover
		}), "oracle adapter");
	});

	source.profiles.forEach(function (value) {
		var profile = schemas.copyJSON(value);

		fields(profile, [
			"id",
			"revision",
			"contract",
			"adapter",
			"configuration"
		], "oracle profile");

		nonempty(profile.revision, "profile revision");
		nonempty(profile.contract, "profile contract");
		nonempty(profile.adapter, "profile adapter");

		if (!contracts.has(profile.contract)) {
			throw new Error("Profile contract is unavailable");
		}

		if (!adapters.has(profile.adapter)) {
			throw new Error("Profile adapter is unavailable");
		}

		unique(profiles, profile.id, profile, "oracle profile");
	});

	function resolve(value) {
		var selector = schemas.copyJSON(value);

		fields(selector, [
			"contract", "profile", "revision"
		], "oracle selector");

		nonempty(selector.contract, "oracle contract");
		nonempty(selector.profile, "oracle profile");
		nonempty(selector.revision, "oracle profile revision");

		var profile = profiles.get(selector.profile);

		if (!profile) {
			throw new Error("Oracle profile is unavailable");
		}

		if (
			profile.revision !== selector.revision ||
			profile.contract !== selector.contract
		) {
			throw new Error("Oracle profile revision or contract mismatch");
		}

		var contract = contracts.get(profile.contract);
		var adapter = adapters.get(profile.adapter);

		function matchingPrescription(value) {
			var prescription = requests.validate(value);

			if (
				prescription.oracle.contract !== selector.contract ||
				prescription.oracle.profile !== selector.profile ||
				prescription.oracle.revision !== selector.revision
			) {
				throw new Error(
					"Prescription does not match resolved oracle"
				);
			}

			return prescription;
		}

		return Object.freeze({
			adapter: adapter.id,
			recovery: adapter.recovery,

			normalizeInput: function (value) {
				return normalize(contract.normalizeInput, value);
			},

			normalizeParameters: function (value) {
				return normalize(contract.normalizeParameters, value);
			},

			normalizeOutcome: function (value) {
				var outcome = outcomes.validate(value);

				return outcomes.validate(
					normalize(contract.normalizeOutcome, outcome)
				);
			},

			prepare: function (value, attemptId) {
				var prescription = matchingPrescription(value);
				requests.identity(attemptId);

				var attempt = attempts.initial(adapter.prepare(
					prescription,
					attemptId,
					schemas.copyJSON(profile.configuration)
				));

				if (
					attempt.id !== attemptId ||
					attempt.adapter !== adapter.id ||
					attempt.recovery !== adapter.recovery
				) {
					throw new Error(
						"Prepared attempt does not match adapter"
					);
				}

				return attempt;
			},

			start: function (context) {
				return adapter.start(context);
			},

			recover: function (context) {
				if (adapter.recovery === "manual") {
					throw new Error(
						"Attempt requires manual recovery"
					);
				}

				return adapter.recover(context);
			}
		});
	}

	return Object.freeze({
		resolve: resolve
	});
}

exports.create = create;