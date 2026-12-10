'use strict';
// Test extension.js proti zjednodušenému (simulovanému) VS Code API – simuluje písanie znak po znaku.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const T = require('../translator');

// ------------------------------------------------------------ mock vscode
class Position { constructor(line, character) { this.line = line; this.character = character; } }
class Range {
  constructor(a, b, c, d) {
    if (a instanceof Position) { this.start = a; this.end = b; } else { this.start = new Position(a, b); this.end = new Position(c, d); }
  }
  get isEmpty() { return this.start.line === this.end.line && this.start.character === this.end.character; }
}
class Selection extends Range {
  constructor(a, b, c, d) { super(a, b, c, d); this.anchor = this.start; this.active = this.end; }
}
class Doc {
  constructor(text, fsPath) { this.text = text; this.languageId = 'c'; this.uri = { scheme: 'file', fsPath }; this.eol = 1; this.version = 1; }
  get lines() { return this.text.split('\n'); }
  get lineCount() { return this.lines.length; }
  lineAt(n) {
    const ls = this.lines; const t = ls[n];
    return { text: t, range: new Range(n, 0, n, t.length), rangeIncludingLineBreak: n + 1 < ls.length ? new Range(n, 0, n + 1, 0) : new Range(n, 0, n, t.length) };
  }
  offsetAt(p) { const ls = this.lines; let o = 0; for (let i = 0; i < p.line; i++) o += ls[i].length + 1; return o + p.character; }
  positionAt(o) { const ls = this.lines; let l = 0; while (l < ls.length - 1 && o > ls[l].length) { o -= ls[l].length + 1; l++; } return new Position(l, o); }
  getText(r) { return r ? this.text.slice(this.offsetAt(r.start), this.offsetAt(r.end)) : this.text; }
  getWordRangeAtPosition(pos, re) {
    const t = this.lineAt(pos.line).text; const g = new RegExp(re.source, 'g'); let m;
    while ((m = g.exec(t))) if (m.index <= pos.character && pos.character <= m.index + m[0].length) return new Range(pos.line, m.index, pos.line, m.index + m[0].length);
    return undefined;
  }
}
class Editor {
  constructor(doc) { this.document = doc; this.selection = new Selection(0, 0, 0, 0); this.options = { insertSpaces: true, tabSize: 4 }; this.decos = []; }
  applyRaw(r, t) {
    const d = this.document; const s = d.offsetAt(r.start), e = d.offsetAt(r.end); const sel = d.offsetAt(this.selection.active);
    d.text = d.text.slice(0, s) + t + d.text.slice(e); d.version++;
    let ns = sel; if (sel >= e) ns = sel + t.length - (e - s); else if (sel > s) ns = s + t.length;
    const p = d.positionAt(ns); this.selection = new Selection(p.line, p.character, p.line, p.character);
  }
  async edit(cb) {
    const ops = [];
    cb({ replace: (r, t) => ops.push({ r, t }), insert: (p, t) => ops.push({ r: new Range(p, p), t }), delete: (r) => ops.push({ r, t: '' }) });
    ops.sort((a, b) => this.document.offsetAt(b.r.start) - this.document.offsetAt(a.r.start)).forEach((o) => this.applyRaw(o.r, o.t));
    return true;
  }
  setDecorations(_t, d) { this.decos = d; }
  revealRange() {}
}
const L = { change: [], sel: [], active: [], cfg: [], open: [], save: [] };
const statuses = [];
const diags = new Map();
const pickers = [];
const config = {};
const cmds = {};
const messages = [];
let hover, codeActions;
const disp = { dispose() {} };
const vscode = {
  Position, Range, Selection, EndOfLine: { LF: 1, CRLF: 2 },
  window: {
    activeTextEditor: null,
    createTextEditorDecorationType: () => disp,
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    showInformationMessage: async (m) => { messages.push(m); return undefined; },
    showWarningMessage: async (m) => { messages.push(m); },
    setStatusBarMessage(m) { statuses.push(m); },
    onDidChangeTextEditorSelection: (f) => { L.sel.push(f); return disp; },
    onDidChangeActiveTextEditor: (f) => { L.active.push(f); return disp; },
    showQuickPick: async (items, o) => (pickers.length ? pickers.shift()(items, o) : undefined),
    showInputBox: async (o) => (pickers.length ? pickers.shift()(o) : undefined),
  },
  workspace: {
    getConfiguration: () => ({ get: (k, d) => (k in config ? config[k] : d), update: async (k, v) => { config[k] = v; } }),
    onDidChangeTextDocument: (f) => { L.change.push(f); return disp; },
    onDidChangeConfiguration: (f) => { L.cfg.push(f); return disp; },
    onDidOpenTextDocument: (f) => { L.open.push(f); return disp; },
    onDidCloseTextDocument: () => disp,
    onDidSaveTextDocument: (f) => { L.save.push(f); return disp; },
    textDocuments: [],
  },
  languages: {
    registerHoverProvider: (_s, p) => { hover = p; return disp; },
    registerCodeActionsProvider: (_s, p) => { codeActions = p; return disp; },
    createDiagnosticCollection: () => ({ set: (u, l) => diags.set(u.fsPath, l), delete: (u) => diags.delete(u.fsPath), dispose() {} }),
  },
  Diagnostic: class { constructor(range, message, severity) { this.range = range; this.message = message; this.severity = severity; } },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2 },
  WorkspaceEdit: class { constructor() { this.ops = []; } replace(u, r, t) { this.ops.push({ r, t }); } },
  commands: { registerCommand: (n, f) => { cmds[n] = f; return disp; }, executeCommand: async () => {} },
  StatusBarAlignment: { Right: 2 }, ThemeColor: class {}, ConfigurationTarget: { Global: 1 },
  MarkdownString: class { constructor() { this.value = ''; } appendMarkdown(s) { this.value += s; } appendCodeblock(c) { this.value += '\n' + c + '\n'; } },
  Hover: class { constructor(c, r) { this.contents = c; this.range = r; } },
  CodeAction: class { constructor(t, k) { this.title = t; this.kind = k; } },
  CodeActionKind: { QuickFix: 'quickfix', RefactorRewrite: 'refactor.rewrite' },
  CancellationTokenSource: class { constructor() { this.token = { isCancellationRequested: false }; } cancel() { this.token.isCancellationRequested = true; } dispose() {} },
  LanguageModelChatMessage: { User: (t) => ({ role: 'user', content: t }), Assistant: (t) => ({ role: 'assistant', content: t }) },
  lm: { selectChatModels: async () => lmModels },
};
let lmModels = [];
let lmReply = '';
const lmPrompts = [];
const lmHistory = [];
const fakeModel = (id, family) => ({
  id, family, name: id,
  sendRequest: async (msgs) => {
    lmPrompts.push(msgs[msgs.length - 1].content);
    lmHistory.push(msgs.map((m) => m.role));
    const r = Array.isArray(lmReply) ? lmReply.shift() : lmReply;
    const parts = r.match(/[\s\S]{1,7}/g) || [];
    return { text: (async function* () { for (const p of parts) yield p; })() };
  },
});
const origLoad = Module._load;
Module._load = function (req, ...rest) { return req === 'vscode' ? vscode : origLoad.call(this, req, ...rest); };

