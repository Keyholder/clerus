/*\
title: $:/plugins/clerus/core/research-oracles.js
type: application/javascript
module-type: clerus-oracles
\*/

"use strict";

var contract = require(
	"$:/plugins/clerus/core/research-contract.js"
);

var PROFILE = "clerus-source-research-local";
var ADAPTER = "clerus-source-research-local-v1";

async function execute(context) {
	await context.complete({
		kind: "conclusion",

		data: {
			verdict: "undetermined",
			summary:
				"Исследовательский пакет получен. " +
				"Локальный адаптер не выполняет содержательный анализ.",
			evidence: [],
			limitations: [
				"Это протокольная заглушка, а не экспертное заключение.",
				"Тесты не запускались."
			]
		},

		provenance: {
			provider: ADAPTER,
			execution: context.attempt.key
		}
	});
}

function definitions() {
	return {
		contracts: [{
			id: contract.CONTRACT,
			normalizeInput: contract.normalizeInput,
			normalizeParameters: contract.normalizeParameters,
			normalizeOutcome: contract.normalizeOutcome
		}],

		profiles: [{
			id: PROFILE,
			revision: "1",
			contract: contract.CONTRACT,
			adapter: ADAPTER,
			configuration: null
		}],

		adapters: [{
			id: ADAPTER,
			recovery: "idempotent",

			prepare: function (prescription, attemptId) {
				return {
					version: 1,
					id: attemptId,
					adapter: ADAPTER,
					recovery: "idempotent",
					key: prescription.id,
					revision: 0,
					checkpoint: null
				};
			},

			start: execute,
			recover: execute
		}]
	};
}

exports.browser = definitions;
exports.node = definitions;