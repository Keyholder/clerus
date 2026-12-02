/*\
title: $:/plugins/clerus/core/research-openrouter-oracles.js
type: application/javascript
module-type: clerus-oracles
\*/

"use strict";

var openrouter = require(
	"$:/plugins/clerus/core/research-openrouter.js"
);

function empty() {
	return {
		contracts: [],
		profiles: [],
		adapters: []
	};
}

exports.node = function () {
	var process = require("process");
	var env = process.env;

	/*
	Explicit administrative opt-in. Merely installing the module
	or defining an API key does not enable source disclosure.
	*/
	if (env.CLERUS_OPENROUTER_ENABLED !== "1") {
		return empty();
	}

	if (
		typeof env.OPENROUTER_API_KEY !== "string" ||
		env.OPENROUTER_API_KEY.trim().length === 0
	) {
		throw new Error(
			"OpenRouter is enabled but OPENROUTER_API_KEY is missing"
		);
	}

	if (
		typeof env.CLERUS_OPENROUTER_MODEL !== "string" ||
		env.CLERUS_OPENROUTER_MODEL.trim().length === 0
	) {
		throw new Error(
			"OpenRouter is enabled but CLERUS_OPENROUTER_MODEL is missing"
		);
	}

	var web = require(
		"$:/plugins/clerus/core/node-web-platform.js"
	).create();

	return openrouter.create({
		fetch: web.fetch,
		AbortController: web.AbortController,

		readKey: function () {
			return process.env.OPENROUTER_API_KEY;
		},

		model: env.CLERUS_OPENROUTER_MODEL.trim(),

		revision: env.CLERUS_OPENROUTER_REVISION === undefined
			? "1"
			: env.CLERUS_OPENROUTER_REVISION,

		timeoutMs: 120000
	});
};

exports.browser = function () {
	var config;

	try {
		config = JSON.parse(
			$tw.wiki.getTiddlerText(
				"$:/config/clerus/research/browser"
			) || ""
		);
	} catch (error) {
		throw new Error("Invalid browser research configuration");
	}

	if (
		!config ||
		typeof config.model !== "string" ||
		config.model.trim().length === 0 ||
		typeof config.revision !== "string" ||
		config.revision.trim().length === 0
	) {
		throw new Error("Browser research model and revision are required");
	}

	var keys = require(
		"$:/plugins/clerus/core/browser-oracle-key.js"
	);

	return openrouter.create({
		fetch: window.fetch.bind(window),
		AbortController: window.AbortController,
		readKey: keys.read,
		model: config.model.trim(),
		revision: config.revision,
		timeoutMs: 120000
	});
};