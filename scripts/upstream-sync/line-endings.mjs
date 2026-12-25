// A copy can hold CRLF where upstream stores LF, or the other way round, for
// example when it was imported from an archive that applied an eol attribute.
// Every line then looks edited on our side, and any upstream change to the
// file is a conflict. The merge instead gives base and upstream the line
// endings of the local copy.

import { listTree, readBlob } from "./upstream.mjs";

// "crlf" or "lf" when every line ends that way, else null.
function endingOf(content) {
	if (content.includes(0)) {
		return null;
	}
	const text = content.toString("latin1");
	const all = text.split("\n").length - 1;
	const crlf = text.split("\r\n").length - 1;
	if (all === 0 || (crlf !== 0 && crlf !== all)) {
		return null;
	}
	return crlf === 0 ? "lf" : "crlf";
}

function convert(content, ending) {
	const text = content.toString("latin1").replaceAll("\r\n", "\n");
	return Buffer.from(ending === "crlf" ? text.replaceAll("\n", "\r\n") : text, "latin1");
}

function writeTree(git, tree, contents) {
	git(["read-tree", tree]);
	const entries = [...contents].map(([path, { mode, content }]) => {
		const oid = git(["hash-object", "-w", "--stdin"], { input: content }).stdout.trim();
		return `${mode} ${oid}\t${path}\0`;
	});
	git(["update-index", "-z", "--index-info"], { input: entries.join("") });
	return git(["write-tree"]).stdout.trim();
}

export function matchLineEndings(git, { baseTree, localTree, upstreamTree }) {
	const [base, local, upstream] = [baseTree, localTree, upstreamTree].map((tree) => listTree(git, tree));
	const converted = { base: new Map(), upstream: new Map() };
	for (const [path, mine] of local) {
		const sides = [base.get(path), upstream.get(path)];
		if (!sides[0] || !sides[1] || sides[0].oid === mine.oid) {
			continue;
		}
		const ending = endingOf(readBlob(git, mine.oid));
		const [before, after] = sides.map(({ oid }) => readBlob(git, oid));
		const theirs = endingOf(before);
		if (ending && theirs && ending !== theirs && endingOf(after) === theirs) {
			converted.base.set(path, { mode: sides[0].mode, content: convert(before, ending) });
			converted.upstream.set(path, { mode: sides[1].mode, content: convert(after, ending) });
		}
	}
	const lineEndings = [...converted.base.keys()];
	if (lineEndings.length === 0) {
		return { baseTree, localTree, upstreamTree, lineEndings };
	}
	return {
		baseTree: writeTree(git, baseTree, converted.base),
		localTree,
		upstreamTree: writeTree(git, upstreamTree, converted.upstream),
		lineEndings,
	};
}
