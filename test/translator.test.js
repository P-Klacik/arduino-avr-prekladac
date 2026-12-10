'use strict';
// Spustenie: node test/translator.test.js   (alebo cez Electron z VS Code, pozri README)
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../translator');

const tl = (line, text) => {
  const r = T.translateLine(line, { text: text || line });
  return r ? r.lines : null;
};

test('pinMode', () => {
  assert.deepEqual(tl('  pinMode(13, OUTPUT);'), ['  DDRB |= (1 << PB5);']);
  assert.deepEqual(tl('pinMode(2, INPUT);'), ['DDRD &= ~(1 << PD2);']);
  assert.deepEqual(tl('pinMode(A0, INPUT);'), ['DDRC &= ~(1 << PC0);']);
  assert.deepEqual(tl('pinMode(3, INPUT_PULLUP);'), ['DDRD &= ~(1 << PD3);', 'PORTD |= (1 << PD3);']);
  assert.deepEqual(tl('pinMode(LED_BUILTIN, OUTPUT);'), ['DDRB |= (1 << PB5);']);
});

test('pinMode – symbolické piny', () => {
  const doc = 'const int ledPin = 12;\n#define TLAC 4\nint x = A2;\n';
  assert.deepEqual(tl('pinMode(ledPin, OUTPUT);', doc), ['DDRB |= (1 << PB4);']);
  assert.deepEqual(tl('pinMode(TLAC, INPUT_PULLUP);', doc), ['DDRD &= ~(1 << PD4);', 'PORTD |= (1 << PD4);']);
  assert.deepEqual(tl('pinMode(x, INPUT);', doc), ['DDRC &= ~(1 << PC2);']);
  assert.equal(tl('pinMode(nepoznam, OUTPUT);', doc), null);
});

test('štýl názvov bitov "register"', () => {
  const r = T.translateLine('pinMode(13, OUTPUT);', { bitStyle: 'register' });
  assert.deepEqual(r.lines, ['DDRB |= (1 << DDB5);']);
  const w = T.translateLine('digitalWrite(13, HIGH);', { bitStyle: 'register' });
  assert.deepEqual(w.lines, ['PORTB |= (1 << PORTB5);']);
});

test('digitalWrite', () => {
  assert.deepEqual(tl('digitalWrite(13, HIGH);'), ['PORTB |= (1 << PB5);']);
  assert.deepEqual(tl('digitalWrite(13, LOW); // zhasni'), ['PORTB &= ~(1 << PB5); // zhasni']);
  assert.deepEqual(tl('digitalWrite(13, !digitalRead(13));'), ['PORTB ^= (1 << PB5);']);
  assert.deepEqual(tl('digitalWrite(8, stav);'), ['if (stav) PORTB |= (1 << PB0); else PORTB &= ~(1 << PB0);']);
  assert.deepEqual(tl('if (x) digitalWrite(13, HIGH);'), ['if (x) PORTB |= (1 << PB5);']);
});

test('digitalRead', () => {
  assert.deepEqual(tl('if (digitalRead(2) == LOW) {'), ['if (!(PIND & (1 << PD2))) {']);
  assert.deepEqual(tl('if (digitalRead(2) == HIGH) {'), ['if ((PIND & (1 << PD2))) {']);
  assert.deepEqual(tl('if (digitalRead(2) != HIGH) {'), ['if (!(PIND & (1 << PD2))) {']);
  assert.deepEqual(tl('if (!digitalRead(2)) {'), ['if (!(PIND & (1 << PD2))) {']);
  assert.deepEqual(tl('while (digitalRead(9)) {}'), ['while ((PINB & (1 << PB1))) {}']);
  assert.deepEqual(tl('int s = digitalRead(2);'), ['int s = ((PIND >> PD2) & 1);']);
  assert.deepEqual(tl('if (digitalRead(2) == LOW && digitalRead(3) == LOW) {'),
    ['if (!(PIND & (1 << PD2)) && !(PIND & (1 << PD3))) {']);
});

