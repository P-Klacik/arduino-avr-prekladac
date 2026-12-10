'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../kontrola');
const O = require('../oprava');

const OLD = new Set(['avr-volatile', 'avr-sei', 'avr-isr-pomale', 'avr-rovna-sa', 'avr-eifr', 'avr-pretecenie']);
const codes = (t) => K.lint(t).map((d) => d.code).filter((c) => OLD.has(c));   // pravidlá z 1.4.0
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
    '#include <avr/io.h>\n#include <avr/interrupt.h>\n#include "uart_arduino.h"\nvolatile uint16_t i = 0;\nISR(TIMER0_OVF_vect) {\n    i++;\n    if (i >= 977) { i = 0; uart_send(\'M\'); }\n}\nint main(void) {\n    uart_init(9600);\n    TCCR0B = (1 << CS01) | (1 << CS00);\n    TIMSK0 |= (1 << TOIE0);\n    sei();\n    while (1) { }\n}\n',
    // const, lokálne premenné, komentáre a reťazce
    '#include <avr/io.h>\nconst uint8_t T = 5;\nint main(void) {\n    uint16_t x = 3; // ms == 977, ISR(\n    char *s = "ADC * 1000; PORTB = 13";\n    while (1) { x = x * 1000; }\n}\n',
    // 32-bit výpočty, ADC, PWM
    '#include <avr/io.h>\nuint16_t adc_read(uint8_t k) {\n    ADMUX = (1 << REFS0) | (k & 0x07);\n    ADCSRA |= (1 << ADSC);\n    while (ADCSRA & (1 << ADSC));\n    return ADC;\n}\nint main(void) {\n    DDRB |= (1 << PB1) | (1 << PB2);\n    ADCSRA = (1 << ADEN) | (1 << ADPS2) | (1 << ADPS1) | (1 << ADPS0);\n    TCCR1A = (1 << COM1A1) | (1 << COM1B1) | (1 << WGM10);\n    TCCR1B = (1 << WGM12) | (1 << CS11);\n    uint16_t a = adc_read(0);\n    long b = (long)a * 5000 / 1023;\n    uint32_t c = adc_read(1);\n    c = c * 1000;\n    OCR1A = adc_read(2) * 64;\n    OCR1B = 255UL * ADC;\n    while (1) { }\n}\n',
    // prerušenie povolené cez SREG, EIFR pred opätovným povolením, tlačidlo s pull-upom
    '#include <avr/io.h>\n#include <avr/interrupt.h>\nvolatile uint8_t f;\nISR(INT1_vect) { f = 1; EIMSK &= ~(1 << INT1); }\nint main(void) {\n    DDRB |= (1 << PB5);\n    DDRD &= ~(1 << PD3);\n    PORTD |= (1 << PD3);\n    EICRA |= (1 << ISC11);\n    EIMSK |= (1 << INT1);\n    SREG |= 0x80;\n    while (1) {\n        if (f) {\n            f = 0;\n            PORTB ^= (1 << PB5);\n            EIFR = (1 << INTF1);\n            EIMSK |= (1 << INT1);\n        }\n        if (!(PIND & (1 << PD3))) { PORTB |= (1 << PB5); }\n        switch (f) {\n        case 0:\n        case 1:\n            break;\n        default:\n            f = 0;\n        }\n    }\n}\n',
  ];
  for (const t of ok) assert.deepEqual(K.lint(t).map((d) => `${d.code}: ${d.message}`), [], t);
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

// ------------------------------------------------------------ 1.5.0: ďalšie časté chyby
const INC = '#include <avr/io.h>\n#include <avr/interrupt.h>\n#include <util/delay.h>\n#include "uart_arduino.h"\n';
/** Celý program: pre = globálne, init = pred slučkou, loop = v slučke, post = za main. */
const prog = ({ pre = '', init = '', loop = '', post = '' } = {}) =>
  `${INC}${pre}\nint main(void) {\n    uart_init(9600);\n${init}\n    sei();\n    while (1) {\n${loop}\n    }\n}\n${post}`;
