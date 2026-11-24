/*\
title: $:/plugins/clerus/core/documents/oracle.js
type: application/javascript
module-type: library
\*/

"use strict";

exports.create = function (access) {
	return Object.freeze({
		declaration: function () {
			return access.read();
		},

		inspect: function () {
			return access.inspectOracle();
		},

		request: function (name, input, correlation) {
			return access.requestOracle(name, input, correlation);
		}
	});
};