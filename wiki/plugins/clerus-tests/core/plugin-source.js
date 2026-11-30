/*\
title: $:/plugins/clerus/tests/core/plugin-source.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var declarations = require(
	"$:/plugins/clerus/core/plugin-source-schema.js"
);
var readers = require(
	"$:/plugins/clerus/core/plugin-source-reader.js"
);
var services = require(
	"$:/plugins/clerus/core/reaction-services.js"
);
var scopes = require("$:/plugins/clerus/core/scope.js");
var Store = require("$:/plugins/clerus/core/store.js").Store;
var Plan = require("$:/plugins/clerus/core/plan.js").Plan;
var plannedScopes = require(
	"$:/plugins/clerus/core/planned-scope.js"
);

var PLUGIN = "$:/plugins/example/source";
var MODULE = "$:/plugins/example/source/module.js";
var OWNER = "$:/clerus/jobs/plugin-source-test";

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

function declaration() {
	return {
		form: "plugin-source",
		plugin: PLUGIN
	};
}

function packageFields() {
	var tiddlers = {};

	tiddlers[MODULE] = {
		title: MODULE,
		type: "application/javascript",
		text: "Original source"
	};

	return {
		title: PLUGIN,
		type: "application/json",
		"plugin-type": "plugin",
		text: JSON.stringify({ tiddlers: tiddlers })
	};
}

function testSchema() {
	var source = declaration();
	var result = declarations.validate(source);

	assert(result !== source);
	assert(schemas.formOf(result) === "plugin-source");

	var extra = declaration();
	extra.extra = true;

	throws(function () {
		declarations.validate(extra);
	});

	var calls = 0;
	var accessor = declaration();

	Object.defineProperty(accessor, "plugin", {
		enumerable: true,
		get: function () {
			calls++;
			return PLUGIN;
		}
	});

	throws(function () {
		declarations.validate(accessor);
	});

	assert(calls === 0);
}

function testReader() {
	var fields = packageFields();

	function read(title) {
		assert(title === PLUGIN);

		return {
			kind: "materialized",
			fields: fields
		};
	}

	var first = readers.read(read, declaration());

	assert(first.readable);
	assert(first.tiddlers[MODULE].text === "Original source");

	first.tiddlers[MODULE].text = "Changed result";

	assert(
		readers.read(read, declaration())
			.tiddlers[MODULE].text === "Original source"
	);

	fields.text = "{";

	var broken = readers.read(read, declaration());

	assert(broken.exists && !broken.readable);

	var absent = readers.read(function () {
		return { kind: "absent", fields: null };
	}, declaration());

	assert(!absent.exists && !absent.readable);
}

function testEntryValidation() {
	var fields = packageFields();
	var body = JSON.parse(fields.text);

	delete body.tiddlers[MODULE].title;
	fields.text = JSON.stringify(body);

	function read() {
		return { kind: "materialized", fields: fields };
	}

	assert(
		readers.read(read, declaration())
			.tiddlers[MODULE].title === MODULE
	);

	body.tiddlers[MODULE].title = "Different title";
	fields.text = JSON.stringify(body);

	assert(!readers.read(read, declaration()).readable);

	body.tiddlers[MODULE].title = MODULE;
	body.tiddlers[MODULE].text = 42;
	fields.text = JSON.stringify(body);

	assert(!readers.read(read, declaration()).readable);
}

function testLifetimeAndTransfer() {
	var scope = scopes.open({
		operational: {
			charter: { form: "charter", status: {} },
			source: declaration()
		},

		readPluginSource: function (document) {
			return readers.read(function () {
				return {
					kind: "materialized",
					fields: packageFields()
				};
			}, document);
		},

		canWriteOperational: function () {
			return true;
		},

		commitOperational: function () {}
	});

	var copy;

	try {
		var operational = scope.operational;
		var original = operational.get("source");

		assert(original.inspect().readable);
		assert(original.titles()[0] === MODULE);
		assert(original.read("unavailable") === null);

		var returned = original.read(MODULE);
		returned.text = "Changed";

		assert(original.read(MODULE).text === "Original source");

		operational.copy("source", operational, "copy");
		copy = operational.get("copy");

		assert(copy !== original);

		operational.destroy("source");

		throws(function () {
			original.declaration();
		}, "no longer available");

		var outgoing = operational.outgoing();
		operational.move("copy", outgoing, "source");

		assert(outgoing.get("source") === copy);
		assert(copy.read(MODULE).text === "Original source");

		outgoing.move("source", operational, "returned");
		assert(operational.get("returned") === copy);
	} finally {
		scope.close();
	}

	throws(function () {
		copy.read(MODULE);
	}, "closed");
}

function testStoreAndServices(tw) {
	var wiki = new tw.Wiki();

	wiki.addTiddler(new tw.Tiddler(packageFields()));

	/*
	An effective tiddler with the same title must not replace
	the source stored inside the package.
	*/
	wiki.addTiddler(new tw.Tiddler({
		title: MODULE,
		text: "Effective override"
	}));

	var store = new Store({
		wiki: wiki,
		Tiddler: tw.Tiddler
	});

	var access = services.create({
		title: OWNER,
		platform: tw.browser ? "browser" : "node",
		store: store
	});

	var result = access.readPluginSource(declaration());

	assert(result.tiddlers[MODULE].text === "Original source");
}

function testPlannedPerspective(tw) {
	var platform = tw.browser ? "browser" : "node";
	var fields = packageFields();

	var job = {
		title: OWNER,
		type: "application/json",
		"clerus-custody": platform,
		"clerus-executor": "plugin-source-test",
		text: JSON.stringify({
			charter: { form: "charter", status: {} },
			source: declaration()
		})
	};

	var plan = new Plan({
		materialized: [fields, job],
		shadows: []
	});

	var scope;

	try {
		scope = plannedScopes.open({
			title: OWNER,
			platform: platform,
			plan: plan
		});

		var instrument = scope.operational.get("source");

		assert(instrument.read(MODULE).text === "Original source");

		var proposal = plan.export();

		assert(proposal.effects.length === 0);
		assert(proposal.messages.length === 0);
		assert(proposal.deferred.length === 0);
		assert(proposal.requests.length === 0);
	} finally {
		if (scope) {
			scope.close();
		}

		plan.abort();
	}
}

exports.run = function (tw) {
	var cases = [
		["strict declaration and accessor rejection", testSchema],
		["package reading and isolation", testReader],
		["entry identity and field validation", testEntryValidation],
		["instrument lifetime, copying and movement", testLifetimeAndTransfer],
		["services read package rather than override", testStoreAndServices],
		["planned reading has no effects", testPlannedPerspective]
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