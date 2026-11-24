/*\
title: $:/plugins/clerus/core/request-service.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var requests = require("$:/plugins/clerus/core/request-schema.js");
var attempts = require("$:/plugins/clerus/core/request-attempt.js");

function describe(error) {
	return {
		name: String(error && error.name || "Error"),
		message: String(error && error.message || error)
	};
}

function create(options) {
	schemas.assertPlatform(options.platform);

	if (
		!options.store ||
		typeof options.store.snapshot !== "function" ||
		!options.continuations ||
		typeof options.continuations.read !== "function" ||
		!options.registry ||
		typeof options.registry.resolve !== "function" ||
		typeof options.newId !== "function"
	) {
		throw new Error("Request service requires runtime services");
	}

	var active = new Map();
	var facts = [];
	var failures = [];
	var servicing = false;

	function key(title, id) {
		return JSON.stringify([title, id]);
	}

	function rememberFailure(task, error) {
		failures.push({
			journal: task.title,
			request: task.requestId,
			attempt: task.attempt.id,
			error: describe(error)
		});

		// Local diagnostics, not an authoritative history.
		if (failures.length > 64) {
			failures.shift();
		}
	}

	function release(task) {
		if (task.settled && task.pending === 0) {
			active.delete(task.key);
		}
	}

	function enqueue(task, operation, value) {
		if (!task.open) {
			throw new Error("Adapter invocation is closed");
		}

		if (task.terminal) {
			throw new Error("Adapter already submitted an outcome");
		}

		/*
		Freeze the submitted content now, not when its turn in
		the per-invocation sequence arrives.
		*/
		var data = operation === "complete"
			? task.binding.normalizeOutcome(value)
			: schemas.copyJSON(value);

		if (operation === "complete") {
			task.terminal = true;
		}

		task.pending++;

		var result = task.tail.then(function () {
			return new Promise(function (resolve, reject) {
				facts.push({
					task: task,
					operation: operation,
					value: data,
					revision: task.revision,
					resolve: resolve,
					reject: reject
				});
			});
		});

		task.tail = result;

		/*
		Install a rejection observer even when the adapter ignores
		the returned promise. The adapter still receives the original
		promise and may await/catch it.
		*/
		result.then(function () {
			task.pending--;
			release(task);
		}, function () {
			task.pending--;
			release(task);
		});

		return result;
	}

	function launch(title, requestId, entry, binding, initial) {
		var task = {
			key: key(title, requestId),
			title: title,
			requestId: requestId,
			prescription: schemas.copyJSON(entry.prescription),
			attempt: schemas.copyJSON(entry.attempt),
			binding: binding,
			revision: entry.attempt.revision,
			pending: 0,
			open: true,
			terminal: false,
			settled: false,
			tail: Promise.resolve()
		};

		active.set(task.key, task);

		var context = Object.freeze({
			prescription: schemas.copyJSON(task.prescription),
			attempt: schemas.copyJSON(task.attempt),

			checkpoint: function (value) {
				return enqueue(task, "checkpoint", value);
			},

			complete: function (value) {
				return enqueue(task, "complete", value);
			}
		});

		/*
		Invoke outside the synchronous service pass.

		The adapter must return a promise covering all asynchronous
		use of context. Detached callbacks after settlement are not
		a supported invocation contract.
		*/
		Promise.resolve().then(function () {
			var loaded = options.continuations.read(title);
			var current = loaded.record.requests[requestId];

			if (
				loaded.record.work !== null ||
				!current ||
				current.mode !== "ready" ||
				current.attempt === null ||
				attempts.configuration(current.attempt) !==
					attempts.configuration(task.attempt) ||
				current.attempt.revision !== task.attempt.revision
			) {
				throw new Error(
					"Request changed before adapter invocation"
				);
			}

			return initial
				? binding.start(context)
				: binding.recover(context);
		}).then(function () {
			task.open = false;
			task.settled = true;
			release(task);
		}, function (error) {
			task.open = false;
			task.settled = true;
			rememberFailure(task, error);
			release(task);
		});
	}

	function run(value) {
		var policy = value === undefined
			? { recover: true }
			: schemas.copyJSON(value);

		if (
			!schemas.isRecord(policy) ||
			Object.keys(policy).length !== 1 ||
			!Object.prototype.hasOwnProperty.call(policy, "recover") ||
			typeof policy.recover !== "boolean"
		) {
			throw new Error(
				"Request run policy requires a boolean recover field"
			);
		}

		if (servicing) {
			throw new Error("Request service is already running");
		}

		servicing = true;

		try {
			var report = {
				started: [],
				recovered: [],
				blocked: [],
				errors: []
			};

			var prefix = "$:/clerus/wal/" +
				options.platform + "/";

			/*
			Capture a finite candidate batch before any registration.
			*/
			var batch = [];

			options.store.snapshot().materialized.filter(
				function (fields) {
					return (
						fields.title.indexOf(prefix) === 0 &&
						fields["clerus-wal-kind"] === "continuation" &&
						fields["clerus-custody"] === options.platform
					);
				}
			).sort(function (left, right) {
				return left.title < right.title ? -1
					: left.title > right.title ? 1 : 0;
			}).forEach(function (fields) {
				try {
					var record = options.continuations.read(
						fields.title
					).record;

					if (record.work !== null) {
						return;
					}

					Object.keys(record.requests).sort().forEach(
						function (id) {
							if (record.requests[id].mode === "ready") {
								batch.push({
									title: fields.title,
									id: id
								});
							}
						}
					);
				} catch (error) {
					report.errors.push({
						journal: fields.title,
						error: describe(error)
					});
				}
			});

			batch.forEach(function (candidate) {
				var item = {
					journal: candidate.title,
					request: candidate.id
				};

				try {
					var taskKey = key(candidate.title, candidate.id);

					if (active.has(taskKey)) {
						item.reason = "invocation-active";
						report.blocked.push(item);
						return;
					}

					var record = options.continuations.read(
						candidate.title
					).record;

					var entry = record.requests[candidate.id];

					if (
						record.work !== null ||
						!entry ||
						entry.mode !== "ready"
					) {
						item.reason = "request-not-serviceable";
						report.blocked.push(item);
						return;
					}

					if (
						entry.attempt !== null &&
						!policy.recover
					) {
						item.reason = "recovery-not-requested";
						report.blocked.push(item);
						return;
					}

					var binding = options.registry.resolve(
						entry.prescription.oracle
					);

					var initial = false;

					if (entry.attempt === null) {
						var attemptId = requests.identity(
							options.newId()
						);

						var prepared = binding.prepare(
							entry.prescription,
							attemptId
						);

						var accepted =
							options.continuations.registerAttempt(
								candidate.title,
								candidate.id,
								prepared
							);

						initial = accepted.startAllowed;

						entry = options.continuations.read(
							candidate.title
						).record.requests[candidate.id];
					}

					if (
						entry.attempt.adapter !== binding.adapter ||
						entry.attempt.recovery !== binding.recovery
					) {
						throw new Error(
							"Saved attempt does not match resolved adapter"
						);
					}

					if (
						!initial &&
						entry.attempt.recovery === "manual"
					) {
						item.reason = "manual-recovery-required";
						report.blocked.push(item);
						return;
					}

					launch(
						candidate.title,
						candidate.id,
						entry,
						binding,
						initial
					);

					item.attempt = entry.attempt.id;

					(initial ? report.started : report.recovered)
						.push(item);
				} catch (error) {
					item.error = describe(error);
					item.acceptanceUncertain =
						!!error.acceptanceUncertain;

					report.errors.push(item);
				}
			});

			return report;
		} finally {
			servicing = false;
		}
	}

	function flush() {
		if (servicing) {
			throw new Error("Request service is already running");
		}

		servicing = true;

		try {
			var report = {
				accepted: [],
				blocked: [],
				errors: []
			};

			var batch = facts.slice();

			batch.forEach(function (fact) {
				var index = facts.indexOf(fact);

				if (index === -1) {
					return;
				}

				var task = fact.task;
				var item = {
					journal: task.title,
					request: task.requestId,
					attempt: task.attempt.id,
					operation: fact.operation
				};

				/*
				Unavailable/user-owned/malformed journals do not
				authorize writes. Keep the fact for later resolution.
				*/
				try {
					options.continuations.read(task.title);
				} catch (error) {
					item.error = describe(error);
					report.blocked.push(item);
					return;
				}

				try {
					var result;

					if (fact.operation === "checkpoint") {
						result =
							options.continuations.checkpointAttempt(
								task.title,
								task.requestId,
								task.attempt.id,
								fact.revision,
								fact.value
							);

						task.revision = result.revision;
					} else {
						result =
							options.continuations.completeAttempt(
								task.title,
								task.requestId,
								task.attempt.id,
								fact.value
							);
					}

					facts.splice(index, 1);
					item.result = result;
					report.accepted.push(item);
					fact.resolve(schemas.copyJSON(result));
				} catch (error) {
					item.error = describe(error);
					item.acceptanceUncertain =
						!!error.acceptanceUncertain;

					report.errors.push(item);

					if (!error.acceptanceUncertain) {
						facts.splice(index, 1);
						fact.reject(error);
					}
					/*
					An uncertain write keeps the exact same fact.
					Its promise remains unresolved until confirmation.
					*/
				}
			});

			return report;
		} finally {
			servicing = false;
		}
	}

	function pendingFor(title) {
		var pending = false;

		active.forEach(function (task) {
			if (task.title === title && task.pending > 0) {
				pending = true;
			}
		});

		return pending;
	}

	function hasPendingFacts() {
		var pending = false;

		active.forEach(function (task) {
			if (task.pending > 0) {
				pending = true;
			}
		});

		return pending;
	}

	function inspect() {
		return schemas.copyJSON({
			active: Array.from(active.values()).map(function (task) {
				return {
					journal: task.title,
					request: task.requestId,
					attempt: task.attempt.id,
					pendingFacts: task.pending,
					settled: task.settled
				};
			}),

			queuedFacts: facts.length,
			failures: failures
		});
	}

	return Object.freeze({
		run: run,
		flush: flush,
		pendingFor: pendingFor,
		hasPendingFacts: hasPendingFacts,
		inspect: inspect
	});
}

exports.create = create;