test('delay', () => {
  const r = T.translateLine('delay(500);');
  assert.deepEqual(r.lines, ['_delay_ms(500);']);
  assert.ok(r.needs.includes.has('util/delay.h'));
  assert.deepEqual(tl('delayMicroseconds(10);'), ['_delay_us(10);']);
  assert.deepEqual(tl('delay(cas);'), ['for (uint16_t i_ = 0; i_ < (cas); i_++) _delay_ms(1);']);
  assert.deepEqual(tl('delay(PAUZA);'), ['_delay_ms(PAUZA);']);
});

test('Serial', () => {
  assert.deepEqual(tl('Serial.begin(9600);'), ['uart_init(9600);']);
  assert.deepEqual(tl('Serial.print("Ahoj");'), ['uart_send_string("Ahoj");']);
  assert.deepEqual(tl('Serial.println("Ahoj");'), ['uart_send_string("Ahoj\\r\\n");']);
  assert.deepEqual(tl('Serial.println(F("Ahoj"));'), ['uart_send_string("Ahoj\\r\\n");']);
  assert.deepEqual(tl('Serial.println();'), ['uart_send_string("\\r\\n");']);
  assert.deepEqual(tl("Serial.write('A');"), ["uart_send('A');"]);
  assert.deepEqual(tl("Serial.print('A');"), ["uart_send('A');"]);
  assert.deepEqual(tl('Serial.println(x);'), ['{ char buf[16]; sprintf(buf, "%ld\\r\\n", (long)(x)); uart_send_string(buf); }']);
  assert.deepEqual(tl('Serial.print(x, HEX);'), ['{ char buf[16]; sprintf(buf, "%lX", (long)(x)); uart_send_string(buf); }']);
  assert.deepEqual(tl('char c = Serial.read();'), ['char c = uart_receive();']);
  assert.deepEqual(tl('if (Serial.available() > 0) {'), ['if ((UCSR0A & (1 << RXC0)) > 0) {']);
  assert.deepEqual(tl('Serial.println(text);', 'char text[20];'), ['uart_send_string(text);', 'uart_send_string("\\r\\n");']);
  const r = T.translateLine('Serial.println(x);');
  assert.ok(r.needs.includes.has('uart') && r.needs.includes.has('stdio.h'));
});

test('reťazce sa neprekladajú', () => {
  assert.deepEqual(tl('Serial.print("delay(5)");'), ['uart_send_string("delay(5)");']);
  assert.equal(tl('x = 5; // digitalWrite(13, HIGH);'), null);
});

test('analogRead / analogWrite', () => {
  const r = T.translateLine('int v = analogRead(A0);');
  assert.deepEqual(r.lines, ['int v = adc_read(0);']);
  assert.ok(r.needs.helpers.has('adc_read'));
  assert.deepEqual(tl('int v = analogRead(3);'), ['int v = adc_read(3);']);
  assert.deepEqual(tl('analogWrite(6, 128);'), [
    'DDRD |= (1 << PD6);',
    'TCCR0A |= (1 << COM0A1) | (1 << WGM01) | (1 << WGM00);   // Fast PWM 8-bit na D6 (nastavenie stačí raz)',
    'TCCR0B = (1 << CS01) | (1 << CS00);',
    'OCR0A = 128;',
  ]);
  assert.deepEqual(tl('analogWrite(6, jas);', 'TCCR0A |= (1 << COM0A1);'), ['OCR0A = jas;']);
  assert.equal(tl('analogWrite(7, 10);'), null); // D7 nemá PWM
});

test('attachInterrupt', () => {
  const r = T.translateLine('attachInterrupt(digitalPinToInterrupt(2), stlac, FALLING);');
  assert.deepEqual(r.lines, [
    'EICRA |= (1 << ISC01);   // dobežná hrana',
    'EICRA &= ~(1 << ISC00);',
    'EIMSK |= (1 << INT0);',
    'sei();',
  ]);
  assert.ok(r.needs.helpers.has('isr0'));
  assert.deepEqual(tl('attachInterrupt(1, f, RISING);')[0], 'EICRA |= (1 << ISC11) | (1 << ISC10);   // nábežná hrana');
  assert.deepEqual(tl('detachInterrupt(digitalPinToInterrupt(3));'), ['EIMSK &= ~(1 << INT1);']);
  assert.deepEqual(tl('noInterrupts();'), ['cli();']);
});

