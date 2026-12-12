// Size-capped reader for files of an audited repository. No network.
//
//   const { text, skipped } = readCapped(root, 'package.json');
//   text      the file content as UTF-8, or null when the file was not read
//   skipped   null when the file was read, otherwise a short reason such as
//             'larger than 262144 bytes (300000)'. The caller records a warning.
//
// The reader skips a file that is a symlink or not a regular file, that sits below a directory
// that is a symlink (a path that leaves the repository), that is larger than
// maxBytes, that is missing or unreadable, or that holds a NUL byte (a binary file).
// A path with a ".." segment or a leading "/" is refused.
//
// The size limit counts raw bytes. The reader compares the size from lstat with the cap, then
// reads the raw bytes and compares their length again (the file can grow between the two
// steps), and only then decodes them. A small file with invalid UTF-8 is read: each invalid
// byte becomes U+FFFD in the text, and the decoded length is not compared with the cap.
// The file is not locked; a file that changes while the audit runs is a limit.

import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_READ_BYTES = 262144;

export function readCapped(root, rel, maxBytes = MAX_READ_BYTES) {
  if (rel.startsWith('/') || rel.split('/').includes('..')) {
    return { text: null, skipped: 'path is outside the repository' };
  }
  const parts = rel.split('/');
  let st;
  try {
    // lstat follows a symlink in every component but the last, so check each parent directory.
    for (let i = 1; i < parts.length; i += 1) {
      if (lstatSync(join(root, ...parts.slice(0, i))).isSymbolicLink()) {
        return { text: null, skipped: 'path leaves the repository through a symlink' };
      }
    }
    st = lstatSync(join(root, ...parts));
  } catch {
    return { text: null, skipped: 'cannot be read' };
  }
  if (!st.isFile()) return { text: null, skipped: 'symlink or not a regular file' };
  if (st.size > maxBytes) return { text: null, skipped: `larger than ${maxBytes} bytes (${st.size})` };
  let bytes;
  try {
    bytes = readFileSync(join(root, ...parts));
  } catch {
    return { text: null, skipped: 'cannot be read' };
  }
  if (bytes.length > maxBytes) return { text: null, skipped: `larger than ${maxBytes} bytes (${bytes.length})` };
  if (bytes.includes(0)) return { text: null, skipped: 'binary file' };
  return { text: bytes.toString('utf8'), skipped: null };
}
