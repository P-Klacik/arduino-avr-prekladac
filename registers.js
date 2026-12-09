'use strict';
/*
 * registers.js – krátke vysvetlenia registrov, bitov a funkcií ATmega328P pre nápovedu (hover).
 * Odkaz "kap. N" smeruje na kapitolu v priečinku Studijne_materialy.
 */
const { arduinoPinName } = require('./translator');

const D = {
  // ---- GPIO
  DDR: (p) => `**DDR${p}** – smer pinov portu ${p} (kap. 3).\n\nbit = 1 → výstup, bit = 0 → vstup. Arduino: \`pinMode()\`.`,
  PORT: (p) => `**PORT${p}** – výstupná hodnota portu ${p} (kap. 3).\n\nvýstup: bit = 1 → HIGH, 0 → LOW (\`digitalWrite\`).\nvstup: bit = 1 → zapnutý interný pull-up (\`INPUT_PULLUP\`).`,
  PIN: (p) => `**PIN${p}** – skutočný stav pinov portu ${p}, iba na čítanie (kap. 3).\n\nArduino: \`digitalRead()\`. Test: \`PIN${p} & (1 << P${p}n)\`.`,

  // ---- externé prerušenia
  EICRA: '**EICRA** – na akú udalosť reagujú INT0 (D2) a INT1 (D3) (kap. 4).\n\n| ISCx1 ISCx0 | udalosť |\n|---|---|\n| 0 0 | nízka úroveň (`LOW`) |\n| 0 1 | každá zmena (`CHANGE`) |\n| 1 0 | dobežná hrana (`FALLING`) |\n| 1 1 | nábežná hrana (`RISING`) |',
  EIMSK: '**EIMSK** – povolenie externých prerušení: bit `INT0` (D2), `INT1` (D3) (kap. 4).',
  EIFR: '**EIFR** – príznaky externých prerušení (`INTF0`, `INTF1`); vynulujú sa zápisom 1.',
  ISC00: '**ISC00** – bit 0 v `EICRA`, spolu s `ISC01` určuje udalosť pre INT0 (D2).',
  ISC01: '**ISC01** – bit 1 v `EICRA`, spolu s `ISC00` určuje udalosť pre INT0 (D2).',
  ISC10: '**ISC10** – bit 2 v `EICRA`, spolu s `ISC11` určuje udalosť pre INT1 (D3).',
  ISC11: '**ISC11** – bit 3 v `EICRA`, spolu s `ISC10` určuje udalosť pre INT1 (D3).',
  INT0: '**INT0** – externé prerušenie na pine D2 (PD2). Bit v `EIMSK`.',
  INT1: '**INT1** – externé prerušenie na pine D3 (PD3). Bit v `EIMSK`.',
  INT0_vect: '**INT0_vect** – vektor prerušenia z pinu D2. `ISR(INT0_vect) { ... }` ≈ funkcia z `attachInterrupt`.',
  INT1_vect: '**INT1_vect** – vektor prerušenia z pinu D3.',
  PCICR: '**PCICR** – zapnutie pin-change prerušení po portoch: `PCIE0` = port B (D8–D13), `PCIE1` = port C (A0–A5), `PCIE2` = port D (D0–D7). Skratka: `isr_pin(pin)`.',
  PCIE0: '**PCIE0** – bit v `PCICR`: pin-change prerušenia portu B (D8–D13) → `ISR(PCINT0_vect)`.',
  PCIE1: '**PCIE1** – bit v `PCICR`: pin-change prerušenia portu C (A0–A5) → `ISR(PCINT1_vect)`.',
  PCIE2: '**PCIE2** – bit v `PCICR`: pin-change prerušenia portu D (D0–D7) → `ISR(PCINT2_vect)`.',
  PCMSK0: '**PCMSK0** – ktoré piny portu B (D8–D13) vyvolajú `PCINT0_vect`: bity `PCINT0`–`PCINT5`.',
  PCMSK1: '**PCMSK1** – ktoré piny portu C (A0–A5) vyvolajú `PCINT1_vect`: bity `PCINT8`–`PCINT13`.',
  PCMSK2: '**PCMSK2** – ktoré piny portu D (D0–D7) vyvolajú `PCINT2_vect`: bity `PCINT16`–`PCINT23`.',
  PCINT0_vect: '**PCINT0_vect** – pin-change prerušenie portu B (D8–D13). Volá sa pri **každej** zmene ktoréhokoľvek sledovaného pinu – hranu over čítaním `PINB`.',
  PCINT1_vect: '**PCINT1_vect** – pin-change prerušenie portu C (A0–A5). Volá sa pri **každej** zmene – hranu over čítaním `PINC`.',
  PCINT2_vect: '**PCINT2_vect** – pin-change prerušenie portu D (D0–D7). Volá sa pri **každej** zmene – hranu over čítaním `PIND`.',
  isr_pin: '**isr_pin(pin, HRANA)** – skratka prekladača: prerušenie z pinu. D2/D3 → `INT0`/`INT1` (`EICRA`, `EIMSK`), ostatné → pin-change (`PCICR`, `PCMSKx`). HRANA: `FALLING` (predvolená), `RISING`, `CHANGE`, `LOW`.',
  isr_casovac: '**isr_casovac(ms)** – skratka prekladača: Timer1 v režime CTC, `ISR(TIMER1_COMPA_vect)` každých ms milisekúnd (1–4194).',
  isr_adc: '**isr_adc(A0)** – skratka prekladača: ADC meria stále dookola (free running), výsledok v `adc_hodnota` (`ISR(ADC_vect)`).',
  isr_uart: '**isr_uart()** – skratka prekladača: prerušenie pri prijatí znaku (`RXCIE0`, `ISR(USART_RX_vect)`); znak v `prijaty_znak`, príznak `novy_znak`.',
  ISR: '**ISR(vektor)** – obsluha prerušenia (kap. 4). Má byť krátka, bez `_delay_ms`; zdieľané premenné `volatile`.',
  sei: '**sei()** – globálne povolí prerušenia. Arduino: `interrupts()`. Bez neho sa žiadna ISR nespustí.',
  cli: '**cli()** – globálne zakáže prerušenia. Arduino: `noInterrupts()`.',
  SREG: '**SREG** – stavový register; bit 7 (I) = globálne povolenie prerušení. `uint8_t s = SREG; cli(); ...; SREG = s;` dočasne zakáže prerušenia.',
  volatile: '**volatile** – premennú môže meniť prerušenie; kompilátor ju musí vždy čítať z pamäte (kap. 1, 4).',

  // ---- Timer0
  TCCR0A: '**TCCR0A** – Timer0: režim (`WGM01:00`) a správanie pinov D6/D5 (`COM0A1:0`, `COM0B1:0`) (kap. 6, 8).',
  TCCR0B: '**TCCR0B** – Timer0: delič `CS02:00` (001=1, 010=8, 011=64, 100=256, 101=1024), bit `WGM02`.',
  TCNT0: '**TCNT0** – aktuálna hodnota Timer0 (0–255).',
  OCR0A: '**OCR0A** – porovnávacia hodnota Timer0 A: v PWM strieda na D6 (0–255), v CTC hodnota TOP.',
  OCR0B: '**OCR0B** – porovnávacia hodnota Timer0 B: v PWM strieda na D5 (0–255).',
  TIMSK0: '**TIMSK0** – povolenie prerušení Timer0: `TOIE0` (pretečenie), `OCIE0A`, `OCIE0B` (zhoda).',
  TIFR0: '**TIFR0** – príznaky Timer0 (`TOV0`, `OCF0A`, `OCF0B`).',
  TOIE0: '**TOIE0** – povolenie prerušenia `TIMER0_OVF_vect` pri pretečení Timer0 (bit v `TIMSK0`).',
  OCIE0A: '**OCIE0A** – povolenie prerušenia `TIMER0_COMPA_vect` pri zhode s `OCR0A`.',
  TIMER0_OVF_vect: '**TIMER0_OVF_vect** – prerušenie pri pretečení Timer0 (255 → 0). Pri deliči 64 každých 1,024 ms.',
  TIMER0_COMPA_vect: '**TIMER0_COMPA_vect** – prerušenie pri zhode `TCNT0 == OCR0A` (režim CTC).',
  CS00: '**CS00** – bit deliča Timer0 (`CS02:00`: 001=1, 010=8, 011=64, 100=256, 101=1024).',
  CS01: '**CS01** – bit deliča Timer0 (`CS02:00`: 001=1, 010=8, 011=64, 100=256, 101=1024).',
  CS02: '**CS02** – bit deliča Timer0 (`CS02:00`: 001=1, 010=8, 011=64, 100=256, 101=1024).',
  WGM00: '**WGM00** – bit režimu Timer0. `WGM01|WGM00` = Fast PWM 8-bit.',
  WGM01: '**WGM01** – bit režimu Timer0. Samotný = CTC; s `WGM00` = Fast PWM.',
  COM0A1: '**COM0A1** – neinvertujúce PWM na D6 (OC0A).',
  COM0B1: '**COM0B1** – neinvertujúce PWM na D5 (OC0B).',

  // ---- Timer1
  TCCR1A: '**TCCR1A** – Timer1: `COM1A1/COM1B1` (PWM na D9/D10) a dolné bity režimu `WGM11:10` (kap. 8).',
  TCCR1B: '**TCCR1B** – Timer1: delič `CS12:10` a horné bity režimu `WGM13:12`.',
  TCNT1: '**TCNT1** – aktuálna hodnota Timer1 (16 bit, 0–65535). Pri deliči 8 = 0,5 µs na tik (kap. 6, 9).',
  OCR1A: '**OCR1A** – porovnávacia hodnota Timer1 A: šírka impulzu na D9 (servo: µs · 2 pri deliči 8), v CTC hodnota TOP.',
  OCR1B: '**OCR1B** – porovnávacia hodnota Timer1 B: šírka impulzu na D10.',
  ICR1: '**ICR1** – v režime 14 (Fast PWM) určuje periódu (TOP). `39999` pri deliči 8 = 20 ms = 50 Hz pre servo.',
  TIMSK1: '**TIMSK1** – povolenie prerušení Timer1: `TOIE1`, `OCIE1A`, `OCIE1B`, `ICIE1`.',
  OCIE1A: '**OCIE1A** – povolenie prerušenia `TIMER1_COMPA_vect` pri zhode s `OCR1A`.',
  TOIE1: '**TOIE1** – povolenie prerušenia `TIMER1_OVF_vect` pri pretečení Timer1.',
  TIMER1_COMPA_vect: '**TIMER1_COMPA_vect** – prerušenie pri zhode `TCNT1 == OCR1A`.',
  TIMER1_OVF_vect: '**TIMER1_OVF_vect** – prerušenie pri pretečení Timer1 (65535 → 0).',
  CS10: '**CS10** – bit deliča Timer1 (`CS12:10`: 001=1, 010=8, 011=64, 100=256, 101=1024).',
  CS11: '**CS11** – bit deliča Timer1. Samotný = delič 8 → 2 MHz, 0,5 µs na tik.',
  CS12: '**CS12** – bit deliča Timer1. Samotný = 256, s `CS10` = 1024.',
  WGM10: '**WGM10** – bit režimu Timer1 (v `TCCR1A`). `WGM12|WGM10` = Fast PWM 8-bit.',
  WGM11: '**WGM11** – bit režimu Timer1 (v `TCCR1A`). `WGM13|WGM12|WGM11` = režim 14 (Fast PWM, TOP = ICR1).',
  WGM12: '**WGM12** – bit režimu Timer1 (v `TCCR1B`). Samotný = CTC s TOP = OCR1A.',
  WGM13: '**WGM13** – bit režimu Timer1 (v `TCCR1B`).',
  COM1A1: '**COM1A1** – neinvertujúce PWM na D9 (OC1A).',
  COM1B1: '**COM1B1** – neinvertujúce PWM na D10 (OC1B).',

  // ---- Timer2
  TCCR2A: '**TCCR2A** – Timer2: režim a PWM na D11 (`COM2A1`) / D3 (`COM2B1`).',
  TCCR2B: '**TCCR2B** – Timer2: delič `CS22:20` (001=1, 010=8, 011=32, 100=64, 101=128, 110=256, 111=1024).',
  OCR2A: '**OCR2A** – Timer2 A: strieda na D11 alebo TOP v CTC.',
  OCR2B: '**OCR2B** – Timer2 B: strieda na D3.',
  TIMSK2: '**TIMSK2** – povolenie prerušení Timer2: `TOIE2`, `OCIE2A`, `OCIE2B`.',
  CS22: '**CS22** – bit deliča Timer2. Samotný = delič 64.',

  // ---- UART
  UBRR0H: '**UBRR0H** – horný bajt deliča rýchlosti UART (kap. 5).',
  UBRR0L: '**UBRR0L** – dolný bajt deliča rýchlosti UART. UBRR = F_CPU / (16 · baud) − 1 → 9600 Bd = 103.',
  UBRR0: '**UBRR0** – delič rýchlosti UART (16 bit). 9600 Bd pri 16 MHz = 103.',
  UCSR0A: '**UCSR0A** – stav UART: `RXC0` (prišiel znak), `UDRE0` (môžem vysielať), `TXC0`, `U2X0` (kap. 5).',
  UCSR0B: '**UCSR0B** – zapnutie UART: `RXEN0`, `TXEN0`; prerušenia `RXCIE0`, `TXCIE0`, `UDRIE0`.',
  UCSR0C: '**UCSR0C** – formát rámca: `UCSZ01|UCSZ00` = 8 dátových bitov; parita `UPM0x`; stop bity `USBS0`.',
  UDR0: '**UDR0** – dátový register UART. Zápis = odoslanie znaku, čítanie = prijatý znak.',
  RXC0: '**RXC0** – príznak „prijatý znak čaká v UDR0“. Arduino: `Serial.available()`.',
  UDRE0: '**UDRE0** – príznak „vysielací buffer je prázdny, môžem zapisovať do UDR0“.',
  TXC0: '**TXC0** – príznak „vysielanie úplne dokončené“.',
  RXEN0: '**RXEN0** – zapnutie prijímača UART (pin D0 = RX).',
  TXEN0: '**TXEN0** – zapnutie vysielača UART (pin D1 = TX).',
  UCSZ00: '**UCSZ00** – s `UCSZ01` nastaví 8 dátových bitov.',
  UCSZ01: '**UCSZ01** – s `UCSZ00` nastaví 8 dátových bitov.',
  U2X0: '**U2X0** – dvojnásobná rýchlosť UART (potom UBRR = F_CPU / (8 · baud) − 1).',
  RXCIE0: '**RXCIE0** – prerušenie `USART_RX_vect` pri prijatí znaku.',
  USART_RX_vect: '**USART_RX_vect** – prerušenie pri prijatí znaku cez UART.',
  uart_init: '**uart_init(baud)** – knižnica `uart.c`: nastaví UBRR a zapne RX/TX. Arduino: `Serial.begin(baud)`.',
  uart_send: '**uart_send(znak)** – počká na `UDRE0` a zapíše znak do `UDR0`. Arduino: `Serial.write(znak)`.\n\nPozor: `\'A\'` je znak, `"A"` je reťazec (adresa) → na reťazec `uart_send_string`.',
  uart_receive: '**uart_receive()** – počká na `RXC0` a vráti `UDR0`. Arduino: `Serial.read()`, ale **čaká**, kým znak príde.',
  uart_send_string: '**uart_send_string("text")** – pošle znaky až po `\'\\0\'`. Arduino: `Serial.print("text")`. Nový riadok: `"\\r\\n"`.',
  sprintf: '**sprintf(buf, "formát", ...)** – zapíše text s číslami do poľa `buf` (kap. 5). `%d` int, `%u` unsigned, `%ld`/`%lu` 32-bit. `%f` na AVR nefunguje.',

  // ---- ADC
  ADMUX: '**ADMUX** – ADC: referencia (`REFS1:0`, 01 = AVcc 5 V), `ADLAR`, kanál `MUX3:0` (0–5 = A0–A5) (kap. 7).',
  ADCSRA: '**ADCSRA** – riadenie ADC: `ADEN` zapnúť, `ADSC` štart, `ADATE` auto-trigger, `ADIF`, `ADIE` prerušenie, `ADPS2:0` delič (111 = 128).',
  ADCSRB: '**ADCSRB** – zdroj auto-triggeru `ADTS2:0`; 0 = free running.',
  ADC: '**ADC** – 10-bitový výsledok prevodu (0–1023). Napätie v mV = ADC · 5000 / 1024. Arduino: `analogRead()`.',
  ADCL: '**ADCL** – dolný bajt výsledku ADC (čítať ako prvý). Jednoduchšie: `ADC`.',
  ADCH: '**ADCH** – horný bajt výsledku ADC.',
  REFS0: '**REFS0** – referencia ADC = AVcc (5 V).',
  REFS1: '**REFS1** – s `REFS0` = interná referencia 1,1 V.',
  ADLAR: '**ADLAR** – zarovnanie výsledku doľava (8-bitový výsledok v `ADCH`).',
  ADEN: '**ADEN** – zapnutie ADC.',
  ADSC: '**ADSC** – zápis 1 spustí prevod; počas prevodu je 1, po skončení 0.',
  ADATE: '**ADATE** – auto-trigger (s `ADCSRB = 0` free running – prevody bežia stále dokola).',
  ADIF: '**ADIF** – príznak „prevod hotový“.',
  ADIE: '**ADIE** – prerušenie `ADC_vect` po dokončení prevodu.',
  ADPS0: '**ADPS0** – delič hodín ADC (`ADPS2:0` = 111 → 128 → 125 kHz).',
  ADPS1: '**ADPS1** – delič hodín ADC (`ADPS2:0` = 111 → 128 → 125 kHz).',
  ADPS2: '**ADPS2** – delič hodín ADC (`ADPS2:0` = 111 → 128 → 125 kHz).',
  ADC_vect: '**ADC_vect** – prerušenie po dokončení AD prevodu; výsledok v `ADC`.',
  adc_read: '**adc_read(kanal)** – pomocná funkcia: jednorazový prevod, čaká na koniec. Arduino: `analogRead(A0)` → `adc_read(0)`.',

  // ---- čakanie, typy
  _delay_ms: '**_delay_ms(ms)** – aktívne čakanie (≈ `delay`). Argument musí byť konštanta; premenný čas: cyklus s `_delay_ms(1)`.',
  _delay_us: '**_delay_us(us)** – aktívne čakanie v µs (≈ `delayMicroseconds`).',
  F_CPU: '**F_CPU** – takt procesora (16000000UL). Potrebuje ho `util/delay.h` a výpočet UBRR; PlatformIO ho nastaví.',
  uint8_t: '**uint8_t** – 8-bit bez znamienka, 0–255 (Arduino `byte`).',
  uint16_t: '**uint16_t** – 16-bit bez znamienka, 0–65535 (Arduino `unsigned int`, `word`).',
  uint32_t: '**uint32_t** – 32-bit bez znamienka (Arduino `unsigned long`).',
  int16_t: '**int16_t** – 16-bit so znamienkom (na AVR = `int`).',
  _BV: '**_BV(n)** – makro, presne `(1 << n)`.',
  millis_avr: '**millis_avr()** – pomocná funkcia: počet ms od prvého volania (Timer2, CTC). Arduino: `millis()`.',
};

