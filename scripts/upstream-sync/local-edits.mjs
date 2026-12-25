// Which local edits did a merge lose?
//
// A local edit is a difference between the recorded base and the local copy.
// For each line, the local copy holds some number more, or fewer, than the
// base. The merged file must keep that difference on top of the new upstream
// file, or at least match the local copy. The check counts lines, so it does
// not see a line that only moved.

const isBinary = (content) => content.includes(0);

function countLines(content) {
	const counts = new Map();
	for (const line of content.toString("utf8").split("\n")) {
		if (line.trim() !== "") {
			counts.set(line, (counts.get(line) ?? 0) + 1);
		}
	}
	return counts;
}

function lostLines({ base, local, upstream, merged, unsettled }) {
	const [inBase, inLocal, inUpstream, inMerged] = [base, local, upstream, merged].map(countLines);
	const lost = [];
	for (const line of new Set([...inBase.keys(), ...inLocal.keys()])) {
		const have = inMerged.get(line) ?? 0;
		const mine = inLocal.get(line) ?? 0;
		const change = mine - (inBase.get(line) ?? 0);
		const expected = Math.max(0, (inUpstream.get(line) ?? 0) + change);
		if (change > 0 && have < Math.min(mine, expected)) {
			lost.push({ kind: "local line vanished", text: line });
		}
		// An unsettled conflict still shows both sides.
		if (change < 0 && !unsettled && have > Math.max(mine, expected)) {
			lost.push({ kind: "line removed locally is back", text: line });
		}
	}
	return lost;
}

function lostInFile(versions, unsettled) {
	const { base, local, upstream, merged } = versions;
	if (!local) {
		return merged ? [{ kind: "file removed locally is back" }] : [];
	}
	if (!merged) {
		return [{ kind: "locally edited file is gone" }];
	}
	const lost = [];
	if (local.mode !== (base?.mode ?? "100644") && merged.mode !== local.mode) {
		lost.push({ kind: `local file mode ${local.mode} is gone` });
	}
	const empty = Buffer.alloc(0);
	const contents = Object.fromEntries(
		Object.entries({ base, local, upstream, merged }).map(([side, file]) => [side, file ? file.read() : empty]),
	);
	if (Object.values(contents).some(isBinary)) {
		const kept = contents.merged.equals(contents.local) || contents.base.equals(contents.local);
		return kept ? lost : [...lost, { kind: "local version of a binary file is gone" }];
	}
	return [...lost, ...lostLines({ ...contents, unsettled })];
}

// base, local, upstream and merged map each path to { mode, oid, read() };
// merged files need no oid. renames maps a base path to its upstream path.
export function findLostEdits({ base, local, upstream, merged, renames, unsettled }) {
	const lost = [];
	for (const path of [...new Set([...base.keys(), ...local.keys()])].sort()) {
		const [before, mine] = [base.get(path), local.get(path)];
		if (before && mine && before.oid === mine.oid && before.mode === mine.mode) {
			continue;
		}
		// The settled file can sit at either path when upstream renamed it.
		const renamed = renames.get(path) ?? path;
		const place = merged.has(renamed) ? renamed : path;
		const versions = { base: before, local: mine, upstream: upstream.get(renamed), merged: merged.get(place) };
		for (const item of lostInFile(versions, unsettled.has(place))) {
			lost.push({ path: place, ...item });
		}
	}
	return lost;
}
