'use strict';
/*
 * translator.js – preklad Arduino príkazov na priamu prácu s registrami ATmega328P (Arduino Uno).
 * Modul nezávisí od VS Code, dá sa testovať samostatne.
 *
 * Hlavné funkcie:
 *   translateLine(riadok, options)      -> null | { lines: string[], needs }
 *   translateDocument(text, options)    -> { text, needs }
 *   planInsertions(text, needs)         -> null | { line, lines: string[] }  (chýbajúce #include a pomocné funkcie)
 *   explainLine(riadok)                 -> null | string   (spätný preklad AVR -> Arduino pre nápovedu)
 */

// ---------------------------------------------------------------- lexikálne pomôcky

/** Nahradí obsah reťazcov/znakov medzerami (dĺžka sa zachová), aby sa v nich nič nehľadalo. */
function maskLiterals(s) {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '"' || c === "'") {
      out += c; i++;
      while (i < s.length && s[i] !== c) {
        if (s[i] === '\\' && i + 1 < s.length) { out += '  '; i += 2; continue; }
        out += ' '; i++;
      }
      if (i < s.length) { out += c; i++; }
    } else { out += c; i++; }
  }
  return out;
}

/** Ako maskLiterals, ale zamaskuje aj komentáre // a blokové komentáre (pre párovanie zátvoriek v celom súbore). */
function maskCode(s) {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '"' || c === "'") {
      out += c; i++;
      while (i < s.length && s[i] !== c && s[i] !== '\n') {
        if (s[i] === '\\' && i + 1 < s.length) { out += '  '; i += 2; continue; }
        out += ' '; i++;
      }
      if (i < s.length && s[i] === c) { out += c; i++; }
    } else if (c === '/' && s[i + 1] === '/') {
      while (i < s.length && s[i] !== '\n') { out += ' '; i++; }
    } else if (c === '/' && s[i + 1] === '*') {
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) { out += s[i] === '\n' ? '\n' : ' '; i++; }
      if (i < s.length) { out += '  '; i += 2; }
    } else { out += c; i++; }
  }
  return out;
}

/** Rozdelí riadok na odsadenie, kód a koncový // komentár. */
function splitLine(line) {
  const indent = /^[ \t]*/.exec(line)[0];
  const rest = line.slice(indent.length);
  const ci = maskLiterals(rest).indexOf('//');
  if (ci < 0) return { indent, code: rest.replace(/\s+$/, ''), comment: '', gap: '' };
  const before = rest.slice(0, ci);
  return { indent, code: before.replace(/\s+$/, ''), comment: rest.slice(ci).replace(/\s+$/, ''), gap: /\s*$/.exec(before)[0] || ' ' };
}

/**
 * Odstráni komentáre // z vygenerovaného kódu (nastavenie „komentáre vypnuté“).
 * Pole riadkov -> pole (čisto komentárové riadky vypadnú, koncové // … sa odrežú).
 * Text -> text (to isté po riadkoch; úryvky bez // ostanú presne také, aké boli).
 */
function stripComments(x) {
  if (Array.isArray(x)) {
    const out = [];
    for (const l of x) {
      if (!maskLiterals(l).includes('//')) { out.push(l); continue; }
      const { indent, code } = splitLine(l);
      if (code) out.push(indent + code);
    }
    return out;
  }
  if (typeof x !== 'string' || !maskLiterals(x).includes('//')) return x;
  return stripComments(x.split('\n')).join('\n');
}

/** Index zodpovedajúcej uzatváracej zátvorky v (už zamaskovanom) texte, alebo -1. */
function matchBracket(masked, openIdx) {
  const open = masked[openIdx];
  const close = open === '(' ? ')' : open === '{' ? '}' : ']';
  let depth = 0;
  for (let i = openIdx; i < masked.length; i++) {
    if (masked[i] === open) depth++;
    else if (masked[i] === close) { depth--; if (depth === 0) return i; }
  }
  return -1;
}

/** Rozdelí argumenty funkcie podľa čiarok na najvyššej úrovni. */
function splitArgs(s) {
  const m = maskLiterals(s);
  const args = [];
  let depth = 0, start = 0;
  for (let i = 0; i < m.length; i++) {
    const c = m[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) { args.push(s.slice(start, i).trim()); start = i + 1; }
  }
  const last = s.slice(start).trim();
  if (last.length || args.length) args.push(last);
  return args;
}

