/*\
title: $:/plugins/clerus/core/widgets/research.js
type: application/javascript
module-type: widget
\*/

"use strict";

var Widget = require("$:/core/modules/widgets/widget.js").widget;
var Store = require("$:/plugins/clerus/core/store.js").Store;
var readers = require(
	"$:/plugins/clerus/core/plugin-source-reader.js"
);

var PACKAGES = {
	core: "$:/plugins/clerus/core",
	tests: "$:/plugins/clerus/tests"
};

function ResearchWidget(parseTreeNode, options) {
	this.initialise(parseTreeNode, options);
}

ResearchWidget.prototype = new Widget();

ResearchWidget.prototype.render = function (parent, nextSibling) {
	this.computeAttributes();

	this.stateTitle = this.getAttribute(
		"state",
		"$:/state/clerus/research/desk"
	);

	var self = this;
	var document = this.document;

	var root = document.createElement("div");
	root.className = "clerus-research-desk";

	parent.insertBefore(root, nextSibling);
	this.domNodes.push(root);

	function element(tag, text, parentNode) {
		var node = document.createElement(tag);

		if (text !== undefined) {
			node.textContent = text;
		}

		(parentNode || root).appendChild(node);
		return node;
	}

	function field(label, tag) {
		var container = element("label");
		container.style.display = "block";
		element("div", label, container);

		var input = element(tag || "input", undefined, container);
		input.style.width = "100%";

		return input;
	}

	function button(text, callback, parentNode) {
		var node = element("button", text, parentNode);
		node.type = "button";
		node.addEventListener("click", callback);
		return node;
	}

	element("h2", "Исследовательский стол Clerus");

	var question = field("Вопрос", "textarea");
	question.rows = 3;
	question.value =
		"Чем различаются удержания должности приостановленным " +
		"событием и историческим инцидентом?";

	var normative = field("Нормативный контекст и критерии", "textarea");
	normative.rows = 3;
	normative.value =
		"Приостановленное событие сохраняет основания удержания. " +
		"Исторический инцидент сам по себе должность не удерживает. " +
		"Различай найденные тесты и результаты их запуска.";

	var mode = field("Экспертиза", "select");
	element("option", "Локальная проверка контура", mode).value = "local";
	element("option", "OpenRouter", mode).value = "openrouter";

	var configText = this.wiki.getTiddlerText(
		"$:/config/clerus/research/browser"
	);

	var modelText = "Модель не настроена";

	try {
		var config = JSON.parse(configText || "");
		modelText = "OpenRouter: " + config.model +
			", ревизия " + config.revision;
	} catch (error) {
		// Configuration details remain available in management.
	}

	element("p", modelText);

	var credentials = element("details");
	element("summary", "Ключ OpenRouter", credentials);

	element(
		"p",
		"Ключ хранится только в браузере. Другие скрипты того же " +
		"сайта потенциально могут его прочитать.",
		credentials
	);

	var keyInput = element("input", undefined, credentials);
	keyInput.type = "password";
	keyInput.autocomplete = "off";
	keyInput.placeholder = "OpenRouter API key";

	var rememberLabel = element("label", undefined, credentials);
	var remember = element("input", undefined, rememberLabel);
	remember.type = "checkbox";
	element("span", " Запомнить в этом браузере", rememberLabel);

	var message = element("p");
	message.setAttribute("role", "status");

	function report(text) {
		message.textContent = text;
	}

	button("Сохранить ключ", function () {
		try {
			require("$:/plugins/clerus/core/browser-oracle-key.js")
				.write(keyInput.value, remember.checked);

			keyInput.value = "";
			report("Ключ сохранён.");
		} catch (error) {
			report(error.message);
		}
	}, credentials);

	button("Удалить ключ", function () {
		try {
			require("$:/plugins/clerus/core/browser-oracle-key.js")
				.clear();

			keyInput.value = "";
			report("Ключ удалён. Начатые запросы это не отменяет.");
		} catch (error) {
			report(error.message);
		}
	}, credentials);

	element("h3", "Материалы");
	element(
		"p",
		"Выберите до 32 элементов. Будут переданы все поля " +
		"выбранных элементов, а не только видимые фрагменты."
	);

	var filter = field("Фильтр тайтлов");
	filter.type = "search";

	var count = element("p");
	var list = element("div");
	list.style.maxHeight = "22em";
	list.style.overflow = "auto";

	var preview = element("details");
	element("summary", "Просмотр источника", preview);
	var previewText = element("pre", "", preview);
	previewText.style.whiteSpace = "pre-wrap";

	var selected = new Map();
	var entries = [];

	function updateCount() {
		var size = 0;

		selected.forEach(function (entry) {
			size += JSON.stringify(entry.fields).length;
		});

		count.textContent = "Выбрано: " + selected.size +
			"; объём полей: " + size + " символов JSON.";
	}

	function drawSources() {
		while (list.firstChild) {
			list.removeChild(list.firstChild);
		}

		var needle = filter.value.toLowerCase();

		entries.filter(function (entry) {
			return entry.title.toLowerCase().indexOf(needle) !== -1;
		}).forEach(function (entry) {
			var row = element("div", undefined, list);
			var label = element("label", undefined, row);
			var checkbox = element("input", undefined, label);
			checkbox.type = "checkbox";
			checkbox.checked = selected.has(entry.id);

			element("span", " " + entry.title + " ", label);

			checkbox.addEventListener("change", function () {
				if (checkbox.checked) {
					selected.set(entry.id, entry);
				} else {
					selected.delete(entry.id);
				}

				updateCount();
			});

			button("Посмотреть", function () {
				previewText.textContent = JSON.stringify(
					entry.fields,
					null,
					2
				);
				preview.open = true;
			}, row);
		});

		updateCount();
	}

	try {
		var store = new Store({
			wiki: this.wiki,
			Tiddler: $tw.Tiddler
		});

		Object.keys(PACKAGES).forEach(function (source) {
			var corpus = readers.read(
				store.read.bind(store),
				{
					form: "plugin-source",
					plugin: PACKAGES[source]
				}
			);

			if (!corpus.readable) {
				throw new Error(corpus.reason);
			}

			Object.keys(corpus.tiddlers).sort().forEach(function (title) {
				var entry = {
					id: JSON.stringify([source, title]),
					source: source,
					title: title,
					fields: corpus.tiddlers[title]
				};

				entries.push(entry);

				if (
					title === "$:/plugins/clerus/core/retention.js" ||
					title === "$:/plugins/clerus/core/incidents.js" ||
					title === "$:/plugins/clerus/tests/core/retention.js"
				) {
					selected.set(entry.id, entry);
				}
			});
		});

		drawSources();
	} catch (error) {
		report("Не удалось прочитать корпуса: " + error.message);
	}

	filter.addEventListener("input", drawSources);

	var consentLabel = element("label");
	consentLabel.style.display = "block";

	var consent = element("input", undefined, consentLabel);
	consent.type = "checkbox";

	element(
		"span",
		" Разрешаю передать выбранные материалы OpenRouter " +
		"и обслуживающему запрос провайдеру.",
		consentLabel
	);

	function revokeConsent() {
		consent.checked = false;
	}

	question.addEventListener("input", revokeConsent);
	normative.addEventListener("input", revokeConsent);
	mode.addEventListener("change", revokeConsent);
	list.addEventListener("change", revokeConsent);

	var start = button("Начать исследование", function () {
		start.disabled = true;

		try {
			if (!$tw.browser) {
				throw new Error("Этот стенд запускается в браузере.");
			}

			if (!$tw.clerus) {
				throw new Error("Clerus не запущен.");
			}

			if (selected.size === 0 || selected.size > 32) {
				throw new Error("Выберите от 1 до 32 материалов.");
			}

			if (mode.value === "openrouter") {
				if (!consent.checked) {
					throw new Error("Подтвердите передачу материалов.");
				}

				if (
					!require(
						"$:/plugins/clerus/core/browser-oracle-key.js"
					).read()
				) {
					throw new Error("Сначала сохраните ключ OpenRouter.");
				}
			}

			var result = $tw.clerus.startResearch({
				mode: mode.value,

				task: {
					revision: "desk-question-1",
					question: question.value,
					normative: normative.value,

					sources: Array.from(selected.values()).map(
						function (entry) {
							return {
								source: entry.source,
								title: entry.title
							};
						}
					)
				}
			});

			self.saveResearch(result);
			consent.checked = false;
			report("Исследование запущено.");
			self.updateResearch();
		} catch (error) {
			if (error.research) {
				self.saveResearch(error.research);
			}

			report(error.message);
			self.updateResearch();
		} finally {
			start.disabled = false;
		}
	});

	element(
		"p",
		"Закрытие панели не отменяет исследование. " +
		"Повторный запуск создаёт новое исследование."
	);

	this.resultFingerprint = undefined;
	this.resultNode = element("div");
	this.updateResearch();
};