function describe(word) {
  if (!word) return null;
  if (D[word]) return typeof D[word] === 'string' ? D[word] : null;
  let m;
  if ((m = /^(DDR|PORT|PIN)([BCD])$/.exec(word))) return D[m[1]](m[2]);
  if ((m = /^PCINT(\d+)$/.exec(word))) {
    const n = Number(m[1]);
    const [port, bit, reg] = n <= 7 ? ['B', n, 'PCMSK0'] : n <= 14 ? ['C', n - 8, 'PCMSK1'] : ['D', n - 16, 'PCMSK2'];
    if (bit > 7 || (port !== 'D' && bit > 5)) return `**${word}** – bit ${bit} v \`${reg}\` (na Arduine nevyvedený pin).`;
    return `**${word}** – bit ${bit} v \`${reg}\` = pin-change prerušenie z pinu **${arduinoPinName(port, bit)}** (P${port}${bit}).`;
  }
  if ((m = /^(P|DD|PORT|PIN)([BCD])([0-7])$/.exec(word))) {
    const port = m[2], bit = Number(m[3]);
    if (port === 'C' && bit > 5) return `**${word}** = ${bit} (bit ${bit} portu C).`;
    if (port === 'B' && bit > 5) return `**${word}** = ${bit} (bit ${bit} portu B – kryštál, na Arduine nepoužiteľný).`;
    return `**${word}** = číslo ${bit} → bit ${bit} portu ${port} = Arduino pin **${arduinoPinName(port, bit)}**.\n\n` +
      `\`PB5\`, \`DDB5\`, \`PORTB5\`, \`PINB5\` sú všetky iba číslo 5 – použi s \`1 << ...\`.`;
  }
  return null;
}

module.exports = { describe };
