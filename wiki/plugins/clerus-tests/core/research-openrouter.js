/*\
title: $:/plugins/clerus/tests/core/research-openrouter.js
type: application/javascript
module-type: library
\*/

"use strict";

var openrouter = require(
	"$:/plugins/clerus/core/research-openrouter.js"
);

function assert(condition, message) {
	if (!condition) {
		throw new Error(message || "Assertion failed");
	}
}

async function rejects(fn) {
	var caught = false;

	try {
		await fn();
	} catch (error) {
		caught = true;
	}

	assert(caught, "Expected rejection");
}

function fixture(status) {
	var calls = [];
	var completions = [];
	var release;
	var settled = false;

	var acknowledgement = new Promise(function (resolve) {
		release = resolve;
	});

	var definitions = openrouter.create({
		model: "example/test-model",
		revision: "test-1",
		timeoutMs: 1000,
		AbortController: require(
			"$:/plugins/clerus/core/node-web-platform.js"
		).create().AbortController,

		readKey: function () {
			return "test-secret";
		},

		fetch: async function (url, options) {
			calls.push({ url: url, options: options });

			return {
				ok: status === 200,
				status: status,

				text: async function () {
					return JSON.stringify({
						id: "provider-response-1",
						model: "example/reported-model",

						choices: [{
							finish_reason: "stop",
							message: {
								content: JSON.stringify({
									verdict: "undetermined",
									summary: "Insufficient supplied evidence.",
									evidence: [],
									limitations: ["Tests were not executed."]
								})
							}
						}]
					});
				}
			};
		}
	});

	var context = {
		prescription: {
			id: "request-1",
			input: { marker: "actual-material-package" },
			parameters: { maxOutputTokens: 1000 }
		},

		attempt: {
			key: "request-1"
		},

		complete: function (outcome) {
			completions.push(outcome);
			return acknowledgement;
		}
	};

	return {
		definitions: definitions,
		context: context,
		calls: calls,
		completions: completions,
		release: release,

		run: function () {
			return definitions.adapters[0].start(context).then(
				function () {
					settled = true;
				}
			);
		},

		settled: function () {
			return settled;
		}
	};
}

async function testSuccess() {
	var f = fixture(200);
	var execution = f.run();

	for (var index = 0; index < 16; index++) {
		await Promise.resolve();
	}

	assert(f.calls.length === 1);
	assert(f.completions.length === 1);
	assert(!f.settled(), "Must await authoritative acknowledgement");

	var sent = f.calls[0];
	var body = JSON.parse(sent.options.body);

	assert(sent.url === "https://openrouter.ai/api/v1/chat/completions");
	assert(sent.options.headers.Authorization === "Bearer test-secret");
	assert(body.model === "example/test-model");
	assert(body.max_tokens === 1000);
	assert(body.messages[1].content.indexOf("actual-material-package") !== -1);

	assert(
		JSON.stringify(f.definitions.profiles).indexOf("test-secret") === -1
	);

	assert(f.definitions.adapters[0].recovery === "manual");
	assert(f.definitions.adapters[0].recover === null);
	assert(f.completions[0].provenance.responseId === "provider-response-1");

	f.release({ accepted: true });
	await execution;

	assert(f.settled());
}

async function testHttpFailure() {
	var f = fixture(503);

	await rejects(function () {
		return f.run();
	});

	assert(f.calls.length === 1, "Must not automatically retry");
	assert(f.completions.length === 0);
}

exports.run = async function (tw) {
	/*
	The production adapter is Node-only.
	*/
	if (tw.browser) {
		return {
			passed: true,
			results: [{
				name: "network profile is Node-only; browser run not applicable",
				passed: true,
				error: null
			}]
		};
	}

	var cases = [
		["successful response waits for outcome registration", testSuccess],
		["HTTP failure neither completes nor retries", testHttpFailure]
	];

	var results = [];

	for (var index = 0; index < cases.length; index++) {
		var item = cases[index];

		try {
			await item[1]();

			results.push({
				name: item[0],
				passed: true,
				error: null
			});
		} catch (error) {
			results.push({
				name: item[0],
				passed: false,
				error: String(error.stack || error)
			});
		}
	}

	return {
		passed: results.every(function (result) {
			return result.passed;
		}),
		results: results
	};
};