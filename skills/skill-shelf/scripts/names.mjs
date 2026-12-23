// The one rule for names that come from a repository or from the shelf file.
// Ids, folders and file names go into commands, so a value is used, printed
// or accepted only when every path segment passes; there is no quoting.

export const RULE = 'a name may hold only letters, digits, ".", "_" and "-", and may not start with "-"';

export const isPlainName = (s) => typeof s === "string" && /^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(s) && s !== "." && s !== "..";

export const isPlainRepo = (r) => isPlainName(r?.owner) && isPlainName(r?.repo);

// A path from the repository root. "" is the root itself.
export const isPlainPath = (p) => p === "" || (typeof p === "string" && p.split("/").every(isPlainName));

// A folder in an id always holds a "/", which no name can hold: "web/hero",
// and "./hero" or "./" for a top-level folder and the root. idFolder gives the
// folder that the part after "owner/repo:" names, or null for a short name.
export const folderId = (path) => (path.includes("/") ? path : `./${path}`);
export const idFolder = (key) => (key.includes("/") ? key.replace(/^\.\//, "") : null);

// A value for a message: itself when plain, else a placeholder.
export const label = (p) => (isPlainPath(p) ? p : "(a name with unusual characters)");

export const nameError = (what) => `${what} holds unusual characters: ${RULE}`;