const ext = require('../extension');
ext.activate({ subscriptions: [] });

// ------------------------------------------------------------ pomocné funkcie
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'avrext-'));
fs.writeFileSync(path.join(tmp, 'platformio.ini'), '[env:uno]\n');
fs.mkdirSync(path.join(tmp, 'src'));

function open(text, line, ch) {
  const ed = new Editor(new Doc(text, path.join(tmp, 'src', 'main.c')));
  ed.selection = new Selection(line, ch, line, ch);
  vscode.window.activeTextEditor = ed;
  return ed;
}
async function type(ed, str) {
  for (const c of str) {
    const pos = ed.selection.active;
    let t = c;
    if (c === '\n') t = '\n' + /^[ \t]*/.exec(ed.document.lineAt(pos.line).text)[0];
    ed.applyRaw(new Range(pos, pos), t);
    L.change.forEach((f) => f({ document: ed.document, contentChanges: [{ text: t, range: new Range(pos, pos), rangeLength: 0 }], reason: undefined }));
    await tick();
  }
}
const lines = (ed) => ed.document.text.split('\n');

// ------------------------------------------------------------ testy
test('auto: preklad po napísaní ";" a doplnenie #include', async () => {
  config.mode = 'auto';
  const ed = open('#include <avr/io.h>\n\nint main(void) {\n    \n}', 3, 4);
  await type(ed, 'pinMode(13, OUTPUT);');
  assert.equal(lines(ed)[3], '    DDRB |= (1 << PB5);');
  assert.deepEqual([ed.selection.active.line, ed.selection.active.character], [3, lines(ed)[3].length]);
  await type(ed, '\ndelay(500);');
  assert.deepEqual(lines(ed).slice(0, 2), ['#include <avr/io.h>', '#include <util/delay.h>']);
  assert.equal(lines(ed)[5], '    _delay_ms(500);');
  assert.equal(ed.selection.active.line, 5, 'kurzor zostáva na preloženom riadku');
});

