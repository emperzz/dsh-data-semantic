// Checks the stylesheets loaded by the workbench.
import { readFile } from 'node:fs/promises';

const styles = [
  ['shared', '../packages/semantic-plugin/src/workbench.css'],
  ['shell', '../packages/semantic-fullpage/src/shell.css'],
  ['evaluation', '../packages/semantic-fullpage/src/evaluation.css'],
];
const tokenPath = '../packages/semantic-plugin/src/workbench-tokens.css';
const clientPath = '../packages/semantic-fullpage/src/client.tsx';
const readSource = (path) => readFile(new URL(path, import.meta.url), 'utf8');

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

const declarationsOf = (body) => body.split(';')
  .map((part) => part.trim())
  .filter((part) => part.includes(':'))
  .map((part) => {
    const at = part.indexOf(':');
    return { property: part.slice(0, at).trim(), value: part.slice(at + 1).trim() };
  });

// A class is owned by the stylesheet that defines it as a base selector.
// Contextual rules may refine a class from a different stylesheet.
function baseOwners(selector) {
  return selectorList(selector).filter((item) => /^\.sw-[\w-]+$/u.test(item)).map((item) => item.slice(1));
}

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

const stylesheets = await Promise.all(styles.map(async ([name, path]) => [name, parse(await readSource(path))]));
const tokens = parse(await readSource(tokenPath));
const problems = [];

const owners = new Map();
for (const [name, rules] of stylesheets) {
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

// The token stylesheet is the single source for the workbench palette.
const declaredTokens = new Set();
for (const rule of tokens) {
  for (const { property } of declarationsOf(rule.body)) {
    if (property.startsWith('--sw-')) declaredTokens.add(property);
  }
}
// Layout widths are written inline by the full-page client.
const client = await readSource(clientPath);
for (const match of client.matchAll(/'(--sw-[a-z0-9-]+)'\s*:/g)) declaredTokens.add(match[1]);

const referencedTokens = new Set();
for (const rule of [...tokens, ...stylesheets.flatMap(([, rules]) => rules)]) {
  for (const { value } of declarationsOf(rule.body)) {
    for (const match of value.matchAll(/var\(\s*(--sw-[a-z0-9-]+)/g)) referencedTokens.add(match[1]);
  }
}
for (const token of [...referencedTokens].sort()) {
  if (!declaredTokens.has(token)) problems.push(`${token} is used but never declared`);
}

// Colours, type sizes and radii belong to the token stylesheet.
const literalColour = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i;
const namedColour = /\b(?:white|black|red|green|blue|gray|grey|silver|orange|purple|teal|navy|maroon)\b/i;
for (const [name, rules] of stylesheets) {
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
for (const rule of stylesheets[0][1]) {
  for (const { value } of declarationsOf(rule.body)) {
    for (const match of value.matchAll(/var\(\s*(--dsw-[a-z0-9-]+)/g)) {
      if (match[1] !== '--dsw-font-family') {
        problems.push(`shared: host token ${match[1]} used in ${rule.selector}`);
      }
    }
  }
}

if (problems.length > 0) {
  console.error('problems:');
  for (const problem of problems) console.error(`  ${problem}`);
  process.exitCode = 1;
} else {
  console.log(`Checked ${stylesheets.length} component stylesheets, ${owners.size} base classes and ${declaredTokens.size} workbench tokens.`);
}