/** Overí, že kontrola nájde `code` a že oprava č. `n` vytvorí text obsahujúci `want`. */
function finds(text, code, want, n = 0) {
  const d = K.lint(text).find((x) => x.code === code);
  assert.ok(d, `chýba ${code} v:\n${text}\nnájdené: ${K.lint(text).map((x) => x.code)}`);
  if (want !== undefined) {
    assert.ok(d.fixes[n], `${code} nemá opravu č. ${n}`);
    const out = O.applyEdits(text, d.fixes[n].edits);
    for (const w of [].concat(want)) assert.ok(out.includes(w), `${code}: po oprave chýba ${JSON.stringify(w)}:\n${out}`);
  }
  return d;
}

test('bitové operácie', () => {
  finds(prog({ init: '    DDRB &= ~(1 << PB0) | (1 << PB2);' }), 'avr-not-zatvorka', 'DDRB &= ~((1 << PB0) | (1 << PB2));');
  finds(prog({ init: '    DDRB |= (1 << PB5);', loop: '        PORTB |= ~(1 << PB5);' }), 'avr-or-not', 'PORTB &= ~(1 << PB5);');
  const t = prog({ init: '    DDRB |= (1 << PB5);', loop: '        PORTB &= (1 << PB5);' });
  finds(t, 'avr-and-bez-not', 'PORTB &= ~(1 << PB5);', 0);
  finds(t, 'avr-and-bez-not', 'PORTB |= (1 << PB5);', 1);
  finds(prog({ init: '    DDRB |= (1 << PB4) | (1 << PB5);\n    PORTB |= (1 << PB4);', loop: '        PORTB = (1 << PB5);' }), 'avr-port-prepis', 'PORTB |= (1 << PB5);');
  finds(prog({ init: '    DDRB |= (1 << PB5);\n    DDRB = (1 << PB4);' }), 'avr-port-prepis', 'DDRB |= (1 << PB4);');
  finds(prog({ init: '    DDRB |= (1 << PB5) | (1 < PB4);' }), 'avr-mensi-ako', '(1 << PB4)');
});

test('piny a porty', () => {
  finds(prog({ init: '    DDRD &= ~(1 << PD2);\n    PORTB |= (1 << PD2);' }), 'avr-zly-port', 'PORTD |= (1 << PD2);');
  finds(prog({ init: '    DDRD &= ~(1 << PD2);\n    PORTD |= (1 << PD2);', loop: '        if (!(PINB & (1 << PD2))) { }' }), 'avr-zly-port', '!(PIND & (1 << PD2))');
  finds(prog({ init: '    DDRB |= (1 << 13);' }), 'avr-arduino-pin', 'DDRB |= (1 << PB5);');
  finds(prog({ init: '    DDRD |= (1 << 9);' }), 'avr-arduino-pin', 'DDRB |= (1 << PB1);');
  finds(prog({ init: '    DDRB |= PB5;' }), 'avr-bez-posunu', 'DDRB |= (1 << PB5);');
  finds(prog({ init: '    PORTD |= (1 << PD2);', loop: '        if (PIND & PD2) { }' }), 'avr-bez-posunu', 'PIND & (1 << PD2)');
  finds(prog({ init: '    PORTD |= (1 << PD2);', loop: '        if (!PIND & (1 << PD2)) { }' }), 'avr-negacia', 'if (!(PIND & (1 << PD2)))');
  finds(prog({ init: '    PORTD |= (1 << PD2);', loop: '        if (PIND & (1 << PD2) == 0) { }' }), 'avr-priorita', 'if ((PIND & (1 << PD2)) == 0)');
  finds(prog({ init: '    PORTD |= (1 << PD2);', loop: '        if ((PIND & (1 << PD2)) == 1) { }' }), 'avr-rovna-1', '(PIND & (1 << PD2)) != 0');
  finds(prog({ init: '    DDRD &= ~(1 << PD2);\n    PORTD |= (1 << PD2);', loop: '        if (!(PORTD & (1 << PD2))) { }' }), 'avr-port-citanie', '!(PIND & (1 << PD2))');
  finds(prog({ loop: '        PORTB ^= (1 << PB5);\n        _delay_ms(500);' }), 'avr-chyba-ddr', 'int main(void) {\n    DDRB |= (1 << PB5);\n    uart_init');
  const pu = finds(prog({ init: '    DDRD &= ~(1 << PD2);', loop: '        if (!(PIND & (1 << PD2))) { }' }), 'avr-pullup', '    DDRD &= ~(1 << PD2);\n    PORTD |= (1 << PD2);   // pull-up');
  assert.equal(pu.severity, 'info');
  finds(prog({ init: '    TCCR1A = (1 << COM1A1) | (1 << WGM10);\n    TCCR1B = (1 << WGM12) | (1 << CS11);' }), 'avr-pwm-ddr', 'TCCR1A = (1 << COM1A1) | (1 << WGM10);\n    DDRB |= (1 << PB1);');
});

