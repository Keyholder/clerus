/*\
title: $:/plugins/clerus/core/runtime.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var jobTitles = require("$:/plugins/clerus/core/job-titles.js");
var Store = require("$:/plugins/clerus/core/store.js").Store;
var storeTransition = require(
	"$:/plugins/clerus/core/store.js"
).transition;
var Scheduler = require("$:/plugins/clerus/core/scheduler.js").Scheduler;
var observation = require("$:/plugins/clerus/core/observation.js");
var incidents = require("$:/plugins/clerus/core/incidents.js");
var lifecycle = require("$:/plugins/clerus/core/lifecycle.js");
var hierarchy = require("$:/plugins/clerus/core/hierarchy.js");
var missions = require("$:/plugins/clerus/core/missions.js");
var persistentReactions = require(
	"$:/plugins/clerus/core/persistent-reaction.js"
);
var ephemeralReactions = require(
	"$:/plugins/clerus/core/reaction.js"
);
var MaterializationError = require(
	"$:/plugins/clerus/core/operation.js"
).MaterializationError;
var deferredActivations = require(
	"$:/plugins/clerus/core/deferred.js"
);
var retention = require("$:/plugins/clerus/core/retention.js");
var collection = require("$:/plugins/clerus/core/collection.js");
var jobState = require("$:/plugins/clerus/core/job-state.js");
var PassCoordinator = require(
	"$:/plugins/clerus/core/external-pass.js"
).Coordinator;
var continuations = require(
	"$:/plugins/clerus/core/continuations.js"
);
var obligationSummary = require(
	"$:/plugins/clerus/core/obligation-summary.js"
);
var localCustody = require(
	"$:/plugins/clerus/core/local-custody.js"
);
var custodyEvidence = require(
	"$:/plugins/clerus/core/custody-evidence.js"
);
var continuationSchema = require(
	"$:/plugins/clerus/core/continuation-schema.js"
);
var eventSchema = require(
	"$:/plugins/clerus/core/event-schema.js"
);
var observationSignatures = require(
	"$:/plugins/clerus/core/observation-signature.js"
);
var continuationTermination = require(
	"$:/plugins/clerus/core/continuation-termination.js"
);
var continuationResolution = require(
	"$:/plugins/clerus/core/continuation-resolution.js"
);
var walEnvelope = require(
	"$:/plugins/clerus/core/wal-envelope.js"
);
var continuationEvents = require(
	"$:/plugins/clerus/core/continuation-event.js"
);
var requestServices = require(
	"$:/plugins/clerus/core/request-service.js"
);

function Runtime(options) {
	schemas.assertPlatform(options.platform);

	if (
		!options.wiki ||
		typeof options.wiki.each !== "function" ||
		typeof options.Tiddler !== "function" ||
		typeof options.resolveExecutor !== "function" ||
		typeof options.newId !== "function"
	) {
		throw new Error(
			"Runtime requires a wiki, Tiddler, executor resolver and identity source"
		);
	}

	if (
		options.autoCollectJobs !== undefined &&
		typeof options.autoCollectJobs !== "boolean"
	) {
		throw new Error("autoCollectJobs must be boolean");
	}

	this.passes = new PassCoordinator({
		autoCollect: options.autoCollectJobs === true,

		collect: function () {
			return this.collect();
		}.bind(this)
	});

	/*
	Read-only diagnostic projections of pass-coordinator state.
	The coordinator owns the state.
	*/
	Object.defineProperties(this, {
		autoCollectJobs: {
			enumerable: true,
			get: function () {
				return this.passes.autoCollect;
			}
		},

		passDepth: {
			enumerable: true,
			get: function () {
				return this.passes.depth;
			}
		},

		lastCollection: {
			enumerable: true,
			get: function () {
				return this.passes.lastCollection;
			}
		}
	});

	this.wiki = options.wiki;
	this.platform = options.platform;

	this.resolveExecutor = options.resolveExecutor;
	this.newId = options.newId;
	this.executing = false;

	this.store = new Store({
		wiki: options.wiki,
		Tiddler: options.Tiddler
	});

	/*
	Infrastructure policy shared by continuation managers using
	this store. The authoritative deletion deadline lives in WAL,
	not in this object.
	*/
	var retention = options.continuationRetention;

	if (retention !== undefined) {
		if (
			!retention ||
			!Number.isSafeInteger(retention.delay) ||
			retention.delay < 0 ||
			typeof retention.now !== "function"
		) {
			throw new Error("Invalid continuation retention policy");
		}

		this.store.continuationRetention = Object.freeze({
			delay: retention.delay,
			now: retention.now
		});
	}

	this.custodyEvidence = custodyEvidence.create({
		store: this.store,
		platform: this.platform
	});

	this.custody = localCustody.create({
		platform: this.platform,
		store: this.store
	});

	this.runningDeferred = false;

	this.deferred = deferredActivations.create({
		store: this.store,
		platform: this.platform,
		newId: this.newId
	});

	this.continuations = continuations.create({
		store: this.store,
		platform: this.platform,
		newId: this.newId
	});

	if (
		options.oracleRegistry !== undefined &&
		(
			!options.oracleRegistry ||
			typeof options.oracleRegistry.resolve !== "function"
		)
	) {
		throw new Error("oracleRegistry must provide resolve()");
	}

	this.oracleRegistry = options.oracleRegistry;

	this.requestService = options.oracleRegistry === undefined
		? null
		: requestServices.create({
			store: this.store,
			platform: this.platform,
			continuations: this.continuations,
			registry: options.oracleRegistry,
			newId: this.newId
		});

	if (this.requestService !== null) {
		/*
		Shared infrastructure hook for managers using this store.
		No authoritative state lives in this function.
		*/
		this.store.requestFactsPending =
			this.requestService.pendingFor;
	}

	this.readJobs = this.readJobs.bind(this);

	this.incidents = incidents.create({
		store: this.store,
		platform: this.platform,
		newId: options.newId
	});

	this.lifecycle = lifecycle.create({
		store: this.store,
		platform: this.platform,
		recordIncident: this.incidents.record
	});

	this.observer = new observation.Observer();
	this.observing = false;
	this.pendingObservation = null;

	this.scheduler = new Scheduler({
		store: this.store,
		platform: this.platform,
		readJobs: this.readJobs,
		resolveExecutor: options.resolveExecutor,
		newId: options.newId,
		lifecycle: this.lifecycle,

		executePersistent: function (context) {
			return this.executePersistentIngress(context);
		}.bind(this),

		checkDeferred: this.deferred.check,
		acceptDeferred: this.deferred.request
	});
}

