/*\
title: $:/plugins/clerus/core/oracle-modules.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var registries = require("$:/plugins/clerus/core/oracle-registry.js");

var hasOwn = Function.call.bind(Object.prototype.hasOwnProperty);

function contribution(value) {
	if (
		!schemas.isRecord(value) ||
		Object.getOwnPropertySymbols(value).length !== 0
	) {
		throw new Error(
			"Oracle module must return a synchronous definition record"
		);
	}

	var names = Object.getOwnPropertyNames(value);
	var allowed = ["contracts", "profiles", "adapters"];

	if (
		names.length !== allowed.length ||
		names.some(function (name) {
			return allowed.indexOf(name) === -1;
		})
	) {
		throw new Error("Invalid oracle module definition fields");
	}

	var result = Object.create(null);

	allowed.forEach(function (name) {
		var descriptor = Object.getOwnPropertyDescriptor(value, name);

		if (
			!descriptor ||
			!descriptor.enumerable ||
			!hasOwn(descriptor, "value")
		) {
			throw new Error(
				"Oracle module definitions require data properties"
			);
		}

		/*
		The array shell must also be ordinary JSON-shaped data.
		Its elements contain trusted functions and are validated
		by oracle-registry, so copyJSON cannot copy the whole array.
		*/
		var list = descriptor.value;

		if (
			!Array.isArray(list) ||
			Object.getOwnPropertySymbols(list).length !== 0 ||
			Object.getOwnPropertyNames(list).length !==
				list.length + 1
		) {
			throw new Error("Invalid oracle definition array");
		}

		result[name] = [];

		for (var index = 0; index < list.length; index++) {
			var entry = Object.getOwnPropertyDescriptor(
				list,
				String(index)
			);

			if (
				!entry ||
				!entry.enumerable ||
				!hasOwn(entry, "value")
			) {
				throw new Error("Invalid oracle definition array entry");
			}

			result[name].push(entry.value);
		}
	});

	return result;
}

function load(tw, platform) {
	schemas.assertPlatform(platform);

	if (
		!tw ||
		!tw.modules ||
		!tw.modules.titles ||
		typeof tw.modules.execute !== "function"
	) {
		throw new Error("Oracle loading requires TW5 module services");
	}

	var definitions = {
		contracts: [],
		profiles: [],
		adapters: []
	};

	var loaded = [];

	Object.keys(tw.modules.titles).filter(function (title) {
		return tw.modules.titles[title].moduleType ===
			"clerus-oracles";
	}).sort().forEach(function (title) {
		var module = tw.modules.execute(title);
		var factory = module[platform];

		if (factory === undefined) {
			return;
		}

		if (typeof factory !== "function") {
			throw new Error(
				"Oracle module platform export must be a function: " +
				title
			);
		}

		var addition = contribution(factory(Object.freeze({
			platform: platform
		})));

		["contracts", "profiles", "adapters"].forEach(function (name) {
			addition[name].forEach(function (entry) {
				definitions[name].push(entry);
			});
		});

		loaded.push(title);
	});

	return Object.freeze({
		registry: registries.create(definitions),
		modules: Object.freeze(loaded)
	});
}

exports.load = load;