'use strict';
// Kontroly AVR C kódu bez AI – typické chyby z cvičení (vlnovky, Ctrl+. ponúkne opravu).
// Čisté funkcie bez vscode: lint(text) -> [{ start, end, code, severity, message, fixes: [{ title, edits }] }]
// severity: 'error' (takmer isto chyba), 'warning' (pravdepodobne chyba), 'info' (tip).
const T = require('./translator');

// ------------------------------------------------------------------ pomocné funkcie nad textom

/** Komentáre a reťazce nahradí medzerami (dĺžka a nové riadky ostanú, úvodzovky ostanú), aby sa v nich nič nehľadalo. */
function blank(text) {
  const out = text.split('');
  const n = text.length;
  const clear = (i) => { if (out[i] !== '\n' && out[i] !== '\r') out[i] = ' '; };
  let i = 0;
  while (i < n) {
    const c = text[i], d = text[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && text[i] !== '\n') clear(i++);
    } else if (c === '/' && d === '*') {
      clear(i++); clear(i++);
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) clear(i++);
      if (i < n) { clear(i++); clear(i++); }
    } else if (c === '"' || c === "'") {
      i++;
      while (i < n && text[i] !== c && text[i] !== '\n') {
        if (text[i] === '\\') clear(i++);
        if (i < n) clear(i++);
      }
      if (i < n && text[i] === c) i++;
    } else {
      i++;
    }
  }
  return out.join('');
}

/** Index zodpovedajúcej zatváracej zátvorky (b[open] je '(' / '{' / '['), alebo -1. */
function match(b, open) {
  const o = b[open], c = { '(': ')', '{': '}', '[': ']' }[o];
  let d = 0;
  for (let i = open; i < b.length; i++) {
    if (b[i] === o) d++;
    else if (b[i] === c && --d === 0) return i;
  }
  return -1;
}

/** Funkcie na najvyššej úrovni: { name, isr (vektor alebo null), head, open, close } (offsety zátvoriek). */
function functions(b) {
  const res = [];
  let depth = 0, stmtStart = 0;
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c === '{') {
      if (depth === 0) {
        const head = b.slice(stmtStart, i);
        if (/\)\s*$/.test(head)) {
          const j = match(b, i);
          const close = j < 0 ? b.length - 1 : j;
          const isr = /\bISR\s*\(\s*(\w+)/.exec(head);
          const nm = /(\w+)\s*\([^()]*\)\s*$/.exec(head);
          res.push({ name: isr ? 'ISR' : nm && nm[1], isr: isr ? isr[1] : null,
            head: stmtStart + head.search(/\S/), open: i, close });
          i = close;
          stmtStart = close + 1;
          continue;
        }
      }
      depth++;
    } else if (c === '}') {
      depth = Math.max(0, depth - 1);
      if (depth === 0) stmtStart = i + 1;
    } else if (c === ';' && depth === 0) {
      stmtStart = i + 1;
    } else if (c === '\n' && depth === 0 && /^\s*#/.test(b.slice(stmtStart, i))) {
      stmtStart = i + 1;                                    // riadok preprocesora (#include, #define)
    }
  }
  return res;
}

const TYPE = String.raw`(?:u?int(?:8|16|32|64)_t|unsigned|signed|int|char|long|short|bool|float|double|byte)`;
const DECL = new RegExp(String.raw`^([ \t]*)((?:(?:static|volatile|const|extern|register)\s+)*)(${TYPE}(?:\s+${TYPE})*)\s+([^;{}]*);`, 'gm');
const FOR_DECL = new RegExp(String.raw`\bfor\s*\(\s*()()(${TYPE}(?:\s+${TYPE})*)\s+([^;]*);`, 'g');

/**
 * Deklarácie premenných: { name, type, volatile, constant, init, nameStart, typeStart, typeEnd, declStart, declEnd, fn }.
 * fn = funkcia, v ktorej je deklarácia (null = globálna).
 */
function declarations(b, fns) {
  const fnAt = (o) => fns.find((f) => o > f.open && o < f.close) || null;
  const res = [];
  for (const re of [DECL, FOR_DECL]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(b))) {
      const quals = m[2];
      const body = m[4];
      if (/^\s*\**\s*\w+\s*\(/.test(body)) continue;     // prototyp / definícia funkcie
      if (/\{/.test(body.split('=')[0])) continue;
      const typeStart = m.index + m[0].indexOf(m[3], m[1].length + quals.length);
      const pos = m.index + m[0].length - 1 - body.length;
      let depth = 0, itemStart = 0;
      const items = [];
      for (let k = 0; k <= body.length; k++) {
        const ch = body[k];
        if (ch === '{' || ch === '(' || ch === '[') depth++;
        else if (ch === '}' || ch === ')' || ch === ']') depth--;
        if ((ch === ',' && depth === 0) || k === body.length) { items.push([itemStart, body.slice(itemStart, k)]); itemStart = k + 1; }
      }
      for (const [s, it] of items) {
        const nm = /^(\s*\**\s*)([A-Za-z_]\w*)/.exec(it);
        if (!nm) continue;
        const inFor = re === FOR_DECL;
        res.push({ name: nm[2], type: m[3].replace(/\s+/g, ' '), volatile: /\bvolatile\b/.test(quals), constant: /\bconst\b/.test(quals),
          init: /=/.test(it), nameStart: pos + s + nm[1].length, typeStart, typeEnd: typeStart + m[3].length, inFor,
          declStart: inFor ? typeStart : m.index + m[1].length, declEnd: m.index + m[0].length, fn: fnAt(m.index) });
      }
    }
  }
  return res;
}
/** Kompatibilita: len globálne premenné. */
const globals = (b, fns) => declarations(b, fns).filter((d) => !d.fn);

/** Rozsah typu: { bits, max } alebo null (float, neznámy). */
function typeRange(type) {
  const t = type.replace(/\b(static|volatile|const|register)\b/g, '').trim();
  if (/^(uint8_t|unsigned char|byte|bool)$/.test(t)) return { bits: 8, max: 255 };
  if (/^(int8_t|char|signed char)$/.test(t)) return { bits: 8, max: 127 };
  if (/^(uint16_t|unsigned|unsigned int|unsigned short|unsigned short int)$/.test(t)) return { bits: 16, max: 65535 };
  if (/^(int16_t|int|short|short int|signed|signed int)$/.test(t)) return { bits: 16, max: 32767 };
  if (/^(uint32_t|unsigned long|unsigned long int)$/.test(t)) return { bits: 32, max: 4294967295 };
  if (/^(int32_t|long|long int|signed long)$/.test(t)) return { bits: 32, max: 2147483647 };
  return null;
}

/** Hodnota celočíselnej konštanty (123, 0x1F, 0b101, 10UL) alebo null. */
function intValue(s) {
  const m = /^\s*(0[xX][0-9a-fA-F]+|0[bB][01]+|\d+)[uUlL]*\s*$/.exec(s);
  if (!m) return null;
  const v = m[1];
  if (/^0[bB]/.test(v)) return parseInt(v.slice(2), 2);
  return Number(v);
}

const word = (name) => new RegExp(String.raw`\b${name}\b`);
/** Offset posledného výskytu regexu (bez príznaku g) v reťazci, alebo -1. */
const lastMatch = (str, re) => { let last = -1; const g = new RegExp(re.source, 'g'); let m; while ((m = g.exec(str))) last = m.index; return last; };
/** Je na riadku s offsetom o len tento príkaz (regex na orezaný riadok)? */
const ownLine = (b, o, re) => re.test(b.slice(lineStart(b, o), lineEnd(b, o)).trim());
const lineStart = (t, o) => t.lastIndexOf('\n', o - 1) + 1;
const lineEnd = (t, o) => { const i = t.indexOf('\n', o); return i < 0 ? t.length : i; };
const indentAt = (t, o) => /^[ \t]*/.exec(t.slice(lineStart(t, o)))[0];
/** Úprava: vloží riadok pred riadok s offsetom o (s jeho odsadením, ak indent nie je zadaný). */
const insertLine = (t, o, line, indent) => ({ start: lineStart(t, o), end: lineStart(t, o), text: `${indent !== undefined ? indent : indentAt(t, o)}${line}\n` });
/** Úprava: vloží riadok za riadok s offsetom o (s jeho odsadením). */
const insertAfter = (t, o, line) => { const e = lineEnd(t, o); return { start: e, end: e, text: `\n${indentAt(t, o)}${line}` }; };

// ------------------------------------------------------------------ tabuľky ATmega328P