Runtime.prototype.readJobs = function () {
	var wiki = this.wiki;

	return jobState.readJobs(function (visit) {
		wiki.each(function (tiddler, title) {
			visit(tiddler.fields, title);
		});
	});
};

Runtime.prototype.handlePersistentResult = function (
	title,
	executor,
	handler,
	event,
	result
) {
	if (
		result.status !== "failed" ||
		result.phase !== "reaction"
	) {
		return;
	}

	var current = this.store.read(title);

	if (
		current.kind === "materialized" &&
		current.fields["clerus-executor"] === executor &&
		current.fields["clerus-custody"] === "user"
	) {
		return;
	}

	result.lifecycle = this.lifecycle.suspend({
		title: title,
		executor: executor,
		event: event,
		error: result.error
	});

	if (!result.lifecycle.suspended) {
		return;
	}

	var notification = persistentReactions.execute({
		store: this.store,
		title: title,
		platform: this.platform,
		event: { type: "suspended" },
		handler: handler,
		newId: this.newId,
		oracleRegistry: this.oracleRegistry
	});

	result.notification = {
		status: notification.status === "failed"
			? "ignored-error"
			: notification.status
	};
};

Runtime.prototype.executePersistentIngress = function (context) {
	var stored = this.store.read(context.title);

	if (
		stored.kind !== "materialized" ||
		stored.fields["clerus-executor"] !== context.executor
	) {
		return {
			status: "unavailable",
			reason: "ingress-recipient-changed"
		};
	}

	if (
		stored.fields["clerus-suspended"] === "yes" &&
		this.custody.owns(stored.fields)
	) {
		return {
			status: "blocked",
			reason: "resumption-required",
			obligations: []
		};
	}

	/*
	This local ingress is not yet a durable continuation event.
	Successful nonempty consequences are accepted independently.
	*/
	var result = persistentReactions.execute({
		store: this.store,
		title: context.title,
		platform: this.platform,
		event: context.event,
		incoming: context.incoming,
		handler: context.handler,
		newId: this.newId,
		oracleRegistry: this.oracleRegistry
	});

	this.handlePersistentResult(
		context.title,
		context.executor,
		context.handler,
		context.event,
		result
	);

	return result;
};

Runtime.prototype.executeEphemeralDelivery = function (context) {
	var message = context.message;
	var invoked = false;

	var event = {
		type: message.type,
		id: message.id
	};

	if (message.type === "report") {
		event.project = message.project;
		event.role = message.role.slice();
	}

	var execution = {
		store: this.store,
		title: message.recipient.title,
		platform: this.platform,
		event: event,
		incoming: message.registry,
		readJobs: this.readJobs,
		newId: this.newId,
		checkMessage: this.scheduler.checkMessage,
		acceptMessage: this.scheduler.acceptMessage,
		requireSentOutgoing: true,
		checkDeferred: this.deferred.check,
		acceptDeferred: this.deferred.request
	};

	var wrappedHandler = function (event, operational, incoming) {
		invoked = true;

		return context.handler(
			event,
			operational,
			incoming
		);
	};

	try {
		if (message.establishing === true) {
			execution.resolveExecutor = function (name) {
				if (name !== message.recipient.executor) {
					throw new Error(
						"Establishment executor does not match the message"
					);
				}

				return wrappedHandler;
			};

			ephemeralReactions.establish(execution);
		} else {
			execution.handler = wrappedHandler;
			ephemeralReactions.execute(execution);
		}

		return {
			status: "completed"
		};
	} catch (error) {
		return {
			status: "failed",

			phase: error instanceof MaterializationError
				? "materialization"
				: invoked ? "reaction" : "preparation",

			error: lifecycle.describeError(error)
		};
	}
};