test('auto: skratka isr_pin(...); -> registre + ISR nad main()', async () => {
  config.mode = 'auto';
  const ed = open('#include <avr/io.h>\n\nint main(void) {\n    \n}', 3, 4);
  await type(ed, 'isr_pin(2, FALLING);');
  const t = lines(ed);
  assert.ok(t.includes('#include <avr/interrupt.h>'), t.join('\n'));
  const isr = t.indexOf('ISR(INT0_vect) {');
  const main = t.indexOf('int main(void) {');
  assert.ok(isr > 0 && isr < main, 'ISR je nad main()');
  assert.ok(t.slice(main).some((l) => /^    EIMSK \|= \(1 << INT0\);/.test(l)));
  assert.ok(t.slice(main).some((l) => /^    sei\(\);/.test(l)));
});

test('auto: if (...) { sa preloží po napísaní "{"', async () => {
  const ed = open('#include <avr/io.h>\nint main(void) {\n    \n}', 2, 4);
  await type(ed, 'if (digitalRead(2) == LOW) {');
  assert.equal(lines(ed)[2], '    if (!(PIND & (1 << PD2))) {');
});

test('auto: void setup() { -> kostra main, void loop() { -> do while (1)', async () => {
  const ed = open('', 0, 0);
  await type(ed, 'void setup() {');
  assert.deepEqual(lines(ed), ['#include <avr/io.h>', 'int main(void) {', '    ', '', '    while (1) {', '        ', '    }', '}']);
  assert.deepEqual([ed.selection.active.line, ed.selection.active.character], [2, 4]);
  await type(ed, 'pinMode(3, INPUT_PULLUP);');
  assert.deepEqual(lines(ed).slice(2, 4), ['    DDRD &= ~(1 << PD3);', '    PORTD |= (1 << PD3);']);
  // používateľ zo zvyku napíše za main "void loop() {"
  ed.applyRaw(new Range(new Position(ed.document.lineCount - 1, 1), new Position(ed.document.lineCount - 1, 1)), '\n');
  ed.selection = new Selection(ed.document.lineCount - 1, 0, ed.document.lineCount - 1, 0);
  await type(ed, 'void loop() {');
  assert.ok(!ed.document.text.includes('void loop'), 'riadok void loop() zmizol');
  const cur = ed.selection.active.line;
  assert.match(lines(ed)[cur - 1], /while \(1\) \{/);
  await type(ed, 'digitalWrite(13, HIGH);');
  assert.equal(lines(ed)[cur], '        PORTB |= (1 << PB5);');
});

test('auto: Serial -> uart + knižnica sa doplní do projektu sama', async () => {
  statuses.length = 0;
  const ed = open('#include <avr/io.h>\nint main(void) {\n    \n}', 2, 4);
  await type(ed, 'Serial.begin(9600);');
  assert.equal(lines(ed)[1], '#include "uart_arduino.h"');
  assert.equal(lines(ed)[3], '    uart_init(9600);');
  await tick(20);
  assert.ok(fs.existsSync(path.join(tmp, 'src', 'uart.c')) && fs.existsSync(path.join(tmp, 'include', 'uart_arduino.h')));
  assert.ok(statuses.some((m) => /pridané src\/uart\.c, include\/uart_arduino\.h/.test(m)), statuses.join(' | '));
});

test('auto: undo (reason) nespúšťa preklad, AVR kód sa nemení', async () => {
  const ed = open('int main(void) {\n    \n}', 1, 4);
  const pos = new Position(1, 4);
  ed.applyRaw(new Range(pos, pos), 'digitalWrite(13, HIGH);');
  L.change.forEach((f) => f({ document: ed.document, contentChanges: [{ text: ';', range: new Range(pos, pos), rangeLength: 0 }], reason: 1 }));
  await tick(10);
  assert.equal(lines(ed)[1], '    digitalWrite(13, HIGH);');
  const ed2 = open('int main(void) {\n    \n}', 1, 4);
  await type(ed2, 'PORTB |= (1 << PB5);');
  assert.equal(lines(ed2)[1], '    PORTB |= (1 << PB5);');
});

test('§ zapne / vypne preklad a do kódu sa nevloží', async () => {
  config.mode = 'auto';
  const ed = open('#include <avr/io.h>\nint main(void) {\n    \n}', 2, 4);
  await type(ed, '§');
  await tick(10);
  assert.equal(lines(ed)[2], '    ', '§ zmizol');
  assert.equal(config.mode, 'off');
  await type(ed, 'digitalWrite(13, LOW);');
  assert.equal(lines(ed)[2], '    digitalWrite(13, LOW);', 'vypnutý preklad nič neprepíše');
  await type(ed, '§');
  await tick(10);
  assert.equal(config.mode, 'auto');
  assert.equal(lines(ed)[2], '    digitalWrite(13, LOW);');
  await type(ed, '\nPORTB |= (1 << PB5);');
  assert.equal(lines(ed)[3], '    PORTB |= (1 << PB5);');
  // staré nastavenie "hint" (odstránený režim návrh) sa správa ako auto
  config.mode = 'hint';
  const ed2 = open('#include <avr/io.h>\nint main(void) {\n    \n}', 2, 4);
  await type(ed2, 'digitalWrite(13, HIGH);');
  assert.equal(lines(ed2)[2], '    PORTB |= (1 << PB5);');
  config.mode = 'auto';
});

const INI = path.join(tmp, 'platformio.ini');

test('uart_init(9600) a monitor_speed pri prvom uart_send_string (písané priamo v AVR)', async () => {
  config.mode = 'auto';
  fs.writeFileSync(INI, '[env:uno]\nplatform = atmelavr\nboard = uno\n');
  const ed = open('#include <avr/io.h>\n#include "uart_arduino.h"\n\nint main(void) {\n    DDRB |= (1 << PB5);\n    \n    while (1) {\n    }\n}', 5, 4);
  await type(ed, 'uart_send_string("ahoj\\r\\n");');
  await tick(10);
  const t = lines(ed);
  assert.equal(t[4], '    uart_init(9600);   ' + T.UART_AUTO_MARK, t.join('\n'));
  assert.equal(t[6], '    uart_send_string("ahoj\\r\\n");');
  assert.equal(ed.selection.active.line, 6, 'kurzor ostal na písanom riadku');
  assert.equal(fs.readFileSync(INI, 'utf8'), '[env:uno]\nplatform = atmelavr\nboard = uno\nmonitor_speed = 9600\n');
  await type(ed, '\nuart_send(\'x\');');
  assert.equal(lines(ed).filter((l) => /uart_init/.test(l)).length, 1, 'druhýkrát sa už nevkladá');
});

test('Serial.println bez Serial.begin -> uart_init; neskorší Serial.begin(115200) ho nahradí', async () => {
  config.mode = 'auto';
  fs.writeFileSync(INI, '[env:uno]\nboard = uno\nmonitor_speed = 9600\n');
  messages.length = 0;
  const ed = open('#include <avr/io.h>\nint main(void) {\n    \n    while (1) {\n        \n    }\n}', 4, 8);
  await type(ed, 'Serial.println("x");');
  await tick(10);
  let t = lines(ed);
  const mi = t.indexOf('int main(void) {');
  assert.ok(t.includes('#include "uart_arduino.h"'));
  assert.match(t[mi + 1], /^    uart_init\(9600\);/);
  ed.selection = new Selection(mi + 2, 4, mi + 2, 4);
  await type(ed, 'Serial.begin(115200);');
  await tick(10);
  t = lines(ed);
  assert.deepEqual(t.filter((l) => /uart_init/.test(l)), ['    uart_init(115200);'], t.join('\n'));
  assert.ok(messages.some((m) => /monitor_speed = 9600.*uart_init\(115200\)/.test(m)), 'upozorní na nesúlad rýchlosti');
});

test('autoUartInit = false: nič nedopĺňa', async () => {
  config.autoUartInit = false;
  const ed = open('#include <avr/io.h>\nint main(void) {\n    \n}', 2, 4);
  await type(ed, 'uart_send(\'a\');');
  await tick(10);
  assert.ok(!ed.document.text.includes('uart_init'));
  delete config.autoUartInit;
});

test('hover: register + Arduino ekvivalent riadku', () => {
  const ed = open('    PORTB |= (1 << PB5);', 0, 6);
  const h = hover.provideHover(ed.document, new Position(0, 6));
  assert.match(h.contents.value, /PORTB/);
  assert.match(h.contents.value, /digitalWrite\(13, HIGH\)/);
  const h2 = hover.provideHover(ed.document, new Position(0, 20));
  assert.match(h2.contents.value, /Arduino pin \*\*13\*\*/);
  const ed3 = open('digitalWrite(12, HIGH);', 0, 3);
  assert.match(hover.provideHover(ed3.document, new Position(0, 3)).contents.value, /PORTB \|= \(1 << PB4\);/);
});

test('Ctrl+. ponúkne preklad riadku a súboru', () => {
  const ed = open('void setup() {\n  pinMode(13, OUTPUT);\n}', 1, 2);
  const acts = codeActions.provideCodeActions(ed.document, new Range(1, 2, 1, 2));
  assert.deepEqual(acts.map((a) => a.title), ['Preložiť riadok na AVR registre', 'Preložiť celý súbor Arduino → AVR']);
});

test('príkaz: preklad celého súboru', async () => {
  const ed = open('void setup() {\n  pinMode(13, OUTPUT);\n}\nvoid loop() {\n  digitalWrite(13, HIGH);\n}\n', 0, 0);
  await cmds['arduinoAvr.translateFile']();
  assert.equal(ed.document.text, '#include <avr/io.h>\nint main(void) {\n  DDRB |= (1 << PB5);\n\n  while (1) {\n    PORTB |= (1 << PB5);\n  }\n}\n');
});

test('príkaz: vytvorenie knižnice UART', async () => {
  open('', 0, 0);
  await cmds['arduinoAvr.createUartLibrary']();
  assert.ok(fs.existsSync(path.join(tmp, 'src', 'uart.c')) && fs.existsSync(path.join(tmp, 'include', 'uart_arduino.h')));
});

test('Alt+Enter: Copilot opraví súbor, zmenia sa len chybné riadky (jeden krok Ctrl+Z)', async () => {
  const src = '#include <avr/io.h>\n#include "uart_arduino.h"\n\nvolatile ms = 0;\n\nint main(void) {\n    PORTB &= ~(1 << PB5) | (1 << PB4);\n    uart_send_string("x");\n}\n';
  const fixed = '#include <avr/io.h>\n#include "uart_arduino.h"\n\nvolatile uint16_t ms = 0;\n\nint main(void) {\n    uart_init(9600);\n    PORTB &= ~((1 << PB5) | (1 << PB4));\n    uart_send_string("x");\n}';
  lmModels = [fakeModel('gpt-4.1', 'gpt-4.1'), fakeModel('gpt-5-mini', 'gpt-5-mini')];
  lmReply = 'Opravené:\n```c\n' + fixed + '\n```';
  lmPrompts.length = 0;
  const ed = open(src, 7, 4);
  await cmds['arduinoAvr.fixWithAI']();
  assert.equal(ed.document.text, fixed + '\n', 'koncový riadok sa zachoval');
  assert.equal(lmPrompts.length, 1);
  assert.ok(lmPrompts[0].includes('PORTB &= ~(1 << PB5) | (1 << PB4);') && lmPrompts[0].includes('uart_send_string(const char *text)'));
});

test('Alt+Enter: podozrivá odpoveď sa zahodí, bez modelu sa nič nezmení', async () => {
  const src = Array.from({ length: 12 }, (_, i) => `int x${i} = ${i};`).join('\n') + '\nint main(void) { }\n';
  lmModels = [fakeModel('m', 'gpt-5-mini')];
  lmReply = '```c\nint main(void) { }\n```';
  const ed = open(src, 0, 0);
  await cmds['arduinoAvr.fixWithAI']();
  assert.equal(ed.document.text, src, 'skrátenú odpoveď neaplikuje');
  lmModels = [];
  messages.length = 0;
  await cmds['arduinoAvr.fixWithAI']();
  assert.equal(ed.document.text, src);
  assert.ok(messages.some((m) => /Copilot/.test(m)), 'upozorní, že chýba Copilot');
});

test('Alt+Enter: skutočný prípad (semafor) – uart_init isto, zúženie (long) a mazanie riadkov sa vynechá', async () => {
  config.ai = undefined;
  const user = [
    '#include <avr/io.h>', '#include <avr/interrupt.h>', '#include "uart_arduino.h"', '',
    'volatile ms = 0;', 'volatile tlacidlo = 0;', '',
    'ISR(TIMER0_OVF_vect) {', '  ms++;', '}', '', '', '',
    'int main(void) {', '  DDRB |= (1 << PB4);', '  uart_send_string("svieti cervena\r\n");', '  sei();', '',
    '  while(1){', '    OCR1A = (long)adc_read(0) * 255 / 1023;', '  }', '', '}',
  ].join('\n');
  // odpoveď GPT-4o mini z 9. 12. 2026 (zúžil (long), zmazal prázdne riadky, uart_init nepridal)
  const reply = user.replace('volatile ms = 0;', 'volatile uint16_t ms = 0;').replace('volatile tlacidlo = 0;', 'volatile uint8_t tlacidlo = 0;')
    .replace('}\n\n\n\nint main', '}\n\nint main').replace('(long)adc_read', '(uint16_t)adc_read');
  lmModels = [fakeModel('gpt-4o-mini', 'gpt-4o-mini'), Object.assign(fakeModel('auto', 'claude-fable-5.1'), { name: 'Auto' })];
  lmReply = '```c\n' + reply + '\n```';
  lmPrompts.length = 0;
  fs.writeFileSync(INI, '[env:uno]\nboard = uno\n');
  const ed = open(user, 0, 0);
  await cmds['arduinoAvr.fixWithAI']();
  const t = ed.document.text;
  assert.ok(lmPrompts[0].includes('uart_init(9600);'), 'model dostal kód už s uart_init');
  assert.ok(t.includes('volatile uint16_t ms = 0;') && t.includes('volatile uint8_t tlacidlo = 0;'));
  assert.ok(t.includes('    OCR1A = (long)adc_read(0) * 255 / 1023;'), '(long) ostalo');
  assert.ok(t.includes('}\n\n\n\nint main(void) {\n  uart_init(9600);'), t);
  assert.equal(fs.readFileSync(INI, 'utf8'), '[env:uno]\nboard = uno\nmonitor_speed = 9600\n');
});

test('príkaz: výber modelu ponúkne len použiteľné modely a zapíše id', async () => {
  lmModels = [fakeModel('copilot-utility', 'copilot-utility'), Object.assign(fakeModel('auto', 'claude-fable-5.1'), { name: 'Auto' }), fakeModel('gpt-5.6-luna', 'gpt-5.6-luna')];
  let shown = null;
  vscode.window.showQuickPick = async (items) => { shown = items; return items[1]; };
  await cmds['arduinoAvr.selectModel']();
  assert.deepEqual(shown.map((i) => i.id), ['auto', 'gpt-5.6-luna']);
  assert.equal(config['ai.model'], 'gpt-5.6-luna');
  delete config['ai.model'];
});

// ------------------------------------------------------------ 1.4.0: kontroly, preklad, kalkulačka
const P = require('../preklad');
async function applyWsEdit(ed, we) {
  await ed.edit((eb) => { for (const o of we.ops) eb.replace(o.r, o.t); });
}

test('kontroly bez AI: vlnovky a rýchla oprava cez Ctrl+.', async () => {
  const ed = open('#include <avr/io.h>\n#include <avr/interrupt.h>\nuint8_t ms;\nISR(TIMER0_OVF_vect) { ms++; }\nint main(void) {\n    TCCR0B = (1 << CS01) | (1 << CS00);\n    TIMSK0 |= (1 << TOIE0);\n    sei();\n    while (1) { if (ms == 97) { } }\n}\n', 0, 0);
  L.open.forEach((f) => f(ed.document));
  const list = diags.get(ed.document.uri.fsPath);
  assert.deepEqual(list.map((d) => d.code), ['avr-volatile', 'avr-rovna-sa']);
  assert.equal(list[0].source, 'AVR');
  assert.deepEqual([list[1].range.start.line, list[1].range.start.character], [8, 23]);
  for (const d of list) {
    const acts = codeActions.provideCodeActions(ed.document, d.range, { diagnostics: [d] });
    const fix = acts.find((a) => a.edit);
    await applyWsEdit(ed, fix.edit);
    L.open.forEach((f) => f(ed.document));
    if (d === list[0]) assert.equal(diags.get(ed.document.uri.fsPath).length, 1);
    break;
  }
  const d2 = diags.get(ed.document.uri.fsPath)[0];
  await applyWsEdit(ed, codeActions.provideCodeActions(ed.document, d2.range, { diagnostics: [d2] }).find((a) => a.edit).edit);
  assert.match(ed.document.text, /volatile uint8_t ms;[\s\S]*if \(ms >= 97\)/);
  config.lint = false;
  L.open.forEach((f) => f(ed.document));
  assert.equal(diags.has(ed.document.uri.fsPath), false, 'vypnuté kontroly');
  delete config.lint;
});

const gcc = P.findAvrGcc();
test('Alt+Enter: oprava, ktorá sa nedá preložiť → druhé kolo s chybami', { skip: !gcc && 'bez avr-gcc' }, async () => {
  const user = '#include <avr/io.h>\n\nint main(void) {\n    DDRB |= (1 << PB5);\n    while (1) {\n        PORTB = PORTB ^ (1 << PB5);\n    }\n}\n';
  const broken = user.replace('PORTB = PORTB ^ (1 << PB5);', 'PINB = (1 << PB5)   // prepnúť');
  const good = user.replace('PORTB = PORTB ^ (1 << PB5);', 'PINB = (1 << PB5);   // prepnúť');
  lmModels = [Object.assign(fakeModel('auto', 'claude-fable-5.1'), { name: 'Auto' })];
  lmReply = ['```c\n' + broken + '```', '```c\n' + good + '```'];
  lmPrompts.length = 0; lmHistory.length = 0;
  const ed = open(user, 0, 0);
  await cmds['arduinoAvr.fixWithAI']();
  assert.equal(lmPrompts.length, 2);
  assert.match(lmPrompts[1], /does not compile[\s\S]*line 7: expected ';'/);
  assert.deepEqual(lmHistory[1], ['user', 'assistant', 'user']);
  assert.equal(ed.document.text, good);
});

test('Alt+Enter: ak sa nedá preložiť ani po druhom kole, kód ostane bez zmeny', { skip: !gcc && 'bez avr-gcc' }, async () => {
  const user = '#include <avr/io.h>\n\nint main(void) {\n    DDRB |= (1 << PB5);\n    while (1) {\n    }\n}\n';
  const broken = user.replace('DDRB |= (1 << PB5);', 'DDRB |= (1 << PB5)');
  lmReply = ['```c\n' + broken + '```', '```c\n' + broken + '```'];
  lmPrompts.length = 0;
  const ed = open(user, 0, 0);
  await cmds['arduinoAvr.fixWithAI']();
  assert.equal(lmPrompts.length, 2);
  assert.equal(ed.document.text, user);
  config['ai.compileCheck'] = false;                       // bez kontroly sa použije aj nepreložiteľná oprava
  lmReply = ['```c\n' + broken + '```'];
  await cmds['arduinoAvr.fixWithAI']();
  assert.equal(ed.document.text, broken);
  delete config['ai.compileCheck'];
});

test('Alt+Enter: chyby, ktoré boli už v pôvodnom kóde, opravu neblokujú; prompt dostane nálezy kontrol', { skip: !gcc && 'bez avr-gcc' }, async () => {
  const user = '#include <avr/io.h>\n#include <avr/interrupt.h>\nuint8_t f;\nISR(INT0_vect) { f = 1; }\nint main(void) {\n    nedefinovane();\n    sei();\n    while (1) { if (f) { } }\n}\n';
  const fixed = user.replace('uint8_t f;', 'volatile uint8_t f;');
  lmReply = ['```c\n' + fixed + '```'];
  lmPrompts.length = 0;
  const ed = open(user, 0, 0);
  await cmds['arduinoAvr.fixWithAI']();
  assert.match(lmPrompts[0], /Automatic checks[\s\S]*line 3: „f“ sa používa v prerušení/);
  assert.equal(lmPrompts.length, 1);
  assert.equal(ed.document.text, fixed);
});

test('kalkulačka časovača: CTC 1 ms vloží nastavenie, ISR, include a sei()', async () => {
  const ed = open('#include <avr/io.h>\n\nint main(void) {\n    DDRB |= (1 << PB5);\n    while (1) {\n    }\n}\n', 4, 4);
  vscode.window.showQuickPick = async (items, o) => pickers.shift()(items, o);
  pickers.push((items) => items.find((i) => i.mode === 'ctc'), () => '1 ms', (items) => items[0]);
  await cmds['arduinoAvr.timerWizard']();
  const t = ed.document.text;
  assert.match(t, /^#include <avr\/io\.h>\n#include <avr\/interrupt\.h>\n\nISR\(TIMER0_COMPA_vect\) \{/);
  assert.match(t, /    OCR0A = 249;\n    TIMSK0 \|= \(1 << OCIE0A\);.*\n    sei\(\);.*\n    while \(1\)/);
});

test('kalkulačka časovača: použitý časovač je na konci zoznamu s upozornením', async () => {
  const ed = open('#include <avr/io.h>\nint main(void) {\n    TCCR0B = (1 << CS01);\n    \n}\n', 3, 4);
  let shown;
  vscode.window.showQuickPick = async (items, o) => pickers.shift()(items, o);
  pickers.push((items) => items.find((i) => i.mode === 'pwm'), () => '1 kHz', (items) => { shown = items; return items[0]; });
  await cmds['arduinoAvr.timerWizard']();
  assert.deepEqual(shown.map((i) => i.o.timer), [1, 2, 0]);
  assert.match(shown[2].detail, /Timer0 už v kóde používaš/);
  assert.match(ed.document.text, /    ICR1 = 15999;\n/);
});

// ------------------------------------------------------------ 1.5.1: knižnica UART pri prvom použití
function newProject(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avr-uart-'));
  fs.writeFileSync(path.join(dir, 'platformio.ini'), '[env:uno]\nplatform = atmelavr\nboard = uno\n');
  fs.mkdirSync(path.join(dir, 'src'));
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); }
  return dir;
}
function openIn(dir, text, line, ch) {
  const ed = new Editor(new Doc(text, path.join(dir, 'src', 'main.c')));
  ed.selection = new Selection(line, ch, line, ch);
  vscode.window.activeTextEditor = ed;
  return ed;
}
const exists = (dir, f) => fs.existsSync(path.join(dir, f));
const MAIN = '#include <avr/io.h>\n\nint main(void) {\n    \n    while (1) {\n    }\n}';

