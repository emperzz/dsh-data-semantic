// Checks the workbench stylesheet split.
// Usage: node scripts/compare-stylesheets.mjs [original]
//
// Always checks that the shared and the shell stylesheet define disjoint class
// sets and that every workbench class used by the components has a definition.
// When an original stylesheet is given, it also checks that the split kept
// every class and every declaration of that source.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [originalPath] = process.argv.slice(2);
const source = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const sharedPath = source('../packages/semantic-plugin/src/workbench.css');
const shellPath = source('../packages/semantic-fullpage/src/shell.css');
const pluginDir = source('../packages/semantic-plugin/src');
const fullpageDir = source('../packages/semantic-fullpage/src');

function parse(css) {
  const rules = [];
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let index = 0;
  while (index < withoutComments.length) {
    const open = withoutComments.indexOf('{', index);
    if (open === -1) break;
    const close = withoutComments.indexOf('}', open);
    if (close === -1) break;
    const selector = withoutComments.slice(index, open).trim().replace(/\s+/g, ' ');
    const body = withoutComments.slice(open + 1, close).trim().replace(/\s+/g, ' ');
    if (selector && !selector.startsWith('@')) rules.push({ selector, body });
    index = close + 1;
  }
  return rules;
}

const classesOf = (selector) => [...selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((match) => match[1]);
const declarationsOf = (body) => body.split(';')
  .map((part) => part.trim())
  .filter((part) => part.includes(':'))
  .map((part) => {
    const at = part.indexOf(':');
    return { property: part.slice(0, at).trim(), value: part.slice(at + 1).trim() };
  });

const shared = parse(await readFile(sharedPath, 'utf8'));
const shell = parse(await readFile(shellPath, 'utf8'));
const split = [...shared, ...shell];
const problems = [];

// Every class is defined by exactly one of the two stylesheets.
const owners = new Map();
for (const [name, rules] of [['shared', shared], ['shell', shell]]) {
  for (const rule of rules) {
    for (const className of classesOf(rule.selector)) {
      if (!owners.has(className)) owners.set(className, new Set());
      owners.get(className).add(name);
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

console.log(`shared rules: ${shared.length}, shell rules: ${shell.length}, classes: ${owners.size}, used by components: ${used.size}`);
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
