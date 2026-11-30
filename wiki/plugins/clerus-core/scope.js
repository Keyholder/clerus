/*\
title: $:/plugins/clerus/core/scope.js
type: application/javascript
module-type: library
\*/

"use strict";

var schemas = require("$:/plugins/clerus/core/schemas.js");
var documents = require("$:/plugins/clerus/core/documents.js");
var operations = require("$:/plugins/clerus/core/operation.js");
var missionSchema = require(
	"$:/plugins/clerus/core/mission-schema.js"
);
var missionIssuance = require(
	"$:/plugins/clerus/core/mission-issuance.js"
);
var jobTitles = require(
	"$:/plugins/clerus/core/job-titles.js"
);
var establishmentInput = require(
	"$:/plugins/clerus/core/establishment-input.js"
);
var transitions = require("$:/plugins/clerus/core/store.js");
var roles = require("$:/plugins/clerus/core/roles.js");
var warrantSchema = require(
	"$:/plugins/clerus/core/warrant-schema.js"
);
var oracleSchema = require(
	"$:/plugins/clerus/core/oracle-schema.js"
);
var requestSchema = require(
	"$:/plugins/clerus/core/request-schema.js"
);

function define(record, key, value) {
	Object.defineProperty(record, key, {
		value: value,
		enumerable: true,
		writable: true,
		configurable: true
	});
}

function validateTiddlerView(value, title) {
	var view = schemas.copyJSON(value);

	if (
		!schemas.isRecord(view) ||
		(
			view.kind !== "absent" &&
			view.kind !== "materialized" &&
			view.kind !== "shadow"
		)
	) {
		throw new Error("Invalid tiddler view");
	}

	if (view.kind === "absent") {
		if (view.fields !== null) {
			throw new Error("Absent tiddler must have null fields");
		}

		return view;
	}

	if (
		!schemas.isRecord(view.fields) ||
		view.fields.title !== title ||
		!Object.keys(view.fields).every(function (key) {
			return typeof view.fields[key] === "string";
		})
	) {
		throw new Error("Invalid tiddler fields");
	}

	return view;
}