test('servo', () => {
  const doc = 'Servo s;\n';
  assert.deepEqual(tl('Servo s;'), ['// Servo s -> Timer1 (D9 = OCR1A, D10 = OCR1B)']);
  assert.deepEqual(tl('s.attach(9);', doc), [
    'DDRB |= (1 << PB1);',
    'TCCR1A |= (1 << COM1A1) | (1 << WGM11);',
    'TCCR1B |= (1 << WGM13) | (1 << WGM12) | (1 << CS11);',
    'ICR1 = 39999;   // servo s: D9 (OCR1A), perióda 20 ms',
  ]);
  assert.deepEqual(tl('s.write(90);', doc), ['OCR1A = 2944;']);
  assert.deepEqual(tl('s.writeMicroseconds(1500);', doc), ['OCR1A = 3000;']);
  const doc2 = '// Servo s\n  ICR1 = 39999;   // servo s: D10 (OCR1B), perióda 20 ms\n';
  assert.deepEqual(tl('s.write(uhol);', doc2), ['OCR1B = 1088 + (uint32_t)(uhol) * 3712 / 180;']);
  assert.equal(tl('Serial.write(5);', doc).length, 1);
  assert.equal(tl('iny.write(5);', doc), null);
});

test('millis, bitSet, byte', () => {
  const r = T.translateLine('unsigned long t = millis();');
  assert.deepEqual(r.lines, ['unsigned long t = millis_avr();']);
  assert.ok(r.needs.helpers.has('millis'));
  assert.deepEqual(tl('bitSet(PORTB, 5);'), ['PORTB |= (1 << 5);']);
  assert.deepEqual(tl('byte b = 3;'), ['uint8_t b = 3;']);
});

test('AVR kód sa nemení (idempotencia)', () => {
  for (const l of ['PORTB |= (1 << PB5);', 'uart_send_string("x");', '_delay_ms(10);', 'int main(void) {', 'while (1) {', '#include <avr/io.h>']) {
    assert.equal(tl(l), null, l);
  }
});

test('ponechanie pôvodného príkazu v komentári', () => {
  const r = T.translateLine('    digitalWrite(13, HIGH); // led', { keepOriginal: true });
  assert.deepEqual(r.lines, ['    PORTB |= (1 << PB5); // digitalWrite(13, HIGH); | led']);
});

test('planInsertions', () => {
  const needs = T.newNeeds();
  needs.includes.add('avr/io.h'); needs.includes.add('util/delay.h');
  const p = T.planInsertions('#include <avr/io.h>\n\nint main(void) {}', needs);
  assert.deepEqual(p, { line: 1, lines: ['#include <util/delay.h>'] });
  assert.equal(T.planInsertions('#include <avr/io.h>\n#include <util/delay.h>\n', needs), null);
});

test('translateDocument – setup/loop -> main', () => {
  const src = [
    '#include <Arduino.h>',
    '',
    'void setup() {',
    '  pinMode(13, OUTPUT);',
    '}',
    '',
    'void loop() {',
    '  digitalWrite(13, HIGH);',
    '  delay(1000);',
    '}',
    '',
  ].join('\n');
  const out = T.translateDocument(src).text;
  assert.equal(out, [
    '#include <avr/io.h>',
    '#include <util/delay.h>',
    '',
    'int main(void) {',
    '  DDRB |= (1 << PB5);',
    '',
    '  while (1) {',
    '    PORTB |= (1 << PB5);',
    '    _delay_ms(1000);',
    '  }',
    '}',
    '',
  ].join('\n'));
});

test('explainLine', () => {
  assert.equal(T.explainLine('DDRB |= (1 << PB4) | (1 << PB5);'), 'pinMode(12, OUTPUT);\npinMode(13, OUTPUT);');
  assert.equal(T.explainLine('PORTB &= ~(1 << PORTB5);'), 'digitalWrite(13, LOW);');
  assert.match(T.explainLine('if ((PIND & (1 << PIND2)) == 0)'), /digitalRead\(2\)/);
  assert.equal(T.explainLine('_delay_ms(500);'), 'delay(500);');
  assert.equal(T.explainLine('int x = 5;'), null);
});

