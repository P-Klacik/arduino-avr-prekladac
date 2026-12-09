'use strict';
// Preloží ukážkové Arduino sketche a uloží výsledok do priečinka z argumentu (na kompiláciu cez avr-gcc).
const fs = require('fs');
const path = require('path');
const T = require('../translator');

const outDir = process.argv[2];
fs.mkdirSync(outDir, { recursive: true });

const sketches = {
  blink: `
#include <Arduino.h>
const int led = 13;
void setup() {
  pinMode(led, OUTPUT);
}
void loop() {
  digitalWrite(led, HIGH);
  delay(500);
  digitalWrite(led, LOW);
  delay(500);
}
`,
  buttons: `
#define TL1 2
#define TL2 3
void setup() {
  pinMode(TL1, INPUT_PULLUP);
  pinMode(TL2, INPUT_PULLUP);
  pinMode(12, OUTPUT);
  pinMode(13, OUTPUT);
}
void loop() {
  if (digitalRead(TL1) == LOW && digitalRead(TL2) == LOW) {
    digitalWrite(13, HIGH);
    digitalWrite(12, LOW);
  } else if (!digitalRead(TL1) || digitalRead(TL2) == LOW) {
    digitalWrite(12, HIGH);
  } else {
    digitalWrite(12, LOW);
    digitalWrite(13, LOW);
  }
  int s = digitalRead(4);
  digitalWrite(11, s);
  bitSet(PORTB, 0);
}
`,
  interrupts: `
volatile int cas = 10;
void rychlejsie() {
  if (cas > 1) cas--;
}
void pomalsie() {
  cas++;
}
void setup() {
  pinMode(13, OUTPUT);
  pinMode(2, INPUT_PULLUP);
  pinMode(3, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(2), rychlejsie, FALLING);
  attachInterrupt(digitalPinToInterrupt(3), pomalsie, RISING);
}
void loop() {
  digitalWrite(13, !digitalRead(13));
  delay(cas);
}
`,
  serial_adc: `
byte pocet = 0;
char meno[] = "ATmega";
void setup() {
  Serial.begin(9600);
  Serial.println("Start");
  Serial.println(meno);
}
void loop() {
  int v = analogRead(A0);
  long mv = (long)v * 5000 / 1024;
  Serial.print("ADC: ");
  Serial.print(v);
  Serial.print(" mV: ");
  Serial.println(mv);
  Serial.println(pocet, HEX);
  pocet++;
  if (Serial.available()) {
    char c = Serial.read();
    Serial.write(c);
  }
  delay(1000);
}
`,
  pwm_millis: `
unsigned long posledny = 0;
int jas = 0;
void setup() {
  pinMode(13, OUTPUT);
}
void loop() {
  analogWrite(6, jas);
  analogWrite(5, 255 - jas);
  jas = (jas + 1) % 256;
  delayMicroseconds(500);
  if (millis() - posledny >= 1000) {
    posledny = millis();
    digitalWrite(13, !digitalRead(13));
  }
}
`,
  servo: `
#include <Servo.h>
Servo s;
int uhol = 0;
void setup() {
  s.attach(9);
  pinMode(8, INPUT_PULLUP);
}
void loop() {
  if (digitalRead(8) == LOW) uhol = 180; else uhol = 0;
  s.write(uhol);
  delay(15);
  s.write(90);
  s.writeMicroseconds(1500);
}
`,
};

for (const [name, src] of Object.entries(sketches)) {
  const r = T.translateDocument(src);
  fs.writeFileSync(path.join(outDir, name + '.c'), r.text);
  console.log('==== ' + name + (r.needs.includes.has('uart') ? ' [uart]' : ''));
  console.log(r.text);
}
