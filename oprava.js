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
  const hints = extra.hints && extra.hints.length
    ? `\nAutomatic checks already found these likely problems (verify each, fix the real ones):\n${extra.hints.map((h) => `- ${h}`).join('\n')}\n`
    : '';
  return `You fix a student's C program for the ATmega328P (Arduino Uno board, F_CPU 16 MHz, PlatformIO, avr-gcc + avr-libc, NO Arduino framework).
First work out what the program is meant to do from its code, comments, names and strings (they may be in Slovak).
Then return the corrected complete file "${fileName}".
${lib}${hints}
Fix everything that breaks the evident intent, for example:
- compile errors and warnings: missing #include, implicit int, misspelled registers, bits or ISR vector names;
- wrong bit operations: missing ~, missing parentheses as in REG &= ~(1 << a) | (1 << b), "=" that overwrites other bits, "&" vs "==" precedence;
- peripherals used but never set up: uart_init(...) before any uart_* call, DDR bits for outputs, pull-ups for buttons wired to GND, interrupt mask bits and sei();
- variables shared between an ISR and main must be volatile; read multi-byte shared variables atomically (cli/sei) when it matters;
- no slow work inside an ISR (UART strings, delays) – set a flag and do it in main;
- logic errors: actions meant to happen once that repeat on every loop pass (use a state/phase variable), exact == tests on fast-changing counters (use >=), integer overflow, wrong timer/prescaler math, wrong pin/port mapping;
- an ISR that restarts a running sequence on every (bouncing) button edge when the intent is one press = one sequence.

AVR facts: int and unsigned are 16-bit, long is 32-bit. A product such as x * 255 with a 10-bit ADC value exceeds 65535,
so it must be computed in 32 bits: keep (long)/(uint32_t) casts and UL suffixes; never replace them with 16-bit types.
_delay_ms needs a compile-time constant. Writing to PINx toggles the pin. Timer0 overflow with prescaler 64 = 1.024 ms.

Rules:
- Change as little as possible. Keep the author's structure, names, formatting, indentation, blank lines, comments and their language.
- Never "simplify" or rewrite code that is already correct.
- Do not add features, prints, explanations or comments about your changes. Do not reformat or reorder untouched lines.
- If the code is already correct, return it unchanged.
- Reply with ONLY the complete file in a single \`\`\`c code block and nothing else.

\`\`\`c
${code}
\`\`\``;
}

/** Druhé kolo: kód sa nedá preložiť – pošli chyby (čísla riadkov patria ku kódu v predchádzajúcej odpovedi). */
function buildRetryPrompt(errors) {
  const list = errors.slice(0, 15).map((e) => (e.line ? `line ${e.line}: ${e.msg}` : e.msg)).join('\n');
  return `Your corrected file does not compile with avr-gcc (-mmcu=atmega328p):
${list}

Fix these errors in your corrected file. Keep all your other changes and the same rules.
Reply with ONLY the complete file in a single \`\`\`c code block.`;
}

/** Použije zmeny (offsety v pôvodnom texte) a vráti nový text. */
function applyEdits(text, edits) {
  let out = text;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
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

// interné pomocné modely Copilotu (diktovanie, utility) – na opravu kódu sa nehodia
const INTERNAL = /^copilot-|dictation|utility|embedding/i;
const SMALL = /mini|nano|flash|haiku|lite|small/i;
const label = (mm) => `${mm.name || mm.id}${mm.family && mm.family !== mm.name ? ` (${mm.family})` : ''}`;

/** Modely vhodné na výber používateľom (bez interných), zoradené: Auto, veľké, malé. */
function usableModels(models) {
  const rank = (mm) => (mm.id === 'auto' ? 0 : SMALL.test(`${mm.family} ${mm.id} ${mm.name}`) ? 2 : 1);
  return (models || []).filter((mm) => !INTERNAL.test(`${mm.id} ${mm.family}`)).sort((x, y) => rank(x) - rank(y));
}

/**
 * Vyberie model. wanted = presné id, rodina alebo názov (bez ohľadu na veľkosť písmen), inak časť textu.
 * Vráti { model, fallback } – fallback = true, ak sa wanted nenašiel a použil sa predvolený.
 * Predvolený: "Auto" (Copilot vyberie najlepší), inak prvý veľký model, inak hocijaký.
 */
function pickModel(models, wanted) {
  if (!models || !models.length) return { model: null, fallback: false };
  const usable = usableModels(models);
  const pool = usable.length ? usable : models;
  if (wanted) {
    const w = wanted.toLowerCase();
    const eq = (mm) => [mm.id, mm.family, mm.name].some((x) => x && String(x).toLowerCase() === w);
    const has = (mm) => [mm.id, mm.family, mm.name].some((x) => x && String(x).toLowerCase().includes(w));
    const hit = models.find(eq) || pool.find(has) || models.find(has);
    if (hit) return { model: hit, fallback: false };
  }
  return { model: pool[0], fallback: !!wanted };
}

/** Riadky s 32-bit výpočtom (long, uint32_t, UL …) – model ich nesmie zúžiť. */
const WIDE = /\(\s*(?:unsigned\s+)?long\s*\)|\(\s*u?int32_t\s*\)|\b\d+[uU]?[lL]{1,2}\b|\buint32_t\b|\bint32_t\b/g;
const count = (t, re) => (t.match(re) || []).length;

/** Zmena riadku, ktorá je takmer vždy na škodu: zúženie 32-bit výpočtu alebo odstránenie volatile. */
function harmful(was, now) {
  return count(now, WIDE) < count(was, WIDE) || count(now, /\bvolatile\b/g) < count(was, /\bvolatile\b/g);
}

/**
 * Odfiltruje škodlivé zmeny. Úsek sa posudzuje po riadkoch: prázdne riadky ostanú ako v pôvodnom kóde
 * (model ich často zmaže), škodlivá zmena riadku (harmful) sa vynechá, ostatné zmeny sa ponechajú.
 * Ak sa počet neprázdnych riadkov v úseku zmenil, úsek sa prijme celý – okrem prípadu, že je škodlivý.
 * Vráti { edits, skipped } (skipped = počet vynechaných škodlivých zmien).
 */
function filterEdits(oldText, edits) {
  const kept = [];
  let skipped = 0;
  for (const e of edits) {
    const A = splitKeep(oldText.slice(e.start, e.end));
    const B = splitKeep(e.text);
    const A2 = A.filter((l) => l.trim() !== '');
    const B2 = B.filter((l) => l.trim() !== '');
    let text;
    if (A2.length === B2.length) {
      let k = 0;
      text = A.map((l) => {
        if (l.trim() === '') return l;                       // prázdny riadok ponechať
        const nb = B2[k++];
        const eolA = /\r?\n$/.exec(l);
        const now = eolA && !/\n$/.test(nb) ? nb + eolA[0] : nb;
        if (harmful(l, now)) { skipped++; return l; }
        return now;
      }).join('');
    } else if (harmful(A.join(''), e.text)) {
      skipped++;
      continue;
    } else {
      text = e.text;
    }
    if (text !== A.join('')) kept.push({ start: e.start, end: e.end, text });
  }
  return { edits: kept, skipped };
}

module.exports = { buildPrompt, buildRetryPrompt, applyEdits, extractCode, lineEdits, sanityCheck, pickModel, usableModels, filterEdits, label, splitKeep };