test('prerušenia', () => {
  finds(prog({ post: 'ISR(TIMER0_OVF) { }\n' }), 'avr-isr-nazov', 'ISR(TIMER0_OVF_vect)');
  finds(prog({ post: 'ISR(TIM0_OVF_vect) { }\n' }), 'avr-isr-nazov', 'ISR(TIMER0_OVF_vect)');
  finds(prog({ init: '    TCCR1B = (1 << WGM12) | (1 << CS12);\n    OCR1A = 62499;', post: 'ISR(TIMER1_COMPA_vect) { }\n' }), 'avr-isr-nepovolene',
    '    TIMSK1 |= (1 << OCIE1A);\n    sei();');
  const r = finds(prog({ init: '    TCCR0B = (1 << CS01) | (1 << CS00);\n    TIMSK0 |= (1 << TOIE0);' }), 'avr-chyba-isr', 'ISR(TIMER0_OVF_vect) {\n}\n\nint main');
  assert.equal(r.severity, 'error');
  finds(prog({ init: '    TCCR0A = (1 << WGM01);\n    OCR0A = 249;\n    TIMSK0 |= (1 << OCIE0A);', post: 'ISR(TIMER0_COMPA_vect) { }\n' }), 'avr-casovac-stoji');
  finds(prog({ init: '    TCCR0A = (1 << WGM01);\n    TCCR0B = (1 << CS01) | (1 << CS00);\n    OCR0A = 249;\n    TIMSK0 |= (1 << TOIE0);', post: 'ISR(TIMER0_OVF_vect) { }\n' }),
    'avr-ctc-ovf', ['TIMSK0 |= (1 << OCIE0A);', 'ISR(TIMER0_COMPA_vect)']);
  finds(prog({ post: 'ISR(INT0_vect) {\n    sei();\n}\n', init: '    EIMSK |= (1 << INT0);' }), 'avr-isr-sei', 'ISR(INT0_vect) {\n}');
  finds(`${INC}volatile uint8_t f;\nISR(INT0_vect) { f = 1; }\nint main(void) {\n    EIMSK |= (1 << INT0);\n    sei();\n    cli();\n    while (1) { }\n}\n`, 'avr-cli');
  const shadow = `${INC}volatile uint16_t ms;\nISR(TIMER0_OVF_vect) { ms++; }\nint main(void) {\n    uint16_t ms = 0;\n    TCCR0B = (1 << CS01);\n    TIMSK0 |= (1 << TOIE0);\n    sei();\n    while (1) { if (ms > 5) { } }\n}\n`;
  finds(shadow, 'avr-zakryva', '    ms = 0;\n');
  const at = finds(`${INC}volatile uint16_t ms;\nISR(TIMER0_OVF_vect) { ms++; }\nint main(void) {\n    TCCR0B = (1 << CS01);\n    TIMSK0 |= (1 << TOIE0);\n    sei();\n    while (1) { if (ms > 500) { } }\n}\n`, 'avr-atomicke');
  assert.equal(at.severity, 'info');
  assert.ok(!K.lint(`${INC}volatile uint16_t ms;\nISR(TIMER0_OVF_vect) { ms++; }\nint main(void) {\n    TCCR0B = (1 << CS01);\n    TIMSK0 |= (1 << TOIE0);\n    sei();\n    while (1) {\n        cli();\n        uint16_t k = ms;\n        sei();\n        if (k > 500) { }\n    }\n}\n`).some((x) => x.code === 'avr-atomicke'), 'cli/sei chráni čítanie');
});

