'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../kontrola');
const O = require('../oprava');

const codes = (t) => K.lint(t).map((d) => d.code);
const fixAll = (t) => O.applyEdits(t, K.lint(t).filter((d) => d.fix).flatMap((d) => d.fix.edits));

const SEMAFOR = `#include <avr/io.h>
#include <avr/interrupt.h>
uint16_t ms = 0;        // chýba volatile
volatile uint8_t tl = 0;
ISR(INT0_vect) { tl = 1; ms = 0; EIMSK &= ~(1 << INT0); uart_send_string("x"); }
ISR(TIMER0_OVF_vect) { ms++; }
int main(void) {
    EIMSK |= (1 << INT0);
    while (1) {
        if (tl && ms == 977) { }
        if (tl && ms >= 3908) { tl = 0;
            EIMSK |= (1 << INT0);
        }
        OCR1A = adc_read(0) * 255 / 1023;
    }
}
`;

test('lint – nájde typické chyby zo semafora', () => {
  assert.deepEqual(codes(SEMAFOR), ['avr-volatile', 'avr-sei', 'avr-isr-pomale', 'avr-rovna-sa', 'avr-eifr', 'avr-pretecenie']);
});

test('lint – rýchle opravy', () => {
  const t = fixAll(SEMAFOR);
  assert.match(t, /^volatile uint16_t ms = 0;/m);
  assert.match(t, /ms >= 977/);
  assert.match(t, /^ {12}EIFR = \(1 << INTF0\);.*\n {12}EIMSK \|= \(1 << INT0\);/m);
  assert.match(t, /^ {4}sei\(\);.*\n {4}while \(1\)/m);
  assert.match(t, /OCR1A = \(long\)adc_read\(0\) \* 255/);
  assert.deepEqual(codes(t), ['avr-isr-pomale'], 'po opravách ostane len upozornenie bez automatickej opravy');
});

test('lint – bez falošných hlásení', () => {
  const ok = [
    // správny kód z cvičení
    `#include <avr/io.h>\n#include <avr/interrupt.h>\nvolatile uint16_t i = 0;\nISR(TIMER0_OVF_vect) {\n    i++;\n    if (i >= 977) { i = 0; uart_send('M'); }\n}\nint main(void) {\n    TIMSK0 |= (1 << TOIE0);\n    sei();\n    while (1) { if (i == 0) { } }\n}\n`,
    // const, lokálne premenné, komentáre a reťazce
    `const uint8_t T = 5;\nint main(void) {\n    uint16_t x = 3; // ms == 977, ISR(\n    char *s = "ADC * 1000";\n    while (1) { x = x * 1000; }\n}\n`,
    // 32-bit výpočty
    `int main(void) {\n    uint16_t a = adc_read(0);\n    long b = (long)a * 5000 / 1023;\n    uint32_t c = adc_read(1);\n    c = c * 1000;\n    OCR1A = adc_read(2) * 64;\n    OCR1B = 255UL * ADC;\n    while (1) {}\n}\n`,
    // prerušenie povolené cez SREG, EIFR pred opätovným povolením
    `volatile uint8_t f;\nISR(INT1_vect) { f = 1; EIMSK &= ~(1 << INT1); }\nint main(void) {\n    EIMSK |= (1 << INT1);\n    SREG |= 0x80;\n    while (1) { if (f) { f = 0;\n        EIFR = (1 << INTF1);\n        EIMSK |= (1 << INT1); } }\n}\n`,
  ];
  for (const t of ok) assert.deepEqual(K.lint(t), [], t);
});

test('lint – ADC v premennej, opačné poradie, výpis a čakanie v ISR', () => {
  const t = `uint16_t h;\nint main(void) {\n    h = adc_read(0);\n    OCR1A = h * 255 / 1023;\n    OCR1B = 5000 * ADC;\n}\nISR(TIMER1_OVF_vect) { _delay_ms(10); printf("x"); }\n`;
  assert.deepEqual(codes(t), ['avr-pretecenie', 'avr-pretecenie', 'avr-sei', 'avr-isr-pomale', 'avr-isr-pomale']);
  assert.match(fixAll(t), /OCR1A = \(long\)h \* 255[\s\S]*OCR1B = 5000 \* \(long\)ADC/);
});

test('blank / functions – komentáre a reťazce nemenia offsety', () => {
  const t = 'int a; /* { */\nchar *s = "}{";\nvoid f(void) { if (1) { a++; } }\nISR(X_vect) {}\n';
  const b = K.blank(t);
  assert.equal(b.length, t.length);
  assert.deepEqual(K.functions(b).map((f) => [f.name, f.isr]), [['f', null], ['ISR', 'X_vect']]);
  assert.deepEqual(K.globals(b, K.functions(b)).map((g) => g.name), ['a', 's']);
});