Runtime.prototype.executeEphemeralContinuation = function (
	title,
	id,
	event,
	handler
) {
	var message = Object.assign(
		{ id: id },
		event
	);

	var result = this.executeEphemeralDelivery({
		message: message,
		handler: handler
	});

	if (result.status === "completed") {
		try {
			var acknowledged =
				this.continuations.completeEphemeral(
					title,
					id,
					event.recipient
				);

			if (acknowledged !== "completed") {
				return {
					status: "unavailable",
					reason: "continuation-event-not-ready"
				};
			}

			/*
				Finish journal cleanup only after completion has
				been authoritatively recorded.
			*/
			this.continuations.resume(title);

			return {
				status: "completed",
				obligation: title
			};
		} catch (error) {
			return {
				status: "failed",
				phase: "acknowledgement",
				obligation: title,
				acceptanceUncertain: !!error.acceptanceUncertain,
				error: lifecycle.describeError(error)
			};
		}
	}

	if (
		result.status === "failed" &&
		result.phase === "reaction"
	) {
		try {
			this.continuations.failEvent(
				title,
				id,
				event.recipient,
				result.error
			);

			result.obligation = title;
		} catch (error) {
			return {
				status: "failed",
				phase: "failure-registration",
				obligation: title,
				acceptanceUncertain: !!error.acceptanceUncertain,
				error: lifecycle.describeError(error),
				reactionError: result.error
			};
		}
	}

	return result;
};

Runtime.prototype.handleDeliveryResult = function (context) {
	var space = jobTitles.classify(context.title);

	if (space.persistent) {
		this.handlePersistentResult(
			context.title,
			context.executor,
			context.handler,
			context.event,
			context.result
		);

		return;
	}

	if (
		context.result.status !== "failed" ||
		context.result.phase !== "reaction"
	) {
		return;
	}

	var policy = { errors: [] };

	this.scheduler.handleFailure({
		title: context.title,
		executor: context.executor,
		event: context.event
	}, context.result.error, policy);

	if (policy.errors.length > 0) {
		var diagnostic = policy.errors[0];

		if (diagnostic.lifecycle) {
			context.result.lifecycle = diagnostic.lifecycle;
		}

		if (diagnostic.lifecycleError) {
			context.result.lifecycleError =
				diagnostic.lifecycleError;
		}
	}
};

Runtime.prototype.summarizeObligations = function () {
	return obligationSummary.evaluate({
		store: this.store,
		platform: this.platform
	});
};

Runtime.prototype.drainContinuationMessages = function () {
	var report = {
		completed: [],
		blocked: [],
		unavailable: [],
		errors: []
	};

	var attempted = new Set();
	var prefix = "$:/clerus/wal/" + this.platform + "/";

	while (true) {
		var selected = null;

		var titles = this.store.snapshot().materialized.filter(
			function (fields) {
				return (
					fields.title.indexOf(prefix) === 0 &&
					fields["clerus-wal-kind"] === "continuation" &&
					fields["clerus-custody"] === this.platform
				);
			},
			this
		).map(function (fields) {
			return fields.title;
		}).sort();

		for (var index = 0; index < titles.length; index++) {
			var title = titles[index];

			try {
				var pending = this.continuations.pending(title);

				for (
					var eventIndex = 0;
					eventIndex < pending.length;
					eventIndex++
				) {
					var entry = pending[eventIndex];

					if (
						entry.event.kind !== "delivery" &&
						entry.event.kind !== "notification" &&
						entry.event.kind !== "oracle-outcome"
					) {
						continue;
					}

					var key = JSON.stringify([title, entry.id]);

					if (!attempted.has(key)) {
						selected = {
							title: title,
							id: entry.id,
							event: entry.event,
							key: key
						};
						break;
					}
				}
			} catch (error) {
				var journalKey = JSON.stringify([title, null]);

				if (!attempted.has(journalKey)) {
					attempted.add(journalKey);
					report.errors.push({
						title: title,
						phase: "journal",
						error: lifecycle.describeError(error)
					});
				}
			}

			if (selected !== null) {
				break;
			}
		}

		if (selected === null) {
			break;
		}

		attempted.add(selected.key);

		var event = selected.event;
		var space = jobTitles.classify(
			event.recipient.title
		);
		var stored = this.store.read(event.recipient.title);
		var item = {
			title: selected.title,
			eventId: selected.id,
			recipient: event.recipient.title
		};

		var establishing = event.establishing === true;

		var recipientAvailable = establishing
			? stored.kind === "absent"
			: stored.kind === "materialized" &&
				jobState.hasExecutionHeader(stored.fields) &&
				stored.fields["clerus-executor"] ===
					event.recipient.executor;

		if (!recipientAvailable) {
			item.reason = establishing
				? "establishment-target-occupied"
				: "recipient-unavailable";

			report.unavailable.push(item);
			continue;
		}

		if (
			!establishing &&
			space.persistent &&
			stored.fields["clerus-suspended"] === "yes" &&
			this.custody.owns(stored.fields)
		) {
			item.reason = "resumption-required";
			report.blocked.push(item);
			continue;
		}

		var handler = this.resolveExecutor(
			event.recipient.executor
		);

		if (typeof handler !== "function") {
			item.reason = "executor-unavailable";
			report.unavailable.push(item);
			continue;
		}

		var deliveredEvent = continuationEvents.present(
			event,
			selected.id
		);

		var result;

		if (space.persistent) {
			result = persistentReactions.execute({
				store: this.store,
				title: event.recipient.title,
				platform: this.platform,
				handler: handler,
				newId: this.newId,
				oracleRegistry: this.oracleRegistry,
				continuation: {
					title: selected.title,
					eventId: selected.id
				}
			});
		} else {
			result = this.executeEphemeralContinuation(
				selected.title,
				selected.id,
				event,
				handler
			);
		}

		this.handleDeliveryResult({
			title: event.recipient.title,
			executor: event.recipient.executor,
			handler: handler,
			event: deliveredEvent,
			result: result
		});

		item.result = result;

		if (result.status === "completed") {
			report.completed.push(item);
		} else if (result.status === "blocked") {
			report.blocked.push(item);
		} else if (result.status === "unavailable") {
			report.unavailable.push(item);
		} else {
			report.errors.push(item);
		}
	}

	return report;
};