test('Arduino konštanty mimo volaní (A0, HIGH, LED_BUILTIN)', () => {
  assert.deepEqual(tl('const int POT = A0;   // potenciometer'), ['const int POT = 14;   // potenciometer']);
  assert.deepEqual(tl('int stav = HIGH;'), ['int stav = 1;']);
  assert.deepEqual(tl('#define LED LED_BUILTIN'), ['#define LED 13']);
  assert.deepEqual(tl('Serial.print("A0 HIGH");'), ['uart_send_string("A0 HIGH");']);
  assert.deepEqual(tl('int v = analogRead(POT);', 'const int POT = 14;'), ['int v = adc_read(0);']);
});

test('bool / true / false -> uint8_t, 1, 0 (C nemá bool bez stdbool.h)', () => {
  assert.deepEqual(tl('bool zelena = 0;'), ['uint8_t zelena = 0;']);
  assert.deepEqual(tl('volatile bool stlacene = false;'), ['volatile uint8_t stlacene = 0;']);
  assert.deepEqual(tl('stlacene = true;'), ['stlacene = 1;']);
  assert.deepEqual(tl('Serial.print("bool true");'), ['uart_send_string("bool true");']);
  assert.equal(tl('uint8_t boolean_x = 0;'), null);
});

test('map() a constrain() -> vzorec', () => {
  assert.deepEqual(tl('OCR1A = map(adc_read(0),0,1023,0,255);'), ['OCR1A = (long)adc_read(0) * 255 / 1023;']);
  assert.deepEqual(tl('OCR1A = map(analogRead(A0), 0, 1023, 0, 255);'), ['OCR1A = (long)adc_read(0) * 255 / 1023;']);
  assert.deepEqual(tl('int u = map(v, 0, 1023, 0, 180);'), ['int u = (long)v * 180 / 1023;']);
  assert.deepEqual(tl('int u = map(v + 1, 10, 20, 100, 200) / 2;'), ['int u = (((long)(v + 1) - 10) * 100 / 10 + 100) / 2;']);
  assert.deepEqual(tl('x = map(v, lo, hi, 0, 9);'), ['x = ((long)v - lo) * 9 / (hi - lo);']);
  assert.deepEqual(tl('x = constrain(v, 0, 255);'), ['x = (v < 0 ? 0 : (v > 255 ? 255 : v));']);
});

test('skratky isr_* (prerušenia)', () => {
  const full = (line, text) => T.translateLine(line, { text: text || line });
  // INT0 + kostra ISR + sei
  let r = full('  isr_pin(2, FALLING);');
  assert.deepEqual(r.lines.map((l) => l.replace(/\s*\/\/.*$/, '')), ['  EICRA |= (1 << ISC01);', '  EICRA &= ~(1 << ISC00);', '  EIMSK |= (1 << INT0);', '  sei();']);
  let plan = T.planInsertions('#include <avr/io.h>\nint main(void) {}', r.needs);
  assert.ok(plan.lines.includes('#include <avr/interrupt.h>'));
  assert.ok(plan.lines.includes('ISR(INT0_vect) {'));
  // predvolená hrana FALLING, sei() sa nepridá druhýkrát
  r = full('isr_pin(3);', 'sei();\nisr_pin(3);');
  assert.deepEqual(r.lines.map((l) => l.replace(/\s*\/\/.*$/, '')), ['EICRA |= (1 << ISC11);', 'EICRA &= ~(1 << ISC10);', 'EIMSK |= (1 << INT1);']);
  // ostatné piny -> PCINT, aj cez konštantu a A0..A5; komentár "A2" sa nesmie zmeniť na 16
  r = full('isr_pin(TL, RISING);', 'const int TL = 8;\nisr_pin(TL, RISING);');
  assert.match(r.lines[0], /^PCICR \|= \(1 << PCIE0\);/);
  assert.match(r.lines[1], /^PCMSK0 \|= \(1 << PCINT0\);/);
  plan = T.planInsertions('int x;', r.needs);
  assert.ok(plan.lines.some((l) => l.includes('if (PINB & (1 << PB0)) {')));
  r = full('isr_pin(A2, CHANGE);');
  assert.match(r.lines[1], /^PCMSK1 \|= \(1 << PCINT10\);\s+\/\/ sledovať pin A2$/);
  // časovač: 500 ms -> preddelička 256, OCR1A = 31249
  r = full('isr_casovac(500);');
  assert.ok(r.lines.some((l) => l.startsWith('TCCR1B = (1 << WGM12) | (1 << CS12);')));
  assert.ok(r.lines.some((l) => l.startsWith('OCR1A = 31249;')));
  assert.ok(r.lines.some((l) => l.startsWith('TIMSK1 |= (1 << OCIE1A);')));
  assert.equal(full('isr_casovac(5000);'), null);   // nezmestí sa do 16 bitov
  // ADC free running, kanál z A3
  r = full('isr_adc(A3);');
  assert.match(r.lines[0], /^ADMUX = \(1 << REFS0\) \| 3;/);
  assert.ok(T.planInsertions('int x;', r.needs).lines.includes('    adc_hodnota = ADC;'));
  // UART príjem
  r = full('isr_uart();');
  assert.match(r.lines[0], /^UCSR0B \|= \(1 << RXCIE0\);/);
  assert.ok(T.planInsertions('int x;', r.needs).lines.includes('ISR(USART_RX_vect) {'));
  // zlé argumenty -> nič
  assert.equal(full('isr_pin(2, HORE);'), null);
  assert.equal(full('isr_pin(x, FALLING);'), null);
});

