'use strict';
/*
 * Arduino → AVR prekladač – VS Code rozšírenie.
 *
 * Režimy (nastavenie arduinoAvr.mode, prepínanie klávesom § alebo kliknutím na "AVR" v stavovom riadku):
 *   auto – po napísaní ";" (alebo "{", Enter) sa Arduino príkaz na riadku hneď prepíše na registre
 *   off  – nič sa neprekladá automaticky (ostáva nápoveda, Ctrl+. a príkazy)
 *
 * Pri prvom použití uart_send / uart_send_string / uart_receive doplní uart_init(9600); na začiatok main()
 * a monitor_speed = 9600 do platformio.ini.
 *
 * Alt+Enter: Copilot (vscode.lm) prejde celý súbor, opraví chyby a zmenené riadky potichu prepíše (Ctrl+Z vráti).
 * Aktualizácie: GitHub Releases (aktualizacia.js), kontrola pri spustení najviac raz za deň.
 */
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const T = require('./translator');
const R = require('./registers');
const O = require('./oprava');
const U = require('./aktualizacia');
const K = require('./kontrola');
const C = require('./casovac');
const P = require('./preklad');

const SECTION = 'arduinoAvr';
const ARDUINO_WORDS = new Set([
  'pinMode', 'digitalWrite', 'digitalRead', 'analogRead', 'analogWrite', 'delay', 'delayMicroseconds', 'millis',
  'attachInterrupt', 'detachInterrupt', 'digitalPinToInterrupt', 'interrupts', 'noInterrupts', 'Serial', 'begin', 'print',
  'println', 'write', 'read', 'available', 'attach', 'writeMicroseconds', 'bitSet', 'bitClear', 'bitRead', 'byte',
  'boolean', 'Servo', 'HIGH', 'LOW', 'OUTPUT', 'INPUT', 'INPUT_PULLUP', 'RISING', 'FALLING', 'CHANGE',
]);
const SETUP_LOOP_INFO = '**setup() / loop()** – v AVR C neexistujú. Píše sa:\n\n```c\nint main(void) {\n    // setup – raz\n    while (1) {\n        // loop – stále dokola\n    }\n}\n```';

let applying = false;
let statusItem;
let fixRunning = null;          // CancellationTokenSource bežiacej opravy
let extContext = null;
const promptedSpeed = new Set();