Runtime.prototype.drainMessageQueues = function () {
	var result = {
		completed: [],
		blocked: [],
		unavailable: [],
		errors: [],
		continuations: [],
		ephemeral: [],
		remaining: 0,
		ephemeralRemaining: 0
	};

	while (true) {
		if (this.scheduler.queue.length > 0) {
			result.ephemeral.push(this.scheduler.drain());
		}

		var existing = new Set(this.scheduler.queue);
		var continuation = this.drainContinuationMessages();

		result.continuations.push(continuation);

		[
			"completed",
			"blocked",
			"unavailable",
			"errors"
		].forEach(function (name) {
			result[name] = result[name].concat(
				continuation[name]
			);
		});

		/*
		New local messages require another scheduler pass.
		Unavailable old messages must not cause a hot loop.
		*/
		var added = this.scheduler.queue.some(function (work) {
			return !existing.has(work);
		});

		if (!added) {
			break;
		}
	}

	var prefix = "$:/clerus/wal/" + this.platform + "/";

	this.store.snapshot().materialized.forEach(function (fields) {
		if (
			fields.title.indexOf(prefix) !== 0 ||
			fields["clerus-wal-kind"] !== "continuation" ||
			fields["clerus-custody"] !== this.platform
		) {
			return;
		}

		try {
			result.remaining += this.continuations.pending(
				fields.title
			).filter(function (entry) {
				return entry.event.kind !== "activation";
			}).length;
		} catch (error) {
			/*
			Malformed journals are reported by recovery and the
			summary, not interpreted as dispatchable events.
			*/
		}
	}, this);

	result.ephemeralRemaining = this.scheduler.queue.length;
	result.summary = this.summarizeObligations();

	return result;
};

function dispatchContinuationActivation(title, id) {
	if (
		this.executing ||
		this.scheduler.running
	) {
		throw new Error(
			"Cannot start a nested continuation activation"
		);
	}

	this.executing = true;

	try {
		var pending = this.continuations.pending(title).find(
			function (entry) {
				return (
					entry.id === id &&
					entry.event.kind === "activation"
				);
			}
		);

		if (!pending) {
			return {
				status: "unavailable",
				reason: "activation-not-ready"
			};
		}

		var recipient = pending.event.recipient;
		var stored = this.store.read(recipient.title);

		if (
			stored.kind !== "materialized" ||
			!jobState.hasExecutionHeader(stored.fields) ||
			stored.fields["clerus-executor"] !==
				recipient.executor
		) {
			return {
				status: "unavailable",
				reason: "activation-recipient-changed"
			};
		}

		if (
			stored.fields["clerus-suspended"] === "yes" &&
			this.custody.owns(stored.fields)
		) {
			return {
				status: "blocked",
				reason: "resumption-required",
				obligations: []
			};
		}

		var handler = this.resolveExecutor(
			recipient.executor
		);

		if (typeof handler !== "function") {
			return {
				status: "unavailable",
				reason: "executor-unavailable"
			};
		}

		var event = {
			type: "tick",
			id: id
		};

		var result = persistentReactions.execute({
			store: this.store,
			title: recipient.title,
			platform: this.platform,
			handler: handler,
			newId: this.newId,
			oracleRegistry: this.oracleRegistry,
			continuation: {
				title: title,
				eventId: id
			}
		});

		this.handlePersistentResult(
			recipient.title,
			recipient.executor,
			handler,
			event,
			result
		);

		result.delivery = this.drainMessageQueues();

		return result;
	} finally {
		this.executing = false;
	}
}