const VECTORS = ['INT0_vect', 'INT1_vect', 'PCINT0_vect', 'PCINT1_vect', 'PCINT2_vect', 'WDT_vect', 'TIMER2_COMPA_vect',
  'TIMER2_COMPB_vect', 'TIMER2_OVF_vect', 'TIMER1_CAPT_vect', 'TIMER1_COMPA_vect', 'TIMER1_COMPB_vect', 'TIMER1_OVF_vect',
  'TIMER0_COMPA_vect', 'TIMER0_COMPB_vect', 'TIMER0_OVF_vect', 'SPI_STC_vect', 'USART_RX_vect', 'USART_UDRE_vect',
  'USART_TX_vect', 'ADC_vect', 'EE_READY_vect', 'ANALOG_COMP_vect', 'TWI_vect', 'SPM_READY_vect', 'BADISR_vect'];
const VECTOR_ALIAS = { USART0_RX_vect: 1, USART0_TX_vect: 1, USART0_UDRE_vect: 1, SIG_OVERFLOW0: 1 };

/** Povoľovací bit → { reg, vector }. */
const ENABLE = {
  TOIE0: ['TIMSK0', 'TIMER0_OVF_vect'], OCIE0A: ['TIMSK0', 'TIMER0_COMPA_vect'], OCIE0B: ['TIMSK0', 'TIMER0_COMPB_vect'],
  TOIE1: ['TIMSK1', 'TIMER1_OVF_vect'], OCIE1A: ['TIMSK1', 'TIMER1_COMPA_vect'], OCIE1B: ['TIMSK1', 'TIMER1_COMPB_vect'],
  ICIE1: ['TIMSK1', 'TIMER1_CAPT_vect'],
  TOIE2: ['TIMSK2', 'TIMER2_OVF_vect'], OCIE2A: ['TIMSK2', 'TIMER2_COMPA_vect'], OCIE2B: ['TIMSK2', 'TIMER2_COMPB_vect'],
  INT0: ['EIMSK', 'INT0_vect'], INT1: ['EIMSK', 'INT1_vect'],
  PCIE0: ['PCICR', 'PCINT0_vect'], PCIE1: ['PCICR', 'PCINT1_vect'], PCIE2: ['PCICR', 'PCINT2_vect'],
  ADIE: ['ADCSRA', 'ADC_vect'], RXCIE0: ['UCSR0B', 'USART_RX_vect'], TXCIE0: ['UCSR0B', 'USART_TX_vect'],
  UDRIE0: ['UCSR0B', 'USART_UDRE_vect'], SPIE: ['SPCR', 'SPI_STC_vect'], TWIE: ['TWCR', 'TWI_vect'],
  WDIE: ['WDTCSR', 'WDT_vect'], ACIE: ['ACSR', 'ANALOG_COMP_vect'], ERIE: ['EECR', 'EE_READY_vect'],
};
const VECTOR_ENABLE = Object.fromEntries(Object.entries(ENABLE).map(([bit, [reg, vec]]) => [vec, [reg, bit]]));
/** Výstup PWM: COMnx → pin. */
const PWM_PIN = { COM0A: ['D', 6], COM0B: ['D', 5], COM1A: ['B', 1], COM1B: ['B', 2], COM2A: ['B', 3], COM2B: ['D', 3] };
/** Arduino pin → [port, bit]. */
const arduinoPin = (n) => (n <= 7 ? ['D', n] : n <= 13 ? ['B', n - 8] : n <= 19 ? ['C', n - 14] : null);
const ARDUINO_CALLS = /\b(pinMode|digitalWrite|digitalRead|analogRead|analogWrite|delayMicroseconds|delay|millis|micros|attachInterrupt|detachInterrupt|tone|noTone|Serial\s*\.\s*\w+)\s*\(/g;

function levenshtein(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}

// bit v podobe P[B-D]n, DD[B-D]n, PORT[B-D]n, PIN[B-D]n
const BIT_TOKEN = /\b(?:P|DD|PORT|PIN)([B-D])([0-7])\b/g;
const PORT_STMT = /\b(PORT|DDR|PIN)([B-D])\s*(\|=|&=|\^=|=)(?!=)\s*([^;]*);/g;

// ------------------------------------------------------------------ kontroly

function lint(text, opts = {}) {
  const res = lintAll(text);
  if (opts.comments !== false) return res;
  for (const d of res) for (const f of d.fixes || []) for (const e of f.edits) e.text = T.stripComments(e.text);
  return res;
}

function lintAll(text) {
  const b = blank(text);
  const fns = functions(b);
  const isrs = fns.filter((f) => f.isr);
  const others = fns.filter((f) => !f.isr);
  const main = others.find((f) => f.name === 'main');
  const bodyOf = (f) => b.slice(f.open + 1, f.close);
  const fnAt = (o) => fns.find((f) => o > f.open && o < f.close) || null;
  const decls = declarations(b, fns);
  const vars = decls.filter((d) => !d.fn);
  const has = (re) => re.test(b);
  const isArduino = has(/\bvoid\s+(setup|loop)\s*\(/) || /#\s*include\s*<Arduino\.h>/.test(text);
  const diags = [];
  const add = (start, end, code, severity, message, fixes) => diags.push({ start, end, code, severity, message,
    fixes: (Array.isArray(fixes) ? fixes : fixes ? [fixes] : []).filter(Boolean) });
  const fix = (title, ...edits) => ({ title, edits });
  const each = (re, cb) => { re.lastIndex = 0; let m; while ((m = re.exec(b))) cb(m); };

  // miesto v main na vloženie nastavenia: pred sei(), inak pred hlavnou slučkou, inak na koniec main
  const mainSetupAt = () => {
    if (!main) return null;
    const body = bodyOf(main);
    const s = /\bsei\s*\(\s*\)/.exec(body) || /\bwhile\s*\(|\bfor\s*\(\s*;\s*;\s*\)/.exec(body);
    return s ? main.open + 1 + s.index : main.close;
  };
  const mainFirstLine = () => {
    if (!main) return null;
    const m = /\S/.exec(b.slice(main.open + 1));
    return m && main.open + 1 + m.index < main.close ? main.open + 1 + m.index : main.close;
  };
  const insertInMain = (o, line) => {
    if (o === null || o === undefined) return null;
    if (o === main.close) {
      if (!ownLine(b, o, /^\}/)) return null;
      return insertLine(text, o, line, indentAt(text, o) + '    ');
    }
    return insertLine(text, o, line);
  };
  const loops = [];
  each(/\b(while|for)\s*\(/g, (m) => {
    const p = b.indexOf('(', m.index);
    const q = match(b, p);
    if (q < 0) return;
    const r = /^\s*\{/.exec(b.slice(q + 1));
    if (r) { const o = q + 1 + r[0].length - 1; loops.push([o, match(b, o)]); }
  });
  const inLoopOrIsr = (o) => loops.some(([s, e]) => o > s && o < e) || isrs.some((f) => o > f.open && o < f.close);

  // bity portov: výstupy (DDR), vstupy (DDR &= ~), pull-upy, čítané cez PINx, zapisované cez PORTx
  const portBits = { ddrSet: new Set(), ddrClr: new Set(), ddrAll: new Set(), pull: new Set(), pin: new Set(), portWrite: [] };
  each(PORT_STMT, (m) => {
    const [, kind, L, op, rhs] = m;
    const bits = [...rhs.matchAll(BIT_TOKEN)].map((x) => x[1] + x[2]);
    for (const x of rhs.matchAll(/\b1\s*<<\s*([0-7])\b/g)) bits.push(L + x[1]);
    const v = intValue(rhs);
    if (kind === 'DDR') {
      if (v !== null) { for (let k = 0; k < 8; k++) (v & (1 << k) ? portBits.ddrSet : portBits.ddrClr).add(L + k); portBits.ddrAll.add(L); }
      else bits.forEach((x) => (op === '&=' ? portBits.ddrClr : portBits.ddrSet).add(x));
    } else if (kind === 'PORT') {
      if (op === '|=') bits.forEach((x) => portBits.pull.add(x));
      if (v !== null) for (let k = 0; k < 8; k++) if (v & (1 << k)) portBits.pull.add(L + k);
      portBits.portWrite.push({ m, L, op, bits, v });
    }
  });
  each(/\bPIN([B-D])\s*&\s*(?:\(\s*1\s*<<\s*(\w+)\s*\)|_BV\s*\(\s*(\w+)\s*\))/g, (m) => {
    const t = m[2] || m[3];
    const bt = /^(?:P|PIN|PORT|DD)([B-D])([0-7])$/.exec(t);
    portBits.pin.add(bt ? bt[1] + bt[2] : /^[0-7]$/.test(t) ? m[1] + t : t);
  });
  const ddrMentioned = (x) => portBits.ddrSet.has(x) || portBits.ddrClr.has(x) || portBits.ddrAll.has(x[0]);

  // ============ premenné a prerušenia

  // 1) premenná zdieľaná s prerušením bez volatile
  for (const v of vars) {
    if (v.volatile || v.constant) continue;
    const re = word(v.name);
    if (isrs.some((f) => re.test(bodyOf(f))) && others.some((f) => re.test(bodyOf(f)))) {
      add(v.nameStart, v.nameStart + v.name.length, 'avr-volatile', 'warning',
        `„${v.name}“ sa používa v prerušení aj v programe – musí byť volatile, inak kompilátor zmenu z prerušenia nemusí vidieť.`,
        fix(`Pridať volatile k „${v.name}“`, { start: v.typeStart, end: v.typeStart, text: 'volatile ' }));
    }
  }

  // 2) presné == na počítadle, ktoré rastie v prerušení
  const counters = vars.filter((v) => isrs.some((f) =>
    new RegExp(String.raw`\b${v.name}\s*(\+\+|--|\+=|-=)|(\+\+|--)\s*${v.name}\b`).test(bodyOf(f)))).map((v) => v.name);
  for (const f of others) {
    for (const name of counters) {
      const re = new RegExp(String.raw`\b${name}\s*(==)\s*(?!0\b)[\w(]|[\w)]\s*(==)\s*${name}\b`, 'g');
      const body = bodyOf(f);
      let m;
      while ((m = re.exec(body))) {
        const left = m[1] !== undefined;
        const opOff = f.open + 1 + m.index + m[0].indexOf('==');
        if (!left && /\b0\s*==\s*$/.test(body.slice(0, m.index + m[0].indexOf('==') + 2))) continue;
        add(opOff, opOff + 2, 'avr-rovna-sa', 'warning',
          `„${name}“ rastie v prerušení – kým program príde na túto podmienku, hodnota už môže byť ďalej a == ju preskočí. Použi ${left ? '>=' : '<='} (a stav/fázu, aby sa akcia vykonala len raz).`,
          fix(`Zmeniť == na ${left ? '>=' : '<='}`, { start: opOff, end: opOff + 2, text: left ? '>=' : '<=' }));
      }
    }
  }

  // 3) neatomické čítanie viacbajtovej premennej z prerušenia
  for (const v of vars) {
    const r = typeRange(v.type);
    if (!r || r.bits < 16 || !v.volatile) continue;
    const writes = new RegExp(String.raw`\b${v.name}\s*(\+\+|--|[-+*/|&^]?=(?!=))|(\+\+|--)\s*${v.name}\b`);
    if (!isrs.some((f) => writes.test(bodyOf(f)))) continue;
    for (const f of others) {
      const body = bodyOf(f);
      const re = new RegExp(String.raw`\b${v.name}\b`, 'g');
      let m;
      while ((m = re.exec(body))) {
        const before = body.slice(0, m.index);
        const lastCli = lastMatch(before, /\bcli\s*\(\s*\)/);
        const lastSei = lastMatch(before, /\bsei\s*\(\s*\)/);
        const atomic = /\bATOMIC_BLOCK\s*\(/.test(before) && (() => {
          const o = before.lastIndexOf('ATOMIC_BLOCK');
          const br = body.indexOf('{', o);
          const e = br >= 0 ? match(body, br) : -1;
          return br >= 0 && m.index > br && m.index < e;
        })();
        if ((lastCli >= 0 && lastCli > lastSei) || atomic) continue;
        if (new RegExp(String.raw`^\s*${v.name}\s*=(?!=)`).test(body.slice(m.index))) continue;  // zápis, nie čítanie
        const o = f.open + 1 + m.index;
        add(o, o + v.name.length, 'avr-atomicke', 'info',
          `„${v.name}“ má ${r.bits} bitov a mení sa v prerušení – čítanie nie je atomické (prerušenie môže prísť medzi bajtmi a hodnota bude nezmysel). Načítaj ju bezpečne: cli(); kopia = ${v.name}; sei();`);
        break;                                              // stačí raz na funkciu
      }
    }
  }

  // 4) lokálna premenná zakrýva globálnu, ktorú mení prerušenie
  for (const d of decls) {
    if (!d.fn || d.fn.isr || d.inFor) continue;
    const g = vars.find((v) => v.name === d.name);
    if (!g || !isrs.some((f) => word(d.name).test(bodyOf(f)))) continue;
    const lineS = lineStart(text, d.declStart), lineE = lineEnd(text, d.declEnd);
    const fixes = d.init && /^\s*$/.test(b.slice(d.declStart, d.typeStart).replace(/\b(volatile|static|const)\b/g, ''))
      ? fix(`Použiť globálnu „${d.name}“ (zmazať typ)`, { start: d.declStart, end: d.nameStart, text: '' })
      : !d.init && b.slice(lineS, lineE).trim() === b.slice(d.declStart, d.declEnd).trim()
        ? fix(`Zmazať lokálnu deklaráciu „${d.name}“`, { start: lineS, end: Math.min(text.length, lineE + 1), text: '' }) : null;
    add(d.nameStart, d.nameStart + d.name.length, 'avr-zakryva', 'warning',
      `Lokálna „${d.name}“ zakrýva globálnu – prerušenie mení globálnu „${d.name}“, ale tu sa pracuje s lokálnou kópiou.`, fixes);
  }

  // 5) opätovné povolenie INTn bez zmazania starého príznaku INTFn
  for (const n of ['0', '1']) {
    if (!has(new RegExp(String.raw`\bEIMSK\s*&=\s*~[^;]*\bINT${n}\b`))) continue;
    const re = new RegExp(String.raw`\bEIMSK\s*\|=[^;]*\bINT${n}\b[^;]*;`, 'g');
    let first = true;
    each(re, (m) => {
      if (first) { first = false; return; }                // prvé povolenie pri inicializácii je v poriadku
      if (/\bEIFR\b/.test(b.slice(0, m.index).split('\n').slice(-4).join('\n'))) return;
      add(m.index, m.index + m[0].length, 'avr-eifr', 'warning',
        `Kým bolo INT${n} vypnuté, zákmity tlačidla mohli nastaviť príznak INTF${n} – po povolení sa prerušenie hneď vyvolá. Pred povolením zmaž príznak: EIFR = (1 << INTF${n});`,
        fix(`Pridať EIFR = (1 << INTF${n}); pred povolenie`, insertLine(text, m.index, `EIFR = (1 << INTF${n});   // zmazať starý príznak`)));
    });
  }

  // 6) pomalé volania a sei() v prerušení
  for (const f of isrs) {
    const body = bodyOf(f);
    for (const m of body.matchAll(/\b(uart_\w+|printf|sprintf|_delay_ms|_delay_us|delay|Serial\s*\.\s*\w+)\s*\(/g)) {
      if (/^uart_(init|send|putc|rx\w*|receive\w*|read\w*|available)$/.test(m[1])) continue;   // 1 znak je rýchly
      const s = f.open + 1 + m.index;
      add(s, s + m[1].length, 'avr-isr-pomale', 'warning', /delay/.test(m[1])
        ? `Čakanie v prerušení (${m[1]}) zastaví celý program – v prerušení len nastav príznak, čakaj v hlavnej slučke.`
        : `Výpis v prerušení (${m[1]}) trvá milisekundy a blokuje ostatné prerušenia – nastav príznak a vypíš v hlavnej slučke.`);
    }
    const s = /\bsei\s*\(\s*\)/.exec(body);
    if (s) {
      const o = f.open + 1 + s.index;
      add(o, o + 3, 'avr-isr-sei', 'warning', 'sei() v prerušení povolí vnorené prerušenia – prerušenie sa môže prerušiť samo sebou. Na konci ISR sa prerušenia povolia automaticky.',
        ownLine(b, o, /^sei\s*\(\s*\)\s*;$/) ? fix('Zmazať sei();', { start: lineStart(text, o), end: Math.min(text.length, lineEnd(text, o) + 1), text: '' }) : null);
    }
  }

  // 7) ISR bez sei()
  if (isrs.length && !has(/\bsei\s*\(\s*\)/) && !has(/\bSREG\s*\|=/) && main) {
    const body = bodyOf(main);
    const w = /\bwhile\s*\(|\bfor\s*\(\s*;\s*;\s*\)/.exec(body);
    add(isrs[0].head, isrs[0].head + 3, 'avr-sei', 'warning', 'Prerušenia nie sú povolené – chýba sei(); (prerušenie sa nikdy nespustí).',
      w ? fix('Pridať sei(); pred hlavnú slučku', insertLine(text, main.open + 1 + w.index, 'sei();   // povoliť prerušenia')) : null);
  }

  // 8) cli() bez sei()
  for (const f of others) {
    const body = bodyOf(f);
    const c = lastMatch(body, /\bcli\s*\(\s*\)/);
    if (c < 0 || /\bsei\s*\(\s*\)|\bSREG\s*=/.test(body.slice(c))) continue;
    if (!isrs.length) continue;
    const o = f.open + 1 + c;
    add(o, o + 3, 'avr-cli', 'warning', 'Po cli() už nenasleduje sei() – prerušenia ostanú vypnuté a časovače / tlačidlá prestanú fungovať.');
  }

  // 9) názov vektora ISR
  for (const f of isrs) {
    if (VECTORS.includes(f.isr) || VECTOR_ALIAS[f.isr]) continue;
    const s = b.indexOf(f.isr, f.head);
    const guess = VECTORS.includes(`${f.isr}_vect`) ? `${f.isr}_vect`
      : VECTORS.map((v) => [v, levenshtein(f.isr.toUpperCase().replace(/_VECT$/, ''), v.toUpperCase().replace(/_VECT$/, ''))])
        .sort((x, y) => x[1] - y[1]).filter((x) => x[1] <= 4).map((x) => x[0])[0];
    add(s, s + f.isr.length, 'avr-isr-nazov', 'error',
      `ATmega328P nemá prerušenie „${f.isr}“ – táto ISR sa nikdy nespustí (kompilátor dá len varovanie).${guess ? ` Myslel si ${guess}?` : ''}`,
      guess ? fix(`Zmeniť na ${guess}`, { start: s, end: s + f.isr.length, text: guess }) : null);
  }

  // 10) ISR bez povolenia jej prerušenia / povolené prerušenie bez ISR
  if (main) {
    for (const f of isrs) {
      const en = VECTOR_ENABLE[f.isr];
      if (!en || has(word(en[1]))) continue;
      const at = mainSetupAt();
      add(f.head, f.head + 3, 'avr-isr-nepovolene', 'warning',
        `Prerušenie ${f.isr} nie je povolené – chýba ${en[0]} |= (1 << ${en[1]}); (ISR sa nespustí).`,
        at !== null ? fix(`Pridať ${en[0]} |= (1 << ${en[1]});`, insertInMain(at, `${en[0]} |= (1 << ${en[1]});`)) : null);
    }
    each(/\b([A-Z][A-Z0-9]*)\s*(\|=|=)(?!=)\s*([^;]*);/g, (m) => {
      if (/^\s*~/.test(m[3])) return;
      for (const x of m[3].matchAll(/\b([A-Z][A-Z0-9]*)\b/g)) {
        const en = ENABLE[x[1]];
        if (!en || en[0] !== m[1] || isrs.some((f) => f.isr === en[1])) continue;
        const o = m.index + m[0].indexOf(x[1], m[1].length);
        add(o, o + x[1].length, 'avr-chyba-isr', 'error',
          `Prerušenie ${x[1]} je povolené, ale ISR(${en[1]}) chýba – keď príde, procesor skočí na „zlé prerušenie“ a reštartuje sa.`,
          fix(`Pridať prázdnu ISR(${en[1]})`, insertLine(text, main.head, `ISR(${en[1]}) {\n}\n`, '')));
      }
    });
  }

  // ============ bitové operácie a porty

  // 11) &= ~(a) | (b) – ~ len na prvú zátvorku
  each(/&=\s*~\s*(\((?:[^()]|\([^()]*\))*\))\s*\|\s*([^;]+);/g, (m) => {
    const t0 = m.index + m[0].indexOf('~');
    const end = m.index + m[0].length - 1;
    const expr = text.slice(t0 + 1, end).trim();
    add(m.index, end, 'avr-not-zatvorka', 'error',
      '~ sa vzťahuje len na prvú zátvorku – ostatné bity sa nevypnú, naopak ostanú zapnuté. Celý výraz daj do zátvorky: &= ~((1 << a) | (1 << b)).',
      fix('Zátvorka okolo celého výrazu', { start: t0, end, text: `~(${expr})` }));
  });

  // 12) |= ~(…)
  each(/\b([A-Z][A-Z0-9]*)\s*(\|=)\s*~/g, (m) => {
    const o = m.index + m[0].indexOf('|=');
    add(o, o + 2, 'avr-or-not', 'error', '|= ~(…) zapne skoro všetky bity registra. Na vypnutie bitu sa píše &= ~(1 << bit).',
      fix('Zmeniť |= na &=', { start: o, end: o + 2, text: '&=' }));
  });

  // 13) &= (1 << x) bez ~
  each(/\b([A-Z][A-Z0-9]*)\s*(&=)\s*(\(\s*1\s*<<|_BV\s*\()/g, (m) => {
    const o = m.index + m[0].indexOf('&=');
    const r = o + 2 + /^\s*/.exec(b.slice(o + 2))[0].length;
    add(o, o + 2, 'avr-and-bez-not', 'warning',
      `${m[1]} &= (1 << …) vymaže všetky ostatné bity registra. Vypnúť bit: &= ~(1 << bit), zapnúť bit: |= (1 << bit).`,
      [fix('Vypnúť bit: &= ~(…)', { start: r, end: r, text: '~' }), fix('Zapnúť bit: |= (…)', { start: o, end: o + 2, text: '|=' })]);
  });

  // 14) PORTx = … prepíše ostatné piny (v slučke/ISR, alebo po skoršom |= / &=)
  for (const w of portBits.portWrite) {
    if (w.op !== '=' || w.v === 0 || !/<<|_BV/.test(w.m[4])) continue;
    const reg = `PORT${w.L}`;
    const o = w.m.index + w.m[0].indexOf('=', reg.length);
    const f = fnAt(w.m.index);
    const earlier = f && new RegExp(String.raw`\b${reg}\s*(\|=|&=)`).test(b.slice(f.open, w.m.index));
    const elsewhere = new RegExp(String.raw`\b${reg}\s*(\|=|&=|\^=)`).test(b);
    if (!(earlier || (elsewhere && inLoopOrIsr(w.m.index)))) continue;
    add(w.m.index, w.m.index + reg.length, 'avr-port-prepis', 'warning',
      `${reg} = … prepíše všetky piny portu ${w.L} – ostatné LED zhasnú a pull-upy sa vypnú. Na zapnutie jedného pinu: ${reg} |= (1 << …).`,
      fix('Zmeniť = na |=', { start: o, end: o + 1, text: '|=' }));
  }
  each(/\bDDR([B-D])\s*=(?!=)\s*([^;]*);/g, (m) => {
    const f = fnAt(m.index);
    if (!f || intValue(m[2]) === 0 || !new RegExp(String.raw`\bDDR${m[1]}\s*(\|=|&=)`).test(b.slice(f.open, m.index))) return;
    const o = m.index + m[0].indexOf('=');
    add(m.index, m.index + 4, 'avr-port-prepis', 'warning',
      `DDR${m[1]} = … prepíše predchádzajúce nastavenie smeru pinov portu ${m[1]}. Na pridanie výstupu: DDR${m[1]} |= (1 << …).`,
      fix('Zmeniť = na |=', { start: o, end: o + 1, text: '|=' }));
  });

  // 15) zlý port: PORTB |= (1 << PD2)
  each(PORT_STMT, (m) => {
    const L = m[2];
    const rhsStart = m.index + m[0].length - 1 - m[4].length;
    const toks = [...m[4].matchAll(BIT_TOKEN)];
    const wrong = toks.filter((x) => x[1] !== L);
    if (!wrong.length) return;
    const all = toks.length === wrong.length && wrong.every((x) => x[1] === wrong[0][1]);
    for (const x of wrong) {
      const o = rhsStart + x.index;
      add(o, o + x[0].length, 'avr-zly-port', 'error', `${x[0]} patrí k portu ${x[1]}, nie k ${m[1]}${L}.`,
        all ? fix(`Zmeniť ${m[1]}${L} na ${m[1]}${x[1]}`, { start: m.index + m[1].length, end: m.index + m[1].length + 1, text: x[1] }) : null);
    }
  });
  each(/\bPIN([B-D])\s*&\s*\(\s*1\s*<<\s*(P|PIN)([B-D])([0-7])\s*\)/g, (m) => {
    if (m[1] === m[3]) return;
    const t = m.index + m[0].indexOf(m[2] + m[3] + m[4]);
    add(t, t + (m[2] + m[3] + m[4]).length, 'avr-zly-port', 'error', `${m[2]}${m[3]}${m[4]} patrí k portu ${m[3]}, nie k PIN${m[1]}.`,
      fix(`Zmeniť PIN${m[1]} na PIN${m[3]}`, { start: m.index + 3, end: m.index + 4, text: m[3] }));
  });

  // 16) Arduino číslo pinu namiesto bitu: PORTB |= (1 << 13)
  const arduinoBit = (regKind, L, numStart, n, stmtRegStart) => {
    const ap = arduinoPin(n);
    const msg = `Port má len bity 0–7. ${ap ? `Arduino pin ${n} je P${ap[0]}${ap[1]}${ap[0] !== L ? ` (port ${ap[0]})` : ''}.` : 'Arduino čísla pinov sa v AVR nepoužívajú.'}`;
    const edits = ap ? [{ start: numStart, end: numStart + String(n).length, text: `P${ap[0]}${ap[1]}` }] : [];
    if (ap && ap[0] !== L) edits.push({ start: stmtRegStart + regKind.length, end: stmtRegStart + regKind.length + 1, text: ap[0] });
    add(numStart, numStart + String(n).length, 'avr-arduino-pin', 'error', msg,
      ap ? fix(`Zmeniť na ${regKind}${ap[0]} a P${ap[0]}${ap[1]}`, ...edits) : null);
  };
  each(PORT_STMT, (m) => {
    const rhsStart = m.index + m[0].length - 1 - m[4].length;
    for (const x of m[4].matchAll(/\b1\s*<<\s*(\d+)\b/g)) {
      const n = Number(x[1]);
      if (n >= 8) arduinoBit(m[1], m[2], rhsStart + x.index + x[0].length - x[1].length, n, m.index);
    }
  });
  each(/\bPIN([B-D])\s*&\s*\(\s*1\s*<<\s*(\d+)\s*\)/g, (m) => {
    const n = Number(m[2]);
    if (n >= 8) arduinoBit('PIN', m[1], m.index + m[0].lastIndexOf(m[2]), n, m.index);
  });

  // 17) PB5 bez (1 << …): PORTB |= PB5;  if (PIND & PD2)
  const wrapBit = (o, tok, code) => add(o, o + tok.length, code || 'avr-bez-posunu', 'error',
    `${tok} je číslo bitu (${tok.slice(-1)}), nie maska – zapíše/otestuje sa iný bit. Správne: (1 << ${tok}).`,
    fix(`Zmeniť na (1 << ${tok})`, { start: o, end: o + tok.length, text: `(1 << ${tok})` }));
  each(/\b(PORT|DDR)([B-D])\s*(\|=|\^=|=|&=\s*~)\s*\(?\s*((?:P|DD|PORT)[B-D][0-7])\s*\)?\s*;/g, (m) => {
    wrapBit(m.index + m[0].lastIndexOf(m[4]), m[4]);
  });
  each(/\bPIN[B-D]\s*&\s*((?:P|PIN)[B-D][0-7])\b/g, (m) => wrapBit(m.index + m[0].lastIndexOf(m[1]), m[1]));

  // 18) 1 < PB5 namiesto 1 << PB5
  each(/\(\s*1\s*(<)(?![<=])\s*([A-Z]\w*)\s*\)/g, (m) => {
    const o = m.index + m[0].indexOf('<');
    add(o, o + 1, 'avr-mensi-ako', 'error', `„1 < ${m[2]}“ je porovnanie (výsledok 0 alebo 1), nie posun. Správne: (1 << ${m[2]}).`,
      fix('Zmeniť < na <<', { start: o, end: o + 1, text: '<<' }));
  });

  // 19) !PIND & (1 << PD2) – ! sa vykoná skôr ako &
  each(/!\s*(PIN[B-D])\s*&\s*(\((?:[^()]|\([^()]*\))*\)|_BV\s*\([^()]*\))/g, (m) => {
    add(m.index, m.index + m[0].length, 'avr-negacia', 'error',
      `!${m[1]} sa vyhodnotí skôr ako & – výsledok je 0 alebo 1, nie stav pinu. Správne: !(${m[1]} & …).`,
      fix('Zátvorka: !(PINx & …)', { start: m.index, end: m.index + m[0].length, text: `!(${m[1]} & ${text.slice(m.index + m[0].lastIndexOf(m[2]), m.index + m[0].length)})` }));
  });

  // 20) PIND & (1 << PD2) == 0 – == má prednosť pred &
  each(/(^|[^&])\b(\w+)\s*&\s*(\(\s*1\s*<<\s*\w+\s*\)|_BV\s*\(\s*\w+\s*\))\s*(==|!=)\s*(\w+)/g, (m) => {
    const s = m.index + m[1].length;
    const e = m.index + m[0].length;
    const lhs = text.slice(s, m.index + m[0].lastIndexOf(m[4])).replace(/\s+$/, '');
    add(s, e, 'avr-priorita', 'error', `${m[4]} má prednosť pred & – vyhodnotí sa ${m[2]} & (… ${m[4]} ${m[5]}). Daj zátvorky: (${m[2]} & (1 << …)) ${m[4]} ${m[5]}.`,
      fix('Pridať zátvorky', { start: s, end: s + lhs.length, text: `(${lhs})` }));
  });

  // 21) (PIND & (1 << PD2)) == 1 – výsledok je 0 alebo maska, nie 1
  each(/\(\s*(\w+)\s*&\s*\(\s*1\s*<<\s*(\w+)\s*\)\s*\)\s*(==)\s*1\b/g, (m) => {
    if (/0$/.test(m[2])) return;
    const o = m.index + m[0].lastIndexOf('==');
    add(o, m.index + m[0].length, 'avr-rovna-1', 'error',
      `Výsledok (${m[1]} & (1 << ${m[2]})) je 0 alebo hodnota masky (napr. 4), nikdy 1 – podmienka neplatí. Použi != 0.`,
      fix('Zmeniť == 1 na != 0', { start: o, end: m.index + m[0].length, text: '!= 0' }));
  });

  // 22) čítanie vstupu cez PORTx namiesto PINx
  each(/\b(if|while)\s*\(/g, (m) => {
    const p = b.indexOf('(', m.index);
    const q = match(b, p);
    if (q < 0) return;
    const cond = b.slice(p, q);
    for (const x of cond.matchAll(/\bPORT([B-D])\s*&\s*(?:\(\s*1\s*<<\s*(\w+)\s*\)|_BV\s*\(\s*(\w+)\s*\))/g)) {
      const t = x[2] || x[3];
      const bt = /^(?:P|PORT|PIN|DD)([B-D])([0-7])$/.exec(t);
      const key = bt ? bt[1] + bt[2] : /^[0-7]$/.test(t) ? x[1] + t : null;
      if (!key || !portBits.ddrClr.has(key) || portBits.ddrSet.has(key)) continue;
      const o = p + x.index;
      add(o, o + 5, 'avr-port-citanie', 'error', `Vstup sa číta z PIN${x[1]}, nie z PORT${x[1]} (PORT${x[1]} je len zapnutý pull-up, nie stav tlačidla).`,
        fix(`Zmeniť PORT${x[1]} na PIN${x[1]}`, { start: o, end: o + 5, text: `PIN${x[1]}` }));
    }
  });

  // 23) výstup bez DDR / vstup bez pull-upu / PWM výstup bez DDR
  if (main) {
    const reported = new Set();
    for (const w of portBits.portWrite) {
      if (w.op === '=' && w.v !== null) continue;
      if (!inLoopOrIsr(w.m.index)) continue;
      for (const x of w.bits) {
        if (reported.has(x) || ddrMentioned(x) || portBits.pin.has(x)) continue;
        reported.add(x);
        const o = w.m.index;
        add(o, o + 5, 'avr-chyba-ddr', 'warning',
          `P${x} nie je nastavený ako výstup – chýba DDR${x[0]} |= (1 << P${x}); (LED by len slabo svietila cez pull-up).`,
          fix(`Pridať DDR${x[0]} |= (1 << P${x});`, insertInMain(mainFirstLine(), `DDR${x[0]} |= (1 << P${x});`)));
      }
    }
    const waited = new Set();                               // piny, na ktoré sa čaká vo while – signál zo senzora, nie tlačidlo
    each(/\bwhile\s*\(/g, (m) => {
      const p = b.indexOf('(', m.index);
      const q = match(b, p);
      for (const x of b.slice(p, q < 0 ? p : q).matchAll(/\bPIN([B-D])\s*&\s*\(\s*1\s*<<\s*(?:P|PIN)?([B-D])?([0-7])\s*\)/g)) waited.add((x[2] || x[1]) + x[3]);
    });
    for (const x of portBits.pin) {
      if (!/^[B-D][0-7]$/.test(x) || portBits.pull.has(x) || portBits.ddrSet.has(x) || waited.has(x)) continue;
      const m = new RegExp(String.raw`\bPIN${x[0]}\s*&`).exec(b);
      const ddr = new RegExp(String.raw`\bDDR${x[0]}\s*&=[^;]*\b(?:P|DD)${x}\b[^;]*;`).exec(b);
      add(m.index, m.index + 4, 'avr-pullup', 'info',
        `P${x} sa číta ako vstup, ale nemá zapnutý pull-up. Ak je tlačidlo zapojené na GND (ako na cvičeniach), pridaj PORT${x[0]} |= (1 << P${x}); – inak vstup „pláva“.`,
        fix(`Pridať pull-up PORT${x[0]} |= (1 << P${x});`, ddr ? insertAfter(text, ddr.index, `PORT${x[0]} |= (1 << P${x});   // pull-up`)
          : insertInMain(mainFirstLine(), `PORT${x[0]} |= (1 << P${x});   // pull-up`)));
    }
    each(/\bTCCR([0-2])A\s*(\|=|=)(?!=)\s*([^;]*);/g, (m) => {
      for (const ch of ['A', 'B']) {
        if (!new RegExp(String.raw`\bCOM${m[1]}${ch}[01]\b`).test(m[3])) continue;
        const [L, k] = PWM_PIN[`COM${m[1]}${ch}`];
        if (ddrMentioned(L + k) && !portBits.ddrClr.has(L + k)) continue;
        add(m.index, m.index + 5, 'avr-pwm-ddr', 'warning',
          `PWM výstup OC${m[1]}${ch} je na pine P${L}${k} – ten musí byť výstup, inak PWM nebude na pine vidieť. Chýba DDR${L} |= (1 << P${L}${k});`,
          fix(`Pridať DDR${L} |= (1 << P${L}${k});`, insertAfter(text, m.index, `DDR${L} |= (1 << P${L}${k});   // OC${m[1]}${ch} ako výstup`)));
      }
    });
  }

  // ============ časovače a ADC

  // 24) časovač bez preddeličky (nebeží)
  for (const n of ['0', '1', '2']) {
    const used = has(new RegExp(String.raw`\b(TIMSK${n}\s*\|?=|OCR${n}[AB]\s*=|TCCR${n}[AB]\s*\|?=)`));
    if (!used || has(new RegExp(String.raw`\bCS${n}[0-2]\b`))) continue;
    const nb = new RegExp(String.raw`\bTCCR${n}B\s*\|?=\s*([^;]*);`).exec(b);
    if (nb && intValue(nb[1]) !== null && (intValue(nb[1]) & 7)) continue;
    const m = nb || new RegExp(String.raw`\b(TIMSK${n}|TCCR${n}A|OCR${n}[AB])\b`).exec(b);
    add(m.index, m.index + (nb ? 6 : m[0].length), 'avr-casovac-stoji', 'warning',
      `Timer${n} nebeží – nie je nastavená preddelička (bity CS${n}2..CS${n}0 v TCCR${n}B). Napr. TCCR${n}B |= (1 << CS${n}1) | (1 << CS${n}0); = preddelička ${n === '2' ? 32 : 64}.`);
  }

  // 25) CTC + prerušenie pri pretečení
  const ctc = {
    0: has(/\bTCCR0A\s*\|?=[^;]*\bWGM01\b/) && !has(/\bWGM00\b/),
    1: has(/\bTCCR1B\s*\|?=[^;]*\bWGM12\b/) && !has(/\bWGM1[01]\b/),
    2: has(/\bTCCR2A\s*\|?=[^;]*\bWGM21\b/) && !has(/\bWGM20\b/),
  };
  for (const n of ['0', '1', '2']) {
    if (!ctc[n]) continue;
    const m = new RegExp(String.raw`\bTOIE${n}\b`).exec(b);
    if (!m || !new RegExp(String.raw`\bTIMSK${n}\s*\|?=[^;]*\bTOIE${n}\b`).test(b)) continue;
    const edits = [{ start: m.index, end: m.index + 5, text: `OCIE${n}A` }];
    const isr = new RegExp(String.raw`\bTIMER${n}_OVF_vect\b`).exec(b);
    if (isr) edits.push({ start: isr.index, end: isr.index + `TIMER${n}_OVF_vect`.length, text: `TIMER${n}_COMPA_vect` });
    add(m.index, m.index + 5, 'avr-ctc-ovf', 'warning',
      `Timer${n} je v režime CTC – počíta len po OCR${n}A a znova od 0, takže pretečenie (TOIE${n}) nenastane. Použi OCIE${n}A a ISR(TIMER${n}_COMPA_vect).`,
      fix(`Zmeniť na OCIE${n}A a TIMER${n}_COMPA_vect`, ...edits));
  }

  // 26) hodnota mimo rozsahu registra
  each(/\b(OCR[02][AB]|TCNT[02]|UBRR0[LH]|OCR1[AB][LH]|PORT[B-D]|DDR[B-D]|OCR1[AB]|ICR1|TCNT1)\s*=(?!=)\s*(\d+|0[xX][0-9a-fA-F]+)[uUlL]*\s*;/g, (m) => {
    const v = intValue(m[2]);
    const max = /^(OCR1[AB]|ICR1|TCNT1)$/.test(m[1]) ? 65535 : 255;
    if (v === null || v <= max) return;
    const o = m.index + m[0].indexOf(m[2], m[1].length);
    add(o, o + m[2].length, 'avr-rozsah', 'error',
      `${m[1]} má ${max === 255 ? '8 bitov (0–255)' : '16 bitov (0–65535)'} – hodnota ${v} sa oreže na ${v & max}.${/^OCR[02]/.test(m[1]) ? ' Použi väčšiu preddeličku alebo 16-bit Timer1 (kalkulačka časovača).' : ''}`);
  });

  // 27) ADC: ADEN, preddelička, ADMUX bez referencie, poradie ADCL/ADCH
  if (has(/\bADSC\b/) && !has(/\bADEN\b/)) {
    const m = /\bADCSRA\s*\|?=[^;]*\bADSC\b/.exec(b) || /\bADSC\b/.exec(b);
    add(m.index, m.index + m[0].length, 'avr-adc-aden', 'error', 'ADC nie je zapnutý (chýba ADEN) – prevod nikdy neskončí a program zamrzne v čakaní na ADSC.',
      fix('Pridať ADCSRA |= (1 << ADEN);', insertLine(text, m.index, 'ADCSRA |= (1 << ADEN);   // zapnúť ADC')));
  }
  if (has(/\bADEN\b/) && !has(/\bADPS[0-2]\b/)) {
    const m = /\(\s*1\s*<<\s*ADEN\s*\)/.exec(b) || /\bADEN\b/.exec(b);
    const e = m.index + m[0].length;
    add(m.index, e, 'avr-adc-delicka', 'info', 'ADC nemá nastavenú preddeličku – beží na 8 MHz (má byť 50–200 kHz), výsledky budú nepresné. Pri 16 MHz použi delič 128.',
      /^\(/.test(m[0]) ? fix('Pridať delič 128 (ADPS2..0)', { start: e, end: e, text: ' | (1 << ADPS2) | (1 << ADPS1) | (1 << ADPS0)' }) : null);
  }
  each(/\bADMUX\s*=(?!=)\s*([^;]*);/g, (m) => {
    const rhs = m[1];
    const v = intValue(rhs);
    if (/\bREFS[01]\b/.test(rhs) || (v !== null && (v & 0xC0))) return;
    const f = fnAt(m.index);
    if (f && /\bADMUX\s*\|=[^;]*\bREFS[01]\b/.test(b.slice(m.index, f.close))) return;
    const r = m.index + m[0].length - 1 - rhs.length;
    add(m.index, m.index + 5, 'avr-admux', 'warning',
      'ADMUX = … zmaže bity REFS – referencia bude AREF, ktorý na Arduine nie je zapojený, a hodnoty budú nezmysel. Pre 5 V referenciu (AVcc) pridaj (1 << REFS0).',
      v === null ? fix('Pridať (1 << REFS0) |', { start: r, end: r, text: '(1 << REFS0) | ' }) : null);
  });
  each(/\(?\s*ADCH\s*<<\s*8\s*\)?\s*[|+]\s*ADCL\b|\bADCL\s*[|+]\s*\(?\s*ADCH\s*<<\s*8\s*\)?/g, (m) => {
    add(m.index, m.index + m[0].length, 'avr-adcl', 'warning',
      'Poradie čítania ADCL a ADCH v jednom výraze nie je zaručené – ak sa ADCH prečíta prvý, výsledok sa pomieša s ďalším prevodom. Čítaj naraz 16-bit register ADC.',
      fix('Nahradiť za ADC', { start: m.index, end: m.index + m[0].length, text: /^\(/.test(m[0]) && !/\)\s*[|+]/.test(m[0]) ? '(ADC' : 'ADC' }));
  });

  // ============ čísla a výpočty

  // 28) 16-bit pretečenie pri násobení hodnoty z ADC
  const adcVars = new Set();
  each(/\b([A-Za-z_]\w*)\s*=\s*(?:\(\s*\w+\s*\)\s*)?(?:adc_read\s*\(|ADCW?\b)/g, (m) => {
    if (!new RegExp(String.raw`\b(long|u?int32_t|float|double)\s+${m[1]}\b`).test(b)) adcVars.add(m[1]);
  });
  const operand = String.raw`(?:adc_read\s*\([^()]*\)|\bADCW?\b${adcVars.size ? `|\\b(?:${[...adcVars].join('|')})\\b` : ''})`;
  const cast = /\(\s*(?:unsigned\s+)?long\s*\)\s*$|\(\s*u?int32_t\s*\)\s*$|\(\s*(?:float|double)\s*\)\s*$/;
  for (const [re, opFirst] of [[new RegExp(`(${operand})\\s*\\*\\s*(\\d+)\\b(?!\\.)`, 'g'), true],
                               [new RegExp(`\\b(\\d+)\\b(?![.uUlL])\\s*\\*\\s*(${operand})`, 'g'), false]]) {
    each(re, (m) => {
      const k = Number(opFirst ? m[2] : m[1]);
      if (k < 65) return;
      const opStart = opFirst ? m.index : m.index + m[0].length - m[2].length;
      if (cast.test(b.slice(Math.max(0, opStart - 30), opStart))) return;
      add(m.index, m.index + m[0].length, 'avr-pretecenie', 'warning',
        `Pretečenie: ADC môže byť až 1023 a 1023 × ${k} = ${1023 * k} > 65535 – int má na AVR len 16 bitov. Násob v 32 bitoch: (long).`,
        fix('Pretypovať na (long)', { start: opStart, end: opStart, text: '(long)' }));
    });
  }

  // 29) delenie pred násobením: adc / 1023 * 255
  each(new RegExp(`(\\(\\s*(?:unsigned\\s+)?long\\s*\\)\\s*)?(${operand}|\\b[a-z_]\\w*\\b)\\s*/\\s*(1023|1024|255|256)\\b(?![.])\\s*\\*\\s*(\\d+)\\b(?![.])`, 'g'), (m) => {
    const op = text.slice(m.index + (m[1] || '').length, m.index + (m[1] || '').length + m[2].length);
    add(m.index, m.index + m[0].length, 'avr-delenie', 'warning',
      `Celočíselné delenie zaokrúhľuje nadol – ${m[2]} / ${m[3]} je skoro vždy 0, takže výsledok bude 0 (alebo ${m[4]}). Najprv násob, potom deľ: (long)${m[2]} * ${m[4]} / ${m[3]}.`,
      fix('Najprv násobiť: (long)x * … / …', { start: m.index, end: m.index + m[0].length, text: `(long)${op} * ${m[4]} / ${m[3]}` }));
  });

  // 30) súčin konštánt > 32767 (int má 16 bitov): 60 * 1000
  each(/(^|[^\w.])(\d+)\s*\*\s*(\d+)\b(?![.uUlL])/g, (m) => {
    if (/[uUlL]$/.test(m[2])) return;
    const prod = Number(m[2]) * Number(m[3]);
    if (prod <= 32767) return;
    const pre = b.slice(Math.max(0, m.index - 30), m.index + m[1].length);
    if (/\(\s*(?:unsigned\s+)?long\s*\)\s*\(?\s*$|\(\s*u?int32_t\s*\)\s*\(?\s*$|\bUL\b/.test(pre)) return;
    if (/[uUlL]\s*\*\s*$/.test(pre)) return;
    const s = m.index + m[1].length;
    const e = s + m[2].length;
    if (/^\s*#/.test(b.slice(lineStart(b, s), s)) && !/#\s*define/.test(b.slice(lineStart(b, s), s))) return;
    add(s, m.index + m[0].length, 'avr-konstanta', 'warning',
      `${m[2]} * ${m[3]} = ${prod} sa nezmestí do int (na AVR max 32767) – výsledok pretečie. Pridaj UL: ${m[2]}UL * ${m[3]}.`,
      fix(`Zmeniť na ${m[2]}UL`, { start: e, end: e, text: 'UL' }));
  });

  // 31) porovnanie premennej s hodnotou mimo jej rozsahu: uint8_t i; if (i == 977)
  for (const d of decls) {
    const r = typeRange(d.type);
    if (!r || r.bits === 32) continue;
    const scope = d.fn ? b.slice(d.fn.open, d.fn.close) : b;
    const base = d.fn ? d.fn.open : 0;
    const re = new RegExp(String.raw`\b${d.name}\s*(==|!=|<=|>=|<|>)\s*(\d+)\b|\b(\d+)\s*(==|!=|<=|>=|<|>)\s*${d.name}\b`, 'g');
    let m;
    const seen = new Set();
    while ((m = re.exec(scope))) {
      const v = Number(m[2] || m[3]);
      if (v <= r.max || seen.has(m.index)) continue;
      seen.add(m.index);
      if (d.fn === null && decls.some((x) => x.fn && x.name === d.name && base + m.index > x.fn.open && base + m.index < x.fn.close)) continue;
      const newType = v > 65535 ? 'uint32_t' : (r.max === 127 || r.max === 32767) && v <= 32767 ? 'int16_t' : 'uint16_t';
      add(base + m.index, base + m.index + m[0].length, 'avr-rozsah-premennej', 'error',
        `„${d.name}“ je ${d.type} (max ${r.max}) – nikdy nedosiahne ${v}, takže podmienka ${/[<>]/.test(m[1] || m[4]) ? 'je stále rovnaká' : 'nikdy neplatí'} (pri počítadle v slučke vznikne nekonečná slučka).`,
        fix(`Zmeniť typ „${d.name}“ na ${newType}`, { start: d.typeStart, end: d.typeEnd, text: newType }));
    }
  }

  // ============ syntax a logika

  // 32) bodkočiarka za if (…);
  each(/\bif\s*\(/g, (m) => {
    const p = b.indexOf('(', m.index);
    const q = match(b, p);
    if (q < 0) return;
    const r = /^[ \t]*;/.exec(b.slice(q + 1));
    if (!r) return;
    const o = q + 1 + r[0].length - 1;
    add(m.index, o + 1, 'avr-if-strednik', 'error', 'Bodkočiarka hneď za if (…) – podmienka nič nerobí a nasledujúci blok sa vykoná vždy.',
      fix('Zmazať ;', { start: o, end: o + 1, text: '' }));
  });

  // 33) = namiesto == v podmienke
  each(/\b(if|while)\s*\(/g, (m) => {
    const p = b.indexOf('(', m.index);
    const q = match(b, p);
    if (q < 0) return;
    let depth = 0;
    for (let i = p + 1; i < q; i++) {
      const c = b[i];
      if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (c === '=' && depth === 0 && !/[=!<>+\-*/%&|^]/.test(b[i - 1]) && b[i + 1] !== '=') {
        add(i, i + 1, 'avr-priradenie', 'warning', `„=“ v podmienke je priradenie, nie porovnanie – podmienka zmení premennú a platí vždy, keď je hodnota nenulová. Porovnanie je „==“.`,
          fix('Zmeniť = na ==', { start: i, end: i + 1, text: '==' }));
        break;
      }
    }
  });

  // 34) == ako príkaz: x == 5;
  each(/^([ \t]*)([A-Za-z_][\w.\[\]]*)\s*(==)\s*([^;=\n]+);[ \t]*$/gm, (m) => {
    const o = m.index + m[0].indexOf('==', m[1].length + m[2].length);
    add(o, o + 2, 'avr-porovnanie-prikaz', 'warning', `„${m[2]} == …;“ len porovná a výsledok zahodí – premenná sa nezmení. Priradenie je „=“.`,
      fix('Zmeniť == na =', { start: o, end: o + 2, text: '=' }));
  });

  // 35) switch bez break
  each(/\bswitch\s*\(/g, (m) => {
    const p = b.indexOf('(', m.index);
    const q = match(b, p);
    const br = q >= 0 ? b.indexOf('{', q) : -1;
    const e = br >= 0 ? match(b, br) : -1;
    if (e < 0) return;
    const labels = [];
    let depth = 0;
    for (let i = br + 1; i < e; i++) {
      const c = b[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (depth === 0) {
        const lm = /^(?:case\b[^:;]*|default\s*):/.exec(b.slice(i, i + 60));
        if (lm && /\W/.test(b[i - 1])) { labels.push(i); i += lm[0].length - 1; }
      }
    }
    for (let k = 1; k < labels.length; k++) {
      const segS = b.indexOf(':', labels[k - 1]) + 1;
      const seg = b.slice(segS, labels[k]);
      if (!seg.trim() || /\b(break|return|continue|goto)\b/.test(seg) || /fall/i.test(text.slice(segS, labels[k]))) continue;
      const lastStmt = segS + seg.trimEnd().length - 1;
      add(labels[k], labels[k] + 4, 'avr-switch-break', 'warning', 'Predchádzajúci case nemá break – program pokračuje aj do tohto case (vykonajú sa oba).',
        fix('Pridať break;', insertAfter(text, lastStmt, 'break;')));
    }
  });

  // 36) main bez nekonečnej slučky
  if (main && !/\bwhile\s*\(|\bfor\s*\(\s*;\s*;\s*\)|\bdo\s*\{/.test(bodyOf(main))) {
    const ind = indentAt(text, main.head) + '    ';
    add(main.head, main.open, 'avr-main-koniec', 'warning', 'main nemá nekonečnú slučku while (1) – po skončení main procesor zastaví a prerušenia sa vypnú.',
      ownLine(b, main.close, /^\}/) ? fix('Pridať while (1) { } na koniec main', insertLine(text, main.close, `${ind}while (1) {\n${ind}}`, '')) : null);
  }

  // ============ knižnice a includes

  // 37) chýbajúce #include
  const includes = [...text.matchAll(/^[ \t]*#\s*include\s*[<"]([^>"]+)[>"]/gm)];
  const otherLocal = includes.some((x) => /"/.test(x[0]) && !/uart_arduino\.h/.test(x[1]));
  const afterIncludes = () => {
    if (!includes.length) return { start: 0, end: 0, prefix: '' };
    const last = includes[includes.length - 1];
    const e = lineEnd(text, last.index);
    return { start: e, end: e, prefix: '\n' };
  };
  const needInclude = (hdr, re, why) => {
    if (includes.some((x) => x[1] === hdr) || otherLocal) return;
    if (hdr === 'avr/io.h' && includes.some((x) => /^avr\//.test(x[1]))) return;   // avr/interrupt.h, avr/sleep.h … ho už obsahujú
    const m = re.exec(b);
    if (!m) return;
    const at = afterIncludes();
    add(m.index, m.index + m[0].length, 'avr-include', 'error', `${why} – chýba #include <${hdr}>.`,
      fix(`Pridať #include <${hdr}>`, { start: at.start, end: at.end, text: at.prefix ? `\n#include <${hdr}>` : `#include <${hdr}>\n` }));
  };
  if (!isArduino) {
    needInclude('avr/io.h', /\b(PORT[B-D]|DDR[B-D]|PIN[B-D]|TCCR[0-2][AB]|ADMUX|ADCSRA|EIMSK|UCSR0[ABC])\b/, 'Registre sú definované v avr/io.h');
    needInclude('util/delay.h', /\b_delay_(ms|us)\b/, '_delay_ms / _delay_us sú v util/delay.h');
    needInclude('avr/interrupt.h', /\bISR\s*\(|\bsei\s*\(\s*\)|\bcli\s*\(\s*\)/, 'ISR, sei() a cli() sú v avr/interrupt.h');
  }

  // 38) F_CPU definované až po util/delay.h
  {
    const inc = /^[ \t]*#\s*include\s*<util\/delay\.h>.*$/m.exec(text);
    const def = /^[ \t]*#\s*define\s+F_CPU\b.*$/m.exec(text);
    if (inc && def && def.index > inc.index) {
      add(def.index, def.index + def[0].length, 'avr-fcpu', 'warning', '#define F_CPU musí byť pred #include <util/delay.h>, inak _delay_ms použije inú frekvenciu.',
        fix('Presunúť #define F_CPU pred include', { start: inc.index, end: inc.index, text: def[0].trim() + '\n' },
          { start: def.index, end: Math.min(text.length, def.index + def[0].length + 1), text: '' }));
    }
  }

  // 39) _delay_ms s premennou
  each(/^([ \t]*)(_delay_(ms|us))\s*\(([^;]*)\)\s*;/gm, (m) => {
    const arg = m[4];
    const ids = [...arg.matchAll(/\b([A-Za-z_]\w*)\b/g)].map((x) => x[1]).filter((x) => !/^(F_CPU|UL|L|U)$/.test(x));
    const isConst = (id) => new RegExp(String.raw`#\s*define\s+${id}\b`).test(b) || vars.some((v) => v.name === id && v.constant);
    const bad = ids.filter((id) => !isConst(id) && !/^[A-Z][A-Z0-9_]*$/.test(id));
    if (!bad.length) return;
    const s = m.index + m[1].length;
    const e = m.index + m[0].length;
    const argText = text.slice(m.index + m[0].indexOf('(') + 1, m.index + m[0].lastIndexOf(')')).trim();
    const loop = `for (uint16_t d = 0; d < ${argText}; d++) ${m[2]}(1);`;
    add(s, s + m[2].length, 'avr-delay-premenna', 'error',
      `${m[2]} potrebuje konštantu (číslo alebo #define) – s premennou „${bad[0]}“ nefunguje (chyba prekladu alebo obrovský a nepresný kód). Čakaj v slučke po 1 ${m[3]}.`,
      fix('Prepísať na slučku po 1 ' + m[3], { start: s, end: e, text: loop }));
  });

  // 40) UART: reťazec do uart_send, znak do uart_send_string, číslo do uart_send, chýbajúci uart_init
  each(/\buart_send\s*\(\s*"/g, (m) => {
    const q = m.index + m[0].length - 1;
    const qe = text.indexOf('"', q + 1);
    const str = text.slice(q + 1, qe);
    const single = /^(\\.|[^\\])$/.test(str);
    add(m.index, m.index + 9, 'avr-uart-retazec', 'error',
      'uart_send posiela jeden znak (uint8_t) – reťazec v "…" je adresa v pamäti, odošle sa nezmysel.',
      single ? fix(`Zmeniť na '${str}'`, { start: q, end: q + 1, text: "'" }, { start: qe, end: qe + 1, text: "'" })
        : fix('Zmeniť na uart_send_string', { start: m.index, end: m.index + 9, text: 'uart_send_string' }));
  });
  each(/\buart_send_string\s*\(\s*'/g, (m) => {
    const q = m.index + m[0].length - 1;
    const qe = text.indexOf("'", q + 1);
    add(m.index, m.index + 16, 'avr-uart-retazec', 'error', "uart_send_string čaká reťazec v úvodzovkách \"…\", nie znak v apostrofoch '…'.",
      fix('Zmeniť na "…"', { start: q, end: q + 1, text: '"' }, { start: qe, end: qe + 1, text: '"' }));
  });
  each(/\buart_send\s*\(\s*(adc_read\s*\(|ADCW?\b|([A-Za-z_]\w*)\s*\))/g, (m) => {
    const name = m[2];
    if (name) {
      const d = decls.find((x) => x.name === name);
      const r = d && typeRange(d.type);
      if (!r || r.bits < 16) return;
    }
    add(m.index, m.index + 9, 'avr-uart-cislo', 'warning',
      'uart_send pošle jeden bajt (znak s daným kódom), nie číslo ako text – v termináli uvidíš nezmysel. Číslo preveď na text: char buf[8]; itoa(x, buf, 10); uart_send_string(buf);');
  });
  if (main && !has(/\buart_init\s*\(/) && has(/\buart_(send_string|send|receive)\s*\(/) && !has(/\bvoid\s+uart_send\s*\(/)) {
    const plan = T.planUartInit(text);
    const m = /\buart_(send_string|send|receive)\s*\(/.exec(b);
    let edit = null;
    if (plan) {
      const off = text.split('\n').slice(0, plan.line).reduce((a, l) => a + l.length + 1, 0);
      edit = { start: off, end: off, text: plan.text + '\n' };
    }
    add(m.index, m.index + m[0].length - 1, 'avr-uart-init', 'error', 'UART nie je inicializovaný – chýba uart_init(9600); na začiatku main (bez neho sa nič neodošle alebo program zamrzne).',
      edit ? fix('Pridať uart_init(9600);', edit) : null);
  }

  // 41) Arduino funkcie v AVR C
  if (!isArduino) {
    each(ARDUINO_CALLS, (m) => {
      const name = m[1].replace(/\s+/g, '');
      if (new RegExp(String.raw`\b${name.split('.')[0]}\s*\([^;{]*\)\s*\{`).test(b)) return;   // vlastná funkcia s týmto menom
      add(m.index, m.index + m[1].length, 'avr-arduino', 'error',
        `${name}() je Arduino funkcia – v AVR C neexistuje. Ctrl+. → „Preložiť riadok na AVR registre“ (alebo zapni preklad klávesom §).`);
    });
  }

  // zoradiť, odstrániť duplicity (rovnaký kód na rovnakom mieste)
  const seen = new Set();
  return diags.sort((x, y) => x.start - y.start || x.end - y.end).filter((d) => {
    const k = `${d.code}:${d.start}`;
    if (seen.has(k)) return false;
    seen.add(k);
    d.fix = d.fixes[0];
    return true;
  });
}

module.exports = { lint, blank, functions, globals, declarations, typeRange, VECTORS, ENABLE };
