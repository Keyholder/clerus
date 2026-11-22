/*\
title: $:/plugins/clerus/tests/core/oracle-schema.js
type: application/javascript
module-type: library
\*/

"use strict";

var oracles = require(
	"$:/plugins/clerus/core/oracle-schema.js"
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

function fixture() {
	return {
		form: "oracle",

		binding: {
			project: "Oracle Schema Project",
			role: ["review"],
			link: "10/2"
		},

		services: [{
			name: "review",
			contract: "structured-review-v1",
			profile: "test-reviewer",
			revision: "configuration-1",
			parameters: {
				maxOutputTokens: 2000
			}
		}]
	};
}

function testIsolation() {
	var source = fixture();
	var result = oracles.validate(source);

	assert(result !== source);
	assert(result.services !== source.services);
	assert(result.services[0] !== source.services[0]);
	assert(result.binding !== source.binding);
	assert(result.binding.role !== source.binding.role);

	result.services[0].parameters.maxOutputTokens = 1;
	result.binding.role[0] = "changed";

	assert(source.services[0].parameters.maxOutputTokens === 2000);
	assert(source.binding.role[0] === "review");
}

function testOptionalBindingAndEmptyServices() {
	var result = oracles.validate({
		form: "oracle",
		services: []
	});

	assert(result.services.length === 0);
	assert(
		!Object.prototype.hasOwnProperty.call(result, "binding")
	);

	var invalid = fixture();
	invalid.binding = null;

	throws(function () {
		oracles.validate(invalid);
	});
}

function testStrictFields() {
	var top = fixture();
	top.extra = true;

	throws(function () {
		oracles.validate(top);
	}, "fields");

	var service = fixture();
	service.services[0].extra = true;

	throws(function () {
		oracles.validate(service);
	}, "fields");

	[
		"name",
		"contract",
		"profile",
		"revision",
		"parameters"
	].forEach(function (field) {
		var value = fixture();
		delete value.services[0][field];

		throws(function () {
			oracles.validate(value);
		}, "fields");
	});
}

function testServiceNames() {
	var duplicate = fixture();

	duplicate.services.push({
		name: "review",
		contract: "another-contract",
		profile: "another-profile",
		revision: "configuration-2",
		parameters: null
	});

	throws(function () {
		oracles.validate(duplicate);
	}, "Repeated oracle service name");

	var empty = fixture();
	empty.services[0].name = "";

	throws(function () {
		oracles.validate(empty);
	}, "service name");
}

function testSelection() {
	var source = fixture();
	var selected = oracles.select(source, "review");

	assert(selected.name === "review");
	assert(selected.revision === "configuration-1");

	selected.parameters.maxOutputTokens = 1;

	assert(source.services[0].parameters.maxOutputTokens === 2000);

	throws(function () {
		oracles.select(source, "missing");
	}, "Unknown oracle service");
}

function testExplicitParameters() {
	var value = fixture();
	value.services[0].parameters = null;

	var result = oracles.validate(value);

	assert(result.services[0].parameters === null);
}

function testNoAccessorExecution() {
	var calls = 0;
	var value = fixture();

	Object.defineProperty(value.services[0], "parameters", {
		enumerable: true,
		configurable: true,

		get: function () {
			calls++;
			return {};
		}
	});

	throws(function () {
		oracles.validate(value);
	});

	assert(calls === 0, "Validation must not invoke accessors");
}

exports.run = function () {
	var cases = [
		[
			"oracle schema: isolated normalized declaration",
			testIsolation
		],
		[
			"oracle schema: optional binding and empty services",
			testOptionalBindingAndEmptyServices
		],
		[
			"oracle schema: strict fields",
			testStrictFields
		],
		[
			"oracle schema: unique nonempty service names",
			testServiceNames
		],
		[
			"oracle schema: isolated service selection",
			testSelection
		],
		[
			"oracle schema: explicit null parameters",
			testExplicitParameters
		],
		[
			"oracle schema: accessors are not invoked",
			testNoAccessorExecution
		]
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