function runDeferredPass() {
	if (
		this.executing ||
		this.scheduler.running ||
		this.runningDeferred
	) {
		throw new Error("Cannot start a nested deferred pass");
	}

	var prefix = "$:/clerus/wal/" + this.platform + "/";
	var activationBatch = [];
	var discoveryErrors = [];

	/*
	Capture durable activations before executing any tick,
	including ephemeral ones.
	*/
	this.store.snapshot().materialized.filter(function (fields) {
		return (
			fields.title.indexOf(prefix) === 0 &&
			fields["clerus-wal-kind"] === "continuation" &&
			fields["clerus-custody"] === this.platform
		);
	}, this).map(function (fields) {
		return fields.title;
	}).sort().forEach(function (title) {
		try {
			this.continuations.pending(title).forEach(
				function (entry) {
					if (entry.event.kind === "activation") {
						activationBatch.push({
							title: title,
							id: entry.id
						});
					}
				}
			);
		} catch (error) {
			discoveryErrors.push({
				title: title,
				phase: "activation-discovery",
				error: lifecycle.describeError(error)
			});
		}
	}, this);

	this.runningDeferred = true;

	try {
		var report = this.deferred.drain(function (title, event) {
			return this.dispatch(title, event);
		}.bind(this));

		report.activations = [];
		report.errors = report.errors.concat(discoveryErrors);

		activationBatch.forEach(function (entry) {
			var current = this.store.read(entry.title);

			if (
				current.kind !== "materialized" ||
				current.fields["clerus-custody"] !== this.platform ||
				current.fields["clerus-wal-kind"] !== "continuation"
			) {
				return;
			}

			try {
				report.activations.push({
					title: entry.title,
					eventId: entry.id,
					result: dispatchContinuationActivation.call(
						this,
						entry.title,
						entry.id
					)
				});
			} catch (error) {
				report.errors.push({
					title: entry.title,
					eventId: entry.id,
					phase: "continuation-activation",
					error: lifecycle.describeError(error)
				});
			}
		}, this);

		report.summary = this.summarizeObligations();

		return report;
	} finally {
		this.runningDeferred = false;
	}
}

function dispatchPass(title, event, incoming) {
	if (this.executing || this.scheduler.running) {
		throw new Error("Cannot start a nested runtime dispatch");
	}

	var space = jobTitles.classify(title);

	if (!space) {
		throw new Error("Dispatch requires a job title");
	}

	this.executing = true;

	try {
		if (!space.persistent) {
			var ephemeralResult = this.scheduler.dispatch(
				title,
				event,
				incoming
			);

			ephemeralResult.delivery = this.drainMessageQueues();

			return ephemeralResult;
		}

		var stored = this.store.read(title);

		if (stored.kind !== "materialized") {
			return {
				status: "unavailable",
				reason: "job-not-materialized"
			};
		}

		if (!jobState.hasExecutionHeader(stored.fields)) {
			return {
				status: "unavailable",
				reason: "invalid-job-header"
			};
		}

		var handler = this.resolveExecutor(
			stored.fields["clerus-executor"]
		);

		if (typeof handler !== "function") {
			return {
				status: "unavailable",
				reason: "executor-unavailable"
			};
		}

		var resumptionPending =
			stored.fields["clerus-suspended"] === "yes" &&
			this.custody.owns(stored.fields);

		var resumedEvent =
			schemas.isRecord(event) &&
			event.type === "resumed";

		if (resumptionPending && !resumedEvent) {
			return {
				status: "blocked",
				reason: "resumption-required",
				obligations: []
			};
		}

		if (resumedEvent && !resumptionPending) {
			return {
				status: "unavailable",
				reason: "resumption-not-pending"
			};
		}

		if (resumedEvent && incoming !== undefined) {
			return {
				status: "unavailable",
				reason: "resumption-cannot-carry-incoming-documents"
			};
		}
		
		var executor = stored.fields["clerus-executor"];

		var result = persistentReactions.execute({
			store: this.store,
			title: title,
			platform: this.platform,
			event: event,
			incoming: incoming,
			handler: handler,
			newId: this.newId,
			oracleRegistry: this.oracleRegistry,
			acknowledgeResumption: resumptionPending && resumedEvent
		});

		this.handlePersistentResult(
			title,
			executor,
			handler,
			event,
			result
		);

		result.delivery = this.drainMessageQueues();

		return result;
	} finally {
		this.executing = false;
	}
}