test('prvé uart_send_string: knižnica do projektu, #include a uart_init', async () => {
  const dir = newProject();
  statuses.length = 0;
  const ed = openIn(dir, MAIN, 3, 4);
  await type(ed, 'uart_send_string("ahoj");');
  assert.ok(exists(dir, 'src/uart.c') && exists(dir, 'include/uart_arduino.h'));
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'uart.c'), 'utf8'), fs.readFileSync(path.join(__dirname, '..', 'templates', 'uart.c'), 'utf8'));
  assert.deepEqual(lines(ed).slice(0, 6), ['#include <avr/io.h>', '#include "uart_arduino.h"', '', 'int main(void) {',
    '    uart_init(9600);   ' + T.UART_AUTO_MARK, '    uart_send_string("ahoj");']);
  assert.match(fs.readFileSync(path.join(dir, 'platformio.ini'), 'utf8'), /monitor_speed = 9600/);
  assert.ok(statuses.some((m) => /pridané src\/uart\.c, include\/uart_arduino\.h/.test(m)));
  await type(ed, '\nuart_send(\'x\');');
  assert.equal(lines(ed).filter((l) => /uart_arduino\.h|uart_init/.test(l)).length, 2, 'druhýkrát nič nepridá');
});

test('projekt s vlastnou implementáciou UART: nič sa nepridá', async () => {
  const dir = newProject({ 'src/moj_uart.c': '#include "moj_uart.h"\nvoid uart_init(uint32_t baud) { }\nvoid uart_send(uint8_t c) { }\n',
    'include/moj_uart.h': 'void uart_init(uint32_t baud);\nvoid uart_send(uint8_t c);\n' });
  const ed = openIn(dir, MAIN.replace('<avr/io.h>', '<avr/io.h>\n#include "moj_uart.h"'), 4, 4);
  await type(ed, 'uart_send(\'x\');');
  assert.ok(!exists(dir, 'src/uart.c') && !exists(dir, 'include/uart_arduino.h'));
  assert.ok(!ed.document.text.includes('uart_arduino.h'));
  assert.ok(ed.document.text.includes('uart_init(9600);'), 'uart_init sa doplní aj tak');
});

