// The "Sources" table in docs/third-party-skills.md, read and updated.
//
// The parser is strict: a row it cannot read stops the run, because a skipped
// row would look like a skill with nothing to update.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const TABLE_FILE = "docs/third-party-skills.md";
const COLUMNS = ["Skill", "Upstream repository", "Upstream path", "License", "Base", "Release tags", "Sync"];
export const COMMIT = /^[0-9a-f]{40}$/;

const isRow = (line) => /^\s*\|/.test(line ?? "");

function cells(line) {
	return line
		.trim()
		.replace(/^\|/, "")
		.replace(/\|$/, "")
		.split("|")
		.map((cell) => cell.trim().replace(/^`(.*)`$/, "$1"));
}

function requireMatch(value, pattern, name, skill) {
	if (!pattern.test(value) || value.split("/").some((part) => ["", ".", ".."].includes(part))) {
		throw new Error(`${TABLE_FILE}: ${skill}: cannot read ${name} "${value}"`);
	}
	return value;
}

function parseRow(line) {
	const row = cells(line);
	const skill = row[0];
	if (row.length !== COLUMNS.length) {
		throw new Error(`${TABLE_FILE}: ${skill}: ${row.length} cells, expected ${COLUMNS.length}`);
	}
	requireMatch(skill, /^[a-z0-9][a-z0-9-]*$/, "the skill name", skill);
	const [, sync, reason] = /^(merge|manual)(?:: (.+))?$/.exec(row[6]) ?? [];
	if (!sync || (sync === "manual") !== Boolean(reason)) {
		throw new Error(`${TABLE_FILE}: ${skill}: Sync must be "merge" or "manual: <reason>"`);
	}
	const base = row[4] === "unknown" && sync === "manual" ? null : requireMatch(row[4], COMMIT, "the base", skill);
	return {
		skill,
		repository: requireMatch(row[1], /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/, "the repository", skill),
		path: requireMatch(row[2], /^[\w.][\w./-]*$/, "the path", skill),
		base,
		tagPrefix: row[5] === "none" ? null : requireMatch(row[5], /^[\w./-]+\*$/, "the tag pattern", skill).slice(0, -1),
		sync,
		reason: reason ?? null,
	};
}

const readLines = (root) => readFileSync(join(root, TABLE_FILE), "utf8").split("\n");

export const readSources = (root) => parseSources(readLines(root));

function parseSources(lines) {
	const header = lines.findIndex((line) => cells(line).join("|") === COLUMNS.join("|"));
	if (header === -1) {
		throw new Error(`${TABLE_FILE}: no table with the columns ${COLUMNS.join(", ")}`);
	}
	const rows = [];
	let next = header + 2;
	for (; isRow(lines[next]); next += 1) {
		rows.push({ ...parseRow(lines[next]), index: next });
	}
	// A line that breaks the table would drop every row below it.
	for (; next < lines.length && !lines[next].startsWith("#"); next += 1) {
		if (cells(lines[next]).length === COLUMNS.length) {
			throw new Error(`${TABLE_FILE}: line ${next + 1} looks like a row outside the sources table`);
		}
	}
	if (rows.length === 0 || new Set(rows.map((row) => row.skill)).size !== rows.length) {
		throw new Error(`${TABLE_FILE}: the sources table is empty or lists a skill twice`);
	}
	return rows;
}

export const findSource = (root, skill) => findRow(readLines(root), skill);

function findRow(lines, skill) {
	const source = parseSources(lines).find((row) => row.skill === skill);
	if (!source) {
		throw new Error(`${TABLE_FILE} has no row for "${skill}"`);
	}
	return source;
}

// The row is found, changed and checked in one read of the file.
export function writeBase(root, skill, base) {
	const lines = readLines(root);
	const source = findRow(lines, skill);
	lines[source.index] = lines[source.index].replace(source.base, base);
	if (findRow(lines, skill).base !== base) {
		throw new Error(`${TABLE_FILE}: cannot write the base of ${skill}; check its row`);
	}
	writeFileSync(join(root, TABLE_FILE), lines.join("\n"));
}