function prepareObservationStage(runtime) {
	var titles = runtime.readJobs().filter(function (job) {
		var space = jobTitles.classify(job.title);

		if (!space.persistent) {
			return space.platform === runtime.platform;
		}

		var stored = runtime.store.read(job.title);

		return stored.kind === "materialized" &&
			stored.fields["clerus-suspended"] !== "yes" &&
			runtime.custody.owns(stored.fields);
	}).map(function (job) {
		return job.title;
	});

	var batch = runtime.observer.prepare({
		store: runtime.store,
		platform: runtime.platform,
		titles: titles,
		readJobs: runtime.readJobs
	});

	var ephemeral = [];
	var emits = [];

	batch.events.forEach(function (event) {
		var current = observation.refresh(event, {
			store: runtime.store,
			platform: runtime.platform
		});

		if (!current) {
			return;
		}

		var space = jobTitles.classify(current.title);

		if (!space.persistent) {
			ephemeral.push(current);
			return;
		}

		var recipient = runtime.store.read(current.title);

		if (
			recipient.kind !== "materialized" ||
			!jobState.hasExecutionHeader(recipient.fields) ||
			!runtime.custody.owns(recipient.fields) ||
			recipient.fields["clerus-suspended"] === "yes"
		) {
			return;
		}

		var notification = schemas.copyJSON(current);

		delete notification.title;
		delete notification.platform;

		emits.push(eventSchema.emission({
			id: runtime.newId(),
			event: {
				kind: "notification",
				recipient: {
					title: current.title,
					executor: recipient.fields["clerus-executor"]
				},
				notification: notification
			}
		}));
	});

	return {
		batch: batch,
		ephemeral: ephemeral,
		work: emits.length === 0
			? null
			: {
				version: 3,
				id: runtime.newId(),
				checks: [],
				transitions: [],
				blocks: [],
				emits: emits,
				requests: []
			},
		journal: null,
		registered: false,
		uncertain: false
	};
}

function observationRegistrationEvidence(runtime, stage) {
	function result(confirmed, source, reason) {
		return {
			confirmed: confirmed,
			source: source,
			reason: reason
		};
	}

	if (!stage.journal) {
		return result(false, null, "journal-not-assigned");
	}

	var stored = runtime.store.read(stage.journal);

	if (stored.kind !== "materialized") {
		return result(false, null, "journal-not-materialized");
	}

	if (
		stored.fields.type !== "application/json" ||
		stored.fields["clerus-wal-kind"] !== "continuation"
	) {
		return result(false, null, "journal-header-mismatch");
	}

	var record;

	try {
		record = continuationSchema.validate(
			JSON.parse(stored.fields.text),
			runtime.platform,
			stage.journal
		);
	} catch (error) {
		return result(false, null, "journal-invalid");
	}

	/*
	Registration evidence is not execution authority.
	User custody does not invalidate an existing registration.
	*/
	if (
		record.work !== null &&
		observationSignatures.signature(record.work) ===
			observationSignatures.signature(stage.work)
	) {
		return result(true, "accepted-work", null);
	}

	var recorded = stage.work.emits.every(function (effect) {
		return Object.prototype.hasOwnProperty.call(
			record.evidence.identities,
			effect.id
		) &&
			record.evidence.identities[effect.id] ===
				eventSchema.fingerprint(effect.event);
	});

	return recorded
		? result(true, "event-fingerprints", null)
		: result(false, null, "registration-not-confirmed");
}

function observationRegistrationRecorded(runtime, stage) {
	return observationRegistrationEvidence(runtime, stage).confirmed;
}

function unresolvedObservationRegistration(stage) {
	var error = new Error(
		"Observation registration is unresolved; " +
		"cannot create another batch without confirmation"
	);

	error.acceptanceUncertain = true;
	error.obligationTitle = stage.journal;

	return error;
}

function observePass() {
	if (
		this.executing ||
		this.scheduler.running ||
		this.observing
	) {
		throw new Error("Cannot collect observations during execution");
	}

	this.observing = true;

	try {
		var stage = this.pendingObservation;

		if (!stage) {
			this.executing = true;

			try {
				stage = prepareObservationStage(this);
				this.pendingObservation = stage;
			} finally {
				this.executing = false;
			}
		}

		if (stage.work !== null && !stage.registered) {
			this.executing = true;

			try {
				if (stage.uncertain) {
					if (!observationRegistrationRecorded(this, stage)) {
						throw unresolvedObservationRegistration(stage);
					}

					stage.registered = true;
					stage.uncertain = false;
				} else {
					try {
						stage.journal = this.continuations.accept(
							stage.work
						);

						stage.registered = true;
					} catch (error) {
						if (error && error.acceptanceUncertain) {
							stage.uncertain = true;
							stage.journal = error.obligationTitle;
						} else {
							/*
							Definite rejection: no baseline was
							committed and no accepted registration
							is being claimed.
							*/
							this.pendingObservation = null;
						}

						throw error;
					}
				}
			} finally {
				this.executing = false;
			}
		}

		this.observer.commit(stage.batch);
		this.pendingObservation = null;

		var passes = [];

		/*
		Ephemeral delivery remains best-effort. Refresh keys again
		because earlier reactions may change later recipients.
		*/
		stage.ephemeral.forEach(function (event) {
			var current = observation.refresh(event, {
				store: this.store,
				platform: this.platform
			});

			if (current) {
				passes.push(this.dispatch(current.title, current));
			}
		}, this);

		if (stage.work !== null) {
			var journal = this.store.read(stage.journal);

			if (
				journal.kind === "materialized" &&
				journal.fields["clerus-custody"] === this.platform
			) {
				this.executing = true;

				try {
					this.continuations.resume(stage.journal);
				} finally {
					this.executing = false;
				}
			}

			passes.push(this.drainMessages());
		}

		return passes;
	} finally {
		this.observing = false;
	}
}