ResearchWidget.prototype.saveResearch = function (result) {
	this.wiki.addTiddler(new $tw.Tiddler({
		title: this.stateTitle,
		type: "application/json",

		text: JSON.stringify({
			project: result.project,
			job: result.job,
			journal: result.journal
		})
	}));
};

ResearchWidget.prototype.updateResearch = function () {
	if (!this.resultNode) {
		return;
	}

	var stateText = this.wiki.getTiddlerText(this.stateTitle) || "";
	var jobText = null;
	var suspended = null;
	var relevantFailures = [];

	try {
		var selected = JSON.parse(stateText || "null");

		if (selected) {
			var storedJob = this.wiki.getTiddler(selected.job);

			if (storedJob) {
				jobText = storedJob.fields.text;
				suspended =
					storedJob.fields["clerus-suspended"] || null;
			}

			if ($tw.clerus) {
				var serviceStatus = $tw.clerus.researchStatus();
				var service = serviceStatus.service;

				relevantFailures = (
					service && service.failures || []
				).filter(function (failure) {
					return failure.journal === selected.journal;
				});
			}
		}
	} catch (error) {
		/*
		The existing rendering path below displays malformed
		state. Include its error in the display identity.
		*/
		relevantFailures = [{
			displayError: String(error && error.message || error)
		}];
	}

	var fingerprint = JSON.stringify([
		stateText,
		jobText,
		suspended,
		relevantFailures
	]);

	if (fingerprint === this.resultFingerprint) {
		return;
	}

	this.resultFingerprint = fingerprint;

	var node = this.resultNode;
	var document = this.document;

	while (node.firstChild) {
		node.removeChild(node.firstChild);
	}

	function append(tag, text, parent) {
		var item = document.createElement(tag);
		item.textContent = text;
		(parent || node).appendChild(item);
		return item;
	}

	var state;

	try {
		state = JSON.parse(
			this.wiki.getTiddlerText(this.stateTitle) || "null"
		);

		if (!state) {
			append("p", "Исследование ещё не выбрано.");
			return;
		}

		var job = this.wiki.getTiddler(state.job);

		if (!job) {
			append("p", "Подготовка исследования или ожидание учреждения.");
			append("p", "Журнал: " + state.journal);
			return;
		}

		var registry = JSON.parse(job.fields.text);
		var status = registry.charter.status;
		var labels = {
			preparing: "Подготовка",
			waiting: "Ожидание исхода экспертизы",
			completed: "Исследование завершено",
			obsolete: "Заключение получено, но основания изменились",
			invalid: "Заключение содержит недопустимые ссылки",
			failed: "Экспертиза завершилась без заключения"
		};

		append("h3", labels[status.phase] || status.phase);

		if (job.fields["clerus-suspended"] === "yes") {
			append("p", "Работа должности приостановлена. Требуется разбор.");
		}

		if (registry.result) {
			var result = registry.result.data;
			var outcome = result.outcome;

			if (outcome.kind === "conclusion") {
				append("h4", outcome.data.verdict);
				append("p", outcome.data.summary);

				append("h4", "Свидетельства");

				outcome.data.evidence.forEach(function (entry) {
					var material = result.input.materials.find(
						function (candidate) {
							return candidate.id === entry.material;
						}
					);

					append(
						"p",
						(material ? material.title : entry.material) +
							": " + entry.observation
					);
				});

				append("h4", "Ограничения");

				outcome.data.limitations.forEach(function (text) {
					append("p", "• " + text);
				});
			}

			var details = append("details", "");
			append("summary", "Материалы и технические сведения", details);

			var pre = append(
				"pre",
				JSON.stringify(result, null, 2),
				details
			);

			pre.style.whiteSpace = "pre-wrap";
		}

		append("p", "Проект: " + state.project);
		append("p", "Должность: " + state.job);

		if ($tw.clerus) {
			var report = $tw.clerus.researchStatus();
			var failures = report.service && report.service.failures;

			if (failures) {
				var relevant = failures.filter(function (failure) {
					return failure.journal === state.journal;
				});

				if (relevant.length) {
					append(
						"p",
						"Есть ошибка внешнего исполнения. " +
						"Автоматический повтор не выполняется."
					);

					var diagnostic = append("details", "");
					append("summary", "Диагностика", diagnostic);
					append(
						"pre",
						JSON.stringify(relevant, null, 2),
						diagnostic
					);
				}
			}
		}
	} catch (error) {
		append("p", "Не удалось прочитать состояние: " + error.message);
	}
};

ResearchWidget.prototype.refresh = function (changedTiddlers) {
	var changedAttributes = this.computeAttributes();

	if (changedAttributes.state) {
		this.refreshSelf();
		return true;
	}

	if (
		Object.keys(changedTiddlers).some(function (title) {
			return title.indexOf("$:/clerus/jobs/") === 0 ||
				title.indexOf("$:/clerus/wal/") === 0 ||
				title.indexOf("$:/temp/clerus/management/") === 0 ||
				title === this.stateTitle;
		}, this)
	) {
		this.updateResearch();
	}

	return false;
};

exports["clerus-research"] = ResearchWidget;