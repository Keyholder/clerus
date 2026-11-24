/*\
title: $:/plugins/clerus/tests/core/oracle-registry.js
type: application/javascript
module-type: library
\*/

"use strict";

var registries = require(
	"$:/plugins/clerus/core/oracle-registry.js"
);

function assert(condition, message) {
	if (!condition) {
		throw new Error(message || "Assertion failed");
	}
}

function throws(fn, fragment) {
	var caught = null;

	try {
		fn();
	} catch (error) {
		caught = error;
	}

	assert(caught, "Expected an exception");

	if (fragment) {
		assert(
			String(caught.message).indexOf(fragment) !== -1,
			"Unexpected exception: " + caught.message
		);
	}
}

function identity(value) {
	return value;
}

function selector() {
	return {
		contract: "test-contract",
		profile: "test-profile",
		revision: "configuration-1"
	};
}

function prescription() {
	return {
		version: 1,
		id: "registry-request-0001",
		outcomeEvent: "registry-outcome-0001",
		platform: "node",

		recipient: {
			title: "$:/clerus/jobs/registry-test",
			executor: "registry-test"
		},

		oracle: selector(),
		input: { question: "Test" },
		parameters: null,
		correlation: null
	};
}

function definitions() {
	return {
		contracts: [{
			id: "test-contract",
			normalizeInput: identity,
			normalizeParameters: identity,
			normalizeOutcome: identity
		}],

		profiles: [{
			id: "test-profile",
			revision: "configuration-1",
			contract: "test-contract",
			adapter: "test-adapter",
			configuration: {
				prefix: "provider-"
			}
		}],

		adapters: [{
			id: "test-adapter",
			recovery: "idempotent",

			prepare: function (request, attemptId, configuration) {
				return {
					version: 1,
					id: attemptId,
					adapter: "test-adapter",
					recovery: "idempotent",
					key: configuration.prefix + request.id,
					revision: 0,
					checkpoint: null
				};
			},

			start: function () {
				return "started";
			},

			recover: function () {
				return "recovered";
			}
		}]
	};
}

function testResolution() {
	var registry = registries.create(definitions());
	var binding = registry.resolve(selector());

	assert(Object.isFrozen(registry));
	assert(Object.isFrozen(binding));
	assert(binding.adapter === "test-adapter");
	assert(binding.recovery === "idempotent");

	assert(binding.start({}) === "started");
	assert(binding.recover({}) === "recovered");

	var changed = selector();
	changed.revision = "configuration-2";

	throws(function () {
		registry.resolve(changed);
	}, "mismatch");

	changed = selector();
	changed.contract = "another-contract";

	throws(function () {
		registry.resolve(changed);
	}, "mismatch");
}

function testIsolation() {
	var source = definitions();
	var registry = registries.create(source);

	source.profiles[0].configuration.prefix = "changed-";
	source.adapters[0].start = function () {
		throw new Error("Changed source function must not be used");
	};
	source.contracts.length = 0;

	var binding = registry.resolve(selector());
	var request = prescription();
	var attempt = binding.prepare(
		request,
		"registry-attempt-0001"
	);

	assert(attempt.key === "provider-" + request.id);
	assert(binding.start({}) === "started");

	var input = { values: [1, 2] };
	var normalized = binding.normalizeInput(input);

	assert(normalized !== input);
	assert(normalized.values !== input.values);

	normalized.values.push(3);

	assert(input.values.length === 2);
}

function testDuplicateAndMissingDefinitions() {
	var duplicate = definitions();
	duplicate.contracts.push(duplicate.contracts[0]);

	throws(function () {
		registries.create(duplicate);
	}, "Duplicate");

	var missing = definitions();
	missing.profiles[0].adapter = "missing";

	throws(function () {
		registries.create(missing);
	}, "adapter is unavailable");
}

function testAttemptBinding() {
	var source = definitions();

	source.adapters[0].prepare = function (request, attemptId) {
		return {
			version: 1,
			id: attemptId,
			adapter: "another-adapter",
			recovery: "idempotent",
			key: "external-key",
			revision: 0,
			checkpoint: null
		};
	};

	var binding = registries.create(source).resolve(selector());

	throws(function () {
		binding.prepare(
			prescription(),
			"registry-attempt-0001"
		);
	}, "does not match adapter");

	var request = prescription();
	request.oracle.revision = "configuration-2";

	throws(function () {
		binding.prepare(request, "registry-attempt-0002");
	}, "does not match resolved oracle");
}

function testManualRecovery() {
	var source = definitions();

	source.adapters[0].recovery = "manual";
	source.adapters[0].recover = null;

	var binding = registries.create(source).resolve(selector());

	throws(function () {
		binding.recover({});
	}, "manual recovery");
}

function testInvalidNormalizerOutput() {
	var source = definitions();

	source.contracts[0].normalizeInput = function () {
		return {
			then: function () {}
		};
	};

	var binding = registries.create(source).resolve(selector());

	throws(function () {
		binding.normalizeInput(null);
	});
}

function testOutcomeNormalization() {
	var source = definitions();

	source.contracts[0].normalizeOutcome = function (outcome) {
		if (
			outcome.kind === "conclusion" &&
			typeof outcome.data.answer !== "number"
		) {
			throw new Error("Numeric answer required");
		}

		return outcome;
	};

	var binding = registries.create(source).resolve(selector());

	var result = binding.normalizeOutcome({
		kind: "conclusion",
		data: { answer: 42 },
		provenance: {}
	});

	assert(result.data.answer === 42);

	throws(function () {
		binding.normalizeOutcome({
			kind: "conclusion",
			data: { answer: "not a number" },
			provenance: {}
		});
	}, "Numeric answer required");
}

exports.run = function () {
	var cases = [
		["registry: exact profile resolution", testResolution],
		["registry: captured definitions and isolated JSON", testIsolation],
		["registry: duplicate and missing definitions", testDuplicateAndMissingDefinitions],
		["registry: prepared attempt binding", testAttemptBinding],
		["registry: manual recovery cannot execute automatically", testManualRecovery],
		["registry: normalizers must return synchronous JSON", testInvalidNormalizerOutput],
		["registry: contract validates outcomes", testOutcomeNormalization]
	];

	var results = cases.map(function (item) {
		try {
			item[1]();

			return {
				name: item[0],
				passed: true,
				error: null
			};
		} catch (error) {
			return {
				name: item[0],
				passed: false,
				error: String(error.stack || error)
			};
		}
	});

	return {
		passed: results.every(function (result) {
			return result.passed;
		}),
		results: results
	};
};