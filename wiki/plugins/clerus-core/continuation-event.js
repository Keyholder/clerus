/*\
title: $:/plugins/clerus/core/continuation-event.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var events = require("$:/plugins/clerus/core/event-schema.js");

function present(value, id) {
	events.identity(id);

	var event = events.validate(value);

	if (event.kind === "notification") {
		return Object.assign({}, event.notification, {
			id: id
		});
	}

	if (event.kind === "activation") {
		return {
			type: "tick",
			id: id
		};
	}

	if (event.kind === "oracle-outcome") {
		return schemas.copyJSON({
			type: "oracle-outcome",
			id: id,
			request: event.request,
			attempt: event.attempt,
			outcome: event.outcome,
			correlation: event.correlation
		});
	}

	var result = {
		type: event.type,
		id: id
	};

	if (event.type === "report") {
		result.project = event.project;
		result.role = event.role.slice();
	}

	return result;
}

exports.present = present;