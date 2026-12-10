'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../casovac');
const P = require('../preklad');

test('parse – jednotky a desatinná čiarka', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) / b < 1e-12, `${a} vs ${b}`);
  near(C.parse('1 ms').period, 1e-3);
  near(C.parse('250us').period, 250e-6);
  near(C.parse('0,5 s').period, 0.5);
  near(C.parse('1 kHz').period, 1e-3);
  near(C.parse('20').period, 20e-3);
  near(C.parse('50', 'Hz').freq, 50);
  assert.equal(C.parse('abc'), null);
  assert.equal(C.parse('0 ms'), null);
  assert.equal(C.parse('5 km'), null);
});

test('CTC – hodnoty ako v cvičeniach (1 ms = Timer0, preddelička 64, OCR0A 249)', () => {
  const o = C.ctcOptions(1e-3);
  assert.deepEqual(o.map((x) => [x.timer, x.presc, x.top, x.err]), [[0, 64, 249, 0], [2, 64, 249, 0], [1, 1, 15999, 0]]);
  assert.deepEqual(C.ctcOptions(1).map((x) => [x.timer, x.presc, x.top]), [[1, 256, 62499]]);
  assert.deepEqual(C.ctcOptions(5), [], '5 s sa do jedného prerušenia nezmestí');
  assert.equal(C.fmtTime(C.ctcMax()), '4,1943 s');
  assert.equal(C.describe(C.ctcOptions(10e-3)[1]).description, '9,984 ms (odchýlka -0,16 %)');
});

test('PWM – Timer1 s ICR1 presne, 8-bit časovače len blízke frekvencie', () => {
  const o = C.pwmOptions(1000);
  assert.deepEqual(o.map((x) => [x.timer, x.presc, x.top]), [[1, 1, 15999], [0, 64, 255], [2, 64, 255]]);
  assert.deepEqual(C.pwmOptions(20000).map((x) => x.timer), [1], 'pevné 7,8 kHz je od 20 kHz príliš ďaleko');
  assert.equal(C.describe(C.pwmOptions(490)[0]).description.split(' (')[1].split(')')[0], 'odchýlka < 0,01 %');
});

test('code – registre a bity', () => {
  const t2 = C.code(C.ctcOptions(1e-3)[1]);
  assert.match(t2.init.join('\n'), /TCCR2A = \(1 << WGM21\);[\s\S]*TCCR2B = \(1 << CS22\);[\s\S]*OCR2A = 249;[\s\S]*TIMSK2 \|= \(1 << OCIE2A\);/);
  assert.equal(t2.isr.vector, 'TIMER2_COMPA_vect');
  const p1 = C.code(C.pwmOptions(50)[0]).init.join('\n');
  assert.match(p1, /DDRB \|= \(1 << PB1\);[\s\S]*TCCR1A = \(1 << COM1A1\) \| \(1 << WGM11\);[\s\S]*TCCR1B = \(1 << WGM13\) \| \(1 << WGM12\) \| \(1 << CS11\);[\s\S]*ICR1 = 39999;/);
});

test('planInsert – nastavenie na kurzor, ISR pred main, include a sei()', () => {
  const src = '#include <avr/io.h>\n\nint main(void) {\n    DDRB = 0xFF;\n    while (1) {\n    }\n}\n';
  const plan = C.planInsert(src, 4, C.ctcOptions(1e-3)[0]);
  const ls = src.split('\n');
  for (const p of [...plan].sort((a, b) => b.line - a.line)) ls.splice(p.line, 0, p.text);
  const out = ls.join('\n');
  assert.match(out, /^#include <avr\/io\.h>\n#include <avr\/interrupt\.h>\n\nISR\(TIMER0_COMPA_vect\) \{\n {4}\/\/ každých 1 ms\n\}\n\nint main/);
  assert.match(out, /\n {4}TIMSK0 \|= \(1 << OCIE0A\);.*\n {4}sei\(\);.*\n {4}while \(1\)/);
  assert.deepEqual(C.usedTimers(out), [0]);
  // ISR a sei už existujú, kurzor na "}" → odsadenie o úroveň hlbšie
  const again = C.planInsert(out, out.split('\n').indexOf('}'), C.ctcOptions(1e-3)[0]);
  assert.equal(again.length, 1);
  assert.match(again[0].text, /^ {4}\/\/ Timer0/);
});

test('vygenerované nastavenia sa dajú preložiť (avr-gcc z PlatformIO)', { skip: !P.findAvrGcc() && 'avr-gcc nie je nainštalované' }, async () => {
  const src = '#include <avr/io.h>\n\nint main(void) {\n    while (1) {\n    }\n}\n';
  for (const o of [...C.ctcOptions(1e-3), ...C.ctcOptions(0.25), ...C.ctcOptions(40e-6), ...C.pwmOptions(1000), ...C.pwmOptions(50)]) {
    const ls = src.split('\n');
    for (const p of [...C.planInsert(src, 3, o)].sort((a, b) => b.line - a.line)) ls.splice(p.line, 0, p.text);
    const r = await P.syntaxCheck(ls.join('\n'), {});
    assert.deepEqual(r.errors, [], `Timer${o.timer} ${o.mode}`);
  }
});

test('syntaxCheck / newErrors', { skip: !P.findAvrGcc() && 'avr-gcc nie je nainštalované' }, async () => {
  const ok = await P.syntaxCheck('#include <avr/io.h>\nint main(void) { DDRB = 1; return 0; }\n', {});
  assert.deepEqual(ok.errors, []);
  const bad = await P.syntaxCheck('#include <avr/io.h>\nint main(void) { DDRB = 1 return 0; }\n', {});
  assert.equal(bad.errors[0].line, 2);
  assert.deepEqual(P.newErrors(bad.errors, bad.errors), []);
  assert.equal(P.newErrors([], bad.errors).length, bad.errors.length);
  assert.deepEqual(await P.syntaxCheck('x', { gcc: null }), { tool: null, errors: [] });
});

test('planInsert bez komentárov', () => {
  const o = C.ctcOptions(0.001, 16e6).find((x) => x.timer === 0);
  const text = '#include <avr/io.h>\n\nint main(void) {\n    \n}';
  const on = C.planInsert(text, 3, o).map((r) => r.text).join('\n');
  const off = C.planInsert(text, 3, o, '    ', { comments: false }).map((r) => r.text).join('\n');
  assert.ok(on.includes('//') && !off.includes('//'), off);
  assert.ok(off.includes('    OCR0A = 249;') && off.includes('    sei();') && off.includes('ISR(TIMER0_COMPA_vect) {\n}'), off);
});