test('hlavička už je (v src): doplní len uart.c; autoUartLibrary = false: nič', async () => {
  const dir = newProject({ 'src/uart_arduino.h': '#include <stdint.h>\nvoid uart_init(uint32_t baud);\n' });
  const ed = openIn(dir, MAIN.replace('<avr/io.h>', '<avr/io.h>\n#include "uart_arduino.h"'), 4, 4);
  await type(ed, 'uart_send(\'x\');');
  assert.ok(exists(dir, 'src/uart.c') && !exists(dir, 'include/uart_arduino.h'));
  const dir2 = newProject();
  config.autoUartLibrary = false;
  const ed2 = openIn(dir2, MAIN, 3, 4);
  await type(ed2, 'uart_send(\'x\');');
  assert.ok(!exists(dir2, 'src/uart.c') && !exists(dir2, 'include/uart_arduino.h'));
  delete config.autoUartLibrary;
});

test('uloženie súboru s uart_* (napr. vložený kód) doplní knižnicu', async () => {
  const dir = newProject();
  const ed = openIn(dir, MAIN.replace('    \n', '    uart_init(9600);\n    uart_send_string("x");\n'), 0, 0);
  L.save.forEach((f) => f(ed.document));
  assert.ok(exists(dir, 'src/uart.c') && exists(dir, 'include/uart_arduino.h'));
  const dir2 = newProject();
  const ed2 = openIn(dir2, MAIN, 0, 0);
  L.save.forEach((f) => f(ed2.document));
  assert.ok(!exists(dir2, 'src/uart.c'), 'bez uart_* nič');
});