function terminateEventPass(title, eventId) {
	if (
		this.executing ||
		this.scheduler.running ||
		this.runningDeferred ||
		this.observing
	) {
		throw new Error("Cannot terminate an event during execution");
	}

	this.executing = true;

	try {
		return continuationTermination.terminate({
			store: this.store,
			platform: this.platform,
			title: title,
			eventId: eventId
		});
	} finally {
		this.executing = false;
	}
}

Runtime.prototype.terminateEvent = function () {
	return this.passes.run(
		this,
		terminateEventPass,
		arguments,
		false
	);
};

function resolveEventPass(title, eventId, decision) {
	if (
		this.executing ||
		this.scheduler.running ||
		this.runningDeferred ||
		this.observing
	) {
		throw new Error("Cannot resolve an event during execution");
	}

	this.executing = true;

	try {
		return continuationResolution.resolve({
			store: this.store,
			platform: this.platform,
			title: title,
			eventId: eventId,
			decision: decision,
			newId: this.newId
		});
	} finally {
		this.executing = false;
	}
}

Runtime.prototype.resolveEvent = function () {
	return this.passes.run(
		this,
		resolveEventPass,
		arguments,
		false
	);
};

Runtime.prototype.resetObservation = function () {
	if (this.observing || this.pendingObservation !== null) {
		throw new Error(
			"Cannot reset observation during an unresolved observation pass"
		);
	}

	this.observer.clear();
};

Runtime.prototype.observationStatus = function () {
	var stage = this.pendingObservation;

	if (stage === null) {
		return {
			pendingRegistration: null
		};
	}

	var evidence = null;

	if (stage.work !== null) {
		try {
			evidence = observationRegistrationEvidence(this, stage);
		} catch (error) {
			/*
			A diagnostic read failure is not negative evidence
			and must not resolve the pending registration.
			*/
			evidence = {
				confirmed: false,
				source: null,
				reason: "evidence-read-failed",
				error: lifecycle.describeError(error)
			};
		}
	}

	return {
		pendingRegistration: {
			journal: stage.journal,
			work: stage.work === null ? null : stage.work.id,
			uncertain: stage.uncertain,
			registered: stage.registered,

			notifications: stage.work === null
				? []
				: stage.work.emits.map(function (effect) {
					return {
						id: effect.id,
						recipient: schemas.copyJSON(
							effect.event.recipient
						),
						notification: schemas.copyJSON(
							effect.event.notification
						)
					};
				}),

			evidence: evidence
		}
	};
};

Runtime.prototype.inspect = function () {
	var jobs = this.readJobs();

	return {
		platform: this.platform,
		jobs: jobs,
		hierarchy: hierarchy.evaluate(jobs),
		missions: missions.evaluate(jobs),
		retention: retention.evaluate({
			jobs: jobs,
			tiddlers: this.store.snapshot().materialized
		}),
		collection: this.lastCollection === null
			? null
			: schemas.copyJSON(this.lastCollection),
		obligations: this.summarizeObligations(),
		observation: this.observationStatus(),
		requestService: this.requestService === null
			? null
			: this.requestService.inspect()
	};
};

function drainMessagesPass() {
	if (
		this.executing ||
		this.scheduler.running
	) {
		throw new Error("Cannot start a nested message pass");
	}

	this.executing = true;

	try {
		return this.drainMessageQueues();
	} finally {
		this.executing = false;
	}
}