test('planInsertions – bez #include ide za úvodný komentár', () => {
  const needs = T.newNeeds();
  needs.includes.add('util/delay.h');
  assert.equal(T.planInsertions('// hlavicka\n// riadok 2\n\nint main(void) {}', needs).line, 2);
  assert.equal(T.planInsertions('/* blok\n   komentar */\nint x;', needs).line, 2);
  assert.equal(T.planInsertions('int x;', needs).line, 0);
});

test('planUartInit – uart_init(9600) na začiatok main() pri prvom použití UART', () => {
  const src = '#include "uart_arduino.h"\nISR(INT0_vect) {\n  uart_send(\'a\');\n}\nint main(void) {\n  DDRB |= (1 << PB5);\n  while (1) {}\n}';
  assert.deepEqual(T.planUartInit(src), { line: 5, text: '  uart_init(9600);   ' + T.UART_AUTO_MARK });
  assert.equal(T.planUartInit(src.replace('DDRB', 'uart_init(9600); DDRB')), null, 'už existuje');
  assert.equal(T.planUartInit('int main(void) {\n  // uart_send(1);\n}'), null, 'len v komentári');
  assert.equal(T.planUartInit('int main(void) {\n  x = "uart_send(1)";\n}'), null, 'len v reťazci');
  assert.equal(T.planUartInit('void uart_send(uint8_t d) {}\nvoid uart_send_string(const char *t) { uart_send(*t); }'), null, 'knižnica bez main');
  assert.equal(T.planUartInit('void setup() {\n\tuart_receive();\n}').text, '\tuart_init(9600);   ' + T.UART_AUTO_MARK);
  assert.equal(T.findAutoUartInit('a\n    uart_init(9600);   ' + T.UART_AUTO_MARK), 1);
});

test('planMonitorSpeed – doplní / prepíše monitor_speed v [env:...]', () => {
  assert.equal(T.planMonitorSpeed('[env:uno]\nplatform = atmelavr\nboard = uno\n'), '[env:uno]\nplatform = atmelavr\nboard = uno\nmonitor_speed = 9600\n');
  assert.equal(T.planMonitorSpeed('[env:uno]\r\nboard = uno\r\n\r\n[env:nano]\r\nboard = nano\r\n', 115200),
    '[env:uno]\r\nboard = uno\r\nmonitor_speed = 115200\r\n\r\n[env:nano]\r\nboard = nano\r\nmonitor_speed = 115200\r\n');
  assert.equal(T.planMonitorSpeed('[env:uno]\nmonitor_speed = 9600\n'), null);
  assert.equal(T.planMonitorSpeed('[platformio]\ndefault_envs = uno\n'), null, 'bez [env:] nič');
  assert.equal(T.planMonitorSpeed('[env:uno]\nmonitor_speed = 9600\n', 115200, true), '[env:uno]\nmonitor_speed = 115200\n');
  assert.equal(T.monitorSpeedOf('[env:uno]\n monitor_speed = 57600\n'), 57600);
});

