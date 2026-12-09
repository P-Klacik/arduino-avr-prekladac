'use strict';
// Spustenie: node test/oprava.test.js  (alebo cez Electron z VS Code, pozri README)
const test = require('node:test');
const assert = require('node:assert/strict');
const O = require('../oprava');
const U = require('../aktualizacia');

const apply = (text, edits) => {
  let out = text;
  for (const e of [...edits].reverse()) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
};

test('lineEdits – mení len zmenené riadky, výsledok sedí', () => {
  const a = 'int a;\nint b;\nint c;\nint d;\n';
  const b = 'int a;\nvolatile int b;\nint c;\nint x;\nint d;\n';
  const e = O.lineEdits(a, b);
  assert.equal(e.length, 2);
  assert.deepEqual(e[0], { start: 7, end: 14, text: 'volatile int b;\n' });
  assert.equal(apply(a, e), b);
  const cases = [
    ['', 'x\n'], ['x\n', ''], ['a\nb', 'a\nb\n'], ['a\r\nb\r\n', 'a\r\nc\r\nb\r\n'],
    ['1\n2\n3\n4\n5\n', '0\n1\n3\n4\n6\n5\n'], ['same\n', 'same\n'],
  ];
  for (const [x, y] of cases) assert.equal(apply(x, O.lineEdits(x, y)), y, JSON.stringify([x, y]));
  assert.deepEqual(O.lineEdits('a\nb\n', 'a\nb\n'), []);
});

test('extractCode – posledný blok kódu', () => {
  assert.equal(O.extractCode('Tu je:\n```c\nint main(void) {}\n```\n'), 'int main(void) {}');
  assert.equal(O.extractCode('```\na\n```\ntext\n```cpp\nb\nc\n```'), 'b\nc');
  assert.equal(O.extractCode('bez kódu'), null);
});

test('sanityCheck – odmietne prázdnu, skrátenú alebo Arduino odpoveď', () => {
  const src = Array.from({ length: 20 }, (_, i) => `x${i} = ${i};`).join('\n');
  assert.equal(O.sanityCheck(src, src), null);
  assert.match(O.sanityCheck(src, ''), /prázdna/);
  assert.match(O.sanityCheck(src, 'x0 = 0;\nx1 = 1;'), /krátka/);
  assert.match(O.sanityCheck(src, src + '\nvoid setup() {}'), /Arduino/);
});

test('buildPrompt – obsahuje kód, pravidlá a UART API', () => {
  const p = O.buildPrompt('int main(void) {}', 'main.c', { hasUartLib: true });
  assert.ok(p.includes('int main(void) {}') && p.includes('uart_send_string') && p.includes('NO Arduino framework'));
  assert.ok(!O.buildPrompt('x', 'main.c').includes('uart_arduino.h"'));
});

test('pickModel – presné id / názov, Auto ako predvolený, interné modely nie', () => {
  // zoznam ako v skutočnom Copilote (stav z 9. 12. 2026)
  const ms = [
    { id: 'gpt-4o-mini', family: 'gpt-4o-mini', name: 'GPT-4o mini' },
    { id: 'auto', family: 'claude-fable-5.1', name: 'Auto' },
    { id: 'copilot-utility', family: 'copilot-utility', name: 'GPT-4.1' },
    { id: 'copilot-dictation-cleanup-luna', family: 'copilot-dictation-cleanup-luna', name: 'GPT-5.6 Luna' },
    { id: 'gpt-5.6-luna', family: 'gpt-5.6-luna', name: 'GPT-5.6 Luna' },
  ];
  assert.deepEqual(O.pickModel(ms, ''), { model: ms[1], fallback: false }, 'predvolene Auto');
  assert.deepEqual(O.pickModel(ms, 'claude-sonnet'), { model: ms[1], fallback: true }, 'neexistujúci -> Auto + upozornenie');
  assert.equal(O.pickModel(ms, 'gpt-5.6-luna').model.id, 'gpt-5.6-luna');
  assert.equal(O.pickModel(ms, 'GPT-5.6 Luna').model.id, 'copilot-dictation-cleanup-luna', 'presný názov – prvý zhodný');
  assert.equal(O.pickModel(ms, 'luna').model.id, 'gpt-5.6-luna', 'časť názvu – len použiteľné');
  assert.equal(O.pickModel(ms, 'gpt-4o-mini').model.id, 'gpt-4o-mini');
  assert.deepEqual(O.usableModels(ms).map((m) => m.id), ['auto', 'gpt-5.6-luna', 'gpt-4o-mini']);
  assert.equal(O.label(ms[1]), 'Auto (claude-fable-5.1)');
  assert.deepEqual(O.pickModel([], ''), { model: null, fallback: false });
});

test('filterEdits – nezúži 32-bit výpočet, nezmaže volatile ani prázdne riadky', () => {
  const old = 'a\n\n\nOCR1A = (long)x * 255 / 1023;\nvolatile int b;\nc = 1;\n';
  const neu = 'a\nOCR1A = (uint16_t)x * 255 / 1023;\nint b;\nc = 2;\n';
  const { edits, skipped } = O.filterEdits(old, O.lineEdits(old, neu));
  assert.equal(apply(old, edits), 'a\n\n\nOCR1A = (long)x * 255 / 1023;\nvolatile int b;\nc = 2;\n');
  assert.ok(skipped >= 2);
  const ok = O.filterEdits('u = x * 5000 / 1024;\n', O.lineEdits('u = x * 5000 / 1024;\n', 'u = (uint32_t)x * 5000UL / 1024;\n'));
  assert.equal(ok.edits.length, 1, 'rozšírenie na 32 bitov je v poriadku');
});

test('compareVersions', () => {
  assert.ok(U.compareVersions('1.3.0', '1.2.9') > 0);
  assert.ok(U.compareVersions('v1.10.0', '1.9.0') > 0);
  assert.equal(U.compareVersions('v1.3.0', '1.3.0'), 0);
  assert.ok(U.compareVersions('1.2', '1.2.1') < 0);
});