function stripParens(e) {
  e = e.trim();
  while (e.startsWith('(') && matchBracket(maskLiterals(e), 0) === e.length - 1) e = e.slice(1, -1).trim();
  return e;
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------------------------------------------------------------- piny

/** Arduino číslo pinu z výrazu (13, A0, LED_BUILTIN, alebo názov konštanty/#define v súbore). */
function resolvePin(expr, text, depth = 0) {
  const e = stripParens(String(expr));
  if (/^\d+$/.test(e)) return parseInt(e, 10);
  const a = /^A([0-5])$/.exec(e);
  if (a) return 14 + Number(a[1]);
  if (e === 'LED_BUILTIN') return 13;
  if (/^[A-Za-z_]\w*$/.test(e) && depth < 4 && text) {
    let r = new RegExp('^[ \\t]*#[ \\t]*define[ \\t]+' + e + '[ \\t]+([^\\s/]+)', 'm').exec(text);
    if (!r) {
      r = new RegExp('\\b(?:int|byte|uint8_t|int8_t|uint16_t|int16_t|short|long|char|unsigned)\\s+(?:const\\s+)?' +
        e + '\\s*=\\s*([^;,]+)').exec(text);
    }
    if (r) return resolvePin(r[1], text, depth + 1);
  }
  return null;
}

/** Arduino pin -> { port: 'B'|'C'|'D', bit: 0..7 } */
function pinInfo(n) {
  if (n === null || n === undefined || n < 0 || n > 19) return null;
  if (n <= 7) return { port: 'D', bit: n, n };
  if (n <= 13) return { port: 'B', bit: n - 8, n };
  return { port: 'C', bit: n - 14, n };
}

function arduinoPinName(port, bit) {
  if (port === 'D') return String(bit);
  if (port === 'B') return String(bit + 8);
  return 'A' + bit;
}

function bitName(kind, p, style) {
  if (style === 'register') return (kind === 'DDR' ? 'DD' : kind) + p.port + p.bit;
  return 'P' + p.port + p.bit;
}

// ---------------------------------------------------------------- potreby (include + pomocné funkcie)

const INCLUDE_ORDER = ['avr/io.h', 'util/delay.h', 'avr/interrupt.h', 'stdio.h', 'uart'];
const INCLUDE_LINES = {
  'avr/io.h': '#include <avr/io.h>',
  'util/delay.h': '#include <util/delay.h>',
  'avr/interrupt.h': '#include <avr/interrupt.h>',
  'stdio.h': '#include <stdio.h>',
  'uart': '#include "uart_arduino.h"',
};
const INCLUDE_RE = {
  'avr/io.h': /#[ \t]*include[ \t]*[<"]avr\/io\.h[>"]/,
  'util/delay.h': /#[ \t]*include[ \t]*[<"]util\/delay\.h[>"]/,
  'avr/interrupt.h': /#[ \t]*include[ \t]*[<"]avr\/interrupt\.h[>"]/,
  'stdio.h': /#[ \t]*include[ \t]*[<"]stdio\.h[>"]/,
  'uart': /#[ \t]*include[ \t]*"uart_arduino\.h"/,
};

function newNeeds() { return { includes: new Set(), helpers: new Map() }; }
function mergeNeeds(a, b) {
  if (!b) return a;
  b.includes.forEach((x) => a.includes.add(x));
  b.helpers.forEach((v, k) => a.helpers.set(k, v));
  return a;
}

const HELPERS = {
  adc_read: () => ({
    present: /\badc_read\s*\(\s*uint8_t/,
    code: [
      '// analogRead(kanal) -> jednorazový AD prevod (AVcc referencia, delič 128)',
      'uint16_t adc_read(uint8_t kanal) {',
      '    ADMUX = (1 << REFS0) | (kanal & 0x07);',
      '    ADCSRA = (1 << ADEN) | (1 << ADPS2) | (1 << ADPS1) | (1 << ADPS0);',
      '    ADCSRA |= (1 << ADSC);              // štart prevodu',
      '    while (ADCSRA & (1 << ADSC));       // čakaj na koniec',
      '    return ADC;',
      '}',
    ],
  }),
  millis: () => ({
    present: /\bmillis_avr\s*\(\s*void\s*\)\s*\{/,
    code: [
      '// millis() -> Timer2 v režime CTC tiká každú 1 ms (pri prvom volaní sa nastaví).',
      '// Timer2 preto, lebo Timer0 (PWM D5, D6) a Timer1 (servo, D9, D10) ostanú voľné.',
      'volatile uint32_t millis_pocet = 0;',
      'ISR(TIMER2_COMPA_vect) {',
      '    millis_pocet++;',
      '}',
      'uint32_t millis_avr(void) {',
      '    if (!(TIMSK2 & (1 << OCIE2A))) {',
      '        TCCR2A = (1 << WGM21);               // CTC',
      '        TCCR2B = (1 << CS22);                // delič 64 -> 250 kHz',
      '        OCR2A = 249;                         // 250 tikov = 1 ms',
      '        TIMSK2 |= (1 << OCIE2A);',
      '        sei();',
      '    }',
      '    uint32_t t;',
      '    uint8_t sreg = SREG;',
      '    cli();                                   // 32-bit čítanie nesmie prerušiť ISR',
      '    t = millis_pocet;',
      '    SREG = sreg;',
      '    return t;',
      '}',
    ],
  }),
  isr: (intN, func) => ({
    present: new RegExp('ISR\\s*\\(\\s*INT' + intN + '_vect'),
    code: [
      `void ${func}(void);`,
      `ISR(INT${intN}_vect) {   // attachInterrupt(${intN}, ${func}, ...)`,
      `    ${func}();`,
      '}',
    ],
  }),
};

// ---------------------------------------------------------------- jednotlivé preklady
// Každý preklad vráti { expr } (dá sa vložiť do výrazu) alebo { stmts: [...] } (celé príkazy),
// voliteľne { consume } = počet znakov za volaním, ktoré tiež nahrádza (napr. "== LOW").

const isHigh = (v) => /^(HIGH|1|true)$/.test(v);
const isLow = (v) => /^(LOW|0|false)$/.test(v);
const isConstExpr = (v) => /^[\d.]+[uUlL]*$/.test(v) || /^[A-Z_][A-Z0-9_]*$/.test(v);

function isStringVar(name, text) {
  return new RegExp('\\bchar\\s*\\*\\s*(?:const\\s+)?' + name + '\\b|\\bchar\\s+' + name + '\\s*\\[').test(text);
}
function isCharVar(name, text) {
  return new RegExp('\\b(?:unsigned\\s+)?char\\s+' + name + '\\s*[=;,)]').test(text);
}

function servoNames(text) {
  const names = new Set();
  const re = /\bServo\s+(\w+(?:\s*,\s*\w+)*)/g;
  let m;
  while ((m = re.exec(text))) m[1].split(',').forEach((n) => names.add(n.trim()));
  return names;
}

const PWM = {
  3: { ddr: 'D', bit: 3, ocr: 'OCR2B', com: 'COM2B1', a: 'TCCR2A', aBits: ['WGM21', 'WGM20'], b: 'TCCR2B', bBits: ['CS22'] },
  11: { ddr: 'B', bit: 3, ocr: 'OCR2A', com: 'COM2A1', a: 'TCCR2A', aBits: ['WGM21', 'WGM20'], b: 'TCCR2B', bBits: ['CS22'] },
  5: { ddr: 'D', bit: 5, ocr: 'OCR0B', com: 'COM0B1', a: 'TCCR0A', aBits: ['WGM01', 'WGM00'], b: 'TCCR0B', bBits: ['CS01', 'CS00'] },
  6: { ddr: 'D', bit: 6, ocr: 'OCR0A', com: 'COM0A1', a: 'TCCR0A', aBits: ['WGM01', 'WGM00'], b: 'TCCR0B', bBits: ['CS01', 'CS00'] },
  9: { ddr: 'B', bit: 1, ocr: 'OCR1A', com: 'COM1A1', a: 'TCCR1A', aBits: ['WGM10'], b: 'TCCR1B', bBits: ['WGM12', 'CS11', 'CS10'] },
  10: { ddr: 'B', bit: 2, ocr: 'OCR1B', com: 'COM1B1', a: 'TCCR1A', aBits: ['WGM10'], b: 'TCCR1B', bBits: ['WGM12', 'CS11', 'CS10'] },
};
const bits = (arr) => arr.map((b) => `(1 << ${b})`).join(' | ');

/** Nastavenie EICRA pre INT0/INT1 podľa udalosti (RISING/FALLING/CHANGE/LOW). */
function edgeLines(intN, edge) {
  const i1 = `ISC${intN}1`, i0 = `ISC${intN}0`;
  switch (edge) {
    case 'RISING': return [`EICRA |= (1 << ${i1}) | (1 << ${i0});   // nábežná hrana`];
    case 'FALLING': return [`EICRA |= (1 << ${i1});   // dobežná hrana`, `EICRA &= ~(1 << ${i0});`];
    case 'CHANGE': return [`EICRA &= ~(1 << ${i1});   // každá zmena`, `EICRA |= (1 << ${i0});`];
    case 'LOW': return [`EICRA &= ~((1 << ${i1}) | (1 << ${i0}));   // nízka úroveň`];
    default: return null;
  }
}

/** sei() pridáme, len ak ešte v súbore nie je. */
function withSei(stmts, ctx) {
  return /\bsei\s*\(\s*\)/.test(maskCode(ctx.text)) ? stmts : [...stmts, 'sei();   // globálne povolenie prerušení'];
}

/** Kostra obsluhy prerušenia, ktorá sa vloží nad main() (iba ak tam ešte nie je). */
function isrSkeleton(vect, pre, body) {
  return {
    present: new RegExp('ISR\\s*\\(\\s*' + vect + '\\b'),
    code: [...pre, `ISR(${vect}) {`, ...body.map((l) => '    ' + l), '}'],
  };
}

const PCINT_GROUP = {   // pin-change prerušenia: každý port má jeden vektor
  B: { pcie: 'PCIE0', mask: 'PCMSK0', vect: 'PCINT0_vect', base: 0 },
  C: { pcie: 'PCIE1', mask: 'PCMSK1', vect: 'PCINT1_vect', base: 8 },
  D: { pcie: 'PCIE2', mask: 'PCMSK2', vect: 'PCINT2_vect', base: 16 },
};
const EDGE_SK = { FALLING: 'dobežná hrana (HIGH → LOW)', RISING: 'nábežná hrana (LOW → HIGH)', CHANGE: 'každá zmena', LOW: 'nízka úroveň' };
const CS1 = { 1: ['CS10'], 8: ['CS11'], 64: ['CS11', 'CS10'], 256: ['CS12'], 1024: ['CS12', 'CS10'] };
const pinLabel = (p) => (p.port === 'C' ? 'A' + p.bit : 'D' + p.n);

function serialPrint(args, ctx, newline) {
  const nl = newline ? '\\r\\n' : '';
  const needs = newNeeds();
  needs.includes.add('uart');
  if (args.length === 0 || (args.length === 1 && args[0] === '')) {
    return newline ? { stmts: ['uart_send_string("\\r\\n");'], needs } : null;
  }
  let a = args[0];
  const fm = /^F\s*\(\s*(".*")\s*\)$/.exec(a);
  if (fm) a = fm[1];
  if (/^".*"$/.test(a)) return { stmts: [`uart_send_string(${a.slice(0, -1)}${nl}");`], needs };
  if (/^'.*'$/.test(a)) {
    return { stmts: newline ? [`uart_send(${a});`, 'uart_send_string("\\r\\n");'] : [`uart_send(${a});`], needs };
  }
  if (/^[A-Za-z_]\w*$/.test(a) && isStringVar(a, ctx.text)) {
    return { stmts: newline ? [`uart_send_string(${a});`, 'uart_send_string("\\r\\n");'] : [`uart_send_string(${a});`], needs };
  }
  if (/^[A-Za-z_]\w*$/.test(a) && isCharVar(a, ctx.text) && args.length === 1) {
    return { stmts: newline ? [`uart_send(${a});`, 'uart_send_string("\\r\\n");'] : [`uart_send(${a});`], needs };
  }
  // číslo -> sprintf
  needs.includes.add('stdio.h');
  const base = (args[1] || 'DEC').trim();
  const fmt = base === 'HEX' ? '%lX' : base === 'OCT' ? '%lo' : '%ld';
  return { stmts: [`{ char buf[16]; sprintf(buf, "${fmt}${nl}", (long)(${a})); uart_send_string(buf); }`], needs };
}

const T = {
  pinMode(args, ctx) {
    if (args.length !== 2) return null;
    const p = pinInfo(resolvePin(args[0], ctx.text));
    if (!p) return null;
    const ddr = `DDR${p.port}`, port = `PORT${p.port}`;
    const m = args[1];
    if (m === 'OUTPUT') return { stmts: [`${ddr} |= (1 << ${bitName('DDR', p, ctx.bitStyle)});`] };
    if (m === 'INPUT') return { stmts: [`${ddr} &= ~(1 << ${bitName('DDR', p, ctx.bitStyle)});`] };
    if (m === 'INPUT_PULLUP') {
      return { stmts: [`${ddr} &= ~(1 << ${bitName('DDR', p, ctx.bitStyle)});`, `${port} |= (1 << ${bitName('PORT', p, ctx.bitStyle)});`] };
    }
    return null;
  },

  digitalWrite(args, ctx) {
    if (args.length !== 2) return null;
    const p = pinInfo(resolvePin(args[0], ctx.text));
    if (!p) return null;
    const reg = `PORT${p.port}`, b = bitName('PORT', p, ctx.bitStyle);
    const v = stripParens(args[1]);
    if (isHigh(v)) return { expr: `${reg} |= (1 << ${b})` };
    if (isLow(v)) return { expr: `${reg} &= ~(1 << ${b})` };
    const t = /^!\s*digitalRead\s*\((.*)\)$/.exec(v);
    if (t && resolvePin(t[1], ctx.text) === p.n) return { expr: `${reg} ^= (1 << ${b})` };
    return {
      stmts: [`if (${v}) ${reg} |= (1 << ${b}); else ${reg} &= ~(1 << ${b});`],
      expr: `((${v}) ? (${reg} |= (1 << ${b})) : (${reg} &= ~(1 << ${b})))`,
    };
  },

  digitalRead(args, ctx, info) {
    if (args.length !== 1) return null;
    const p = pinInfo(resolvePin(args[0], ctx.text));
    if (!p) return null;
    const reg = `PIN${p.port}`, b = bitName('PIN', p, ctx.bitStyle);
    const mask = `(${reg} & (1 << ${b}))`;
    const cmp = /^\s*(==|!=)\s*(LOW|HIGH|0|1|false|true)\b/.exec(info.after);
    if (cmp) {
      const wantHigh = (cmp[1] === '==') === isHigh(cmp[2]);
      return { expr: wantHigh ? mask : `!${mask}`, consume: cmp[0].length };
    }
    // v podmienke (if (digitalRead(2)), !digitalRead(2), && ...) stačí maska, inak hodnota 0/1
    const prev = info.before.replace(/\s+$/, '');
    const next = info.after.replace(/^\s+/, '');
    const boolBefore = /(\(|!|&&|\|\|)$/.test(prev);
    const boolAfter = /^(\)|&&|\|\||\?)/.test(next);
    if (boolBefore && boolAfter) return { expr: mask };
    return { expr: `((${reg} >> ${b}) & 1)` };
  },

  delay(args) {
    if (args.length !== 1 || !args[0]) return null;
    const needs = newNeeds(); needs.includes.add('util/delay.h');
    const v = args[0];
    if (isConstExpr(v)) return { expr: `_delay_ms(${v})`, needs };
    return { expr: `for (uint16_t i_ = 0; i_ < (${v}); i_++) _delay_ms(1)`, needs };
  },

  delayMicroseconds(args) {
    if (args.length !== 1 || !args[0]) return null;
    const needs = newNeeds(); needs.includes.add('util/delay.h');
    const v = args[0];
    if (isConstExpr(v)) return { expr: `_delay_us(${v})`, needs };
    return { expr: `for (uint16_t i_ = 0; i_ < (${v}); i_++) _delay_us(1)`, needs };
  },

  analogRead(args, ctx) {
    if (args.length !== 1) return null;
    const n = resolvePin(args[0], ctx.text);
    let ch = null;
    if (n !== null && n >= 0 && n <= 5) ch = n;          // analogRead(0) = A0
    else if (n !== null && n >= 14 && n <= 19) ch = n - 14;
    if (ch === null) return null;
    const needs = newNeeds(); needs.helpers.set('adc_read', HELPERS.adc_read());
    return { expr: `adc_read(${ch})`, needs };
  },

  analogWrite(args, ctx) {
    if (args.length !== 2) return null;
    const n = resolvePin(args[0], ctx.text);
    const w = PWM[n];
    if (!w) return null;
    const p = { port: w.ddr, bit: w.bit };
    const set = `${w.ocr} = ${args[1]};`;
    const comRe = new RegExp('\\b' + w.com + '\\b');
    if (comRe.test(ctx.text) || (ctx.hoist && comRe.test(ctx.hoist.join('\n')))) return { stmts: [set], expr: `${w.ocr} = ${args[1]}` };
    const init = [
      `DDR${p.port} |= (1 << ${bitName('DDR', p, ctx.bitStyle)});`,
      `${w.a} |= (1 << ${w.com}) | ${bits(w.aBits)};   // Fast PWM 8-bit na D${n} (nastavenie stačí raz)`,
      `${w.b} = ${bits(w.bBits)};`,
    ];
    if (ctx.hoist) {               // preklad celého súboru: nastavenie presunieme na koniec setup()
      ctx.hoist.push(...init);
      return { stmts: [set], expr: `${w.ocr} = ${args[1]}` };
    }
    return { stmts: [...init, set] };
  },

  millis(args) {
    if (args.length > 1 || (args.length === 1 && args[0] !== '')) return null;
    const needs = newNeeds();
    needs.includes.add('avr/interrupt.h');
    needs.helpers.set('millis', HELPERS.millis());
    return { expr: 'millis_avr()', needs };
  },

  attachInterrupt(args, ctx) {
    if (args.length !== 3) return null;
    let intN = null;
    const d = /^digitalPinToInterrupt\s*\((.*)\)$/.exec(args[0]);
    if (d) {
      const pin = resolvePin(d[1], ctx.text);
      intN = pin === 2 ? 0 : pin === 3 ? 1 : null;
    } else if (/^[01]$/.test(args[0])) intN = Number(args[0]);
    const func = args[1].replace(/^&/, '');
    if (intN === null || !/^[A-Za-z_]\w*$/.test(func)) return null;
    const edge = edgeLines(intN, args[2]);
    if (!edge) return null;
    const needs = newNeeds();
    needs.includes.add('avr/interrupt.h');
    needs.helpers.set('isr' + intN, HELPERS.isr(intN, func));
    const out = [...edge, `EIMSK |= (1 << INT${intN});`];
    if (!/\bsei\s*\(\s*\)/.test(maskCode(ctx.text))) out.push('sei();');
    return { stmts: out, needs };
  },

  detachInterrupt(args, ctx) {
    if (args.length !== 1) return null;
    let intN = null;
    const d = /^digitalPinToInterrupt\s*\((.*)\)$/.exec(args[0]);
    if (d) { const pin = resolvePin(d[1], ctx.text); intN = pin === 2 ? 0 : pin === 3 ? 1 : null; }
    else if (/^[01]$/.test(args[0])) intN = Number(args[0]);
    if (intN === null) return null;
    return { expr: `EIMSK &= ~(1 << INT${intN})` };
  },

  interrupts(args) {
    if (args.length && args[0] !== '') return null;
    const needs = newNeeds(); needs.includes.add('avr/interrupt.h');
    return { expr: 'sei()', needs };
  },
  noInterrupts(args) {
    if (args.length && args[0] !== '') return null;
    const needs = newNeeds(); needs.includes.add('avr/interrupt.h');
    return { expr: 'cli()', needs };
  },

  bitSet(args) { return args.length === 2 ? { expr: `${args[0]} |= (1 << ${args[1]})` } : null; },
  bitClear(args) { return args.length === 2 ? { expr: `${args[0]} &= ~(1 << ${args[1]})` } : null; },
  bitRead(args) { return args.length === 2 ? { expr: `((${args[0]} >> ${args[1]}) & 1)` } : null; },

  // map(x, a, b, c, d) – v AVR neexistuje, rozpíšeme vzorec z Arduina (počíta v long, aby 1023 * 255 nepretieklo)
  map(args, ctx, info) {
    if (args.length !== 5) return null;
    const [x, a, b, c, d] = args.map((s) => s.trim());
    const num = (s) => (/^-?\d+$/.test(s) ? parseInt(s, 10) : null);
    const X = simpleOperand(x) ? `(long)${x}` : `(long)(${x})`;
    const diff = (hi, lo) => (num(hi) !== null && num(lo) !== null ? String(num(hi) - num(lo)) : `(${hi} - ${lo})`);
    const from = num(a) === 0 ? X : `(${X} - ${a})`;
    let e = `${from} * ${diff(d, c)} / ${diff(b, a)}`;
    if (num(c) !== 0) e += ` + ${c}`;
    const alone = /=\s*$/.test(info.before) && /^\s*;/.test(info.after);
    return { expr: alone ? e : `(${e})` };
  },

  constrain(args) {
    if (args.length !== 3) return null;
    const [x, lo, hi] = args.map((s) => s.trim());
    const X = simpleOperand(x) ? x : `(${x})`;
    return { expr: `(${X} < ${lo} ? ${lo} : (${X} > ${hi} ? ${hi} : ${X}))` };
  },

  // ------------------------------------------------------------ skratky prekladača (nie sú v Arduine)
  // Všetky začínajú "isr_" – stačí si pamätať "isr" a VS Code ponúkne zvyšok.

  /** isr_pin(pin, HRANA) – prerušenie z ľubovoľného pinu; D2/D3 = INT0/INT1, ostatné = pin-change (PCINT). */
  isr_pin(args, ctx) {
    if (args.length < 1 || args.length > 2) return null;
    const p = pinInfo(resolvePin(args[0], ctx.text));
    const edge = (args[1] || 'FALLING').trim();
    if (!p || !EDGE_SK[edge]) return null;
    const needs = newNeeds();
    needs.includes.add('avr/interrupt.h');
    const name = pinLabel(p);
    if (p.port === 'D' && (p.bit === 2 || p.bit === 3)) {
      const n = p.bit - 2;
      needs.helpers.set('isr_int' + n, isrSkeleton(`INT${n}_vect`, [], [
        `// ${name}: ${EDGE_SK[edge]} – sem napíš, čo sa má stať (krátko, bez _delay_ms)`,
      ]));
      return { stmts: withSei([...edgeLines(n, edge), `EIMSK |= (1 << INT${n});   // povoliť INT${n} (pin ${name})`], ctx), needs };
    }
    const g = PCINT_GROUP[p.port];
    const pin = `PIN${p.port} & (1 << ${bitName('PIN', p, ctx.bitStyle)})`;
    const test = edge === 'RISING' ? `if (${pin}) {` : edge === 'CHANGE' ? null : `if (!(${pin})) {`;
    const what = `// ${name}: ${EDGE_SK[edge]} – sem napíš, čo sa má stať (krátko, bez _delay_ms)`;
    needs.helpers.set('isr_pc' + p.port, isrSkeleton(g.vect, [], [
      `// volá sa pri KAŽDEJ zmene sledovaných pinov portu ${p.port} – hranu treba overiť čítaním PIN${p.port}`,
      ...(test ? [test, '    ' + what, '}'] : [what]),
    ]));
    return {
      stmts: withSei([
        `PCICR |= (1 << ${g.pcie});    // pin-change prerušenia pre port ${p.port}`,
        `${g.mask} |= (1 << PCINT${g.base + p.bit});   // sledovať pin ${name}`,
      ], ctx),
      needs,
    };
  },

  /** isr_casovac(ms) – Timer1 v režime CTC, obsluha ISR(TIMER1_COMPA_vect) sa volá každých ms milisekúnd. */
  isr_casovac(args, ctx) {
    if (args.length !== 1 || !/^\d+$/.test(args[0].trim())) return null;
    const ms = parseInt(args[0], 10);
    const presc = [1, 8, 64, 256, 1024].find((d) => (ms * 16000) / d <= 65536);
    if (!ms || !presc) return null;                       // viac ako 4194 ms sa do 16-bit Timer1 nezmestí
    const ticks = Math.round((ms * 16000) / presc);
    const exact = ticks === (ms * 16000) / presc;
    const needs = newNeeds();
    needs.includes.add('avr/interrupt.h');
    needs.helpers.set('isr_t1', isrSkeleton('TIMER1_COMPA_vect', [], [
      `// každých ${ms} ms – sem napíš, čo sa má diať periodicky (krátko, bez _delay_ms)`,
    ]));
    return {
      stmts: withSei([
        'TCCR1A = 0;',
        `TCCR1B = (1 << WGM12) | ${bits(CS1[presc])};   // Timer1 CTC, preddelička ${presc} → ${16000000 / presc} tikov za sekundu`,
        `OCR1A = ${ticks - 1};   // ${exact ? '' : '≈ '}${ticks} tikov = ${ms} ms`,
        'TIMSK1 |= (1 << OCIE1A);   // prerušenie pri zhode TCNT1 s OCR1A',
      ], ctx),
      needs,
    };
  },

  /** isr_adc(kanal) – ADC meria stále dookola (free running), výsledok je v premennej adc_hodnota. */
  isr_adc(args, ctx) {
    if (args.length > 1) return null;
    let ch = 0;
    if (args.length === 1 && args[0].trim() !== '') {
      const n = resolvePin(args[0], ctx.text);
      ch = n !== null && n >= 0 && n <= 5 ? n : n !== null && n >= 14 && n <= 19 ? n - 14 : null;
      if (ch === null) return null;
    }
    const needs = newNeeds();
    needs.includes.add('avr/interrupt.h');
    needs.helpers.set('isr_adc', isrSkeleton('ADC_vect', ['volatile uint16_t adc_hodnota = 0;   // posledný výsledok 0..1023'], [
      'adc_hodnota = ADC;',
    ]));
    return {
      stmts: [
        `ADMUX = (1 << REFS0)${ch ? ' | ' + ch : ''};   // referencia AVcc (5 V), kanál ADC${ch}`,
        'ADCSRB = 0;   // spúšťanie: free running',
        'ADCSRA = (1 << ADEN) | (1 << ADIE) | (1 << ADATE) | (1 << ADPS2) | (1 << ADPS1) | (1 << ADPS0);   // zapnúť, prerušenie, auto-trigger, delič 128',
        ...withSei([], ctx),
        'ADCSRA |= (1 << ADSC);   // štart prvého prevodu',
      ],
      needs,
    };
  },

  /** isr_uart() – prerušenie pri prijatí znaku cez UART (UART musí byť zapnutý cez Serial.begin / uart_init). */
  isr_uart(args, ctx) {
    if (args.length > 1 || (args.length === 1 && args[0].trim() !== '')) return null;
    const needs = newNeeds();
    needs.includes.add('avr/interrupt.h');
    needs.helpers.set('isr_rx', isrSkeleton('USART_RX_vect', [
      'volatile char prijaty_znak = 0;',
      'volatile uint8_t novy_znak = 0;   // 1 = prišiel znak, v main() ho po spracovaní vynuluj',
    ], [
      'prijaty_znak = UDR0;   // čítanie UDR0 zároveň zruší príznak prerušenia',
      'novy_znak = 1;',
    ]));
    return { stmts: withSei(['UCSR0B |= (1 << RXCIE0);   // prerušenie pri prijatí znaku'], ctx), needs };
  },

  'Serial.begin'(args) {
    if (args.length < 1) return null;
    const needs = newNeeds(); needs.includes.add('uart');
    return { expr: `uart_init(${args[0]})`, needs };
  },
  'Serial.print'(args, ctx) { return serialPrint(args, ctx, false); },
  'Serial.println'(args, ctx) { return serialPrint(args, ctx, true); },
  'Serial.write'(args, ctx) {
    if (args.length !== 1) return null;
    const needs = newNeeds(); needs.includes.add('uart');
    const a = args[0];
    if (/^".*"$/.test(a) || (/^[A-Za-z_]\w*$/.test(a) && isStringVar(a, ctx.text))) return { expr: `uart_send_string(${a})`, needs };
    return { expr: `uart_send(${a})`, needs };
  },
  'Serial.read'(args) {
    if (args.length && args[0] !== '') return null;
    const needs = newNeeds(); needs.includes.add('uart');
    return { expr: 'uart_receive()', needs };
  },
  'Serial.available'(args) {
    if (args.length && args[0] !== '') return null;
    return { expr: '(UCSR0A & (1 << RXC0))' };
  },

  // ---- Servo (Timer1, Fast PWM režim 14, 50 Hz) ----
  'servo.attach'(args, ctx, info) {
    const n = resolvePin(args[0], ctx.text);
    if (n !== 9 && n !== 10) return null;
    const ch = n === 9 ? 'A' : 'B';
    const p = pinInfo(n);
    return {
      stmts: [
        `DDRB |= (1 << ${bitName('DDR', p, ctx.bitStyle)});`,
        `TCCR1A |= (1 << COM1${ch}1) | (1 << WGM11);`,
        'TCCR1B |= (1 << WGM13) | (1 << WGM12) | (1 << CS11);',
        `ICR1 = 39999;   // servo ${info.object}: D${n} (OCR1${ch}), perióda 20 ms`,
      ],
    };
  },
  'servo.write'(args, ctx, info) {
    if (args.length !== 1) return null;
    const ocr = servoOcr(info.object, ctx.text);
    const a = args[0];
    if (/^\d+$/.test(a)) return { expr: `${ocr} = ${Math.round(1088 + Number(a) * 3712 / 180)}` };
    return { expr: `${ocr} = 1088 + (uint32_t)(${a}) * 3712 / 180` };
  },
  'servo.writeMicroseconds'(args, ctx, info) {
    if (args.length !== 1) return null;
    const ocr = servoOcr(info.object, ctx.text);
    const a = args[0];
    if (/^\d+$/.test(a)) return { expr: `${ocr} = ${Number(a) * 2}` };
    return { expr: `${ocr} = (${a}) * 2` };
  },
};

function servoOcr(name, text) {
  const m = new RegExp('servo\\s+' + escRe(name) + ':\\s*D(9|10)').exec(text) ||
    new RegExp('\\b' + escRe(name) + '\\s*\\.\\s*attach\\s*\\(\\s*(9|10)\\b').exec(text);
  return m && m[1] === '10' ? 'OCR1B' : 'OCR1A';
}

// ---------------------------------------------------------------- preklad riadku

const CALL_RE = /\b(?:Serial\s*\.\s*(begin|print|println|write|read|available)|(\w+)\s*\.\s*(attach|writeMicroseconds|write)|(pinMode|digitalWrite|digitalRead|analogRead|analogWrite|delayMicroseconds|delay|millis|attachInterrupt|detachInterrupt|interrupts|noInterrupts|bitSet|bitClear|bitRead|map|constrain|isr_pin|isr_casovac|isr_adc|isr_uart))\s*\(/g;

/** Premenná, číslo alebo volanie funkcie – netreba zátvorky okolo. */
function simpleOperand(s) {
  if (/^[\w.]+$/.test(s)) return true;
  const m = /^\w+\s*\(/.exec(s);
  return !!m && matchBracket(s, m[0].length - 1) === s.length - 1;
}

/**
 * Preloží kód (bez komentára). Vráti { code, stmts|null, needs, changed }.
 * stmts != null znamená, že celý riadok je jeden príkaz, ktorý sa rozpadol na viac príkazov.
 */
function translateCode(code, ctx) {
  const needs = newNeeds();
  let changed = false;
  const servos = servoNames(ctx.text);
  for (let guard = 0; guard < 40; guard++) {
    const masked = maskLiterals(code);
    CALL_RE.lastIndex = 0;
    let m, done = false;
    while ((m = CALL_RE.exec(masked))) {
      let key, object = null;
      if (m[1]) key = 'Serial.' + m[1];
      else if (m[2]) {
        if (!servos.has(m[2])) { CALL_RE.lastIndex = m.index + m[2].length; continue; }
        key = 'servo.' + m[3]; object = m[2];
      } else key = m[4];
      const open = m.index + m[0].length - 1;
      const close = matchBracket(masked, open);
      if (close < 0) continue;
      const args = splitArgs(code.slice(open + 1, close));
      const info = { before: code.slice(0, m.index), after: code.slice(close + 1), object };
      const r = T[key](args, ctx, info);
      if (!r) continue;
      const end = close + 1 + (r.consume || 0);
      const whole = code.slice(0, m.index).trim() === '' && /^\s*;\s*$/.test(code.slice(end));
      if (r.stmts && whole) {
        mergeNeeds(needs, r.needs);
        // ostatné volania vo výsledných príkazoch preložíme rekurzívne
        const out = [];
        for (const s of r.stmts) {
          const sub = translateCode(s, ctx);
          mergeNeeds(needs, sub.needs);
          if (sub.stmts) out.push(...sub.stmts); else out.push(sub.code);
        }
        return { code: out.join(' '), stmts: out, needs, changed: true };
      }
      let rep = r.expr;
      if (rep === undefined && r.stmts && r.stmts.length === 1) rep = r.stmts[0].replace(/;\s*$/, '');
      if (rep === undefined) continue;
      mergeNeeds(needs, r.needs);
      code = code.slice(0, m.index) + rep + code.slice(end);
      changed = true;
      done = true;
      break;
    }
    if (!done) break;
  }
  if (/\bbyte\b/.test(maskLiterals(code))) {
    code = code.replace(/\bbyte\b/g, 'uint8_t');
    changed = true;
  }
  if (/\b(boolean|bool)\b/.test(maskLiterals(code))) {   // bool v C neexistuje bez <stdbool.h>
    code = code.replace(/\b(boolean|bool)\b/g, 'uint8_t');
    changed = true;
  }
  const c = replaceConstants(code);
  if (c !== code) { code = c; changed = true; }
  return { code, stmts: null, needs, changed };
}

/** Arduino konštanty mimo volaní funkcií (const int POT = A0; int stav = HIGH;) – v AVR neexistujú. */
const CONSTANTS = { HIGH: '1', LOW: '0', true: '1', false: '0', LED_BUILTIN: '13', A0: '14', A1: '15', A2: '16', A3: '17', A4: '18', A5: '19' };
function replaceConstants(code) {
  const masked = maskCode(code);   // reťazce aj komentáre ostanú nedotknuté
  const re = /\b(HIGH|LOW|true|false|LED_BUILTIN|A[0-5])\b/g;
  let out = '', last = 0, m;
  while ((m = re.exec(masked))) {
    out += code.slice(last, m.index) + CONSTANTS[m[1]];
    last = m.index + m[0].length;
  }
  return last ? out + code.slice(last) : code;
}

/**
 * Preloží jeden riadok. Vráti null, ak v ňom nie je nič na preklad.
 * options: { text: celý dokument, bitStyle: 'P'|'register', keepOriginal: bool, comments: bool (predvolene true) }
 */
function translateLine(line, options = {}) {
  const ctx = { text: options.text || line, bitStyle: options.bitStyle || 'P', hoist: options.hoist || null };
  const { indent, code, comment, gap } = splitLine(line);
  if (!code) return null;
  const needs = newNeeds();
  const orig = options.keepOriginal ? `// ${code}` + (comment ? ' ' + comment.replace(/^\/\/\s*/, '| ') : '') : comment;
  const withComment = (s, i) => (i === 0 && orig ? s + (gap || ' ') + orig : s);

  // preprocesor
  if (/^#/.test(code)) {
    if (/^#\s*include\s*<Arduino\.h>$/.test(code)) {
      needs.includes.add('avr/io.h');
      if (INCLUDE_RE['avr/io.h'].test(ctx.text)) return { lines: [], needs };
      return { lines: [withComment(indent + '#include <avr/io.h>', 0)], needs };
    }
    if (/^#\s*include\s*<Servo\.h>$/.test(code)) return { lines: [], needs };
    if (/^#\s*define\s/.test(code)) {
      const c = replaceConstants(code);
      if (c !== code) return { lines: [withComment(indent + c, 0)], needs };
    }
    return null;
  }

  // deklarácia Servo objektu -> poznámka (meno si pamätáme kvôli .attach/.write)
  const sv = /^Servo\s+(\w+(?:\s*,\s*\w+)*)\s*;$/.exec(code);
  if (sv) {
    if (options.comments === false) return { lines: orig ? [indent + orig] : [], needs };
    return { lines: [`${indent}// Servo ${sv[1]} -> Timer1 (D9 = OCR1A, D10 = OCR1B)`], needs };
  }

  const r = translateCode(code, ctx);
  if (!r.changed) return null;
  mergeNeeds(needs, r.needs);
  let stmts = r.stmts || [r.code];
  if (options.comments === false) {
    stmts = stripComments(stmts);
    if (ctx.hoist) ctx.hoist.splice(0, ctx.hoist.length, ...stripComments(ctx.hoist));
  }
  return { lines: stmts.map((s, i) => withComment(indent + s, i)), needs };
}

// ---------------------------------------------------------------- vkladanie #include a pomocných funkcií

/** Vráti, čo treba vložiť (chýbajúce #include a pomocné funkcie) a kam. */
function planInsertions(text, needs, opts = {}) {
  const incs = INCLUDE_ORDER.filter((k) => needs.includes.has(k) && !INCLUDE_RE[k].test(text)).map((k) => INCLUDE_LINES[k]);
  const helpers = [];
  needs.helpers.forEach((h) => { if (!h.present.test(text)) helpers.push(opts.comments === false ? stripComments(h.code) : h.code); });
  if (!incs.length && !helpers.length) return null;

  const lines = text.split(/\r?\n/);
  let last = -1;
  for (let i = 0; i < lines.length; i++) if (/^\s*#\s*include\b/.test(lines[i])) last = i;
  if (last === -1) {
    // žiadny #include: vložíme za úvodný komentár súboru (nie nad neho)
    let inBlock = false;
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (inBlock) { last = i; if (t.includes('*/')) inBlock = false; continue; }
      if (t.startsWith('//')) { last = i; continue; }
      if (t.startsWith('/*')) { last = i; inBlock = !t.includes('*/'); continue; }
      if (t === '') continue;
      break;
    }
  }

  const out = [...incs];
  if (helpers.length) {
    out.push('');
    helpers.forEach((h, i) => { if (i) out.push(''); out.push(...h); });
    if (lines[last + 1] === undefined || lines[last + 1].trim() !== '') out.push('');
  }
  return { line: last + 1, lines: out };
}

// ---------------------------------------------------------------- uart_init pri prvom použití UART

const UART_AUTO_MARK = '// doplnené prekladačom (Serial.begin)';
const UART_USE_RE = /\buart_(?:send_string|send|receive)\s*\(/;

/**
 * Ak sa v súbore používa uart_send / uart_send_string / uart_receive, ale nikde nie je uart_init(...),
 * vráti { line, text } = riadok, ktorý treba vložiť na začiatok main() (alebo setup()). Inak null.
 */
function planUartInit(text, baud = 9600, opts = {}) {
  const masked = maskCode(text);
  if (!UART_USE_RE.test(masked) || /\buart_init\s*\(/.test(masked)) return null;
  const lines = masked.split(/\r?\n/);
  const orig = text.split(/\r?\n/);
  const head = lines.findIndex((l) => /^\s*int\s+main\s*\([^)]*\)\s*\{\s*$/.test(l))
    + 1 || lines.findIndex((l) => /^\s*void\s+setup\s*\(\s*(?:void)?\s*\)\s*\{\s*$/.test(l)) + 1;
  if (!head) return null;
  const base = /^[ \t]*/.exec(orig[head - 1])[0];
  const next = orig.slice(head).find((l) => l.trim() !== '' && l.trim() !== '}');
  const ind = next !== undefined && /^[ \t]*/.exec(next)[0].length > base.length ? /^[ \t]*/.exec(next)[0] : base + '    ';
  return { line: head, text: `${ind}uart_init(${baud});` + (opts.comments === false ? '' : `   ${UART_AUTO_MARK}`) };
}

/** Index riadku s uart_init, ktorý vložil planUartInit (aby ho neskorší Serial.begin nahradil), alebo -1. */
function findAutoUartInit(text) {
  const lines = text.split(/\r?\n/);
  const marked = lines.findIndex((l) => /\buart_init\s*\(/.test(l) && l.includes(UART_AUTO_MARK));
  if (marked >= 0) return marked;
  // bez komentárov sa značka nevkladá: holé uart_init(9600); hneď na začiatku main()/setup(), ak je v súbore ďalšie uart_init
  const masked = maskCode(text).split(/\r?\n/);
  if (masked.filter((l) => /\buart_init\s*\(/.test(l)).length < 2) return -1;
  const head = masked.findIndex((l) => /^\s*(?:int\s+main|void\s+setup)\s*\([^)]*\)\s*\{\s*$/.test(l));
  return head >= 0 && /^\s*uart_init\s*\(\s*9600\s*\)\s*;\s*$/.test(lines[head + 1] || '') ? head + 1 : -1;
}

/**
 * Do každej sekcie [env:...] v platformio.ini bez monitor_speed doplní "monitor_speed = baud".
 * replace = true: aj existujúcu inú hodnotu prepíše na baud. Vráti nový text alebo null (nič netreba meniť).
 */
function planMonitorSpeed(ini, baud = 9600, replace = false) {
  const eol = ini.includes('\r\n') ? '\r\n' : '\n';
  const lines = ini.split(/\r?\n/);
  const out = [];
  let inEnv = false;
  let has = false;
  let changed = false;
  const close = () => {
    if (!inEnv || has) return;
    let k = out.length;
    while (k > 0 && out[k - 1].trim() === '') k--;     // pred prázdne riadky na konci sekcie
    out.splice(k, 0, `monitor_speed = ${baud}`);
    changed = true;
  };
  for (const l of lines) {
    const sec = /^\s*\[([^\]]+)\]/.exec(l);
    if (sec) { close(); inEnv = /^env(:|$)/.test(sec[1].trim()); has = false; }
    else if (inEnv && /^\s*monitor_speed\s*=/.test(l)) {
      has = true;
      const v = /=\s*(\d+)/.exec(l);
      if (replace && (!v || Number(v[1]) !== baud)) { out.push(`monitor_speed = ${baud}`); changed = true; continue; }
    }
    out.push(l);
  }
  close();
  return changed ? out.join(eol) : null;
}

/** Hodnota monitor_speed z platformio.ini (prvá nájdená) alebo null. */
function monitorSpeedOf(ini) {
  const m = /^\s*monitor_speed\s*=\s*(\d+)/m.exec(ini);
  return m ? Number(m[1]) : null;
}

// ---------------------------------------------------------------- setup()/loop() -> main()

function findFunc(text, masked, name) {
  const re = new RegExp('^([ \\t]*)void\\s+' + name + '\\s*\\(\\s*(?:void)?\\s*\\)\\s*\\{', 'm');
  const m = re.exec(masked);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  const close = matchBracket(masked, open);
  if (close < 0) return null;
  return { start: m.index, end: close + 1, body: text.slice(open + 1, close) };
}

function trimBlankLines(body) {
  const ls = body.split('\n');
  while (ls.length && ls[0].trim() === '') ls.shift();
  while (ls.length && ls[ls.length - 1].trim() === '') ls.pop();
  return ls;
}

function restructure(text) {
  const masked = maskCode(text);
  if (/\bint\s+main\s*\(/.test(masked)) return text;
  const s = findFunc(text, masked, 'setup');
  const l = findFunc(text, masked, 'loop');
  if (!s && !l) return text;
  const setupLines = s ? trimBlankLines(s.body) : [];
  const loopLines = l ? trimBlankLines(l.body) : [];
  const sample = [...setupLines, ...loopLines].find((x) => x.trim() !== '');
  const unit = sample ? /^[ \t]*/.exec(sample)[0] || '    ' : '    ';

  const main = ['int main(void) {'];
  if (setupLines.length) main.push(...setupLines, '');
  main.push(`${unit}while (1) {`);
  loopLines.forEach((x) => main.push(x.trim() === '' ? '' : unit + x));
  main.push(`${unit}}`, '}');
  const mainText = main.join('\n');

  const parts = [s, l].filter(Boolean).sort((a, b) => a.start - b.start);
  let out = text;
  // neskoršiu funkciu nahradíme main(), skoršiu odstránime
  const later = parts[parts.length - 1];
  out = out.slice(0, later.start) + mainText + out.slice(later.end);
  if (parts.length === 2) {
    const first = parts[0];
    let end = first.end;
    while (out[end] === '\n' || out[end] === '\r' || out[end] === ' ' || out[end] === '\t') end++;
    out = out.slice(0, first.start) + out.slice(end);
  }
  return out;
}

// ---------------------------------------------------------------- preklad celého súboru

function translateDocument(text, options = {}) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const needs = newNeeds();
  needs.includes.add('avr/io.h');
  // nastavenia, ktoré stačia raz (PWM), sa presunú do setup() – iba ak setup() existuje
  const hasSetup = /^[ \t]*void\s+setup\s*\(/m.test(maskCode(text));
  const hoist = hasSetup ? [] : null;
  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (inBlock) { if (ln.includes('*/')) inBlock = false; continue; }
    if (/^\s*\/\*/.test(ln) && !ln.includes('*/')) { inBlock = true; continue; }
    const res = translateLine(ln, { ...options, text: lines.join('\n'), hoist });
    if (res) {
      lines.splice(i, 1, ...res.lines);
      mergeNeeds(needs, res.needs);
      i += res.lines.length - 1;
    }
  }
  let joined = lines.join('\n');
  if (hoist && hoist.length) {
    const f = findFunc(joined, maskCode(joined), 'setup');
    if (f) {
      const sample = trimBlankLines(f.body).find((x) => x.trim() !== '');
      const ind = sample ? /^[ \t]*/.exec(sample)[0] : '  ';
      const closeIdx = f.end - 1;
      const lineStart = joined.lastIndexOf('\n', closeIdx - 1) + 1;
      const insert = hoist.map((x) => ind + x).join('\n') + '\n';
      if (joined.slice(lineStart, closeIdx).trim() !== '') {   // "}" nie je na samostatnom riadku
        joined = joined.slice(0, closeIdx) + '\n' + insert + joined.slice(closeIdx);
      } else {
        joined = joined.slice(0, lineStart) + insert + joined.slice(lineStart);
      }
    }
  }
  let out = restructure(joined);
  const ui = options.uartInit === false ? null : planUartInit(out, 9600, options);
  if (ui) {
    const ls = out.split('\n');
    ls.splice(ui.line, 0, ui.text);
    out = ls.join('\n');
    needs.includes.add('uart');
  }
  const plan = planInsertions(out, needs, options);
  if (plan) {
    const ls = out.split('\n');
    ls.splice(plan.line, 0, ...plan.lines);
    out = ls.join('\n');
  }
  return { text: out.replace(/\n/g, eol), needs };
}

// ---------------------------------------------------------------- spätný preklad (pre nápovedu)

function bitsFrom(expr, port) {
  const res = [];
  const re = /<<\s*\(?\s*(\w+)/g;
  let m;
  while ((m = re.exec(expr))) {
    const t = m[1];
    let mm = /^(?:P|DD|PORT|PIN)([BCD])([0-7])$/.exec(t);
    if (mm && mm[1] === port) res.push(Number(mm[2]));
    else if (/^[0-7]$/.test(t)) res.push(Number(t));
  }
  return res;
}

/** Vysvetlí AVR riadok Arduino príkazmi (pre hover). */
function explainLine(line) {
  const { code } = splitLine(line);
  if (!code) return null;
  const out = [];
  let m;
  const pins = (port, expr) => bitsFrom(expr, port).map((b) => arduinoPinName(port, b));

  if ((m = /^DDR([BCD])\s*\|=\s*(.+);$/.exec(code))) pins(m[1], m[2]).forEach((p) => out.push(`pinMode(${p}, OUTPUT);`));
  else if ((m = /^DDR([BCD])\s*&=\s*(~.+);$/.exec(code))) pins(m[1], m[2]).forEach((p) => out.push(`pinMode(${p}, INPUT);`));
  else if ((m = /^PORT([BCD])\s*\|=\s*(.+);$/.exec(code))) pins(m[1], m[2]).forEach((p) => out.push(`digitalWrite(${p}, HIGH);   // ak je pin vstup: zapnutie pull-upu (INPUT_PULLUP)`));
  else if ((m = /^PORT([BCD])\s*&=\s*(~.+);$/.exec(code))) pins(m[1], m[2]).forEach((p) => out.push(`digitalWrite(${p}, LOW);`));
  else if ((m = /^PORT([BCD])\s*\^=\s*(.+);$/.exec(code))) pins(m[1], m[2]).forEach((p) => out.push(`digitalWrite(${p}, !digitalRead(${p}));`));

  const readRe = /PIN([BCD])\s*&\s*\(\s*1\s*<<\s*(\w+)\s*\)/g;
  while ((m = readRe.exec(code))) {
    const b = bitsFrom('<< ' + m[2], m[1]);
    if (b.length) out.push(`digitalRead(${arduinoPinName(m[1], b[0])})   // výsledok 0 = LOW, nenula = HIGH`);
  }
  if ((m = /_delay_ms\s*\((.+?)\)/.exec(code))) out.push(`delay(${m[1]});`);
  if ((m = /_delay_us\s*\((.+?)\)/.exec(code))) out.push(`delayMicroseconds(${m[1]});`);
  if ((m = /uart_init\s*\((.+?)\)/.exec(code))) out.push(`Serial.begin(${m[1]});`);
  if ((m = /uart_send_string\s*\((.+)\)/.exec(code))) out.push(`Serial.print(${m[1]});`);
  else if ((m = /uart_send\s*\((.+)\)/.exec(code))) out.push(`Serial.write(${m[1]});`);
  if (/uart_receive\s*\(\s*\)/.test(code)) out.push('Serial.read()   // ale čaká, kým znak príde');
  if (/UCSR0A\s*&\s*\(\s*1\s*<<\s*RXC0\s*\)/.test(code)) out.push('Serial.available()');
  if ((m = /adc_read\s*\(\s*(\d)\s*\)/.exec(code))) out.push(`analogRead(A${m[1]})`);
  if ((m = /\bOCR1A\s*=\s*(.+);/.exec(code))) out.push(`analogWrite(9, ...) / servo na D9 – šírka impulzu ${m[1]} tikov`);
  if ((m = /\bOCR1B\s*=\s*(.+);/.exec(code))) out.push(`analogWrite(10, ...) / servo na D10 – šírka impulzu ${m[1]} tikov`);
  if ((m = /\bOCR0A\s*=\s*(.+);/.exec(code))) out.push(`analogWrite(6, ${m[1]});   // ak je Timer0 v PWM režime`);
  if ((m = /\bOCR0B\s*=\s*(.+);/.exec(code))) out.push(`analogWrite(5, ${m[1]});   // ak je Timer0 v PWM režime`);
  if ((m = /\bOCR2A\s*=\s*(.+);/.exec(code))) out.push(`analogWrite(11, ${m[1]});`);
  if ((m = /\bOCR2B\s*=\s*(.+);/.exec(code))) out.push(`analogWrite(3, ${m[1]});`);
  if (/^sei\s*\(\s*\)\s*;$/.test(code)) out.push('interrupts();');
  if (/^cli\s*\(\s*\)\s*;$/.test(code)) out.push('noInterrupts();');
  if ((m = /^EIMSK\s*\|=.*INT([01])/.exec(code))) out.push(`attachInterrupt(digitalPinToInterrupt(${m[1] === '0' ? 2 : 3}), ...)   // povolenie`);
  if ((m = /ISR\s*\(\s*INT([01])_vect\s*\)/.exec(code))) out.push(`funkcia z attachInterrupt(digitalPinToInterrupt(${m[1] === '0' ? 2 : 3}), funkcia, ...)`);
  if (/^int\s+main\s*\(/.test(code)) out.push('void setup() + void loop()   // main = setup, while(1) = loop');
  if (/^while\s*\(\s*1\s*\)/.test(code)) out.push('void loop() { ... }');
  return out.length ? out.join('\n') : null;
}

module.exports = {
  translateLine, translateDocument, planInsertions, explainLine, restructure,
  planUartInit, findAutoUartInit, planMonitorSpeed, monitorSpeedOf, UART_AUTO_MARK, stripComments,
  resolvePin, pinInfo, splitLine, splitArgs, maskLiterals, newNeeds, mergeNeeds, arduinoPinName,
};
