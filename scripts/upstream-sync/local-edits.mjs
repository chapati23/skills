// Which changes of one side did the merged files lose?
//
// A change is a difference between the base and that side (the local copy, or
// the new upstream version). For each line, the side holds some number more,
// or fewer, than the base. The merged file must keep that difference on top
// of the other side, or at least match the side itself. The check counts
// lines, so it does not see a line that only moved, or one that is gone here
// while the other side added the same line elsewhere in the file.

export const VERSION_UPDATED = "only the upstream version changed";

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

function lostLines({ base, side, other, merged }, { unsettled, updateVersion }) {
	const [inBase, inSide, inOther, inMerged] = [base, side, other, merged].map(countLines);
	const count = (line) => {
		const own = inSide.get(line) ?? 0;
		const change = own - (inBase.get(line) ?? 0);
		return { have: inMerged.get(line) ?? 0, own, change, expected: Math.max(0, (inOther.get(line) ?? 0) + change) };
	};
	// Only copies beyond what the two sides bring can replace the lost ones,
	// and each copy replaces one line.
	const claimed = new Map();
	const replacedBy = (line, gone) => {
		const now = updateVersion(line);
		const { have, own, expected } = count(now);
		const taken = (claimed.get(now) ?? 0) + gone;
		if (now === line || have - Math.max(own, expected) < taken) {
			return undefined;
		}
		claimed.set(now, taken);
		return now;
	};
	const lost = [];
	for (const line of new Set([...inBase.keys(), ...inSide.keys()])) {
		const { have, own, change, expected } = count(line);
		const gone = Math.min(own, expected) - have;
		if (change > 0 && gone > 0) {
			const now = replacedBy(line, gone);
			lost.push(now ? { kind: VERSION_UPDATED, text: line, now } : { kind: "added line is gone", text: line });
		}
		// An unsettled conflict still shows both sides.
		if (change < 0 && !unsettled && have > Math.max(own, expected)) {
			lost.push({ kind: "removed line is back", text: line });
		}
	}
	return lost;
}

function lostInFile(versions, options) {
	const { base, side, merged } = versions;
	if (!side) {
		return merged ? [{ kind: "removed file is back" }] : [];
	}
	if (!merged) {
		return [{ kind: "changed file is gone, or ignored by git" }];
	}
	const lost = [];
	if (side.mode !== (base?.mode ?? "100644") && merged.mode !== side.mode) {
		lost.push({ kind: `file mode ${side.mode} is gone` });
	}
	const contents = Object.fromEntries(
		Object.entries(versions).map(([name, file]) => [name, file ? file.read() : Buffer.alloc(0)]),
	);
	if (Object.values(contents).some(isBinary)) {
		const kept = contents.merged.equals(contents.side) || contents.base.equals(contents.side);
		return kept ? lost : [...lost, { kind: "changed binary file is gone" }];
	}
	return [...lost, ...lostLines(contents, options)];
}

// Each argument maps a path to { mode, read() }; base and side also hold the
// oid. Every path is the one the base uses. updateVersion moves a line to the
// new upstream version; a lost line that is there in that form is reported as
// VERSION_UPDATED.
export function findLostChanges({ base, side, other, merged, unsettled, updateVersion = (line) => line }) {
	const lost = [];
	for (const path of [...new Set([...base.keys(), ...side.keys()])].sort()) {
		const [before, now] = [base.get(path), side.get(path)];
		if (before && now && before.oid === now.oid && before.mode === now.mode) {
			continue;
		}
		const versions = { base: before, side: now, other: other.get(path), merged: merged.get(path) };
		for (const item of lostInFile(versions, { unsettled: unsettled.has(path), updateVersion })) {
			lost.push({ path: versions.merged?.place ?? path, ...item });
		}
	}
	return lost;
}
