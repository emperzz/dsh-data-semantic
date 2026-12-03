// Checks the workbench stylesheet split.
// Usage: node scripts/compare-stylesheets.mjs [original]
//
// Always checks that the shared and the shell stylesheet define disjoint class
// sets, that every workbench class used by the components has a definition,
// and that colours, type sizes and radii come from the workbench token
// stylesheet instead of being written inside component rules.
// When an original stylesheet is given, it also checks that the split kept
// every class and every declaration of that source.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [originalPath] = process.argv.slice(2);
const source = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const sharedPath = source('../packages/semantic-plugin/src/workbench.css');
const shellPath = source('../packages/semantic-fullpage/src/shell.css');
const tokenPath = source('../packages/semantic-plugin/src/workbench-tokens.css');
const clientPath = source('../packages/semantic-fullpage/src/client.tsx');
const pluginDir = source('../packages/semantic-plugin/src');
const fullpageDir = source('../packages/semantic-fullpage/src');

function parse(css) {
  return parseBlock(css.replace(/\/\*[\s\S]*?\*\//g, ''));
}

// Parses the style rules of a block, descending into the at-rules that hold
// style rules and skipping the ones that only hold declarations.
function parseBlock(text) {
  const rules = [];
  let index = 0;
  while (index < text.length) {
    const open = text.indexOf('{', index);
    if (open === -1) break;
    const selector = text.slice(index, open).trim().replace(/\s+/g, ' ');
    const end = matchingBrace(text, open);
    if (end === -1) break;
    const body = text.slice(open + 1, end);
    if (selector.startsWith('@')) {
      if (/^@(?:media|container|supports|layer)\b/.test(selector)) rules.push(...parseBlock(body));
      index = end + 1;
      continue;
    }
    rules.push({ selector, body: body.trim().replace(/\s+/g, ' ') });
    index = end + 1;
  }
  return rules;
}

function matchingBrace(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1;
    else if (text[index] === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

const classesOf = (selector) => [...selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((match) => match[1]);
const declarationsOf = (body) => body.split(';')
  .map((part) => part.trim())
  .filter((part) => part.includes(':'))
  .map((part) => {
    const at = part.indexOf(':');
    return { property: part.slice(0, at).trim(), value: part.slice(at + 1).trim() };
  });

// Splits a selector on top level whitespace, keeping parenthesised groups
// such as :where(...) and :is(...) intact.
function selectorParts(selector) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const character of selector) {
    if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    if (depth === 0 && /\s/.test(character)) {
      if (current) parts.push(current);
      current = '';
      continue;
    }
    current += character;
  }
  if (current) parts.push(current);
  return parts;
}

// A class is owned by the stylesheet that carries its base rule. Contextual
// rules such as `.sw-changes-filters .sw-field` refine an existing class and
// do not take ownership of it.
const baseOwners = (selector) => {
  const owned = [];
  for (const item of selectorList(selector)) {
    const parts = selectorParts(item);
    if (parts.length !== 1) continue;
    const match = parts[0].match(/^\.(-?[_a-zA-Z][\w-]*)$/);
    if (match) owned.push(match[1]);
  }
  return owned;
};

// Splits a selector list on top level commas.
function selectorList(selector) {
  const items = [];
  let depth = 0;
  let current = '';
  for (const character of selector) {
    if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    if (depth === 0 && character === ',') {
      items.push(current.trim());
      current = '';
      continue;
    }
    current += character;
  }
  if (current.trim()) items.push(current.trim());
  return items;
}

const shared = parse(await readFile(sharedPath, 'utf8'));
const shell = parse(await readFile(shellPath, 'utf8'));
const tokens = parse(await readFile(tokenPath, 'utf8'));
const split = [...shared, ...shell];
const problems = [];

// Every class is owned by exactly one of the two stylesheets.
const owners = new Map();
for (const [name, rules] of [['shared', shared], ['shell', shell]]) {
  for (const rule of rules) {
    for (const owned of baseOwners(rule.selector)) {
      if (!owners.has(owned)) owners.set(owned, new Set());
      owners.get(owned).add(name);
    }
  }
}
for (const [className, holders] of owners) {
  if (holders.size > 1) problems.push(`${className} is defined in ${[...holders].join(' and ')}`);
}

// Every workbench class used by the components should have a definition.
// A class without one is a structural wrapper, which is allowed but worth
// reporting so that a dropped rule does not pass unnoticed.
const used = new Set();
for (const dir of [pluginDir, fullpageDir]) {
  for (const file of await readdir(dir)) {
    if (!file.endsWith('.tsx')) continue;
    const source = await readFile(join(dir, file), 'utf8');
    for (const match of source.matchAll(/className="([^"]*)"/g)) {
      for (const className of match[1].split(/\s+/).filter((name) => name.startsWith('sw-'))) used.add(className);
    }
  }
}
const undefinedClasses = [...used].filter((className) => !owners.has(className)).sort();

// The token stylesheet is the single source for the workbench palette.
const declaredTokens = new Set();
for (const rule of tokens) {
  for (const { property } of declarationsOf(rule.body)) {
    if (property.startsWith('--sw-')) declaredTokens.add(property);
  }
}
// Layout widths are written inline by the full-page client.
const client = await readFile(clientPath, 'utf8');
for (const match of client.matchAll(/'(--sw-[a-z-]+)'\s*:/g)) declaredTokens.add(match[1]);

const referencedTokens = new Set();
for (const rule of split) {
  for (const { value } of declarationsOf(rule.body)) {
    for (const match of value.matchAll(/var\((--sw-[a-z-]+)/g)) referencedTokens.add(match[1]);
  }
}
for (const token of [...referencedTokens].sort()) {
  if (!declaredTokens.has(token)) problems.push(`${token} is used but never declared`);
}

// Colours, type sizes and radii belong to the token stylesheet.
const literalColour = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i;
const namedColour = /\b(?:white|black|red|green|blue|gray|grey|silver|orange|purple|teal|navy|maroon)\b/i;
for (const [name, rules] of [['shared', shared], ['shell', shell]]) {
  for (const rule of rules) {
    for (const { property, value } of declarationsOf(rule.body)) {
      if (literalColour.test(value) || (namedColour.test(value) && !/transparent|currentcolor/i.test(value))) {
        problems.push(`${name}: literal colour in ${rule.selector} { ${property}: ${value} }`);
      }
      if (property === 'font-size' && !value.includes('var(') && /\d+(?:\.\d+)?px\b/.test(value)) {
        problems.push(`${name}: literal font size in ${rule.selector} { ${property}: ${value} }`);
      }
      if (property === 'border-radius' && !value.includes('var(') && /\d+(?:\.\d+)?px\b/.test(value)) {
        problems.push(`${name}: literal radius in ${rule.selector} { ${property}: ${value} }`);
      }
    }
  }
}

// The shared content layer follows the workbench palette, not the host one.
for (const rule of shared) {
  for (const { value } of declarationsOf(rule.body)) {
    for (const match of value.matchAll(/var\((--dsw-[a-z0-9-]+)/g)) {
      if (match[1] !== '--dsw-font-family') {
        problems.push(`shared: host token ${match[1]} used in ${rule.selector}`);
      }
    }
  }
}

if (originalPath) {
  const original = parse(await readFile(originalPath, 'utf8'));
  for (const rule of original) {
    for (const className of classesOf(rule.selector)) {
      if (!owners.has(className)) problems.push(`${className} is missing from the split`);
    }
    for (const { property, value } of declarationsOf(rule.body)) {
      // The workbench tokens moved from the shell frame to the shared scope so
      // that the plugin panel inherits them outside any frame.
      if (property.startsWith('--sw-') && property !== '--sw-sidebar' && property !== '--sw-rightbar') {
        const scope = rule.selector.includes('[data-ds-dark-theme]') ? 'body[data-ds-dark-theme]' : 'body';
        const carried = split.some((candidate) => candidate.selector === scope &&
          declarationsOf(candidate.body).some((entry) => entry.property === property && entry.value === value));
        if (!carried) problems.push(`token not carried over: ${scope} { ${property}: ${value} }`);
        continue;
      }
      for (const className of classesOf(rule.selector)) {
        const carried = split.some((candidate) => classesOf(candidate.selector).includes(className) &&
          declarationsOf(candidate.body).some((entry) => entry.property === property && entry.value === value));
        if (!carried) problems.push(`declaration not carried over: ${className} { ${property}: ${value} }`);
      }
    }
  }
}

console.log(`shared rules: ${shared.length}, shell rules: ${shell.length}, token rules: ${tokens.length}, ` +
  `classes: ${owners.size}, used by components: ${used.size}, tokens: ${declaredTokens.size}`);
if (undefinedClasses.length > 0) {
  console.log(`classes without a rule: ${undefinedClasses.join(', ')}`);
}
if (problems.length > 0) {
  console.error('problems:');
  for (const problem of problems) console.error(`  ${problem}`);
  process.exitCode = 1;
} else {
  console.log('every class has exactly one definition');
}
