import assert from 'node:assert/strict';
import { test } from 'node:test';
import { injectStyle, workbenchStyleAttribute } from '../packages/semantic-plugin/src/style.ts';

// The helper only touches four document APIs, so the smallest stub that keeps
// their contracts is enough to observe the injection behaviour.
function stubDocument() {
  const head = {
    children: [],
    append(node) { head.children.push(node); return node; },
  };
  return {
    head,
    querySelector(selector) {
      const attribute = /\[([^\]]+)\]/u.exec(selector)?.[1];
      if (!attribute || !selector.startsWith('style')) return null;
      return head.children.find((child) => child.attributes[attribute] !== undefined) ?? null;
    },
    createElement() {
      return {
        attributes: {},
        textContent: '',
        setAttribute(name, value) { this.attributes[name] = value; },
        remove() {
          const index = head.children.indexOf(this);
          if (index >= 0) head.children.splice(index, 1);
        },
      };
    },
  };
}

test('a stylesheet is injected once per marker attribute and only its owner removes it', () => {
  const document = stubDocument();
  globalThis.document = document;

  const first = injectStyle(workbenchStyleAttribute, 'body { color: red; }');
  const second = injectStyle(workbenchStyleAttribute, 'body { color: blue; }');

  assert.equal(document.head.children.length, 1);
  assert.equal(document.head.children[0].textContent, 'body { color: red; }');
  assert.deepEqual(Object.keys(document.head.children[0].attributes), [workbenchStyleAttribute]);

  // The second entry found the marker and left the first stylesheet alone.
  second();
  assert.equal(document.head.children.length, 1);

  first();
  assert.equal(document.head.children.length, 0);
});

test('different marker attributes get their own stylesheet node', () => {
  const document = stubDocument();
  globalThis.document = document;

  injectStyle('data-semantic-workbench-style', 'body { color: red; }');
  injectStyle('data-semantic-workbench-shell-style', '.sw-frame { display: grid; }');

  assert.equal(document.head.children.length, 2);
  assert.deepEqual(document.head.children.map((child) => child.textContent),
    ['body { color: red; }', '.sw-frame { display: grid; }']);
});
