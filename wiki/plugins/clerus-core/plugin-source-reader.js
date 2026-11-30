/*\
title: $:/plugins/clerus/core/plugin-source-reader.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var declarations = require(
	"$:/plugins/clerus/core/plugin-source-schema.js"
);

var hasOwn = Function.call.bind(Object.prototype.hasOwnProperty);

function unavailable(exists, reason) {
	return {
		exists: exists,
		readable: false,
		reason: reason,
		tiddlers: null
	};
}

function parse(fields) {
	if (
		fields.type !== "application/json" ||
		fields["plugin-type"] !== "plugin" ||
		typeof fields.text !== "string"
	) {
		throw new Error(
			"Plugin source requires an application/json plugin package"
		);
	}

	var body = JSON.parse(fields.text);

	if (
		!schemas.isRecord(body) ||
		!hasOwn(body, "tiddlers") ||
		!schemas.isRecord(body.tiddlers)
	) {
		throw new Error("Plugin package must contain a tiddlers record");
	}

	var result = Object.create(null);

	Object.keys(body.tiddlers).sort().forEach(function (title) {
		var source = body.tiddlers[title];

		if (title.length === 0 || !schemas.isRecord(source)) {
			throw new Error("Invalid plugin source entry");
		}

		if (
			!Object.keys(source).every(function (key) {
				return typeof source[key] === "string";
			})
		) {
			throw new Error("Plugin source fields must be strings");
		}

		if (hasOwn(source, "title") && source.title !== title) {
			throw new Error("Plugin source entry title mismatch");
		}

		var entry = schemas.copyJSON(source);
		entry.title = title;

		/*
		result has no prototype; arbitrary tiddler titles are data.
		*/
		result[title] = entry;
	});

	return result;
}

function read(readTiddler, declaration) {
	var document = declarations.validate(declaration);

	if (typeof readTiddler !== "function") {
		throw new Error("Plugin source reader is unavailable");
	}

	/*
	Infrastructure failures propagate. They are not reported as
	malformed package contents.
	*/
	var view = schemas.copyJSON(readTiddler(document.plugin));

	if (
		!schemas.isRecord(view) ||
		(
			view.kind !== "absent" &&
			view.kind !== "materialized" &&
			view.kind !== "shadow"
		)
	) {
		throw new Error("Invalid plugin source tiddler view");
	}

	if (view.kind === "absent") {
		if (view.fields !== null) {
			throw new Error("Invalid absent plugin source view");
		}

		return unavailable(false, "Plugin package does not exist");
	}

	if (
		!schemas.isRecord(view.fields) ||
		view.fields.title !== document.plugin ||
		!Object.keys(view.fields).every(function (key) {
			return typeof view.fields[key] === "string";
		})
	) {
		throw new Error("Invalid plugin source package fields");
	}

	var tiddlers;

	try {
		tiddlers = parse(view.fields);
	} catch (error) {
		return unavailable(
			true,
			"Unreadable plugin package: " +
				String(error && error.message || error)
		);
	}

	return {
		exists: true,
		readable: true,
		reason: null,
		tiddlers: tiddlers
	};
}

exports.read = read;