test('translateDocument – Serial.print bez Serial.begin doplní uart_init(9600)', () => {
  const r = T.translateDocument('void setup() {\n  pinMode(13, OUTPUT);\n}\nvoid loop() {\n  Serial.println("ahoj");\n}\n');
  const ls = r.text.split('\n');
  assert.equal(ls[ls.indexOf('int main(void) {') + 1], '  uart_init(9600);   ' + T.UART_AUTO_MARK);
  assert.ok(r.text.includes('#include "uart_arduino.h"'));
  const r2 = T.translateDocument('void setup() {\n  Serial.begin(9600);\n}\nvoid loop() {\n  Serial.println("ahoj");\n}\n');
  assert.equal((r2.text.match(/uart_init/g) || []).length, 1);
  const r3 = T.translateDocument('void loop() {\n  Serial.println("x");\n}\n', { uartInit: false });
  assert.ok(!r3.text.includes('uart_init'));
});

// ------------------------------------------------------------ 1.6.0: komentáre v generovanom kóde
test('comments = false: preklad bez komentárov, vlastný komentár ostane', () => {
  const off = (line, text) => T.translateLine(line, { text: text || line, comments: false }).lines;
  assert.deepEqual(off('attachInterrupt(1, f, RISING);').filter((l) => l.includes('//')), []);
  assert.equal(off('attachInterrupt(1, f, RISING);')[0], 'EICRA |= (1 << ISC11) | (1 << ISC10);');
  assert.deepEqual(off('    analogWrite(6, 100);   // jas'), ['    DDRD |= (1 << PD6);   // jas', '    TCCR0A |= (1 << COM0A1) | (1 << WGM01) | (1 << WGM00);',
    '    TCCR0B = (1 << CS01) | (1 << CS00);', '    OCR0A = 100;']);
  assert.deepEqual(off('Servo s;'), []);
  assert.deepEqual(T.translateLine('digitalWrite(13, HIGH);', { comments: false, keepOriginal: true }).lines,
    ['PORTB |= (1 << PB5); // digitalWrite(13, HIGH);'], 'keepOriginal je samostatné nastavenie');
  // pomocné funkcie a ISR kostry
  const r = T.translateLine('int v = analogRead(A0);');
  const on = T.planInsertions('int main(void) {}', r.needs).lines;
  const offPlan = T.planInsertions('int main(void) {}', r.needs, { comments: false }).lines;
  assert.ok(on.some((l) => l.includes('//')) && !offPlan.some((l) => l.includes('//')));
  assert.ok(offPlan.includes('    ADCSRA |= (1 << ADSC);'), offPlan.join('\n'));
  // reťazec s // ostane
  assert.deepEqual(T.stripComments(['x = "a//b";   // pozn.', '// cely', '', '  y = 1;']), ['x = "a//b";', '', '  y = 1;']);
  assert.equal(T.stripComments(' | '), ' | ');
});

test('comments = false: celý súbor, uart_init bez značky a neskorší Serial.begin ho nahradí', () => {
  const src = 'void setup() {\n  Serial.println("ahoj");\n  analogWrite(6, 10);\n}\n\nvoid loop() {\n}\n';
  const out = T.translateDocument(src, { comments: false }).text;
  assert.ok(!/\/\//.test(out), out);
  assert.match(out, /int main\(void\) \{\n  uart_init\(9600\);\n/);
  const later = out.replace('uart_send_string("ahoj\\r\\n");', 'uart_init(115200);\n  uart_send_string("ahoj\\r\\n");');
  const lines = later.split('\n');
  assert.equal(T.findAutoUartInit(later), lines.findIndex((l) => l === '  uart_init(9600);'));
  assert.equal(T.findAutoUartInit('int main(void) {\n  uart_init(9600);\n}'), -1, 'jediné uart_init sa nemaže');
});
