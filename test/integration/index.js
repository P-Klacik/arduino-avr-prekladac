const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function typeText(s) {
  for (const ch of s) {
    await vscode.commands.executeCommand('type', { text: ch });
    await sleep(15);
  }
  await sleep(250);
}

exports.run = async function () {
  const out = { steps: [] };
  try {
    const ext = vscode.extensions.getExtension('local.arduino-avr-prekladac');
    out.found = !!ext;
    await ext.activate();
    out.active = ext.isActive;

    // 1) prázdny súbor: void setup() { -> kostra, príkazy, void loop() {
    let doc = await vscode.workspace.openTextDocument({ language: 'c', content: '' });
    let ed = await vscode.window.showTextDocument(doc);
    await typeText('void setup() {');
    await typeText('pinMode(13, OUTPUT);');
    await vscode.commands.executeCommand('type', { text: '\n' }); await sleep(100);
    await typeText('pinMode(2, INPUT_PULLUP);');
    out.steps.push({ name: 'setup', text: doc.getText() });
    // presun na koniec a napíš void loop() {
    const last = doc.lineCount - 1;
    ed.selection = new vscode.Selection(last, doc.lineAt(last).text.length, last, doc.lineAt(last).text.length);
    await vscode.commands.executeCommand('type', { text: '\n' }); await sleep(100);
    await typeText('void loop() {');
    await typeText('if (digitalRead(2) == LOW) {');
    await vscode.commands.executeCommand('type', { text: '\n' }); await sleep(100);
    await typeText('digitalWrite(13, HIGH);');
    await vscode.commands.executeCommand('type', { text: '\n' }); await sleep(100);
    await typeText('delay(250);');
    out.steps.push({ name: 'loop', text: doc.getText() });

    // 2) undo vráti pôvodný Arduino príkaz
    await vscode.commands.executeCommand('undo'); await sleep(200);
    out.steps.push({ name: 'undo', text: doc.getText() });

    // 3) kláves § zapne / vypne preklad (znak sa do kódu nevloží)
    doc = await vscode.workspace.openTextDocument({ language: 'c', content: '#include <avr/io.h>\nint main(void) {\n    \n}\n' });
    ed = await vscode.window.showTextDocument(doc);
    ed.selection = new vscode.Selection(2, 4, 2, 4);
    await typeText('§');
    out.modeAfterToggle = vscode.workspace.getConfiguration('arduinoAvr').get('mode');
    await typeText('digitalWrite(13, HIGH);');
    out.steps.push({ name: 'toggle-off', text: doc.getText() });
    await typeText('§');
    out.modeAfterToggle2 = vscode.workspace.getConfiguration('arduinoAvr').get('mode');

    // 3b) uart_init + monitor_speed pri prvom uart_send_string v PlatformIO projekte
    const os = require('os');
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'avr-int-'));
    fs.mkdirSync(path.join(proj, 'src'));
    fs.writeFileSync(path.join(proj, 'platformio.ini'), '[env:uno]\nplatform = atmelavr\nboard = uno\n');
    const mainC = path.join(proj, 'src', 'main.c');
    fs.writeFileSync(mainC, '#include <avr/io.h>\n#include "uart_arduino.h"\n\nint main(void) {\n    DDRB |= (1 << PB5);\n    \n    while (1) {\n    }\n}\n');
    doc = await vscode.workspace.openTextDocument(mainC);
    ed = await vscode.window.showTextDocument(doc);
    ed.selection = new vscode.Selection(5, 4, 5, 4);
    await typeText('uart_send_string("ahoj");');
    out.steps.push({ name: 'uart-init', text: doc.getText(), cursorLine: ed.selection.active.line });
    out.ini = fs.readFileSync(path.join(proj, 'platformio.ini'), 'utf8');
    out.uartFiles = ['src/uart.c', 'include/uart_arduino.h'].filter((f) => fs.existsSync(path.join(proj, f)));
    await vscode.commands.executeCommand('undo'); await sleep(200);
    out.steps.push({ name: 'uart-init-undo1', text: doc.getText() });
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor'); await sleep(200);

    // 3b2) uloženie súboru s uart_* v projekte bez knižnice -> doplní src/uart.c a include/uart_arduino.h
    const proj2 = fs.mkdtempSync(path.join(os.tmpdir(), 'avr-int2-'));
    fs.mkdirSync(path.join(proj2, 'src'));
    fs.writeFileSync(path.join(proj2, 'platformio.ini'), '[env:uno]\nplatform = atmelavr\nboard = uno\n');
    const main2 = path.join(proj2, 'src', 'main.c');
    fs.writeFileSync(main2, '#include <avr/io.h>\n#include "uart_arduino.h"\n\nint main(void) {\n    uart_init(9600);\n    uart_send_string("x");\n    while (1) {\n    }\n}\n');
    doc = await vscode.workspace.openTextDocument(main2);
    ed = await vscode.window.showTextDocument(doc);
    await ed.edit((eb) => eb.insert(new vscode.Position(doc.lineCount - 1, 0), '\n'));
    await doc.save(); await sleep(300);
    out.uartOnSave = ['src/uart.c', 'include/uart_arduino.h'].filter((f) => fs.existsSync(path.join(proj2, f)));
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor'); await sleep(200);

    // 3c) oprava cez Copilot: API existuje, príkaz je zaregistrovaný (v testovacom profile nie je Copilot prihlásený)
    out.lmApi = !!(vscode.lm && vscode.lm.selectChatModels);
    out.models = out.lmApi ? (await vscode.lm.selectChatModels({ vendor: 'copilot' })).map((m) => m.family) : null;
    out.commands = (await vscode.commands.getCommands(true)).filter((c) => c.startsWith('arduinoAvr.'));

    // 3d) kontroly bez AI: vlnovky a rýchla oprava
    doc = await vscode.workspace.openTextDocument({ language: 'c', content: '#include <avr/interrupt.h>\nuint16_t ms;\nISR(TIMER0_OVF_vect) { ms++; }\nint main(void) {\n    sei();\n    while (1) { if (ms == 977) { } }\n}\n' });
    await vscode.window.showTextDocument(doc);
    await sleep(800);
    const dg = vscode.languages.getDiagnostics(doc.uri).filter((d) => d.source === 'AVR');
    out.lint = dg.map((d) => `${d.range.start.line}:${d.code}`);
    const acts = await vscode.commands.executeCommand('vscode.executeCodeActionProvider', doc.uri, dg[0].range, vscode.CodeActionKind.QuickFix.value);
    out.lintFix = acts.map((x) => x.title);
    const fixAct = acts.find((x) => x.edit);
    if (fixAct) { await vscode.workspace.applyEdit(fixAct.edit); out.lintFixed = doc.getText().split('\n')[1]; }
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor'); await sleep(200);

    // 4) hover
    doc = await vscode.workspace.openTextDocument({ language: 'c', content: 'PORTB &= ~(1 << PB5);\n' });
    await vscode.window.showTextDocument(doc);
    const hovers = await vscode.commands.executeCommand('vscode.executeHoverProvider', doc.uri, new vscode.Position(0, 2));
    out.hover = hovers.map((h) => h.contents.map((c) => c.value || c).join('\n')).join('\n----\n');
  } catch (e) {
    out.error = String(e && e.stack || e);
  }
  fs.writeFileSync(path.join(__dirname, 'result.json'), JSON.stringify(out, null, 2));
};