function open(options) {
	options = options || {};

	var unborn = options.operational === null;

	var operational = unborn
		? null
		: schemas.registry(
			options.operational,
			"operational"
		);

	var incoming = options.incoming === undefined
		? null
		: schemas.registry(options.incoming, "incoming");

	[
		"readJob",
		"readTiddler",
		"readPluginSource",
		"readWarrantBinding",
		"authorizeWarrantBinding",
		"readWarrantSelection",
		"prepareWarrantGeneration",
		"applyWarrantTransition",
		"prepareWarrantEdit",
		"readMission",
		"readMissionParts",
		"prepareMissionPart",
		"applyProjectTransition",
		"canWriteOperational",
		"commitOperational",
		"authorizeMission",
		"authorizeMissionMove",
		"authorizeOrganization",
		"issueJobTitle",
		"prepareOrder",
		"prepareReport",
		"acceptMessage",
		"checkMessage",
		"establishOperational",
		"atomicMaterialization",
		"checkDeferred",
		"acceptDeferred",
		"readOracleBinding",
		"prepareOracleRequest",
		"acceptOracleRequest"
	].forEach(function (name) {
		if (
			options[name] !== undefined &&
			typeof options[name] !== "function"
		) {
			throw new Error(name + " must be a function");
		}
	});

	var active = true;

	var state = {
		registries: new Map(),
		nextOutgoing: 0,
		updates: new Map(),
		messages: [],
		deferred: false,
		requests: [],
		projectEffects: [],
		warrantEffects: []
	};

	var views = new Map();
	var viewIds = new WeakMap();
	var instrumentNodes = new WeakMap();

	function assertActive() {
		if (!active) {
			throw new Error("Clerus scope is closed");
		}
	}

	function close() {
		if (!active) {
			return;
		}

		active = false;
		state.registries.clear();
		views.clear();
	}

	function newNode(value) {
		return {
			form: schemas.formOf(value),
			value: value,
			instance: null
		};
	}

	function findTitle(candidate, title) {
		var found = null;

		candidate.registries.forEach(function (registry) {
			registry.entries.forEach(function (node) {
			if (
				(
					node.form === "tiddler-title" ||
					node.form === "job-title"
				) &&
				node.value === title
			) {
				found = node;
			}
			});
		});

		return found;
	}

	function findMission(candidate, value) {
		var identity = missionSchema.identity(value);
		var signature = missionSchema.delegationSignature(value);
		var found = null;

		candidate.registries.forEach(function (registry) {
			registry.entries.forEach(function (node) {
				if (
					node.form === "mission" &&
					missionSchema.identity(node.value) === identity &&
					missionSchema.delegationSignature(node.value) === signature
				) {
					found = node;
				}
			});
		});

		return found;
	}

	function nodeFor(candidate, value) {
		var form = schemas.formOf(value);
		var existing = null;

		if (form === "tiddler-title" || form === "job-title") {
			existing = findTitle(candidate, value);
		} else if (form === "mission") {
			existing = findMission(candidate, value);
		}

		return existing || newNode(value);
	}

	function addInitial(id, kind, serialized) {
		var registry = {
			kind: kind,
			entries: new Map()
		};

		state.registries.set(id, registry);

		Object.keys(serialized).forEach(function (key) {
			registry.entries.set(
				key,
				nodeFor(state, serialized[key])
			);
		});
	}

	if (!unborn) {
		addInitial("operational", "operational", operational);
	}

	if (incoming !== null) {
		addInitial("incoming", "incoming", incoming);
	}

	var establishingKey = null;

	if (unborn) {
		if (incoming === null) {
			throw new Error("Establishment requires an incoming registry");
		}

		establishingKey = establishmentInput.read(incoming).key;
	}

	var establishingNode = unborn
		? state.registries.get("incoming")
			.entries.get(establishingKey)
		: null;

	function isPresent(node) {
		var present = false;

		state.registries.forEach(function (registry) {
			registry.entries.forEach(function (candidate) {
				if (candidate === node) {
					present = true;
				}
			});
		});

		return present;
	}

	function assertPresent(node) {
		assertActive();

		if (!isPresent(node)) {
			throw new Error("Document is no longer available");
		}
	}

	function serialize(registry, candidate) {
		var result = Object.create(null);

		registry.entries.forEach(function (node, key) {
			var value = candidate && candidate.updates.has(node)
				? candidate.updates.get(node)
				: node.value;

			define(
				result,
				key,
				schemas.copyJSON(value)
			);
		});

		return result;
	}

	function fork() {
		var candidate = {
			registries: new Map(),
			nextOutgoing: state.nextOutgoing,
			updates: new Map(),
			messages: state.messages.slice(),
			deferred: state.deferred,
			requests: state.requests.slice(),
			projectEffects: state.projectEffects.slice(),
			warrantEffects: state.warrantEffects.slice()
		};

		state.registries.forEach(function (registry, id) {
			candidate.registries.set(id, {
				kind: registry.kind,
				entries: new Map(registry.entries)
			});
		});

		return candidate;
	}

	function validate(candidate) {
		candidate.registries.forEach(function (registry) {
			schemas.registry(
				serialize(registry, candidate),
				registry.kind
			);
		});
	}

	function authorizeOrganization(candidate) {
		var before = registrySnapshot();
		var after = registrySnapshot(candidate);

		var previous = new Set();

		Object.keys(before.operational || {}).forEach(function (key) {
			var document = before.operational[key];

			if (jobTitles.isJobTitle(document)) {
				previous.add(document);
			}
		});

		var added = Object.keys(after.operational || {}).some(function (key) {
			var document = after.operational[key];

			return jobTitles.isJobTitle(document) &&
				!previous.has(document);
		});

		if (!added) {
			return;
		}

		if (typeof options.authorizeOrganization !== "function") {
			throw new Error(
				"Organizational reference authorization is unavailable"
			);
		}

		options.authorizeOrganization(before, after);
	}

	function materialize(candidate) {
		function perform() {
			var before = operationalSnapshot();
			var after = operationalSnapshot(candidate);

			if (JSON.stringify(before) !== JSON.stringify(after)) {
				if (before === null) {
					options.establishOperational(
						schemas.copyJSON(after)
					);
				} else {
					options.commitOperational(
						schemas.copyJSON(before),
						schemas.copyJSON(after)
					);
				}
			}

			for (
				var projectIndex = state.projectEffects.length;
				projectIndex < candidate.projectEffects.length;
				projectIndex++
			) {
				options.applyProjectTransition(
					candidate.projectEffects[projectIndex]
				);
			}

			for (
				var warrantIndex = state.warrantEffects.length;
				warrantIndex < candidate.warrantEffects.length;
				warrantIndex++
			) {
				options.applyWarrantTransition(
					candidate.warrantEffects[warrantIndex]
				);
			}

			for (
				var index = state.messages.length;
				index < candidate.messages.length;
				index++
			) {
				options.acceptMessage(
					schemas.copyJSON(candidate.messages[index])
				);
			}

			if (candidate.deferred && !state.deferred) {
				options.acceptDeferred();
			}

			for (
				var requestIndex = state.requests.length;
				requestIndex < candidate.requests.length;
				requestIndex++
			) {
				options.acceptOracleRequest(
					schemas.copyJSON(
						candidate.requests[requestIndex]
					)
				);
			}
		}

		if (typeof options.atomicMaterialization === "function") {
			return options.atomicMaterialization(perform);
		}

		return perform();
	}

	function run(prepare) {
		return operations.run({
			assertActive: assertActive,
			fork: fork,

			validate: function (candidate) {
				validate(candidate);
				authorizeOrganization(candidate);

				var before = operationalSnapshot();
				var after = operationalSnapshot(candidate);

				if (JSON.stringify(before) !== JSON.stringify(after)) {
					if (before === null) {
						if (typeof options.establishOperational !== "function") {
							throw new Error("Establishment materializer is unavailable");
						}
					} else {
						if (
							typeof options.canWriteOperational !== "function" ||
							options.canWriteOperational() !== true
						) {
							throw new Error("Operational registry is not writable");
						}

						if (typeof options.commitOperational !== "function") {
							throw new Error(
								"Operational registry writer is unavailable"
							);
						}
					}
				}
			},

			materialize: materialize,

			publish: function (candidate) {
				candidate.updates.forEach(function (value, node) {
					node.value = value;
				});

				candidate.updates.clear();
				state = candidate;
			},

			invalidate: close,

			atomicMaterialization:
				typeof options.atomicMaterialization === "function"
		}, prepare);
	}

	function getRegistry(candidate, id) {
		var registry = candidate.registries.get(id);

		if (!registry) {
			throw new Error(
				id === "operational"
					? "Job is not established"
					: "Registry is no longer available"
			);
		}

		return registry;
	}

	function getNode(candidate, id, key) {
		schemas.assertKey(key);

		var node = getRegistry(candidate, id).entries.get(key);

		if (!node) {
			throw new Error("Unknown document key: " + key);
		}

		return node;
	}

	function resolveDestination(destination) {
		if (
			destination === null ||
			typeof destination !== "object" ||
			!viewIds.has(destination)
		) {
			throw new Error(
				"Destination must belong to this scope"
			);
		}

		return viewIds.get(destination);
	}

	function updateNode(node, field, value) {
		run(function (candidate) {
			assertPresent(node);

			if (
				(node.form !== "memo" || field !== "data") &&
				(node.form !== "charter" || field !== "status")
			) {
				throw new Error("Unsupported document update");
			}

			var next = schemas.copyJSON(node.value);

			define(next, field, schemas.copyJSON(value));

			// Validate before placing the proposal in the candidate.
			next = schemas.document(next);

			candidate.updates.set(node, next);
		});
	}

	function createMemo(node, data, destination, key) {
		assertPresent(node);

		if (node.form !== "charter") {
			throw new Error("Only charter can create memos");
		}

		var destinationId = resolveDestination(destination);

		run(function (candidate) {
			assertPresent(node);
			schemas.assertKey(key);

			var target = getRegistry(candidate, destinationId);

			if (target.kind === "incoming") {
				throw new Error(
					"Cannot insert documents into incoming registry"
				);
			}

			if (target.entries.has(key)) {
				throw new Error("Document key already exists: " + key);
			}

			var document = schemas.document({
				form: "memo",
				data: data
			});

			target.entries.set(key, newNode(document));
		});

		return registryView(destinationId).get(key);
	}

	function sameWarrantBinding(left, right) {
		return left.project === right.project &&
			left.link === right.link &&
			JSON.stringify(left.role) ===
				JSON.stringify(right.role);
	}

	function inspectWarrant(node) {
		assertPresent(node);

		if (node.form !== "warrant") {
			throw new Error("Document is not a warrant");
		}

		var document = warrantSchema.validate(node.value);

		if (
			!Object.prototype.hasOwnProperty.call(
				document,
				"binding"
			)
		) {
			return {
				active: true,
				reason: null
			};
		}

		if (typeof options.readWarrantBinding !== "function") {
			return {
				active: false,
				reason: "Warrant binding inspection is unavailable"
			};
		}

		var result = schemas.copyJSON(
			options.readWarrantBinding(
				document.binding,
				registrySnapshot()
			)
		);

		if (
			!schemas.isRecord(result) ||
			typeof result.active !== "boolean" ||
			(
				result.reason !== null &&
				typeof result.reason !== "string"
			) ||
			(result.active && result.reason !== null) ||
			(
				!result.active &&
				(
					typeof result.reason !== "string" ||
					result.reason.length === 0
				)
			)
		) {
			throw new Error(
				"Invalid warrant binding inspection result"
			);
		}

		return {
			active: result.active,
			reason: result.reason
		};
	}

	function selectWarrant(node, name) {
		assertPresent(node);

		if (node.form !== "warrant") {
			throw new Error("Document is not a warrant");
		}

		if (typeof name !== "string" || name.length === 0) {
			throw new Error("Invalid warrant permission name");
		}

		var document = warrantSchema.validate(node.value);

		var permission = document.discover.find(function (entry) {
			return entry.name === name;
		});

		if (!permission) {
			throw new Error(
				"Unknown warrant discovery permission: " + name
			);
		}

		var authority = inspectWarrant(node);

		if (!authority.active) {
			throw new Error(authority.reason);
		}

		if (typeof options.readWarrantSelection !== "function") {
			throw new Error("Warrant discovery is unavailable");
		}

		var result = schemas.copyJSON(
			options.readWarrantSelection(
				permission.filters.slice()
			)
		);

		if (
			!Array.isArray(result) ||
			!result.every(schemas.isOrdinaryTitle) ||
			new Set(result).size !== result.length
		) {
			throw new Error("Invalid warrant discovery result");
		}

		return result;
	}

	function captureWarrant(node, name, title, destination, key) {
		assertPresent(node);

		var destinationId = resolveDestination(destination);

		run(function (candidate) {
			assertPresent(node);
			schemas.assertKey(key);

			var target = getRegistry(candidate, destinationId);

			if (target.kind === "incoming") {
				throw new Error(
					"Cannot insert documents into incoming registry"
				);
			}

			if (target.entries.has(key)) {
				throw new Error("Document key already exists: " + key);
			}

			if (!schemas.isOrdinaryTitle(title)) {
				throw new Error(
					"Warrant capture requires an ordinary title"
				);
			}

			/*
			Recompute both authority and membership. A string returned
			by an earlier select() is not an enduring permission.
			*/
			if (selectWarrant(node, name).indexOf(title) === -1) {
				throw new Error(
					"Title is outside warrant discovery permission"
				);
			}

			if (typeof options.readTiddler !== "function") {
				throw new Error("Tiddler reading is unavailable");
			}

			var view = validateTiddlerView(
				options.readTiddler(title),
				title
			);

			if (view.kind !== "materialized") {
				throw new Error(
					"Warrant capture requires a materialized tiddler"
				);
			}

			target.entries.set(
				key,
				nodeFor(candidate, title)
			);
		});

		return registryView(destinationId).get(key);
	}

	function generateWarrant(node, name, input, destination, key) {
		assertPresent(node);

		var destinationId = resolveDestination(destination);

		run(function (candidate) {
			assertPresent(node);
			schemas.assertKey(key);

			if (node.form !== "warrant") {
				throw new Error("Document is not a warrant");
			}

			var target = getRegistry(candidate, destinationId);

			if (target.kind === "incoming") {
				throw new Error(
					"Cannot insert documents into incoming registry"
				);
			}

			if (target.entries.has(key)) {
				throw new Error("Document key already exists: " + key);
			}

			var document = warrantSchema.validate(node.value);

			var template = document.generate.find(function (entry) {
				return entry.name === name;
			});

			if (!template) {
				throw new Error("Unknown warrant generator: " + name);
			}

			var authority = inspectWarrant(node);

			if (!authority.active) {
				throw new Error(authority.reason);
			}

			if (
				typeof options.prepareWarrantGeneration !== "function" ||
				typeof options.applyWarrantTransition !== "function"
			) {
				throw new Error("Warrant generation is unavailable");
			}

			var prepared = options.prepareWarrantGeneration(
				schemas.copyJSON(template),
				schemas.copyJSON(input)
			);

			var effect = transitions.transition(
				prepared.title,
				prepared.before,
				prepared.after
			);

			if (
				prepared.version !== 1 ||
				effect.before !== null ||
				effect.after === null ||
				!schemas.isOrdinaryTitle(effect.title) ||
				effect.title.indexOf(template.titlePrefix) !== 0
			) {
				throw new Error("Invalid prepared warrant generation");
			}

			candidate.warrantEffects.push(effect);

			target.entries.set(
				key,
				nodeFor(candidate, effect.title)
			);
		});

		return registryView(destinationId).get(key);
	}

	function editWarrant(node, name, targetInstrument, change) {
		run(function (candidate) {
			assertPresent(node);

			if (node.form !== "warrant") {
				throw new Error("Document is not a warrant");
			}

			if (
				targetInstrument === null ||
				typeof targetInstrument !== "object" ||
				!instrumentNodes.has(targetInstrument)
			) {
				throw new Error(
					"Editing target must be a title instrument from this scope"
				);
			}

			var targetNode = instrumentNodes.get(targetInstrument);

			assertPresent(targetNode);

			if (targetNode.form !== "tiddler-title") {
				throw new Error(
					"Editing target must be an ordinary title instrument"
				);
			}

			var document = warrantSchema.validate(node.value);

			var permission = document.edit.find(function (entry) {
				return entry.name === name;
			});

			if (!permission) {
				throw new Error(
					"Unknown warrant editing permission: " + name
				);
			}

			var authority = inspectWarrant(node);

			if (!authority.active) {
				throw new Error(authority.reason);
			}

			if (
				typeof options.prepareWarrantEdit !== "function" ||
				typeof options.applyWarrantTransition !== "function"
			) {
				throw new Error("Warrant editing is unavailable");
			}

			var prepared = options.prepareWarrantEdit(
				schemas.copyJSON(permission),
				targetNode.value,
				schemas.copyJSON(change)
			);

			var effect = transitions.transition(
				prepared.title,
				prepared.before,
				prepared.after
			);

			if (
				prepared.version !== 1 ||
				effect.title !== targetNode.value ||
				effect.before === null ||
				effect.after === null
			) {
				throw new Error("Invalid prepared warrant edit");
			}

			if (
				JSON.stringify(effect.before) !==
				JSON.stringify(effect.after)
			) {
				candidate.warrantEffects.push(effect);
			}
		});
	}

	function narrowWarrant(node, specification, destination, key) {
		assertPresent(node);

		if (node.form !== "warrant") {
			throw new Error("Document is not a warrant");
		}

		var destinationId = resolveDestination(destination);

		run(function (candidate) {
			assertPresent(node);
			schemas.assertKey(key);

			var target = getRegistry(candidate, destinationId);

			if (target.kind === "incoming") {
				throw new Error(
					"Cannot insert documents into incoming registry"
				);
			}

			if (target.entries.has(key)) {
				throw new Error("Document key already exists: " + key);
			}

			var restriction = schemas.copyJSON(specification);

			if (!schemas.isRecord(restriction)) {
				throw new Error(
					"Warrant restriction must be a record"
				);
			}

			var hasBinding = Object.prototype.hasOwnProperty.call(
				restriction,
				"binding"
			);

			var binding = null;

			if (hasBinding) {
				/*
				null is not an instruction to remove the binding.
				An explicit binding must always be a valid identity.
				*/
				binding = warrantSchema.validateBinding(
					restriction.binding
				);

				delete restriction.binding;
			}

			/*
			The structural schema still accepts discovery restrictions
			only. Binding changes require the contextual service below.
			*/
			var document = warrantSchema.narrow(
				node.value,
				restriction
			);

			if (hasBinding) {
				var original = Object.prototype.hasOwnProperty.call(
					document,
					"binding"
				)
					? document.binding
					: null;

				var unchanged = original !== null &&
					sameWarrantBinding(original, binding);

				if (!unchanged) {
					if (
						typeof options.authorizeWarrantBinding !==
							"function"
					) {
						throw new Error(
							"Warrant binding authorization is unavailable"
						);
					}

					options.authorizeWarrantBinding(
						schemas.copyJSON(original),
						schemas.copyJSON(binding),
						registrySnapshot()
					);
				}

				document.binding = binding;
			}

			target.entries.set(
				key,
				newNode(warrantSchema.validate(document))
			);
		});

		return registryView(destinationId).get(key);
	}

	function operationalSnapshot(candidate) {
		var source = candidate || state;
		var registry = source.registries.get("operational");

		return registry
			? serialize(registry, source)
			: null;
	}

	function registrySnapshot(candidate) {
		var source = candidate || state;
		var outgoing = [];

		source.registries.forEach(function (registry) {
			if (registry.kind === "outgoing") {
				outgoing.push(serialize(registry, source));
			}
		});

		return {
			operational: operationalSnapshot(source),

			incoming: incoming === null
				? null
				: serialize(
					source.registries.get("incoming"),
					source
				),

			outgoing: outgoing,
			messages: schemas.copyJSON(source.messages),
		};
	}

	function prepareMissionAliases(candidate, node) {
		var identity = missionSchema.identity(node.value);
		var registry = Object.create(null);
		var nodesByKey = new Map();
		var parentKey = null;
		var sequence = 0;

		candidate.registries.forEach(function (source) {
			source.entries.forEach(function (entry) {
				if (
					entry.form !== "mission" ||
					missionSchema.identity(entry.value) !== identity
				) {
					return;
				}

				sequence++;

				var key = "parent-" + sequence;
				var value = candidate.updates.has(entry)
					? candidate.updates.get(entry)
					: entry.value;

				define(registry, key, schemas.copyJSON(value));
				nodesByKey.set(key, entry);

				if (entry === node && parentKey === null) {
					parentKey = key;
				}
			});
		});

		if (parentKey === null) {
			throw new Error("Mission is no longer available");
		}

		return {
			registry: registry,
			nodesByKey: nodesByKey,
			parentKey: parentKey
		};
	}

	function publishMissionAliases(candidate, prepared, result) {
		result.parentKeys.forEach(function (key) {
			candidate.updates.set(
				prepared.nodesByKey.get(key),
				missionSchema.validate(result.registry[key])
			);
		});
	}

	function authorizeMission(node, operation, segment) {
		assertPresent(node);

		if (node.form !== "mission") {
			throw new Error("Document is not a mission");
		}

		if (typeof options.authorizeMission !== "function") {
			throw new Error("Mission mutation authorization is unavailable");
		}

		options.authorizeMission(
			missionSchema.validate(node.value),
			registrySnapshot(),
			operation,
			segment
		);
	}

	function issueMission(node, segment, destination, key) {
		assertPresent(node);

		var destinationId = resolveDestination(destination);

		run(function (candidate) {
			schemas.assertKey(key);

			var target = getRegistry(candidate, destinationId);

			if (target.kind === "incoming") {
				throw new Error(
					"Cannot insert documents into incoming registry"
				);
			}

			if (target.entries.has(key)) {
				throw new Error("Document key already exists: " + key);
			}

			authorizeMission(node, "issue", segment);

			var prepared = prepareMissionAliases(candidate, node);

			/*
			Alias keys use the parent- prefix, so this key cannot collide.
			*/
			var result = missionIssuance.issue(
				prepared.registry,
				prepared.parentKey,
				segment,
				"issued-child"
			);

			publishMissionAliases(candidate, prepared, result);

			target.entries.set(
				key,
				newNode(missionSchema.validate(result.document))
			);
		});

		return registryView(destinationId).get(key);
	}

	function revokeMission(node, segment) {
		run(function (candidate) {
			authorizeMission(node, "revoke", segment);

			var prepared = prepareMissionAliases(candidate, node);

			var result = missionIssuance.revoke(
				prepared.registry,
				prepared.parentKey,
				segment
			);

			publishMissionAliases(candidate, prepared, result);
		});
	}

	function sendOrder(node, outgoing) {
		assertPresent(node);

		if (node.form !== "job-title") {
			throw new Error("Order recipient is not a job title");
		}

		var outgoingId = resolveDestination(outgoing);

		run(function (candidate) {
			assertPresent(node);

			var registry = getRegistry(candidate, outgoingId);

			if (registry.kind !== "outgoing") {
				throw new Error("Order requires an outgoing registry");
			}

			if (typeof options.prepareOrder !== "function") {
				throw new Error("Order authorization is unavailable");
			}

			if (typeof options.acceptMessage !== "function") {
				throw new Error("Message acceptance is unavailable");
			}

			var message = schemas.copyJSON(
				options.prepareOrder(
					node.value,
					serialize(registry, candidate),
					registrySnapshot()
				)
			);

			if (
				!schemas.isRecord(message) ||
				message.type !== "order" ||
				message.recipient !== node.value
			) {
				throw new Error("Invalid prepared order");
			}

			if (typeof options.checkMessage === "function") {
				options.checkMessage(schemas.copyJSON(message));
			}

			/*
			The registry becomes message-owned. It is no longer an
			accessible outgoing registry of this reaction.
			*/
			candidate.registries.delete(outgoingId);
			candidate.messages.push(message);
		});
	}

	function sendReport(node, outgoing) {
		assertPresent(node);

		if (node.form !== "mission") {
			throw new Error("Report requires a mission");
		}

		if (options.eventType === "order") {
			throw new Error("Cannot report while reacting to an order");
		}

		var outgoingId = resolveDestination(outgoing);

		run(function (candidate) {
			assertPresent(node);

			var registry = getRegistry(candidate, outgoingId);

			if (registry.kind !== "outgoing") {
				throw new Error("Report requires an outgoing registry");
			}

			if (typeof options.prepareReport !== "function") {
				throw new Error("Report authorization is unavailable");
			}

			if (typeof options.acceptMessage !== "function") {
				throw new Error("Message acceptance is unavailable");
			}

			var message = schemas.copyJSON(
				options.prepareReport(
					missionSchema.validate(node.value),
					serialize(registry, candidate),
					registrySnapshot()
				)
			);

			if (
				!schemas.isRecord(message) ||
				message.type !== "report" ||
				typeof message.recipient !== "string" ||
				message.project !== node.value.project ||
				JSON.stringify(message.role) !==
					JSON.stringify(node.value.role)
			) {
				throw new Error("Invalid prepared report");
			}

			if (typeof options.checkMessage === "function") {
				options.checkMessage(schemas.copyJSON(message));
			}

			candidate.registries.delete(outgoingId);
			candidate.messages.push(message);
		});
	}

	function createJobTitle(node, segment, destination, key, temporary) {
		assertPresent(node);

		if (node.form !== "charter") {
			throw new Error("Only charter can issue job titles");
		}

		var destinationId = resolveDestination(destination);

		run(function (candidate) {
			assertPresent(node);
			schemas.assertKey(key);

			var target = getRegistry(candidate, destinationId);

			if (target.kind === "incoming") {
				throw new Error(
					"Cannot insert documents into incoming registry"
				);
			}

			if (target.entries.has(key)) {
				throw new Error("Document key already exists: " + key);
			}

			if (typeof options.issueJobTitle !== "function") {
				throw new Error("Job title issuance is unavailable");
			}

			/*
			Initial organizational ownership is explicit:
			the new subordinate title must first enter the
			issuing job's operational registry.
			*/
			if (target.kind !== "operational") {
				throw new Error(
					"New job title must be issued operationally"
				);
			}

			var title = options.issueJobTitle(segment, temporary);

			if (!jobTitles.isJobTitle(title)) {
				throw new Error("Issuer returned an invalid job title");
			}

			target.entries.set(key, nodeFor(candidate, title));
		});

		return registryView(destinationId).get(key);
	}

	function acceptContract(node, key, status) {
		run(function (candidate) {
			assertPresent(node);
			schemas.assertKey(key);

			if (
				!unborn ||
				node !== establishingNode ||
				candidate.registries.has("operational")
			) {
				throw new Error(
					"Contract cannot establish this scope"
				);
			}

			var charter = {
				form: "charter",
				status: schemas.copyJSON(status)
			};

			if (
				Object.prototype.hasOwnProperty.call(
					node.value,
					"book"
				)
			) {
				define(
					charter,
					"book",
					schemas.copyJSON(node.value.book)
				);
			}

			charter = schemas.document(charter);

			/*
			Consume the actual received contract node.
			Equal but independently supplied contracts are not aliases.
			*/
			candidate.registries.forEach(function (registry) {
				var removed = [];

				registry.entries.forEach(function (entry, entryKey) {
					if (entry === node) {
						removed.push(entryKey);
					}
				});

				removed.forEach(function (entryKey) {
					registry.entries.delete(entryKey);
				});
			});

			candidate.registries.set("operational", {
				kind: "operational",
				entries: new Map([
					[key, newNode(charter)]
				])
			});
		});

		return registryView("operational").get(key);
	}

	function defer(node) {
		run(function (candidate) {
			assertPresent(node);

			if (node.form !== "charter") {
				throw new Error("Deferred activation requires a charter");
			}

			if (candidate.deferred) {
				return;
			}

			if (
				typeof options.checkDeferred !== "function" ||
				typeof options.acceptDeferred !== "function"
			) {
				throw new Error("Deferred activation is unavailable");
			}

			options.checkDeferred();
			candidate.deferred = true;
		});
	}

	function assertMission(node) {
		assertPresent(node);

		if (node.form !== "mission") {
			throw new Error("Document is not a mission");
		}
	}

	function readMissionParts(node) {
		assertMission(node);

		if (typeof options.readMissionParts !== "function") {
			throw new Error("Task inspection is unavailable");
		}

		var result = schemas.copyJSON(
			options.readMissionParts(
				missionSchema.validate(node.value),
				registrySnapshot()
			)
		);

		if (
			!Array.isArray(result) ||
			!result.every(roles.isSegment) ||
			new Set(result).size !== result.length
		) {
			throw new Error("Invalid task parts inspection result");
		}

		return result.slice().sort();
	}

	function changeMissionPart(node, operation, segment, task) {
		run(function (candidate) {
			assertMission(node);

			if (
				typeof options.prepareMissionPart !== "function" ||
				typeof options.applyProjectTransition !== "function"
			) {
				throw new Error("Task mutation is unavailable");
			}

			var prepared = options.prepareMissionPart(
				missionSchema.validate(node.value),
				registrySnapshot(),
				operation,
				segment,
				task
			);

			if (!prepared || prepared.version !== 1) {
				throw new Error("Invalid prepared project transition");
			}

			var effect = transitions.transition(
				prepared.title,
				prepared.before,
				prepared.after
			);

			if (
				effect.title !== node.value.project ||
				effect.before === null ||
				effect.after === null
			) {
				throw new Error("Invalid prepared project transition");
			}

			candidate.projectEffects.push(effect);
		});
	}

	function inspectOracle(node) {
		assertPresent(node);

		if (node.form !== "oracle") {
			throw new Error("Document is not an oracle");
		}

		var document = oracleSchema.validate(node.value);

		if (
			!Object.prototype.hasOwnProperty.call(
				document,
				"binding"
			)
		) {
			return {
				active: true,
				reason: null
			};
		}

		if (typeof options.readOracleBinding !== "function") {
			return {
				active: false,
				reason: "Oracle binding inspection is unavailable"
			};
		}

		var result = schemas.copyJSON(
			options.readOracleBinding(
				document.binding,
				registrySnapshot()
			)
		);

		if (
			!schemas.isRecord(result) ||
			typeof result.active !== "boolean" ||
			(
				result.reason !== null &&
				typeof result.reason !== "string"
			) ||
			(result.active && result.reason !== null) ||
			(
				!result.active &&
				(
					typeof result.reason !== "string" ||
					result.reason.length === 0
				)
			)
		) {
			throw new Error(
				"Invalid oracle binding inspection result"
			);
		}

		return {
			active: result.active,
			reason: result.reason
		};
	}

	function requestOracle(node, name, input, correlation) {
		return run(function (candidate) {
			assertPresent(node);

			if (node.form !== "oracle") {
				throw new Error("Document is not an oracle");
			}

			if (
				typeof options.prepareOracleRequest !== "function" ||
				typeof options.acceptOracleRequest !== "function"
			) {
				throw new Error(
					"Oracle requests require a planned persistent context"
				);
			}

			var service = oracleSchema.select(node.value, name);
			var authority = inspectOracle(node);

			if (!authority.active) {
				throw new Error(authority.reason);
			}

			var prepared = requestSchema.validate(
				options.prepareOracleRequest(
					service,
					schemas.copyJSON(input),
					schemas.copyJSON(correlation)
				)
			);

			candidate.requests.push(prepared);

			return {
				request: prepared.id,
				event: prepared.outcomeEvent
			};
		});
	}

	function instanceFor(node) {
		assertPresent(node);

		if (node.instance) {
			return node.instance;
		}

		node.instance = documents.create(
			node.form,
			Object.freeze({
				read: function () {
					assertPresent(node);
					return schemas.copyJSON(node.value);
				},

				setData: function (value) {
					updateNode(node, "data", value);
				},

				setStatus: function (value) {
					updateNode(node, "status", value);
				},

				createMemo: function (data, destination, key) {
					return createMemo(node, data, destination, key);
				},

				inspectJob: function () {
					assertPresent(node);

					if (node.form !== "job-title") {
						throw new Error("Document is not a job title");
					}

					if (typeof options.readJob !== "function") {
						throw new Error("Job inspection is unavailable");
					}

					var result = schemas.copyJSON(
						options.readJob(node.value)
					);

					if (
						!schemas.isRecord(result) ||
						typeof result.exists !== "boolean" ||
						typeof result.readable !== "boolean" ||
						!Object.prototype.hasOwnProperty.call(result, "status") ||
						(
							result.reason !== null &&
							typeof result.reason !== "string"
						) ||
						(result.readable && !result.exists)
					) {
						throw new Error("Invalid job inspection result");
					}

					return result;
				},

				inspectTiddler: function () {
					assertPresent(node);

					if (node.form !== "tiddler-title") {
						throw new Error(
							"Document is not a tiddler title"
						);
					}

					if (
						typeof options.readTiddler !== "function"
					) {
						throw new Error(
							"Tiddler reading is unavailable"
						);
					}

					return validateTiddlerView(
						options.readTiddler(node.value),
						node.value
					);
				},

				inspectPluginSource: function () {
					assertPresent(node);

					if (node.form !== "plugin-source") {
						throw new Error(
							"Document is not a plugin source"
						);
					}

					if (
						typeof options.readPluginSource !== "function"
					) {
						throw new Error(
							"Plugin source reading is unavailable"
						);
					}

					var result = schemas.copyJSON(
						options.readPluginSource(
							schemas.copyJSON(node.value)
						)
					);

					if (
						!schemas.isRecord(result) ||
						typeof result.exists !== "boolean" ||
						typeof result.readable !== "boolean" ||
						(result.readable && !result.exists) ||
						(
							result.readable
								? result.reason !== null ||
									!schemas.isRecord(result.tiddlers)
								: typeof result.reason !== "string" ||
									result.reason.length === 0 ||
									result.tiddlers !== null
						)
					) {
						throw new Error(
							"Invalid plugin source inspection result"
						);
					}

					if (result.readable) {
						Object.keys(result.tiddlers).forEach(
							function (title) {
								var fields = result.tiddlers[title];

								if (
									title.length === 0 ||
									!schemas.isRecord(fields) ||
									fields.title !== title ||
									!Object.keys(fields).every(
										function (key) {
											return typeof fields[key] ===
												"string";
										}
									)
								) {
									throw new Error(
										"Invalid plugin source entry"
									);
								}
							}
						);
					}

					return result;
				},

				inspectMission: function () {
					assertPresent(node);

					if (node.form !== "mission") {
						throw new Error("Document is not a mission");
					}

					if (typeof options.readMission !== "function") {
						throw new Error("Mission inspection is unavailable");
					}

					var result = schemas.copyJSON(
						options.readMission(
							missionSchema.validate(node.value),
							registrySnapshot()
						)
					);

					if (
						!schemas.isRecord(result) ||
						typeof result.active !== "boolean" ||
						typeof result.readable !== "boolean" ||
						!Object.prototype.hasOwnProperty.call(result, "task") ||
						(
							result.reason !== null &&
							typeof result.reason !== "string"
						) ||
						(result.readable && !result.active)
					) {
						throw new Error("Invalid mission inspection result");
					}

					return result;
				},

				issueMission: function (segment, destination, key) {
					return issueMission(node, segment, destination, key);
				},

				revokeMission: function (segment) {
					revokeMission(node, segment);
				},

				sendOrder: function (outgoing) {
					sendOrder(node, outgoing);
				},

				sendReport: function (outgoing) {
					sendReport(node, outgoing);
				},

				createJobTitle: function (segment, destination, key, temporary) {
					return createJobTitle(
						node,
						segment,
						destination,
						key,
						temporary
					);
				},

				acceptContract: function (key, status) {
					return acceptContract(node, key, status);
				},

				defer: function () {
					defer(node);
				},

				readMissionParts: function () {
					return readMissionParts(node);
				},

				createMissionPart: function (segment, task) {
					changeMissionPart(node, "create", segment, task);
				},

				setMissionPartTask: function (segment, task) {
					changeMissionPart(node, "set-task", segment, task);
				},

				removeMissionPart: function (segment) {
					changeMissionPart(node, "remove", segment);
				},

				inspectWarrant: function () {
					return inspectWarrant(node);
				},

				selectWarrant: function (name) {
					return selectWarrant(node, name);
				},

				captureWarrant: function (name, title, destination, key) {
					return captureWarrant(
						node,
						name,
						title,
						destination,
						key
					);
				},

				generateWarrant: function (name, input, destination, key) {
					return generateWarrant(
						node,
						name,
						input,
						destination,
						key
					);
				},

				editWarrant: function (name, target, change) {
					editWarrant(node, name, target, change);
				},

				narrowWarrant: function (specification, destination, key) {
					return narrowWarrant(
						node,
						specification,
						destination,
						key
					);
				},

				inspectOracle: function () {
					return inspectOracle(node);
				},

				requestOracle: function (name, input, correlation) {
					return requestOracle(
						node,
						name,
						input,
						correlation
					);
				}
			})
		);

		instrumentNodes.set(node.instance, node);

		return node.instance;
	}

	function transfer(sourceId, sourceKey, destination, key, move) {
		assertActive();

		var destinationId = resolveDestination(destination);

		run(function (candidate) {
			schemas.assertKey(key);

			var node = getNode(
				candidate,
				sourceId,
				sourceKey
			);

			if (node.form === "charter") {
				throw new Error(
					"Charter cannot be copied or moved"
				);
			}

			if (node.form === "contract" && !move) {
				throw new Error("Contract cannot be copied");
			}

			if (node.form === "mission" && !move) {
				throw new Error("Mission cannot be copied");
			}

			var target = getRegistry(candidate, destinationId);

			if (target.kind === "incoming") {
				throw new Error(
					"Cannot insert documents into incoming registry"
				);
			}

			if (target.entries.has(key)) {
				throw new Error(
					"Document key already exists: " + key
				);
			}

			if (node.form === "mission") {
				if (typeof options.authorizeMissionMove !== "function") {
					throw new Error("Mission movement authorization is unavailable");
				}

				options.authorizeMissionMove(
					missionSchema.validate(node.value),
					registrySnapshot()
				);

				var identity = missionSchema.identity(node.value);

				/*
					A non-copyable assignment is moved as a whole.
					All its local representations are consumed.
				*/
				candidate.registries.forEach(function (registry) {
					var removed = [];

					registry.entries.forEach(function (entry, entryKey) {
						if (
							entry.form === "mission" &&
							missionSchema.identity(entry.value) === identity
						) {
							removed.push(entryKey);
						}
					});

					removed.forEach(function (entryKey) {
						registry.entries.delete(entryKey);
					});
				});

				target.entries.set(key, node);

				return;
			}

			/*
			Copying a memo creates a separate mutable document.
			Moving preserves its instrument node.
			Title copies share instrument access.
			*/
			var placed = move
				? node
				: nodeFor(
					candidate,
					schemas.copyJSON(node.value)
				);

			if (move) {
				getRegistry(candidate, sourceId)
					.entries.delete(sourceKey);
			}

			target.entries.set(key, placed);
		});
	}

	function registryView(id) {
		if (views.has(id)) {
			return views.get(id);
		}

		var view = Object.freeze({
			keys: function () {
				assertActive();

				return Array.from(
					getRegistry(state, id).entries.keys()
				);
			},

			get: function (key) {
				assertActive();
				return instanceFor(getNode(state, id, key));
			},

			copy: function (sourceKey, destination, destinationKey) {
				transfer(
					id,
					sourceKey,
					destination,
					destinationKey,
					false
				);
			},

			move: function (sourceKey, destination, destinationKey) {
				transfer(
					id,
					sourceKey,
					destination,
					destinationKey,
					true
				);
			},

			destroy: function (key) {
				run(function (candidate) {
					var node = getNode(candidate, id, key);

					if (node.form === "charter") {
						throw new Error(
							"Charter cannot be destroyed separately"
						);
					}

					if (node.form === "mission") {
						var identity = missionSchema.identity(node.value);

						candidate.registries.forEach(function (registry) {
							var removed = [];

							registry.entries.forEach(function (entry, entryKey) {
								if (
									entry.form === "mission" &&
									missionSchema.identity(entry.value) === identity
								) {
									removed.push(entryKey);
								}
							});

							removed.forEach(function (entryKey) {
								registry.entries.delete(entryKey);
							});
						});

						return;
					}

					getRegistry(candidate, id).entries.delete(key);
				});
			},

			outgoing: function () {
				var outgoingId = run(function (candidate) {
					candidate.nextOutgoing++;

					var nextId =
						"outgoing-" + candidate.nextOutgoing;

					candidate.registries.set(nextId, {
						kind: "outgoing",
						entries: new Map()
					});

					return nextId;
				});

				return registryView(outgoingId);
			}
		});

		views.set(id, view);
		viewIds.set(view, id);

		return view;
	}

	return Object.freeze({
		operational: registryView("operational"),

		incoming: incoming === null
			? null
			: registryView("incoming"),

		/*
		Controller API. The executor receives registry views only.
		*/
		snapshot: function () {
			assertActive();
			return registrySnapshot();
		},

		assertResolved: function () {
			assertActive();

			if (unborn && !state.registries.has("operational")) {
				throw new Error("Establishment contract was not accepted");
			}

			if (
				incoming !== null &&
				state.registries.get("incoming").entries.size !== 0
			) {
				throw new Error(
					"Incoming registry contains unresolved documents"
				);
			}
		},

		assertOutgoingResolved: function () {
			assertActive();

			var unresolved = false;

			state.registries.forEach(function (registry) {
				if (
					registry.kind === "outgoing" &&
					registry.entries.size !== 0
				) {
					unresolved = true;
				}
			});

			if (unresolved) {
				throw new Error(
					"Outgoing registries contain unsent documents"
				);
			}
		},

		close: close
	});
}

exports.open = open;