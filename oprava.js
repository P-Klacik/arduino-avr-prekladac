'use strict';
/*
 * oprava.js – oprava celého súboru jazykovým modelom (Copilot cez vscode.lm API).
 * Čisté funkcie (prompt, vytiahnutie kódu z odpovede, minimálne zmeny riadkov) nezávisia od VS Code.
 */

const UART_API = [
  'void uart_init(uint32_t baud);',
  'void uart_send(uint8_t data);',
  'uint8_t uart_receive(void);',
  'void uart_send_string(const char *text);',
].join('\n');

/** Text požiadavky pre model. */
function buildPrompt(code, fileName, extra = {}) {
  const lib = extra.hasUartLib ? `\nThe project has the UART library "uart_arduino.h" (src/uart.c):\n${UART_API}\n` : '';
  return `You fix a student's C program for the ATmega328P (Arduino Uno board, F_CPU 16 MHz, PlatformIO, avr-gcc + avr-libc, NO Arduino framework).
First work out what the program is meant to do from its code, comments, names and strings (they may be in Slovak).
Then return the corrected complete file "${fileName}".
${lib}
Fix everything that breaks the evident intent, for example:
- compile errors and warnings: missing #include, implicit int, misspelled registers, bits or ISR vector names;
- wrong bit operations: missing ~, missing parentheses as in REG &= ~(1 << a) | (1 << b), "=" that overwrites other bits, "&" vs "==" precedence;
- peripherals used but never set up: uart_init(...) before any uart_* call, DDR bits for outputs, pull-ups for buttons wired to GND, interrupt mask bits and sei();
- variables shared between an ISR and main must be volatile; read multi-byte shared variables atomically (cli/sei) when it matters;
- no slow work inside an ISR (UART strings, delays) – set a flag and do it in main;
- logic errors: actions meant to happen once that repeat on every loop pass, exact == tests on fast-changing counters, integer overflow, wrong timer/prescaler math, wrong pin/port mapping.

Rules:
- Change as little as possible. Keep the author's structure, names, formatting, indentation, comments and their language.
- Do not add features, prints, explanations or comments about your changes. Do not reformat or reorder untouched lines.
- If the code is already correct, return it unchanged.
- Reply with ONLY the complete file in a single \`\`\`c code block and nothing else.

\`\`\`c
${code}
\`\`\``;
}

/** Z odpovede modelu vytiahne kód (posledný blok ```...```). Bez bloku vráti null. */
function extractCode(reply) {
  const re = /```[\w+#-]*[ \t]*\r?\n([\s\S]*?)```/g;
  let m;
  let last = null;
  while ((m = re.exec(reply))) last = m[1];
  if (last === null) return null;
  return last.replace(/\r?\n$/, '');
}

/** Rozdelí text na riadky aj s koncom riadku (posledný môže byť bez neho). */
function splitKeep(text) {
  return text.match(/[^\n]*\n|[^\n]+$/g) || [];
}

/**
 * Minimálne zmeny medzi starým a novým textom po riadkoch (LCS).
 * Vráti [{ start, end, text }] – offsety v starom texte a nový text pre daný úsek (zoradené od začiatku).
 */
function lineEdits(oldText, newText) {
  const a = splitKeep(oldText);
  const b = splitKeep(newText);
  const n = a.length;
  const m = b.length;
  // dp[i][j] = dĺžka LCS a[i..], b[j..]
  const w = m + 1;
  const dp = new Int32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const offs = [0];
  for (const l of a) offs.push(offs[offs.length - 1] + l.length);
  const edits = [];
  let i = 0;
  let j = 0;
  let cur = null;
  const flush = () => { if (cur) { edits.push({ start: offs[cur.i0], end: offs[i], text: b.slice(cur.j0, j).join('') }); cur = null; } };
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { flush(); i++; j++; continue; }
    if (!cur) cur = { i0: i, j0: j };
    if (j < m && (i >= n || dp[i * w + j + 1] >= dp[(i + 1) * w + j])) j++;
    else i++;
  }
  flush();
  return edits;
}

/**
 * Poistka proti zničeniu kódu: odpoveď musí byť rozumne podobná pôvodnému súboru.
 * Vráti null (v poriadku) alebo dôvod odmietnutia.
 */
function sanityCheck(oldText, newText) {
  if (!newText || !newText.trim()) return 'prázdna odpoveď';
  const oldLines = oldText.split('\n').filter((l) => l.trim()).length;
  const newLines = newText.split('\n').filter((l) => l.trim()).length;
  if (oldLines >= 8 && newLines < oldLines * 0.6) return 'odpoveď je podozrivo krátka';
  if (/\bvoid\s+setup\s*\(|#\s*include\s*<Arduino\.h>/.test(newText) && !/\bvoid\s+setup\s*\(|#\s*include\s*<Arduino\.h>/.test(oldText)) {
    return 'odpoveď používa Arduino framework';
  }
  return null;
}

/** Vyberie model: podľa nastavenia (časť názvu/rodiny/id), inak rýchly „mini/flash/haiku“, inak prvý. */
function pickModel(models, wanted) {
  if (!models || !models.length) return null;
  const has = (mm, s) => [mm.family, mm.id, mm.name].some((x) => x && String(x).toLowerCase().includes(s));
  if (wanted) {
    const w = wanted.toLowerCase();
    const hit = models.find((mm) => has(mm, w));
    if (hit) return hit;
  }
  return models.find((mm) => /mini|flash|haiku|fast/i.test(`${mm.family} ${mm.id} ${mm.name}`)) || models[0];
}

module.exports = { buildPrompt, extractCode, lineEdits, sanityCheck, pickModel, splitKeep };