test('časovače a ADC', () => {
  finds(prog({ init: '    OCR0A = 300;' }), 'avr-rozsah');
  finds(prog({ init: '    OCR1A = 70000;' }), 'avr-rozsah');
  finds(prog({ init: '    ADMUX = (1 << REFS0);\n    ADCSRA |= (1 << ADSC);' }), 'avr-adc-aden', '    ADCSRA |= (1 << ADEN);   // zapnúť ADC\n    ADCSRA |= (1 << ADSC);');
  finds(prog({ init: '    ADMUX = (1 << REFS0);\n    ADCSRA = (1 << ADEN);' }), 'avr-adc-delicka', 'ADCSRA = (1 << ADEN) | (1 << ADPS2) | (1 << ADPS1) | (1 << ADPS0);');
  finds(prog({ pre: 'uint16_t citaj(uint8_t kanal) {\n    ADMUX = kanal;\n    ADCSRA |= (1 << ADSC);\n    while (ADCSRA & (1 << ADSC));\n    return ADC;\n}\n', init: '    ADCSRA = (1 << ADEN) | (1 << ADPS2) | (1 << ADPS1) | (1 << ADPS0);' }),
    'avr-admux', 'ADMUX = (1 << REFS0) | kanal;');
  finds(prog({ pre: 'uint16_t x;', loop: '        x = (ADCH << 8) | ADCL;' }), 'avr-adcl', 'x = ADC;');
});

test('čísla a výpočty', () => {
  finds(prog({ loop: '        OCR1A = adc_read(0) / 1023 * 255;' }), 'avr-delenie', 'OCR1A = (long)adc_read(0) * 255 / 1023;');
  finds(prog({ pre: 'uint32_t t = 60 * 1000;' }), 'avr-konstanta', 'uint32_t t = 60UL * 1000;');
  finds(`${INC}uint8_t i = 0;\nISR(TIMER0_OVF_vect) {\n    i++;\n    if (i == 977) { i = 0; }\n}\nint main(void) { TCCR0B = 3; TIMSK0 = 1; sei(); while (1) { } }\n`,
    'avr-rozsah-premennej', 'uint16_t i = 0;');
  finds(prog({ loop: '        for (uint8_t k = 0; k < 300; k++) { }' }), 'avr-rozsah-premennej', 'for (uint16_t k = 0; k < 300; k++)');
  assert.ok(!K.lint(prog({ pre: 'uint32_t t = 60UL * 1000;\nuint16_t d = 977 * 4;' })).some((x) => x.code === 'avr-konstanta'));
});

