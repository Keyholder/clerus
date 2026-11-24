/*\
title: $:/plugins/clerus/tests/core/oracle-driving.js
type: application/javascript
module-type: library
\*/

"use strict";

var management = require("$:/plugins/clerus/core/management.js");
var registries = require("$:/plugins/clerus/core/oracle-registry.js");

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

function fixture(tw, configured) {
	var wiki = new tw.Wiki();
	var platform = tw.browser ? "browser" : "node";
	var sequence = 0;
	var timerSequence = 0;
	var pending = new Map();
	var callbacks = [];

	var registry = registries.create({
		contracts: [],
		profiles: [],
		adapters: []
	});

	var adapter = management.create({
		tw: tw,
		wiki: wiki,
		platform: platform,
		prototypeWalReceipts: false,
		oracleRegistry: configured ? registry : undefined,
		requestDelay: 250,

		now: function () {
			return 1000;
		},

		newId: function () {
			sequence++;

			return "oracle-driving-identity-" +
				String(sequence).padStart(12, "0");
		},

		setRequestTimer: function (callback, delay) {
			assert(delay === 250);

			timerSequence++;
			pending.set(timerSequence, callback);
			callbacks.push(callback);

			return timerSequence;
		},

		clearRequestTimer: function (handle) {
			pending.delete(handle);
		}
	});

	return {
		adapter: adapter,
		pending: pending,
		callbacks: callbacks,

		fire: function () {
			assert(pending.size === 1);

			var entry = pending.entries().next().value;
			pending.delete(entry[0]);
			entry[1]();
		}
	};
}

function testExplicitEnablement(tw) {
	var f = fixture(tw, true);

	try {
		assert(f.pending.size === 0);

		var first = f.adapter.command("requests-start");

		assert(first.requestsEnabled);
		assert(first.requestDelay === 250);
		assert(f.pending.size === 1);

		f.adapter.command("requests-start");

		assert(
			f.pending.size === 1,
			"Repeated enablement must not duplicate the timer"
		);

		f.fire();

		assert(
			f.pending.size === 1,
			"A completed pass schedules one later pass"
		);

		var stopped = f.adapter.command("requests-stop");

		assert(!stopped.requestsEnabled);
		assert(f.pending.size === 0);

		/*
		A stale callback must not restart the driver.
		*/
		f.callbacks[f.callbacks.length - 1]();

		assert(f.pending.size === 0);
	} finally {
		f.adapter.dispose();
	}
}

function testManualStepDoesNotEnableTimer(tw) {
	var f = fixture(tw, true);

	try {
		var result = f.adapter.command("requests-step");

		assert(result.recovery);
		assert(result.facts);
		assert(result.delivery);
		assert(result.requests);
		assert(f.pending.size === 0);
	} finally {
		f.adapter.dispose();
	}
}

function testMissingRegistry(tw) {
	var f = fixture(tw, false);

	try {
		throws(function () {
			f.adapter.command("requests-start");
		}, "not configured");

		assert(f.pending.size === 0);

		throws(function () {
			f.adapter.command("requests-step");
		}, "not configured");

		assert(f.pending.size === 0);
	} finally {
		f.adapter.dispose();
	}
}

function testDisposal(tw) {
	var f = fixture(tw, true);

	f.adapter.command("requests-start");

	assert(f.pending.size === 1);

	var stale = f.callbacks[0];

	f.adapter.dispose();

	assert(f.pending.size === 0);

	stale();

	assert(f.pending.size === 0);

	throws(function () {
		f.adapter.command("requests-start");
	}, "disposed");
}

exports.run = function (tw) {
	var cases = [
		[
			"request driver: explicit enablement and one timer",
			testExplicitEnablement
		],
		[
			"request driver: manual step does not enable automation",
			testManualStepDoesNotEnableTimer
		],
		[
			"request driver: missing registry does not enable automation",
			testMissingRegistry
		],
		[
			"request driver: disposal cancels scheduling",
			testDisposal
		]
	];

	var results = cases.map(function (item) {
		try {
			item[1](tw);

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