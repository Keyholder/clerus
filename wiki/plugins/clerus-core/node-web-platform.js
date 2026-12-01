/*\
title: $:/plugins/clerus/core/node-web-platform.js
type: application/javascript
module-type: library
\*/

"use strict";

exports.create = function () {
	var host = require("node:vm").runInThisContext(
		"({" +
			"fetch: globalThis.fetch," +
			"AbortController: globalThis.AbortController" +
		"})",
		{ filename: "clerus-node-web-platform" }
	);

	if (
		typeof host.fetch !== "function" ||
		typeof host.AbortController !== "function"
	) {
		throw new Error(
			"Clerus requires native Node.js fetch and AbortController"
		);
	}

	return Object.freeze({
		fetch: function (url, options) {
			return host.fetch(url, options);
		},

		AbortController: host.AbortController
	});
};