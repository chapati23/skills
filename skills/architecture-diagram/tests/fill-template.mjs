// Local test helper (see docs/third-party-skills.md): fills the template's
// double-brace placeholders with short text, so tests run against the shipped
// template instead of a copy that can drift from it.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
export const skillDir = path.resolve(here, '..');
export const templatePath = path.join(skillDir, 'assets', 'template.html');

export function readTemplate() {
  return readFileSync(templatePath, 'utf8');
}

// Placeholder NAME -> a short word such as "Name", so every tile keeps
// one-line text like a filled diagram.
export function fillTemplate(html) {
  const filled = html.replace(/\{\{([A-Z][A-Z0-9_]*)\}\}/g, (_, name) => {
    const word = name.split('_').filter(Boolean).pop().toLowerCase();
    return word.charAt(0).toUpperCase() + word.slice(1);
  });
  // The planned legend item stays only when a node is planned (the page lints it).
  return filled.replace(/\s*<!-- Keep only if a node has data-status="planned". -->\s*<span class="item" data-legend="planned">.*?<\/span>[^<]*<\/span>/, '');
}

// Moves one node (by data-id) to new left/top percentages.
export function placeNode(html, id, left, top) {
  const re = new RegExp(`(data-id="${id}"[^>]*style=")left: [^;]+; top: [^;]+;`);
  if (!re.test(html)) throw new Error(`node ${id} not found`);
  return html.replace(re, `$1left: ${left}%; top: ${top}%;`);
}