test('syntax a logika', () => {
  finds(prog({ pre: 'uint8_t x;', loop: '        if (x > 5);\n        x++;' }), 'avr-if-strednik', 'if (x > 5)\n');
  finds(prog({ pre: 'uint8_t x;', loop: '        if (x = 5) { }' }), 'avr-priradenie', 'if (x == 5)');
  finds(prog({ pre: 'uint8_t x;', loop: '        x == 5;' }), 'avr-porovnanie-prikaz', '        x = 5;');
  finds(prog({ pre: 'uint8_t x;', loop: '        switch (x) {\n        case 1:\n            x = 2;\n        case 2:\n            x = 3;\n            break;\n        }' }),
    'avr-switch-break', '            x = 2;\n            break;\n        case 2:');
  assert.ok(!K.lint(prog({ pre: 'uint8_t x;', loop: '        switch (x) {\n        case 1:\n        case 2:\n            x = 3;\n            break;\n        default:\n            x = 0;\n        }' })).some((x) => x.code === 'avr-switch-break'), 'prázdny case a default na konci sú OK');
  finds(`${INC}int main(void) {\n    DDRB |= (1 << PB5);\n}\n`, 'avr-main-koniec', '    DDRB |= (1 << PB5);\n    while (1) {\n    }\n}');
  assert.ok(!K.lint(prog({ pre: 'uint8_t x;', loop: '        while ((x = 3) != 0) { }\n        if (x <= 5 && x >= 1 && x != 2) { }' })).some((x) => x.code === 'avr-priradenie'));
});

test('include, F_CPU, _delay_ms, UART a Arduino funkcie', () => {
  finds('#include <avr/io.h>\nint main(void) {\n    DDRB |= (1 << PB5);\n    while (1) { _delay_ms(100); }\n}\n', 'avr-include', '#include <avr/io.h>\n#include <util/delay.h>\nint main');
  finds('#include <avr/io.h>\nISR(INT0_vect) { }\nint main(void) {\n    EIMSK |= (1 << INT0);\n    sei();\n    while (1) { }\n}\n', 'avr-include', '#include <avr/interrupt.h>');
  finds('int main(void) {\n    DDRB |= (1 << PB5);\n    while (1) { }\n}\n', 'avr-include', '#include <avr/io.h>\nint main');
  assert.ok(!K.lint('#include <avr/interrupt.h>\nint main(void) {\n    DDRB |= (1 << PB5);\n    while (1) { }\n}\n').some((x) => x.code === 'avr-include'), 'avr/interrupt.h obsahuje avr/io.h');
  finds('#include <util/delay.h>\n#define F_CPU 16000000UL\n#include <avr/io.h>\nint main(void) { while (1) { _delay_ms(1); } }\n', 'avr-fcpu', '#define F_CPU 16000000UL\n#include <util/delay.h>\n#include <avr/io.h>');
  finds(prog({ pre: 'uint16_t cas = 100;', loop: '        _delay_ms(cas);' }), 'avr-delay-premenna', 'for (uint16_t d = 0; d < cas; d++) _delay_ms(1);');
  assert.ok(!K.lint(prog({ pre: '#define CAS 100\nconst uint16_t C2 = 5;', loop: '        _delay_ms(CAS);\n        _delay_ms(C2 * 2);\n        _delay_us(F_CPU / 1000000UL);' })).some((x) => x.code === 'avr-delay-premenna'));
  finds(prog({ loop: '        uart_send("M");' }), 'avr-uart-retazec', "uart_send('M');");
  finds(prog({ loop: '        uart_send("ahoj");' }), 'avr-uart-retazec', 'uart_send_string("ahoj");');
  finds(prog({ loop: "        uart_send_string('x');" }), 'avr-uart-retazec', 'uart_send_string("x");');
  finds(prog({ pre: 'uint16_t hodnota;', loop: '        uart_send(hodnota);' }), 'avr-uart-cislo');
  assert.ok(!K.lint(prog({ pre: 'uint8_t c;', loop: '        c = uart_receive();\n        uart_send(c);' })).some((x) => x.code === 'avr-uart-cislo'), 'echo znaku je OK');
  finds(`${INC}int main(void) {\n    uart_send_string("ahoj");\n    while (1) { }\n}\n`, 'avr-uart-init', 'int main(void) {\n    uart_init(9600);');
  finds(prog({ loop: '        digitalWrite(13, HIGH);' }), 'avr-arduino');
  assert.deepEqual(K.lint('#include <Arduino.h>\nvoid setup() { pinMode(13, OUTPUT); }\nvoid loop() { digitalWrite(13, HIGH); delay(500); }\n').filter((x) => x.code === 'avr-arduino'), [], 'Arduino projekt');
});