const cfg = () => vscode.workspace.getConfiguration(SECTION);
// staršie nastavenie "hint" (režim návrh bol odstránený) sa berie ako "auto"
const getMode = () => (cfg().get('mode', 'auto') === 'off' ? 'off' : 'auto');
const isTarget = (doc) => !!doc && cfg().get('languages', ['c', 'cpp', 'arduino']).includes(doc.languageId);
const eolOf = (doc) => (doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n');
const options = (doc) => ({
  text: doc.getText(),
  bitStyle: cfg().get('bitNames', 'P'),
  keepOriginal: cfg().get('keepOriginalAsComment', false),
  comments: comments(),
});
const comments = () => cfg().get('comments', true);

// ------------------------------------------------------------------ vkladanie #include / pomocných funkcií

function planFor(doc, needs) {
  if (!needs || !cfg().get('autoIncludes', true)) return null;
  return T.planInsertions(doc.getText(), needs, { comments: comments() });
}

async function insertPlan(editor, plan, closeUndo = true) {
  if (!plan) return;
  const doc = editor.document;
  const eol = eolOf(doc);
  let pos = new vscode.Position(plan.line, 0);
  let text = plan.lines.join(eol) + eol;
  if (plan.line >= doc.lineCount) {
    pos = doc.lineAt(doc.lineCount - 1).range.end;
    text = eol + plan.lines.join(eol);
  }
  await editor.edit((eb) => eb.insert(pos, text), { undoStopBefore: false, undoStopAfter: closeUndo });
}

// ------------------------------------------------------------------ knižnica UART

function findProjectRoot(file) {
  let dir = path.dirname(file);
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, 'platformio.ini'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

const UART_CALL_RE = /\buart_(?:init|send_string|send|receive)\s*\(/;
const UART_IMPL_RE = /\bvoid\s+uart_init\s*\([^;{)]*\)\s*\{/;

/** Čo z knižnice UART už projekt má: { header: uart_arduino.h niekde v src/include/lib, impl: definícia uart_init v .c }. */
function scanUart(root) {
  const found = { header: false, impl: false };
  const walk = (dir, depth) => {
    if (depth > 4 || (found.header && found.impl)) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name === 'uart_arduino.h') found.header = true;
      else if (/\.(c|cpp)$/i.test(e.name) && !found.impl) {
        try { if (UART_IMPL_RE.test(T.maskLiterals(fs.readFileSync(p, 'utf8')))) found.impl = true; } catch (_) { /* nečitateľný súbor */ }
      }
    }
  };
  for (const d of ['src', 'include', 'lib']) walk(path.join(root, d), 0);
  return found;
}

/** Skopíruje do projektu chýbajúce súbory knižnice UART (src/uart.c, include/uart_arduino.h). Vráti zoznam vytvorených. */
function createUartFiles(root, found = scanUart(root)) {
  const created = [];
  const todo = [];
  if (found.impl) return created;                           // projekt má vlastnú implementáciu UART – nič nepridávať
  if (!found.impl) todo.push(['uart.c', path.join(root, 'src', 'uart.c')]);
  if (!found.header) todo.push(['uart_arduino.h', path.join(root, 'include', 'uart_arduino.h')]);
  for (const [tpl, dest] of todo) {
    if (fs.existsSync(dest)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(__dirname, 'templates', tpl), dest);
    created.push(path.relative(root, dest).replace(/\\/g, '/'));
  }
  return created;
}

/**
 * Pri prvom použití uart_* (alebo #include "uart_arduino.h") doplní do PlatformIO projektu src/uart.c
 * a include/uart_arduino.h – len ak tam UART ešte nie je (inak by vznikli dvojité definície).
 */
function ensureUartLibrary(doc, text) {
  const none = { created: [], header: true };               // header: smie sa použiť #include "uart_arduino.h"
  if (!doc || doc.uri.scheme !== 'file') return none;
  const src = text !== undefined ? text : doc.getText();
  const masked = T.maskLiterals(src);
  if (!UART_CALL_RE.test(masked) && !/uart_arduino\.h/.test(src)) return none;
  if (UART_IMPL_RE.test(masked)) return { created: [], header: false };   // súbor sám definuje uart_init (napr. uart.c)
  const root = findProjectRoot(doc.uri.fsPath);
  if (!root) return none;
  const found = scanUart(root);
  if (found.impl) return { created: [], header: found.header };   // vlastná implementácia UART v projekte
  if (!cfg().get('autoUartLibrary', true)) return { created: [], header: found.header };
  let created = [];
  try { created = createUartFiles(root, found); } catch (err) { console.error('[arduino-avr] uart', err); return { created: [], header: found.header }; }
  if (created.length) vscode.window.setStatusBarMessage('AVR: do projektu pridané ' + created.join(', '), 5000);
  return { created, header: true };
}

// ------------------------------------------------------------------ uart_init + monitor_speed

function ensureMonitorSpeed(doc) {
  if (doc.uri.scheme !== 'file') return;
  const root = findProjectRoot(doc.uri.fsPath);
  if (!root) return;
  const ini = path.join(root, 'platformio.ini');
  const m = /\buart_init\s*\(\s*(\d+)\s*[uUlL]*\s*\)/.exec(T.maskLiterals(doc.getText()));
  const baud = m ? Number(m[1]) : 9600;
  let text;
  try { text = fs.readFileSync(ini, 'utf8'); } catch (_) { return; }
  const write = (next, msg) => {
    const open = (vscode.workspace.textDocuments || []).find((d) => d.uri && d.uri.fsPath === ini);
    if (open && open.isDirty) {
      vscode.window.showWarningMessage(`Nastav v platformio.ini monitor_speed = ${baud} (súbor má neuložené zmeny).`);
      return;
    }
    fs.writeFileSync(ini, next, 'utf8');
    vscode.window.setStatusBarMessage(msg, 4000);
  };
  const next = T.planMonitorSpeed(text, baud);
  if (next) { write(next, `AVR: do platformio.ini doplnené monitor_speed = ${baud}`); return; }
  // monitor_speed už je, ale iná rýchlosť ako v uart_init -> ponúknuť opravu (raz za reláciu)
  const cur = T.monitorSpeedOf(text);
  const key = `${ini}|${baud}`;
  if (cur === null || cur === baud || promptedSpeed.has(key)) return;
  promptedSpeed.add(key);
  vscode.window
    .showWarningMessage(`platformio.ini má monitor_speed = ${cur}, ale program používa uart_init(${baud}). Sériový monitor by ukazoval nezmysly.`, `Nastaviť ${baud}`)
    .then((a) => {
      if (!a) return;
      let t;
      try { t = fs.readFileSync(ini, 'utf8'); } catch (_) { return; }
      const fixed = T.planMonitorSpeed(t, baud, true);
      if (fixed) write(fixed, `AVR: monitor_speed = ${baud}`);
    });
}

/**
 * Pri prvom použití UART funkcie doplní do projektu knižnicu (src/uart.c, include/uart_arduino.h),
 * do súboru #include "uart_arduino.h" a uart_init(9600); do main() a monitor_speed do platformio.ini.
 */
async function ensureUartInit(editor, closeUndo = true) {   // vlastný krok Ctrl+Z
  const doc = editor.document;
  const text = doc.getText();
  const masked = T.maskLiterals(text);
  if (!UART_CALL_RE.test(masked)) return;
  const lib = ensureUartLibrary(doc, text);
  const inc = cfg().get('autoIncludes', true) && lib.header && !/#\s*include\s*["<]uart_arduino\.h[">]/.test(text)
    ? T.planInsertions(text, { includes: new Set(['uart']), helpers: [] }) : null;
  const plan = cfg().get('autoUartInit', true) ? T.planUartInit(text, 9600, { comments: comments() }) : null;
  if (inc || plan) {
    const eol = eolOf(doc);
    applying = true;
    try {
      await editor.edit((eb) => {
        if (inc) eb.insert(new vscode.Position(inc.line, 0), inc.lines.join(eol) + eol);
        if (plan) eb.insert(new vscode.Position(plan.line, 0), plan.text + eol);
      }, { undoStopBefore: true, undoStopAfter: closeUndo });
    } finally { applying = false; }
    vscode.window.setStatusBarMessage(`AVR: doplnené ${[inc && '#include "uart_arduino.h"', plan && 'uart_init(9600);'].filter(Boolean).join(' a ')}`, 4000);
  }
  if (cfg().get('autoUartInit', true)) ensureMonitorSpeed(editor.document);
}

/** Ak preklad vytvoril uart_init(...) (Serial.begin), odstráni skôr automaticky vložený uart_init(9600). */
async function dropAutoUartInit(editor, keepLine) {
  const idx = T.findAutoUartInit(editor.document.getText());
  if (idx < 0 || idx === keepLine) return;
  applying = true;
  try {
    await editor.edit((eb) => eb.delete(editor.document.lineAt(idx).rangeIncludingLineBreak), { undoStopBefore: false, undoStopAfter: true });
  } finally { applying = false; }
}

// ------------------------------------------------------------------ preklad riadku

async function translateLineAt(editor, lineNo) {
  const doc = editor.document;
  if (lineNo < 0 || lineNo >= doc.lineCount) return false;
  const line = doc.lineAt(lineNo);
  const res = T.translateLine(line.text, options(doc));
  if (!res) return false;
  const eol = eolOf(doc);
  const cur = editor.selection.active;
  const fromEnd = cur.line === lineNo ? line.text.length - cur.character : null;
  const plan = planFor(doc, res.needs);

  applying = true;
  try {
    let ok;
    if (res.lines.length === 0) {
      ok = await editor.edit((eb) => eb.delete(line.rangeIncludingLineBreak), { undoStopBefore: true, undoStopAfter: !plan });
    } else {
      ok = await editor.edit((eb) => eb.replace(line.range, res.lines.join(eol)), { undoStopBefore: true, undoStopAfter: !plan });
      if (ok && fromEnd !== null) {
        const last = lineNo + res.lines.length - 1;
        const len = editor.document.lineAt(last).text.length;
        const ch = res.lines.length === 1 ? Math.max(0, len - fromEnd) : len;
        editor.selection = new vscode.Selection(last, ch, last, ch);
      }
    }
    if (!ok) return false;
    // plán prepočítame na novom texte (riadky sa mohli posunúť)
    await insertPlan(editor, planFor(editor.document, res.needs));
  } finally {
    applying = false;
  }
  if (res.lines.some((l) => /\buart_init\s*\(/.test(l))) await dropAutoUartInit(editor);
  if (res.needs.includes.has('uart')) await ensureUartInit(editor);
  if (res.needs.includes.has('uart')) ensureUartLibrary(editor.document);
  return true;
}

/** Riadok napísaný priamo v AVR (napr. uart_send_string(...);) – nič sa neprekladá, len sa doplní uart_init. */
async function afterPlainLine(editor, lineNo) {
  const doc = editor.document;
  if (lineNo < 0 || lineNo >= doc.lineCount) return;
  if (/\buart_(?:send_string|send|receive|init)\s*\(/.test(T.maskLiterals(doc.lineAt(lineNo).text))) await ensureUartInit(editor);
}

// ------------------------------------------------------------------ setup() / loop() počas písania

async function handleBrace(editor, lineNo) {
  const doc = editor.document;
  if (lineNo >= doc.lineCount) return;
  const text = doc.lineAt(lineNo).text;
  if (cfg().get('convertSetupLoop', true)) {
    const eol = eolOf(doc);
    const unit = editor.options.insertSpaces === false ? '\t' : ' '.repeat(Number(editor.options.tabSize) || 4);
    let m = /^([ \t]*)void\s+setup\s*\(\s*(?:void)?\s*\)\s*\{\s*\}?\s*$/.exec(text);
    if (m && !/\bint\s+main\s*\(/.test(doc.getText())) {
      const ind = m[1];
      const lines = [`${ind}int main(void) {`, `${ind}${unit}`, '', `${ind}${unit}while (1) {`, `${ind}${unit}${unit}`, `${ind}${unit}}`, `${ind}}`];
      const needs = T.newNeeds();
      needs.includes.add('avr/io.h');
      const plan = planFor(doc, needs);
      applying = true;
      try {
        await editor.edit((eb) => eb.replace(doc.lineAt(lineNo).range, lines.join(eol)), { undoStopBefore: true, undoStopAfter: !plan });
        const c = (ind + unit).length;
        editor.selection = new vscode.Selection(lineNo + 1, c, lineNo + 1, c);
        await insertPlan(editor, planFor(editor.document, needs));
      } finally { applying = false; }
      vscode.window.setStatusBarMessage('AVR: setup() → int main(void), loop() → while (1)', 4000);
      return;
    }
    m = /^([ \t]*)void\s+loop\s*\(\s*(?:void)?\s*\)\s*\{\s*\}?\s*$/.exec(text);
    if (m) {
      let wl = -1;
      for (let i = 0; i < doc.lineCount; i++) {
        if (i !== lineNo && /^\s*while\s*\(\s*1\s*\)\s*\{\s*$/.test(doc.lineAt(i).text)) { wl = i; break; }
      }
      if (wl >= 0) {
        applying = true;
        try {
          await editor.edit((eb) => eb.delete(doc.lineAt(lineNo).rangeIncludingLineBreak), { undoStopBefore: true, undoStopAfter: true });
          if (wl > lineNo) wl--;
          const d = editor.document;
          const body = d.lineAt(wl + 1);
          if (body.text.trim() === '') {
            editor.selection = new vscode.Selection(wl + 1, body.text.length, wl + 1, body.text.length);
          } else {
            const ind = /^[ \t]*/.exec(d.lineAt(wl).text)[0] + unit;
            await editor.edit((eb) => eb.insert(d.lineAt(wl).range.end, eol + ind), { undoStopBefore: false, undoStopAfter: true });
            editor.selection = new vscode.Selection(wl + 1, ind.length, wl + 1, ind.length);
          }
          editor.revealRange(editor.selection);
        } finally { applying = false; }
        vscode.window.setStatusBarMessage('AVR: loop() = telo while (1) v main()', 4000);
        return;
      }
    }
  }
  await translateLineAt(editor, lineNo);
}

// ------------------------------------------------------------------ udalosti počas písania (režim auto)

async function toggleKeyPressed(editor, range) {
  applying = true;
  try {
    // zmaže napísaný znak § (bez samostatného kroku Ctrl+Z)
    await editor.edit((eb) => eb.delete(range), { undoStopBefore: false, undoStopAfter: false });
  } finally { applying = false; }
  await toggleMode();
}

function onDocumentChange(e) {
  if (applying || e.reason) return;
  const doc = e.document;
  if (!isTarget(doc) || e.contentChanges.length !== 1) return;
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document !== doc) return;
  const ch = e.contentChanges[0];
  const lineNo = ch.range.start.line;
  const key = cfg().get('toggleKey', '§');
  if (key && ch.text === key && ch.rangeLength === 0) {
    const start = ch.range.start;
    const range = new vscode.Range(start, new vscode.Position(start.line, start.character + key.length));
    setTimeout(() => { toggleKeyPressed(editor, range).catch((err) => console.error('[arduino-avr]', err)); }, 0);
    return;
  }
  if (getMode() !== 'auto') return;
  const translateOrUart = async () => {
    if (!(await translateLineAt(editor, lineNo))) await afterPlainLine(editor, lineNo);
  };
  let action = null;
  if (ch.text === ';' && ch.rangeLength === 0) action = translateOrUart;
  else if (/^(\r?\n[ \t]*)+$/.test(ch.text)) action = translateOrUart;
  else if (ch.text === '{' || ch.text === '{}') action = () => handleBrace(editor, lineNo);
  if (!action) return;
  // počkáme, kým VS Code dokončí vlastné úpravy (automatické zátvorky, odsadenie)
  setTimeout(() => {
    if (vscode.window.activeTextEditor !== editor || applying) return;
    action().catch((err) => console.error('[arduino-avr]', err));
  }, 0);
}

// ------------------------------------------------------------------ preklad celého súboru / výberu

async function translateFile() {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;
  const doc = editor.document;
  const eol = eolOf(doc);
  const sel = editor.selection;
  const opts = options(doc);
  applying = true;
  try {
    if (!sel.isEmpty) {
      const start = sel.start.line;
      const end = sel.end.character === 0 && sel.end.line > start ? sel.end.line - 1 : sel.end.line;
      const out = [];
      const needs = T.newNeeds();
      for (let i = start; i <= end; i++) {
        const r = T.translateLine(doc.lineAt(i).text, opts);
        if (r) { out.push(...r.lines); T.mergeNeeds(needs, r.needs); } else out.push(doc.lineAt(i).text);
      }
      const range = new vscode.Range(start, 0, end, doc.lineAt(end).text.length);
      const plan = planFor(doc, needs);
      await editor.edit((eb) => eb.replace(range, out.join(eol)), { undoStopBefore: true, undoStopAfter: !plan });
      await insertPlan(editor, planFor(editor.document, needs));
      applying = false;
      if (needs.includes.has('uart')) await ensureUartInit(editor);
      if (needs.includes.has('uart')) ensureUartLibrary(editor.document);
      return;
    }
    const r = T.translateDocument(doc.getText(), { ...opts, uartInit: cfg().get('autoUartInit', true) });
    if (r.text === doc.getText()) {
      vscode.window.setStatusBarMessage('AVR: v súbore nie je nič na preklad', 3000);
      return;
    }
    const all = new vscode.Range(0, 0, doc.lineCount - 1, doc.lineAt(doc.lineCount - 1).text.length);
    await editor.edit((eb) => eb.replace(all, r.text), { undoStopBefore: true, undoStopAfter: true });
    if (r.needs.includes.has('uart') && cfg().get('autoUartInit', true)) ensureMonitorSpeed(editor.document);
    if (r.needs.includes.has('uart')) ensureUartLibrary(editor.document);
  } finally {
    applying = false;
  }
}

// ------------------------------------------------------------------ nápoveda (hover)

const hoverProvider = {
  provideHover(doc, pos) {
    if (!cfg().get('hover', true)) return undefined;
    const range = doc.getWordRangeAtPosition(pos, /[A-Za-z_][A-Za-z0-9_]*/);
    if (!range) return undefined;
    const word = doc.getText(range);
    const line = doc.lineAt(pos.line).text;
    const md = new vscode.MarkdownString();
    let has = false;

    if (word === 'setup' || word === 'loop') { md.appendMarkdown(SETUP_LOOP_INFO); has = true; }
    if (ARDUINO_WORDS.has(word)) {
      const res = T.translateLine(line, options(doc));
      if (res && res.lines.length) {
        if (has) md.appendMarkdown('\n\n---\n\n');
        md.appendMarkdown('**Preklad na registre:**');
        md.appendCodeblock(res.lines.map((s) => s.trim()).join('\n'), 'c');
        has = true;
      }
    }
    const d = R.describe(word);
    if (d) {
      if (has) md.appendMarkdown('\n\n---\n\n');
      md.appendMarkdown(d);
      has = true;
      const ex = T.explainLine(line);
      if (ex) {
        md.appendMarkdown('\n\n**Tento riadok v Arduine:**');
        md.appendCodeblock(ex, 'cpp');
      }
    }
    return has ? new vscode.Hover(md, range) : undefined;
  },
};

// ------------------------------------------------------------------ rýchle opravy (Ctrl+.)

const codeActionProvider = {
  provideCodeActions(doc, range, context) {
    if (!isTarget(doc)) return [];
    const actions = lintActions(doc, context);
    const lineNo = range.start.line;
    if (T.translateLine(doc.lineAt(lineNo).text, options(doc))) {
      const a = new vscode.CodeAction('Preložiť riadok na AVR registre', vscode.CodeActionKind.QuickFix);
      a.command = { command: 'arduinoAvr.translateLine', title: 'Preložiť riadok', arguments: [lineNo] };
      a.isPreferred = true;
      actions.push(a);
    }
    if (/\bvoid\s+(setup|loop)\s*\(|\b(pinMode|digitalWrite|digitalRead|Serial\s*\.)/.test(doc.getText())) {
      const b = new vscode.CodeAction('Preložiť celý súbor Arduino → AVR', vscode.CodeActionKind.RefactorRewrite);
      b.command = { command: 'arduinoAvr.translateFile', title: 'Preložiť súbor' };
      actions.push(b);
    }
    return actions;
  },
};

// ------------------------------------------------------------------ oprava celého súboru cez Copilot (Alt+Enter)


async function copilotModels() {
  if (!vscode.lm || !vscode.lm.selectChatModels) return [];
  return (await vscode.lm.selectChatModels({ vendor: 'copilot' })) || [];
}

let warnedModel = '';
async function chooseModel() {
  const wanted = cfg().get('ai.model', '');
  const { model, fallback } = O.pickModel(await copilotModels(), wanted);
  if (model && fallback && warnedModel !== wanted) {
    warnedModel = wanted;
    vscode.window.showWarningMessage(`AVR oprava: model „${wanted}“ tvoj Copilot neponúka, použil som ${O.label(model)}.`, 'Vybrať model')
      .then((a) => { if (a) vscode.commands.executeCommand('arduinoAvr.selectModel'); });
  }
  return model;
}

/** Výber modelu zo zoznamu, ktorý Copilot naozaj ponúka (zapíše presné id do arduinoAvr.ai.model). */
async function selectModel() {
  const all = await copilotModels();
  const usable = O.usableModels(all);
  if (!usable.length) {
    vscode.window.showWarningMessage('AVR: Copilot neponúka žiadny model. Prihlás sa do GitHub Copilot vo VS Code.');
    return;
  }
  const cur = cfg().get('ai.model', '');
  const items = usable.map((mm) => ({
    label: O.label(mm),
    description: (mm.id === cur ? '✓ aktuálny  ' : '') + (mm.id === 'auto' ? 'Copilot vyberie najlepší model' : mm.id),
    id: mm.id,
  }));
  const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Model pre opravu kódu (Alt+Enter)' });
  if (!pick) return;
  await cfg().update('ai.model', pick.id, vscode.ConfigurationTarget.Global);
  warnedModel = '';
  vscode.window.setStatusBarMessage(`AVR: oprava bude používať ${pick.label}`, 3000);
}

/** Odpoveď modelu → zmeny riadkov s poistkami. Vráti { bad } alebo { edits, skipped, result }. */
function prepareFix(reply, ctx) {
  let fixed = O.extractCode(reply);
  if (fixed === null) fixed = ctx.base.replace(/\n$/, '');      // bez kódu v odpovedi ostanú aspoň isté opravy
  if (ctx.ui) {                                                  // model istú opravu nesmie zahodiť
    const again = T.planUartInit(fixed, 9600, { comments: comments() });
    if (again) { const ls = fixed.split('\n'); ls.splice(again.line, 0, again.text); fixed = ls.join('\n'); }
  }
  fixed = fixed.replace(/\r\n/g, '\n');
  if (/\r?\n$/.test(ctx.before)) fixed += '\n';
  if (ctx.eol === '\r\n') fixed = fixed.replace(/\n/g, '\r\n');
  const bad = O.sanityCheck(ctx.before, fixed);
  if (bad) return { bad };
  const { edits, skipped } = O.filterEdits(ctx.before, O.lineEdits(ctx.before, fixed));
  return { edits, skipped, result: O.applyEdits(ctx.before, edits) };
}

/** Chyby prekladu, ktoré oprava pridala (oproti pôvodnému kódu). null = kontrola sa nerobí / avr-gcc chýba. */
async function newCompileErrors(text, ctx) {
  if (!cfg().get('ai.compileCheck', true) || !ctx.compile) return null;
  const after = await P.syntaxCheck(text.replace(/\r\n/g, '\n'), ctx.compile);
  if (!after.tool) return null;
  if (!after.errors.length) return [];
  if (!ctx.beforeCheck) ctx.beforeCheck = await P.syntaxCheck(ctx.before.replace(/\r\n/g, '\n'), ctx.compile);
  return P.newErrors(ctx.beforeCheck.errors, after.errors);
}

async function askModel(model, messages, token) {
  const res = await model.sendRequest(messages, { justification: 'Oprava chýb v AVR C kóde (Arduino → AVR prekladač, Alt+Enter).' }, token);
  let reply = '';
  for await (const part of res.text) reply += part;
  return reply;
}

async function fixWithAI() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !isTarget(editor.document)) return;
  if (fixRunning) { fixRunning.cancel(); return; }      // druhé stlačenie počas behu = zrušiť
  const doc = editor.document;
  const before = doc.getText();
  if (!before.trim()) return;
  const version = doc.version;
  const cts = new vscode.CancellationTokenSource();
  fixRunning = cts;
  setBusy(true);
  try {
    const model = await chooseModel();
    if (!model) {
      vscode.window.showWarningMessage('AVR oprava: nenašiel som jazykový model Copilot. Prihlás sa do GitHub Copilot vo VS Code (ikona Copilot / Accounts).');
      return;
    }
    const lib = ensureUartLibrary(doc, before);
    let hasUartLib = /uart_arduino\.h/.test(before);
    const root = doc.uri.scheme === 'file' ? findProjectRoot(doc.uri.fsPath) : null;
    if (root && fs.existsSync(path.join(root, 'include', 'uart_arduino.h'))) hasUartLib = true;
    // 1) isté opravy bez modelu: chýbajúci uart_init (+ monitor_speed v platformio.ini)
    let base = before.replace(/\r\n/g, '\n');
    const ui = cfg().get('autoUartInit', true) ? T.planUartInit(base, 9600, { comments: comments() }) : null;
    if (ui) { const ls = base.split('\n'); ls.splice(ui.line, 0, ui.text); base = ls.join('\n'); }
    if (cfg().get('autoIncludes', true) && lib.header && UART_CALL_RE.test(T.maskLiterals(base))
        && !/#\s*include\s*["<]uart_arduino\.h[">]/.test(base)) {
      const inc = T.planInsertions(base, { includes: new Set(['uart']), helpers: [] });
      if (inc) { const ls = base.split('\n'); ls.splice(inc.line, 0, ...inc.lines); base = ls.join('\n'); }
    }
    const ctx = {
      before, base, ui: !!ui, eol: eolOf(doc),
      compile: doc.uri.scheme === 'file' ? { root, dir: path.dirname(doc.uri.fsPath), cpp: doc.languageId === 'cpp' } : null,
    };
    // 2) model opraví zvyšok (dostane aj nálezy kontrol bez AI)
    const hints = cfg().get('lint', true)
      ? K.lint(base).filter((d) => d.severity !== 'info').map((d) => `line ${base.slice(0, d.start).split('\n').length}: ${d.message}`) : [];
    const prompt = O.buildPrompt(base, path.basename(doc.fileName || 'main.c'), { hasUartLib, hints });
    const messages = [vscode.LanguageModelChatMessage.User(prompt)];
    const cancelled = () => cts.token.isCancellationRequested;
    let reply = await askModel(model, messages, cts.token);
    if (cancelled()) { vscode.window.setStatusBarMessage('AVR: oprava zrušená', 2000); return; }

    let fix = prepareFix(reply, ctx);
    if (fix.bad) { vscode.window.setStatusBarMessage(`AVR: oprava zahodená (${fix.bad})`, 4000); return; }
    const who = O.label(model);
    if (!fix.edits.length) { vscode.window.setStatusBarMessage(`AVR: bez zmien (${who})`, 3000); return; }

    // 3) kontrola prekladom; pri nových chybách druhé kolo, potom radšej nič
    let errs = await newCompileErrors(fix.result, ctx);
    if (errs && errs.length && !cancelled()) {
      const shown = fix.result.replace(/\r\n/g, '\n').replace(/\n$/, '');
      messages.push(vscode.LanguageModelChatMessage.Assistant('```c\n' + shown + '\n```'),
        vscode.LanguageModelChatMessage.User(O.buildRetryPrompt(errs)));
      reply = await askModel(model, messages, cts.token);
      if (cancelled()) { vscode.window.setStatusBarMessage('AVR: oprava zrušená', 2000); return; }
      fix = prepareFix(reply, ctx);
      if (fix.bad) { vscode.window.setStatusBarMessage(`AVR: oprava zahodená (${fix.bad})`, 4000); return; }
      errs = fix.edits.length ? await newCompileErrors(fix.result, ctx) : [];
    }
    if (cancelled()) { vscode.window.setStatusBarMessage('AVR: oprava zrušená', 2000); return; }
    if (errs && errs.length) {
      const e = errs[0];
      vscode.window.setStatusBarMessage(`AVR: oprava sa nedala preložiť – nepoužitá (${e.line ? `riadok ${e.line}: ` : ''}${e.msg.slice(0, 60)})`, 6000);
      return;
    }
    if (!fix.edits.length) { vscode.window.setStatusBarMessage(`AVR: bez zmien (${who})`, 3000); return; }
    if (doc.version !== version) { vscode.window.setStatusBarMessage('AVR: kód sa medzitým zmenil – stlač Alt+Enter znova', 4000); return; }

    applying = true;
    try {
      await editor.edit((eb) => {
        for (const e of fix.edits) eb.replace(new vscode.Range(doc.positionAt(e.start), doc.positionAt(e.end)), e.text);
      }, { undoStopBefore: true, undoStopAfter: true });
    } finally { applying = false; }
    if (UART_CALL_RE.test(T.maskLiterals(fix.result))) { ensureUartLibrary(doc); ensureMonitorSpeed(doc); }
    const notes = [who];
    if (errs) notes.push('preložené ✓');
    if (fix.skipped) notes.push(`${fix.skipped} riskantných zmien vynechaných`);
    vscode.window.setStatusBarMessage(`AVR: opravené ${fix.edits.length}× (${notes.join(', ')}) – Ctrl+Z vráti`, 4000);
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    if (vscode.LanguageModelError && err instanceof vscode.LanguageModelError && /NoPermissions/i.test(err.code || '')) {
      vscode.window.showWarningMessage('AVR oprava potrebuje povolenie používať Copilot – pri ďalšom Alt+Enter zvoľ Allow.');
    } else if (!cts.token.isCancellationRequested) {
      vscode.window.setStatusBarMessage('AVR: oprava zlyhala – ' + msg.slice(0, 80), 5000);
      console.error('[arduino-avr] oprava', err);
    }
  } finally {
    fixRunning = null;
    cts.dispose();
    setBusy(false);
  }
}

// ------------------------------------------------------------------ kontroly bez AI (vlnovky + Ctrl+.)

let lintDiags = null;
const lintFixes = new WeakMap();
const lintTimers = new Map();

function lintDoc(doc) {
  if (!lintDiags || !doc) return;
  if (!isTarget(doc) || !cfg().get('lint', true)) { lintDiags.delete(doc.uri); return; }
  const text = doc.getText();
  const version = doc.version;
  lintDiags.set(doc.uri, K.lint(text, { comments: comments() }).map((d) => {
    const sev = { error: vscode.DiagnosticSeverity.Error, info: vscode.DiagnosticSeverity.Information }[d.severity]
      ?? vscode.DiagnosticSeverity.Warning;
    const dg = new vscode.Diagnostic(new vscode.Range(doc.positionAt(d.start), doc.positionAt(d.end)), d.message, sev);
    dg.source = 'AVR';
    dg.code = d.code;
    if (d.fixes && d.fixes.length) lintFixes.set(dg, { fixes: d.fixes, version });
    return dg;
  }));
}

function scheduleLint(doc) {
  const key = doc.uri.toString();
  clearTimeout(lintTimers.get(key));
  lintTimers.set(key, setTimeout(() => { lintTimers.delete(key); lintDoc(doc); }, 400));
}

function lintActions(doc, context) {
  const out = [];
  for (const d of (context && context.diagnostics) || []) {
    const f = lintFixes.get(d);
    if (!f || f.version !== doc.version) continue;
    f.fixes.forEach((fx, i) => {
      const a = new vscode.CodeAction(fx.title, vscode.CodeActionKind.QuickFix);
      a.edit = new vscode.WorkspaceEdit();
      for (const e of fx.edits) {
        a.edit.replace(doc.uri, new vscode.Range(doc.positionAt(e.start), doc.positionAt(e.end)), e.text.replace(/\n/g, eolOf(doc)));
      }
      a.diagnostics = [d];
      a.isPreferred = i === 0;
      out.push(a);
    });
  }
  return out;
}

// ------------------------------------------------------------------ kalkulačka časovača

async function timerWizard() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !isTarget(editor.document)) { vscode.window.showWarningMessage('Otvor najprv .c súbor a daj kurzor tam, kam sa má nastavenie vložiť.'); return; }
  const doc = editor.document;
  const kind = await vscode.window.showQuickPick([
    { label: '$(watch) Prerušenie každých …', description: 'CTC – napr. 1 ms, 10 ms, 0,5 s', mode: 'ctc' },
    { label: '$(pulse) PWM s frekvenciou …', description: 'napr. 1 kHz, 50 Hz (servo)', mode: 'pwm' },
  ], { placeHolder: 'Kalkulačka časovača – čo potrebuješ?' });
  if (!kind) return;
  const root = doc.uri.scheme === 'file' ? findProjectRoot(doc.uri.fsPath) : null;
  const fcpu = P.projectInfo(root).fcpu;
  const bare = kind.mode === 'ctc' ? 'ms' : 'Hz';
  const input = await vscode.window.showInputBox({
    prompt: kind.mode === 'ctc' ? 'Ako často má prísť prerušenie? (napr. 1 ms, 250 us, 0,5 s, 100 Hz)' : 'Frekvencia PWM (napr. 1 kHz, 50 Hz, 20 ms)',
    value: kind.mode === 'ctc' ? '1 ms' : '1 kHz',
    validateInput: (v) => (C.parse(v, bare) ? null : 'Zadaj číslo s jednotkou: s, ms, us, Hz, kHz'),
  });
  if (!input) return;
  const v = C.parse(input, bare);
  const options = kind.mode === 'ctc' ? C.ctcOptions(v.period, fcpu) : C.pwmOptions(v.freq, fcpu);
  if (!options.length) {
    vscode.window.showWarningMessage(kind.mode === 'ctc' && v.period > C.ctcMax(fcpu)
      ? `Najdlhší čas jedného prerušenia je ${C.fmtTime(C.ctcMax(fcpu))} (Timer1). Nastav kratší, napr. 1 ms alebo 10 ms, a v prerušení počítaj.`
      : 'Taký krátky čas časovač nezvládne – skús dlhší.');
    return;
  }
  const used = C.usedTimers(doc.getText());
  const items = options.map((o) => ({
    ...C.describe(o),
    detail: used.includes(o.timer) ? `⚠ Timer${o.timer} už v kóde používaš – toto nastavenie ho prepíše` : undefined,
    o,
  })).sort((a, b) => used.includes(a.o.timer) - used.includes(b.o.timer));
  const what = kind.mode === 'ctc' ? `každých ${C.fmtTime(v.period)}` : C.fmtFreq(v.freq);
  const pick = await vscode.window.showQuickPick(items, { placeHolder: `${what} pri F_CPU ${fcpu / 1e6} MHz – vyber časovač` });
  if (!pick) return;
  const unit = editor.options.insertSpaces === false ? '\t' : ' '.repeat(Number(editor.options.tabSize) || 4);
  const plan = C.planInsert(doc.getText(), editor.selection.active.line, pick.o, unit, { comments: comments() });
  const eol = eolOf(doc);
  applying = true;
  try {
    await editor.edit((eb) => {
      for (const p of plan) eb.insert(new vscode.Position(p.line, 0), (p.text + '\n').replace(/\n/g, eol));
    }, { undoStopBefore: true, undoStopAfter: true });
  } finally { applying = false; }
  vscode.window.setStatusBarMessage(`AVR: vložené nastavenie Timer${pick.o.timer} (${what})`, 3000);
}

// ------------------------------------------------------------------ aktualizácie z GitHubu

async function checkUpdates(manual) {
  const cur = extContext && extContext.extension ? extContext.extension.packageJSON.version : null;
  if (!cur) return;
  let rel;
  try { rel = await U.latestRelease(); } catch (err) {
    if (manual) vscode.window.showWarningMessage('AVR: kontrola aktualizácií zlyhala – ' + err.message);
    return;
  }
  if (!rel || U.compareVersions(rel.version, cur) <= 0) {
    if (manual) vscode.window.showInformationMessage(`AVR prekladač ${cur} je najnovší.`);
    return;
  }
  const a = await vscode.window.showInformationMessage(`AVR prekladač: je dostupná verzia ${rel.version} (máš ${cur}).`, 'Aktualizovať');
  if (a !== 'Aktualizovať') return;
  try {
    const dest = path.join(require('os').tmpdir(), `arduino-avr-prekladac-${rel.version}.vsix`);
    await U.download(rel.url, dest);
    await vscode.commands.executeCommand('workbench.extensions.installExtension', vscode.Uri.file(dest));
    const r = await vscode.window.showInformationMessage(`AVR prekladač ${rel.version} nainštalovaný.`, 'Reload Window');
    if (r) vscode.commands.executeCommand('workbench.action.reloadWindow');
  } catch (err) {
    vscode.window.showWarningMessage('AVR: aktualizácia zlyhala – ' + err.message);
  }
}

function autoCheckUpdates(context) {
  if (!cfg().get('checkUpdates', true) || !context.globalState) return;
  const last = context.globalState.get('lastUpdateCheck', 0);
  if (Date.now() - last < 24 * 3600 * 1000) return;
  context.globalState.update('lastUpdateCheck', Date.now());
  setTimeout(() => { checkUpdates(false).catch(() => {}); }, 8000);
}

// ------------------------------------------------------------------ stavový riadok

const MODE_LABEL = { auto: 'zapnutý', off: 'vypnutý' };
const MODE_ICON = { auto: '$(sync)', off: '$(circle-slash)' };

let busy = false;
function setBusy(v) { busy = v; updateStatus(); }

function updateStatus() {
  const ed = vscode.window.activeTextEditor;
  if (!cfg().get('statusBar', true) || !ed || !isTarget(ed.document)) { statusItem.hide(); return; }
  const m = getMode();
  const key = cfg().get('toggleKey', '§');
  statusItem.text = busy ? '$(loading~spin) AVR' : `${MODE_ICON[m]} AVR`;
  statusItem.tooltip = `Arduino → AVR prekladač: ${MODE_LABEL[m]}\nZapneš / vypneš ${key ? 'klávesom ' + key + ' alebo ' : ''}kliknutím sem.`;
  statusItem.show();
}

async function toggleMode() {
  const next = getMode() === 'auto' ? 'off' : 'auto';
  await cfg().update('mode', next, vscode.ConfigurationTarget.Global);
  updateStatus();
  vscode.window.setStatusBarMessage(`AVR prekladač: ${MODE_LABEL[next]}`, 2500);
}

async function toggleComments() {
  const next = !comments();
  await cfg().update('comments', next, vscode.ConfigurationTarget.Global);
  vscode.window.setStatusBarMessage(`AVR: komentáre v generovanom kóde ${next ? 'zapnuté' : 'vypnuté'}`, 3000);
}

// ------------------------------------------------------------------ aktivácia

function activate(context) {
  extContext = context;
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 10);
  statusItem.command = 'arduinoAvr.toggle';

  const selector = ['c', 'cpp', 'arduino'].map((language) => ({ language }));

  context.subscriptions.push(
    statusItem,
    vscode.workspace.onDidChangeTextDocument(onDocumentChange),
    vscode.window.onDidChangeActiveTextEditor(updateStatus),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(SECTION)) { updateStatus(); vscode.workspace.textDocuments.forEach(lintDoc); }
    }),
    lintDiags = vscode.languages.createDiagnosticCollection('avr'),
    vscode.workspace.onDidChangeTextDocument((e) => { if (isTarget(e.document)) scheduleLint(e.document); }),
    vscode.workspace.onDidOpenTextDocument(lintDoc),
    vscode.workspace.onDidSaveTextDocument((d) => { if (isTarget(d)) ensureUartLibrary(d); }),
    vscode.workspace.onDidCloseTextDocument((d) => lintDiags.delete(d.uri)),
    vscode.languages.registerHoverProvider(selector, hoverProvider),
    vscode.languages.registerCodeActionsProvider(selector, codeActionProvider, {
      providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, vscode.CodeActionKind.RefactorRewrite],
    }),
    vscode.commands.registerCommand('arduinoAvr.translateLine', async (lineNo) => {
      const ed = vscode.window.activeTextEditor;
      if (!ed) return;
      const ok = await translateLineAt(ed, typeof lineNo === 'number' ? lineNo : ed.selection.active.line);
      if (!ok) vscode.window.setStatusBarMessage('AVR: na riadku nie je nič na preklad', 2500);
    }),
    vscode.commands.registerCommand('arduinoAvr.translateFile', translateFile),
    vscode.commands.registerCommand('arduinoAvr.toggle', toggleMode),
    vscode.commands.registerCommand('arduinoAvr.toggleComments', toggleComments),
    vscode.commands.registerCommand('arduinoAvr.fixWithAI', fixWithAI),
    vscode.commands.registerCommand('arduinoAvr.selectModel', selectModel),
    vscode.commands.registerCommand('arduinoAvr.timerWizard', timerWizard),
    vscode.commands.registerCommand('arduinoAvr.checkUpdates', () => checkUpdates(true)),
    vscode.commands.registerCommand('arduinoAvr.createUartLibrary', () => {
      const ed = vscode.window.activeTextEditor;
      const base = ed && ed.document.uri.scheme === 'file' ? findProjectRoot(ed.document.uri.fsPath) : null;
      const ws = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
      const root = base || (ws && ws.uri.fsPath);
      if (!root) { vscode.window.showWarningMessage('Otvor najprv súbor z PlatformIO projektu.'); return; }
      const c = createUartFiles(root);
      vscode.window.showInformationMessage(c.length ? 'Vytvorené: ' + c.join(', ') : 'Knižnica UART už v projekte existuje.');
    }),
  );
  updateStatus();
  vscode.workspace.textDocuments.forEach(lintDoc);
  autoCheckUpdates(context);
}

function deactivate() {}

module.exports = { activate, deactivate };
