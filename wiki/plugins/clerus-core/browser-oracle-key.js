/*\
title: $:/plugins/clerus/core/browser-oracle-key.js
type: application/javascript
module-type: library
\*/

"use strict";

var KEY = "clerus.openrouter.api-key";

function storage(name) {
	if (typeof window === "undefined") {
		throw new Error("Browser key storage is unavailable");
	}

	return window[name];
}

function read() {
	var session;
	var local;

	try {
		session = storage("sessionStorage").getItem(KEY);
	} catch (error) {
		session = null;
	}

	if (session) {
		return session;
	}

	try {
		local = storage("localStorage").getItem(KEY);
	} catch (error) {
		local = null;
	}

	return local || "";
}

function write(value, remember) {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error("Введите ключ OpenRouter");
	}

	var target = remember ? "localStorage" : "sessionStorage";
	var other = remember ? "sessionStorage" : "localStorage";

	/*
	Remove the previous copy before storing the new one.
	A storage failure is reported, not silently ignored.
	*/
	storage(other).removeItem(KEY);
	storage(target).setItem(KEY, value.trim());
}

function clear() {
	var failed = false;

	["sessionStorage", "localStorage"].forEach(function (name) {
		try {
			storage(name).removeItem(KEY);
		} catch (error) {
			failed = true;
		}
	});

	if (failed) {
		throw new Error("Не удалось очистить одно из хранилищ браузера");
	}
}

exports.read = read;
exports.write = write;
exports.clear = clear;