/*\
title: $:/plugins/clerus/tests/core/request-schema.js
type: application/javascript
module-type: library
\*/

"use strict";

var requests = require(
	"$:/plugins/clerus/core/request-schema.js"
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
		version: 1,
		id: "request-schema-request-0001",
		outcomeEvent: "request-schema-outcome-0001",
		platform: "node",

		recipient: {
			title: "$:/clerus/jobs/request-schema-owner",
			executor: "request-schema-executor"
		},

		oracle: {
			contract: "structured-review-v1",
			profile: "test-reviewer",
			revision: "configuration-1"
		},

		input: {
			question: "Review the material",
			material: ["First", "Second"]
		},

		parameters: {
			maxOutputTokens: 2000
		},

		correlation: {
			case: "case-17",
			revision: 4
		}
	};
}

function testValid() {
	var source = fixture();
	var result = requests.validate(source);

	assert(
		JSON.stringify(result) === JSON.stringify(source),
		"Validation must preserve normative content"
	);

	assert(result !== source);
	assert(result.recipient !== source.recipient);
	assert(result.oracle !== source.oracle);
	assert(result.input !== source.input);
	assert(result.input.material !== source.input.material);

	result.input.material[0] = "Changed";
	result.parameters.maxOutputTokens = 1;

	assert(source.input.material[0] === "First");
	assert(source.parameters.maxOutputTokens === 2000);
}

function testStrictFields() {
	var top = fixture();
	top.extra = true;

	throws(function () {
		requests.validate(top);
	}, "fields");

	var endpoint = fixture();
	endpoint.recipient.extra = true;

	throws(function () {
		requests.validate(endpoint);
	}, "fields");

	var oracle = fixture();
	oracle.oracle.extra = true;

	throws(function () {
		requests.validate(oracle);
	}, "fields");

	var missing = fixture();
	delete missing.correlation;

	throws(function () {
		requests.validate(missing);
	}, "fields");

	var revision = fixture();
	delete revision.oracle.revision;

	throws(function () {
		requests.validate(revision);
	}, "fields");
}

function testVersionAndIdentities() {
	var version = fixture();
	version.version = 0;

	throws(function () {
		requests.validate(version);
	}, "version");

	var short = fixture();
	short.id = "short";

	throws(function () {
		requests.validate(short);
	}, "identity");

	var same = fixture();
	same.outcomeEvent = same.id;

	throws(function () {
		requests.validate(same);
	}, "different identities");
}

function testRecipient() {
	[
		"$:/temp/clerus/jobs/browser/request-schema-owner",
		"$:/temp/clerus/jobs/node/request-schema-owner",
		"Ordinary title"
	].forEach(function (title) {
		var value = fixture();
		value.recipient.title = title;

		throws(function () {
			requests.validate(value);
		}, "persistent recipient");
	});

	var empty = fixture();
	empty.recipient.executor = "";

	throws(function () {
		requests.validate(empty);
	}, "executor");
}

function testPlatformAndOwner() {
	var value = fixture();

	requests.assertPlatform(value, "node");
	requests.assertOwner(value, value.recipient);

	throws(function () {
		requests.assertPlatform(value, "browser");
	}, "foreign request");

	throws(function () {
		requests.assertOwner(value, {
			title: "$:/clerus/jobs/another-owner",
			executor: value.recipient.executor
		});
	}, "reacting owner");

	throws(function () {
		requests.assertOwner(value, {
			title: value.recipient.title,
			executor: "another-executor"
		});
	}, "reacting owner");
}

function testExplicitNull() {
	var value = fixture();

	value.input = null;
	value.parameters = null;
	value.correlation = null;

	var result = requests.validate(value);

	assert(result.input === null);
	assert(result.parameters === null);
	assert(result.correlation === null);
}

function testNonJSON() {
	var values = [
		undefined,
		NaN,
		Infinity,
		function () {},
		{ hidden: undefined },
		[undefined]
	];

	values.forEach(function (input) {
		var value = fixture();
		value.input = input;

		throws(function () {
			requests.validate(value);
		});
	});

	var sparse = fixture();
	sparse.input = new Array(2);

	throws(function () {
		requests.validate(sparse);
	});

	var cycle = fixture();
	cycle.input = {};
	cycle.input.self = cycle.input;

	throws(function () {
		requests.validate(cycle);
	}, "cycles");
}

function testNoAccessorExecution() {
	var calls = 0;
	var value = fixture();

	Object.defineProperty(value, "input", {
		enumerable: true,
		configurable: true,

		get: function () {
			calls++;
			throw new Error("Accessor must not run");
		}
	});

	throws(function () {
		requests.validate(value);
	});

	assert(calls === 0, "Validation must not invoke accessors");

	var nested = fixture();

	Object.defineProperty(nested.input, "extra", {
		enumerable: true,

		get: function () {
			calls++;
			return "Unexpected";
		}
	});

	throws(function () {
		requests.validate(nested);
	});

	assert(calls === 0, "Nested accessors must not run");

	var hidden = fixture();

	Object.defineProperty(hidden.input, "hidden", {
		value: "Unexpected",
		enumerable: false
	});

	throws(function () {
		requests.validate(hidden);
	});

	var symbolic = fixture();
	symbolic.input[Symbol("extra")] = "Unexpected";

	throws(function () {
		requests.validate(symbolic);
	});
}

function testSharedReferences() {
	var shared = { text: "Material" };
	var value = fixture();

	value.input = {
		first: shared,
		second: shared
	};

	var result = requests.validate(value);

	assert(result.input.first.text === "Material");
	assert(result.input.second.text === "Material");
	assert(result.input.first !== shared);
	assert(result.input.second !== shared);
}

function testFingerprint() {
	var left = fixture();
	var right = fixture();

	right.input = {
		material: ["First", "Second"],
		question: "Review the material"
	};

	assert(
		requests.fingerprint(left) === requests.fingerprint(right),
		"Object field order must not change the fingerprint"
	);

	right.input.material.reverse();

	assert(
		requests.fingerprint(left) !== requests.fingerprint(right),
		"Array order must remain normative"
	);

	var revision = fixture();
	revision.oracle.revision = "configuration-2";

	assert(
		requests.fingerprint(left) !==
			requests.fingerprint(revision),
		"Profile revision must remain normative"
	);

	var correlation = fixture();
	correlation.correlation.revision++;

	assert(
		requests.fingerprint(left) !==
			requests.fingerprint(correlation),
		"Correlation must remain normative"
	);
}

exports.run = function () {
	var cases = [
		[
			"request schema: validation returns isolated content",
			testValid
		],
		[
			"request schema: strict required fields",
			testStrictFields
		],
		[
			"request schema: version and identity separation",
			testVersionAndIdentities
		],
		[
			"request schema: persistent recipient only",
			testRecipient
		],
		[
			"request schema: platform and owner binding",
			testPlatformAndOwner
		],
		[
			"request schema: explicit null data",
			testExplicitNull
		],
		[
			"request schema: non-JSON values are rejected",
			testNonJSON
		],
		[
			"request schema: accessors and unsupported properties",
			testNoAccessorExecution
		],
		[
			"request schema: shared references are not cycles",
			testSharedReferences
		],
		[
			"request schema: canonical normative fingerprint",
			testFingerprint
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