function recoverPass() {
	if (
		this.executing ||
		this.scheduler.running
	) {
		throw new Error(
			"Cannot recover obligations during a reaction"
		);
	}

	this.executing = true;

	try {
		var prefix = "$:/clerus/wal/" + this.platform + "/";

		var titles = this.store.snapshot().materialized.filter(
			function (fields) {
				return fields.title.indexOf(prefix) === 0;
			}
		).map(function (fields) {
			return fields.title;
		}).sort();

		var entries = [];

		titles.forEach(function (title) {
			var current;

			try {
				current = this.store.read(title);

				if (current.kind !== "materialized") {
					entries.push({
						title: title,
						status: "absent"
					});
					return;
				}

				var envelope = walEnvelope.read(current.fields);

				if (envelope.kind !== "ready") {
					var rejection = new Error(envelope.reason);

					rejection.unsupportedWal =
						envelope.kind === "unsupported";

					throw rejection;
				}

				/*
				Validate even user-owned journals for diagnostics,
				without claiming authority to rewrite them.
				*/
				continuationSchema.validate(
					envelope.record,
					this.platform,
					title
				);
			} catch (error) {
				var entry = {
					title: title,
					status: error && error.unsupportedWal
						? "unsupported"
						: "failed",
					error: String(error && error.message || error)
				};

				if (
					current &&
					current.kind === "materialized" &&
					current.fields["clerus-custody"] === this.platform
				) {
					try {
						var after = schemas.copyJSON(current.fields);

						after["clerus-custody"] = "user";
						after["clerus-wal-error"] = JSON.stringify(
							lifecycle.describeError(error)
						);

						this.store.apply(storeTransition(
							title,
							current.fields,
							after
						));
					} catch (pauseError) {
						entry.pauseError = String(
							pauseError && pauseError.message ||
							pauseError
						);
					}
				}

				entries.push(entry);
				return;
			}

			var recovered = this.continuations.recover({
				titles: [title]
			});

			entries = entries.concat(recovered.entries);
		}, this);

		return {
			entries: entries,
			summary: this.summarizeObligations()
		};
	} finally {
		this.executing = false;
	}
}

function resumePass(title) {
	var space = jobTitles.classify(title);

	if (!space || !space.persistent) {
		throw new Error("Resumption requires a persistent job");
	}

	return this.dispatch(title, {
		type: "resumed"
	});
}

function runRequestsPass(policy) {
	if (
		this.executing ||
		this.scheduler.running ||
		this.runningDeferred ||
		this.observing
	) {
		throw new Error("Cannot run requests during execution");
	}

	if (this.requestService === null) {
		throw new Error("Oracle registry is not configured");
	}

	this.executing = true;

	try {
		return this.requestService.run(policy);
	} finally {
		this.executing = false;
	}
}

function flushRequestFactsPass() {
	if (
		this.executing ||
		this.scheduler.running ||
		this.runningDeferred ||
		this.observing
	) {
		throw new Error("Cannot register request facts during execution");
	}

	if (this.requestService === null) {
		throw new Error("Oracle registry is not configured");
	}

	this.executing = true;

	try {
		return this.requestService.flush();
	} finally {
		this.executing = false;
	}
}

Runtime.prototype.runRequests = function () {
	return this.passes.run(
		this,
		runRequestsPass,
		arguments,
		true
	);
};

Runtime.prototype.flushRequestFacts = function () {
	return this.passes.run(
		this,
		flushRequestFactsPass,
		arguments,
		true
	);
};

Runtime.prototype.collectionBarriers = function () {
	var reasons = [];

	if (
		this.executing ||
		this.scheduler.running ||
		this.runningDeferred
	) {
		reasons.push("execution-in-progress");
	}

	if (
		this.scheduler.queue.length > 0 ||
		this.scheduler.pendingBirths.size > 0
	) {
		reasons.push("ephemeral-messages-pending");
	}

	if (this.deferred.inspect().length > 0) {
		reasons.push("ephemeral-ticks-pending");
	}

	if (this.observing) {
		reasons.push("observation-in-progress");
	}

	if (this.pendingObservation !== null) {
		reasons.push("observation-registration-unresolved");
	}

	if (
		this.requestService !== null &&
		this.requestService.hasPendingFacts()
	) {
		reasons.push("request-facts-pending");
	}

	return reasons;
};

Runtime.prototype.collect = function () {
	return collection.collect({
		store: this.store,
		platform: this.platform,
		readJobs: this.readJobs,
		guard: this.collectionBarriers.bind(this)
	});
};

Runtime.prototype.dispatch = function () {
	return this.passes.run(
		this,
		dispatchPass,
		arguments,
		true
	);
};

Runtime.prototype.observe = function () {
	return this.passes.run(
		this,
		observePass,
		arguments,
		true
	);
};

Runtime.prototype.runDeferred = function () {
	return this.passes.run(
		this,
		runDeferredPass,
		arguments,
		true
	);
};

Runtime.prototype.drainMessages = function () {
	return this.passes.run(
		this,
		drainMessagesPass,
		arguments,
		true
	);
};

Runtime.prototype.resume = function () {
	return this.passes.run(
		this,
		resumePass,
		arguments,
		true
	);
};

Runtime.prototype.recover = function () {
	return this.passes.run(
		this,
		recoverPass,
		arguments,
		false
	);
};

function recordWalDeletionPass(journal) {
	if (
		this.executing ||
		this.scheduler.running ||
		this.runningDeferred
	) {
		throw new Error(
			"Cannot record incoming WAL deletion during execution"
		);
	}

	this.executing = true;

	try {
		return this.custodyEvidence.recordWalDeletion(journal);
	} finally {
		this.executing = false;
	}
}

Runtime.prototype.recordWalDeletion = function () {
	return this.passes.run(
		this,
		recordWalDeletionPass,
		arguments,
		false
	);
};

/*
Internal assembly interface.

Public management consumers should use api.js.
Direct component access is retained for infrastructure tests.
*/
exports.Runtime = Runtime;