test('opravy sa dajú preložiť (avr-gcc)', { skip: !require('../preklad').findAvrGcc() && 'bez avr-gcc' }, async () => {
  const P = require('../preklad');
  const fs = require('fs');
  const path = require('path');
  const inc = fs.mkdtempSync(path.join(require('os').tmpdir(), 'avr-lint-'));
  fs.copyFileSync(path.join(__dirname, '..', 'templates', 'uart_arduino.h'), path.join(inc, 'uart_arduino.h'));
  const cases = [
    prog({ init: '    DDRB &= ~(1 << PB0) | (1 << PB2);' }),
    prog({ init: '    DDRB |= (1 << 13);' }),
    prog({ loop: '        PORTB ^= (1 << PB5);\n        _delay_ms(500);' }),
    prog({ init: '    TCCR0B = (1 << CS01) | (1 << CS00);\n    TIMSK0 |= (1 << TOIE0);' }),
    prog({ init: '    TCCR1B = (1 << WGM12) | (1 << CS12);\n    OCR1A = 62499;', post: 'ISR(TIMER1_COMPA_vect) { }\n' }),
    prog({ init: '    TCCR0A = (1 << WGM01);\n    TCCR0B = (1 << CS01) | (1 << CS00);\n    OCR0A = 249;\n    TIMSK0 |= (1 << TOIE0);', post: 'ISR(TIMER0_OVF_vect) { }\n' }),
    prog({ pre: 'uint16_t cas = 100;', loop: '        _delay_ms(cas);' }),
    prog({ pre: 'uint8_t x;', loop: '        switch (x) {\n        case 1:\n            x = 2;\n        case 2:\n            x = 3;\n            break;\n        }' }),
    `${INC}int main(void) {\n    DDRB |= (1 << PB5);\n}\n`,
    '#include <avr/io.h>\nint main(void) {\n    DDRB |= (1 << PB5);\n    while (1) { _delay_ms(100); }\n}\n',
  ];
  for (const c of cases) {
    let t = c;
    for (let k = 0; k < 5; k++) {                          // opravy postupne, kým nejaká existuje
      const d = K.lint(t).find((x) => x.fixes.length && x.severity !== 'info');
      if (!d) break;
      t = O.applyEdits(t, d.fixes[0].edits);
    }
    const r = await P.syntaxCheck(t, { dir: inc });
    assert.deepEqual(r.errors, [], t);
  }
});

test('rýchle opravy bez komentárov (comments = false)', () => {
  const src = prog({ init: 'ADMUX = (1 << REFS0);\nADCSRA |= (1 << ADSC);' });
  const withC = K.lint(src).filter((d) => d.code === 'avr-adc-aden')[0];
  const noC = K.lint(src, { comments: false }).filter((d) => d.code === 'avr-adc-aden')[0];
  assert.ok(withC && noC, 'nájde chýbajúci ADEN');
  assert.match(withC.fix.edits[0].text, /\/\/ zapnúť ADC/);
  assert.ok(!noC.fix.edits[0].text.includes('//') && noC.fix.edits[0].text.includes('ADCSRA |= (1 << ADEN);'), noC.fix.edits[0].text);
  // úryvky bez komentára sa nemenia
  const a = K.lint('int x;\nint main(void) {\n  if (x = 5) {}\n  while (1) {}\n}\n');
  const b = K.lint('int x;\nint main(void) {\n  if (x = 5) {}\n  while (1) {}\n}\n', { comments: false });
  assert.deepEqual(b.map((d) => d.fixes), a.map((d) => d.fixes));
});