test('Alt+Enter: kód s uart_* bez knižnice – doplní knižnicu aj #include', async () => {
  const dir = newProject();
  const user = '#include <avr/io.h>\n\nint main(void) {\n    uart_send_string("x");\n    while (1) {\n    }\n}\n';
  const fixed = '#include <avr/io.h>\n#include "uart_arduino.h"\n\nint main(void) {\n    uart_init(9600);   ' + T.UART_AUTO_MARK + '\n    uart_send_string("x");\n    while (1) {\n    }\n}\n';
  lmModels = [Object.assign(fakeModel('auto', 'claude-fable-5.1'), { name: 'Auto' })];
  lmReply = '```c\n' + fixed + '```';
  lmPrompts.length = 0;
  const ed = openIn(dir, user, 0, 0);
  await cmds['arduinoAvr.fixWithAI']();
  assert.ok(exists(dir, 'src/uart.c') && exists(dir, 'include/uart_arduino.h'));
  assert.ok(lmPrompts[0].includes('#include "uart_arduino.h"') && lmPrompts[0].includes('uart_send_string(const char *text)'), 'model dostal kód už s include a API knižnice');
  assert.equal(ed.document.text, fixed);
});

test('príkaz Zapnúť / vypnúť komentáre a písanie bez komentárov', async () => {
  delete config.comments;
  await cmds['arduinoAvr.toggleComments']();
  assert.equal(config.comments, false);
  config.mode = 'auto';
  const dir = newProject();
  const ed = openIn(dir, MAIN, 3, 4);
  await type(ed, 'attachInterrupt(digitalPinToInterrupt(2), stlac, FALLING);');
  await type(ed, '\nuart_send(\'x\');');
  assert.ok(!ed.document.text.includes('//'), ed.document.text);
  assert.ok(/ISR\(INT0_vect\)/.test(ed.document.text) && /uart_init\(9600\);/.test(ed.document.text), ed.document.text);
  await cmds['arduinoAvr.toggleComments']();
  assert.equal(config.comments, true);
});
