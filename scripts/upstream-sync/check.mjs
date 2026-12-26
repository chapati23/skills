// check: is the recorded base of each skill still the newest upstream version?

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSources } from "./sources.mjs";
import { changedFiles, compareHistory, createRepository, fetchVersions, listTree, treeAt } from "./upstream.mjs";

function compare(git, source) {
	const target = fetchVersions(git, source);
	if (!source.base) {
		return { status: "unknown-base", target };
	}
	const [baseTree, targetTree] = [source.base, target.commit].map((commit) => treeAt(git, commit, source.path));
	if (baseTree === targetTree) {
		return { status: "up-to-date", target };
	}
	// A base taken from a commit after the newest tag: merging that tag would
	// take upstream changes back out.
	const history = compareHistory(git, source.base, target.commit);
	if (history === "older") {
		return { status: "up-to-date", target, note: "the base is newer than the newest release tag" };
	}
	const files = changedFiles(listTree(git, baseTree), listTree(git, targetTree));
	if (history === "diverged") {
		return { status: "diverged", target, files, note: "the target does not contain the base; merge needs --to" };
	}
	return { status: "behind", target, files };
}

function checkSource(context, source) {
	const directory = mkdtempSync(join(tmpdir(), "upstream-sync-"));
	const { skill, repository, path, base, sync, reason } = source;
	const row = { skill, repository, path, base, sync, reason };
	try {
		const git = createRepository(directory, `${context.upstreamUrl}${repository}`);
		return { ...row, ...compare(git, source) };
	} catch (error) {
		return { ...row, status: "error", error: error.message };
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

export function check(context, skills) {
	const sources = readSources(context.root);
	const unknown = skills.filter((skill) => !sources.some((source) => source.skill === skill));
	if (unknown.length > 0) {
		throw new Error(`the sources table has no row for ${unknown.join(", ")}`);
	}
	return sources
		.filter((source) => skills.length === 0 || skills.includes(source.skill))
		.map((source) => checkSource(context, source));
}

// A skill with an unknown base has no verdict that could change, so it does
// not affect the exit status; the output names it.
export function checkExitCode(results, { OK, WORK_LEFT, NO_VERDICT }) {
	const has = (status) => results.some((result) => result.status === status);
	if (has("error")) {
		return NO_VERDICT;
	}
	return has("behind") || has("diverged") ? WORK_LEFT : OK;
}
