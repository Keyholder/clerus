/*\
title: $:/plugins/clerus/core/documents/plugin-source.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");

var hasOwn = Function.call.bind(Object.prototype.hasOwnProperty);

function requireReadable(view) {
	if (!view.readable) {
		throw new Error(view.reason);
	}

	return view.tiddlers;
}

exports.create = function (access) {
	return Object.freeze({
		declaration: function () {
			return access.read();
		},

		inspect: function () {
			var view = access.inspectPluginSource();

			return {
				exists: view.exists,
				readable: view.readable,
				reason: view.reason
			};
		},

		titles: function () {
			return Object.keys(
				requireReadable(access.inspectPluginSource())
			).sort();
		},

		read: function (title) {
			/*
			Check access lifetime before validating arguments.
			*/
			var view = access.inspectPluginSource();

			if (typeof title !== "string" || title.length === 0) {
				throw new Error(
					"Plugin source entry title must be non-empty"
				);
			}

			var tiddlers = requireReadable(view);

			return hasOwn(tiddlers, title)
				? schemas.copyJSON(tiddlers[title])
				: null;
		}
	});
};