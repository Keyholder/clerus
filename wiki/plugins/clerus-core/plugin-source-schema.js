/*\
title: $:/plugins/clerus/core/plugin-source-schema.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");

var hasOwn = Function.call.bind(Object.prototype.hasOwnProperty);

function validate(value) {
	var record = schemas.copyJSON(value);

	if (
		!schemas.isRecord(record) ||
		Object.keys(record).length !== 2 ||
		!hasOwn(record, "form") ||
		!hasOwn(record, "plugin") ||
		record.form !== "plugin-source" ||
		typeof record.plugin !== "string" ||
		record.plugin.length === 0
	) {
		throw new Error("Invalid plugin-source document");
	}

	return {
		form: "plugin-source",
		plugin: record.plugin
	};
}

exports.validate = validate;