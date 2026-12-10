# Arduino → AVR prekladač (VS Code)

Píšeš ako v Arduine, v súbore sa objaví kód v štýle projektov z cvičení (priame registre ATmega328P).

```c
pinMode(13, OUTPUT);          →   DDRB |= (1 << PB5);
digitalWrite(13, HIGH);       →   PORTB |= (1 << PB5);
if (digitalRead(2) == LOW) {  →   if (!(PIND & (1 << PD2))) {
delay(500);                   →   _delay_ms(500);          (+ #include <util/delay.h>)
Serial.println("Ahoj");       →   uart_send_string("Ahoj\r\n");
```

## Ako to funguje

| Režim | Správanie |
|---|---|
| **zapnutý** (predvolený) | Po napísaní `;` (pri `if`/`while` po `{` alebo Enter) sa riadok hneď prepíše. **Ctrl+Z** vráti pôvodný Arduino text. |
| **vypnutý** | Nič sa neprepisuje samo. |

Preklad zapneš / vypneš klávesom **§** (na slovenskej klávesnici vpravo vedľa `ô`) alebo kliknutím na malé **AVR**
vpravo dole v stavovom riadku (`⟳ AVR` = zapnutý, `⊘ AVR` = vypnutý). Znak `§` sa do kódu nevloží.
Iný kláves nastavíš v `arduinoAvr.toggleKey`.

Vždy funguje aj:
- **podržanie myši** nad registrom/bitom (`PORTB`, `PB5`, `EICRA`, `TCCR1B`, `ADCSRA`, …) – vysvetlenie + čo robí
  celý riadok v Arduino jazyku; nad Arduino príkazom ukáže preklad,
- **Ctrl+.** na riadku → *Preložiť riadok* / *Preložiť celý súbor*,
- pravé tlačidlo → **Preložiť súbor / výber z Arduina na AVR** (prerobí aj `setup()`/`loop()` na `main()` + `while (1)`).

Pri písaní `void setup() {` sa vytvorí kostra `int main(void) { … while (1) { … } }`
a keď potom zo zvyku napíšeš `void loop() {`, kurzor sa len presunie do `while (1)`.

Chýbajúce `#include` a pomocné funkcie (`adc_read`, `millis_avr`, obsluha `ISR` pre `attachInterrupt`)
sa doplnia na začiatok súboru.

**UART sa zapne sám:** keď prvýkrát použiješ `uart_send`, `uart_send_string`, `uart_receive` (napíšeš ich priamo,
vzniknú z `Serial.print`…, alebo vložíš kód a uložíš ho):
- do projektu pribudnú súbory knižnice **`src/uart.c`** a **`include/uart_arduino.h`** (tá istá knižnica ako v cv06–cv09),
  ak tam ešte nie sú – ak má projekt vlastnú implementáciu UART (`uart_init` v inom `.c`), nič sa nepridá;
- do súboru `#include "uart_arduino.h"`, na začiatok `main()` `uart_init(9600);` (ak ešte nie je)
  a do `platformio.ini` riadok `monitor_speed = 9600`. Ak neskôr napíšeš `Serial.begin(115200);`,
automaticky vložený riadok sa nahradí a rozšírenie upozorní, že treba zmeniť aj `monitor_speed`.

## Oprava chýb cez Copilot (Alt+Enter)

V C súbore stlač **Alt+Enter**. Copilot prejde celý súbor, z kódu, komentárov a názvov odhadne, čo má program
robiť, a opraví chyby – napr. chýbajúci `uart_init`, zátvorky pri `&= ~`, chýbajúce `volatile`, výpisy v `ISR`,
podmienky, ktoré sa vykonávajú stále dokola. Prepíšu sa **len zmenené riadky**, bez okien a výpisov; počas práce
sa pri **AVR** v stavovom riadku točí ikonka. **Ctrl+Z** vráti celú opravu naraz, druhé Alt+Enter počas behu ju zruší.

- Treba byť vo VS Code prihlásený do GitHub Copilot (stačí Copilot Free). Pri prvom použití sa VS Code raz opýta,
  či rozšírenie smie používať Copilot – zvoľ **Allow**.
- Najprv sa bez modelu doplní, čo rozšírenie vie isto (chýbajúci `uart_init(9600);`, `monitor_speed`), potom
  zvyšok opraví model. V stavovom riadku sa na chvíľu ukáže, ktorý model opravu robil.
- **Model:** predvolene **Auto** (Copilot vyberie najlepší dostupný). Iný vyberieš príkazom
  *Arduino→AVR: Vybrať model Copilotu pre opravu* – ponúkne len modely, ktoré tvoj Copilot naozaj má.
  Ak v `arduinoAvr.ai.model` zadáš neexistujúci model, rozšírenie na to upozorní.
- Poistky: odpoveď, ktorá je výrazne kratšia ako pôvodný kód alebo používa Arduino framework, sa zahodí.
  Zmeny, ktoré zúžia 32-bit výpočet (`(long)`, `uint32_t`, `UL`) alebo odstránia `volatile`, sa vynechajú;
  prázdne riadky ostanú. Ak počas opravy píšeš, oprava sa neaplikuje (stlač Alt+Enter znova).
- **Kontrola prekladom:** opravený kód sa skúsi preložiť (`avr-gcc -fsyntax-only` z PlatformIO, ~50 ms). Ak oprava
  pridá chyby, model ich dostane a opraví v druhom kole; ak ani potom nejde, oprava sa **nepoužije**. Chyby, ktoré
  boli už v pôvodnom kóde, opravu neblokujú. V stavovom riadku je potom „preložené ✓“. Vypnutie: `arduinoAvr.ai.compileCheck`.
- Model dostane aj nálezy kontrol bez AI (nižšie), takže sa na ne zameria.
- Model sa môže mýliť – zmeny si prezri (napr. Ctrl+Z / Ctrl+Shift+Z na porovnanie). Skratku zmeníš v *Keyboard Shortcuts*
  (príkaz *Arduino→AVR: Opraviť chyby v celom súbore*).

## Kontroly bez AI (vlnovky, Ctrl+.)

Počas písania (bez internetu a bez Copilota, ~20 ms aj na veľký súbor) rozšírenie podčiarkne typické chyby.
Červená = takmer isto chyba, žltá = pravdepodobne chyba, modrá = tip. **Ctrl+.** ponúkne opravu (✓).

| Oblasť | Čo nájde | Oprava |
|---|---|---|
| **Prerušenia** | premenná zdieľaná s ISR bez `volatile` | ✓ pridá `volatile` |
| | `if (ms == 977)` pri počítadle z ISR | ✓ `>=` |
| | 16/32-bit premenná z ISR čítaná bez `cli()`/`sei()` (tip) | – |
| | lokálna premenná s menom globálnej, ktorú mení ISR | ✓ použije globálnu |
| | preklep v názve vektora `ISR(TIMER0_OVF)`, `ISR(TIM0_OVF_vect)` | ✓ správny názov |
| | ISR bez povolenia (`TIMSK0`, `EIMSK`, …) | ✓ vloží povolenie |
| | povolené prerušenie bez ISR (procesor sa reštartuje) | ✓ vloží prázdnu ISR |
| | ISR bez `sei()`; `cli()` bez `sei()`; `sei()` v ISR | ✓ / – / ✓ |
| | výpis alebo `_delay_ms` v ISR | – |
| | znovu povolené INT0/INT1 bez `EIFR` (zákmity) | ✓ vloží `EIFR = (1 << INTF0);` |
| **Bity a porty** | `&= ~(1 << a) \| (1 << b)` (chýba zátvorka) | ✓ `&= ~((1 << a) \| (1 << b))` |
| | `\|= ~(…)`, `&= (1 << x)` bez `~` | ✓ |
| | `PORTB = (1 << …)` prepíše ostatné piny | ✓ `\|=` |
| | bit iného portu `PORTB \|= (1 << PD2)` | ✓ |
| | Arduino číslo pinu `PORTB \|= (1 << 13)` | ✓ `PB5` |
| | `PORTB \|= PB5` (chýba `1 <<`), `(1 < PB5)` | ✓ |
| | `!PIND & (1 << PD2)`, `PIND & (1 << PD2) == 0`, `(… & (1 << PD2)) == 1` | ✓ |
| | vstup čítaný z `PORTx` namiesto `PINx` | ✓ |
| | LED bez `DDR`, PWM výstup (OC1A = D9 …) bez `DDR`, tlačidlo bez pull-upu (tip) | ✓ |
| **Časovače, ADC** | časovač bez preddeličky (nebeží); CTC + `TOIE` (pretečenie nenastane) | – / ✓ |
| | `OCR0A = 300` (8-bit register) | – |
| | ADC bez `ADEN` (zamrzne), bez preddeličky (tip), `ADMUX = kanal` bez `REFS0` | ✓ |
| | `(ADCH << 8) \| ADCL` (poradie nie je zaručené) | ✓ `ADC` |
| **Čísla** | `adc_read(0) * 255` (16-bit pretečenie) | ✓ `(long)` |
| | `adc / 1023 * 255` (delenie pred násobením) | ✓ |
| | `60 * 1000` (> 32767 v int) | ✓ `60UL` |
| | `uint8_t i; … i == 977` (mimo rozsahu typu, aj v `for`) | ✓ zmení typ |
| **Syntax a logika** | `if (…);`, `if (x = 5)`, `x == 5;`, `case` bez `break`, `main` bez `while (1)` | ✓ |
| **Knižnice** | chýbajúci `#include` (`avr/io.h`, `util/delay.h`, `avr/interrupt.h`), `F_CPU` po `util/delay.h` | ✓ |
| | `_delay_ms(premenna)` (potrebuje konštantu) | ✓ slučka po 1 ms |
| | `uart_send("M")`, `uart_send_string('x')`, `uart_send(cislo)`, chýbajúci `uart_init` | ✓ / ✓ / – / ✓ |
| | Arduino funkcie (`digitalWrite`, `delay` …) v AVR C | Ctrl+. → preložiť riadok |

Komentáre a reťazce sa ignorujú. Vypnutie: `arduinoAvr.lint`.

## Kalkulačka časovača

**Ctrl+Shift+P → Arduino→AVR: Kalkulačka časovača.** Vyber *Prerušenie každých …* (CTC) alebo *PWM s frekvenciou …*,
zadaj napr. `1 ms`, `250 us`, `0,5 s`, `1 kHz`, `50 Hz`. Rozšírenie ponúkne Timer0/1/2 s preddeličkou, hodnotou
`OCRnA` / `ICR1` a skutočným časom aj odchýlkou (časovače, ktoré kód už používa, sú na konci s upozornením).
Na miesto kurzora vloží nastavenie registrov s komentármi; pri CTC aj prázdne `ISR(TIMERn_COMPA_vect)` pred `main`,
`#include <avr/interrupt.h>` a `sei();`, ak chýbajú. F_CPU sa berie z `platformio.ini` (inak 16 MHz).

Príklad – 1 ms: `TCCR0A = (1 << WGM01); TCCR0B = (1 << CS01) | (1 << CS00); OCR0A = 249; TIMSK0 |= (1 << OCIE0A);`

## Čo vie preložiť

| Arduino | AVR |
|---|---|
| `pinMode(p, OUTPUT / INPUT / INPUT_PULLUP)` | `DDRx`, `PORTx` |
| `digitalWrite(p, HIGH / LOW / premenná / !digitalRead(p))` | `PORTx \|=`, `&= ~`, `^=` |
| `digitalRead(p)` (aj `== LOW`, `!`, v priradení) | `PINx & (1 << Pxn)` |
| `delay`, `delayMicroseconds` (konštanta aj premenná) | `_delay_ms`, `_delay_us` |
| `Serial.begin/print/println/write/read/available` | `uart_*`, `sprintf` |
| `analogRead(A0..A5)` | `adc_read(n)` |
| `analogWrite(3, 5, 6, 9, 10, 11, v)` | nastavenie časovača + `OCRxx = v` |
| `attachInterrupt(digitalPinToInterrupt(2/3), f, RISING/FALLING/CHANGE/LOW)`, `detachInterrupt` | `EICRA`, `EIMSK`, `sei()`, `ISR(INTx_vect)` |
| `interrupts()`, `noInterrupts()` | `sei()`, `cli()` |
| `millis()` | `millis_avr()` (Timer2) |
| `Servo s; s.attach(9/10); s.write(uhol); s.writeMicroseconds(us)` | Timer1, režim 14, `OCR1A/B` |
| `bitSet`, `bitClear`, `bitRead`, `byte`, `boolean`, `bool`, `true`/`false` | bitové operácie, `uint8_t` |
| `map(x, a, b, c, d)`, `constrain(x, a, b)` | vzorec (`(long)x * 255 / 1023`), podmienený výraz |
| `#include <Arduino.h>` / `<Servo.h>` | `#include <avr/io.h>` / odstráni |

Pin môže byť číslo, `A0`–`A5`, `LED_BUILTIN` alebo konštanta zo súboru (`const int led = 13;`, `#define TL 2`).
Ak sa pin nedá zistiť (napr. parameter funkcie), riadok zostane nezmenený.

**Obmedzenia:** `millis()` používa Timer2 → nekombinuj s `analogWrite(3/11)`. `Servo` a `analogWrite(9/10)` zdieľajú
Timer1. `pulseIn`, `tone`, `String` sa neprekladajú (pozri kapitolu 9 materiálov). `Serial.print(float)` vypíše iba celú časť.

## Skratky pre prerušenia (`isr_…`)

Nie sú to Arduino príkazy, ale skratky tohto prekladača. Stačí si pamätať **`isr`**: po napísaní `isr` ti
VS Code ponúkne všetky štyri (vyber šípkami, Tab skáče medzi parametrami). Po napísaní `;` sa skratka prepíše
na registre a nad `main()` pribudne prázdna obsluha `ISR(...) { }`, do ktorej napíšeš, čo sa má stať.

| Skratka | Čo urobí | Obsluha, ktorá pribudne |
|---|---|---|
| `isr_pin(2, FALLING);` | prerušenie z pinu; D2/D3 → `INT0`/`INT1`, **ktorýkoľvek iný pin** → pin-change (`PCICR`, `PCMSKx`) | `ISR(INT0_vect)`, `ISR(PCINTx_vect)` |
| `isr_casovac(500);` | Timer1 (CTC) vyvolá prerušenie každých 500 ms (1 – 4194 ms) | `ISR(TIMER1_COMPA_vect)` |
| `isr_adc(A0);` | ADC meria stále dookola, posledná hodnota je v `adc_hodnota` | `ISR(ADC_vect)` |
| `isr_uart();` | prerušenie pri prijatí znaku; znak v `prijaty_znak`, `novy_znak = 1` | `ISR(USART_RX_vect)` |

- Hrana pri `isr_pin`: `FALLING` (predvolená – stlačenie tlačidla s pull-up), `RISING`, `CHANGE`, `LOW`.
  Pin môže byť číslo, `A0`–`A5` aj konštanta (`isr_pin(TLACIDLO);`). Pull-up si zapni sám: `pinMode(p, INPUT_PULLUP);`.
- Pin-change prerušenie (piny okrem D2/D3) sa volá pri **každej** zmene; prekladač preto do `ISR` vloží
  `if` so správnou hranou. Viac pinov na jednom porte zdieľa jeden `ISR` – podmienku pre ďalší pin dopíš do neho.
- `sei();` sa pridá len raz. Premenné, ktoré meníš v `ISR` a čítaš v `main`, musia byť `volatile`.
- `isr_casovac` zaberá Timer1 → nekombinuj s `Servo` ani `analogWrite(9/10)`. `isr_adc` nekombinuj s `analogRead`.
- `isr_uart` potrebuje zapnutý UART (`Serial.begin(9600);` pred ním).

## Komentáre v generovanom kóde

Rozšírenie k vloženému kódu predvolene pridáva vysvetľujúce komentáre (`// nábežná hrana`, `// delič 128` …).
**Ctrl+Shift+P → Arduino→AVR: Zapnúť / vypnúť komentáre v generovanom kóde** (alebo nastavenie `arduinoAvr.comments`)
ich vypne: preklad z Arduina, pomocné funkcie (`adc_read`, `millis_avr`, kostry `ISR`), kalkulačka časovača,
rýchle opravy aj `uart_init(9600);` potom vkladajú len čistý kód. Tvoje vlastné komentáre ostanú vždy.

## Nastavenia (`Ctrl+,` → hľadaj „Arduino → AVR“)

| Nastavenie | Predvolené | Význam |
|---|---|---|
| `arduinoAvr.mode` | `auto` | `auto` (zapnutý) / `off` (vypnutý) |
| `arduinoAvr.toggleKey` | `§` | znak, ktorý zapína / vypína preklad (prázdne = nič) |
| `arduinoAvr.bitNames` | `P` | `PB5` alebo `DDB5`/`PORTB5`/`PINB5` |
| `arduinoAvr.comments` | `true` | vysvetľujúce komentáre v kóde, ktorý vkladá rozšírenie |
| `arduinoAvr.keepOriginalAsComment` | `false` | ponechať `// digitalWrite(13, HIGH);` za prekladom |
| `arduinoAvr.autoIncludes` | `true` | dopĺňať `#include` a pomocné funkcie |
| `arduinoAvr.autoUartInit` | `true` | `uart_init(9600);` a `monitor_speed = 9600` pri prvom použití UART |
| `arduinoAvr.autoUartLibrary` | `true` | `src/uart.c` a `include/uart_arduino.h` do projektu pri prvom použití UART |
| `arduinoAvr.convertSetupLoop` | `true` | kostra `main` pri písaní `void setup() {` |
| `arduinoAvr.hover` | `true` | vysvetlenia pri podržaní myši |
| `arduinoAvr.statusBar` | `true` | položka „AVR“ v stavovom riadku |
| `arduinoAvr.ai.model` | (Auto) | model Copilotu pre Alt+Enter (príkaz *Vybrať model*) |
| `arduinoAvr.ai.compileCheck` | `true` | po Alt+Enter skontrolovať preklad (avr-gcc), nepreložiteľnú opravu nepoužiť |
| `arduinoAvr.lint` | `true` | kontroly bez AI (vlnovky + Ctrl+.) |
| `arduinoAvr.checkUpdates` | `true` | raz za deň skontrolovať novú verziu na GitHube |

## Inštalácia a aktualizácie (GitHub)

Zdroj: <https://github.com/P-Klacik/arduino-avr-prekladac> → **Releases**.

Na akomkoľvek počítači s VS Code – PowerShell, jeden príkaz:
```
irm https://raw.githubusercontent.com/P-Klacik/arduino-avr-prekladac/main/instalacia/nainstaluj.ps1 | iex
```
Alebo z Releases stiahni `arduino-avr-prekladac-instalacia.zip`, rozbaľ a dvakrát klikni na **`nainstaluj.cmd`**
(stiahne najnovšiu verziu; bez internetu nainštaluje `.vsix` z balíka). Ručne: Extensions → `⋯` → **Install from VSIX…**

**Aktualizácia dvojklikom:** `instalacia/aktualizuj.cmd` (je aj v zip balíku) – samostatný skript, stačí si ho
nechať napr. na ploche. Stiahne najnovšiu verziu z GitHubu a ukáže verziu pred a po aktualizácii.

Rozšírenie raz za deň pozrie na GitHub a ak je novšia verzia, ponúkne **Aktualizovať** (vypneš v `arduinoAvr.checkUpdates`).
Ručne: `Ctrl+Shift+P` → *Arduino→AVR: Skontrolovať aktualizácie*.

## Nové vydanie

1. Zvýš `version` v `package.json`, spusti testy (nižšie) a `python build_vsix.py`.
2. `git commit` + `git push`, potom
   ```
   gh release create v<verzia> dist/arduino-avr-prekladac.vsix dist/arduino-avr-prekladac-<verzia>.vsix dist/arduino-avr-prekladac-instalacia.zip instalacia/aktualizuj.cmd --title v<verzia> --notes "..."
   ```
3. Inštalácia z GitHubu: `powershell -ExecutionPolicy Bypass -File instalacia
ainstaluj.ps1`.

Odinštalovanie: panel Extensions → Arduino → AVR prekladač → Uninstall.

## Testy

Bez inštalácie Node.js sa dajú spustiť cez Electron z VS Code (PowerShell):
```
$env:ELECTRON_RUN_AS_NODE=1
& "$env:LOCALAPPDATA\Programs\Microsoft VS Code\Code.exe" test\translator.test.js
& "$env:LOCALAPPDATA\Programs\Microsoft VS Code\Code.exe" test\extension.mock.test.js
& "$env:LOCALAPPDATA\Programs\Microsoft VS Code\Code.exe" test\oprava.test.js
& "$env:LOCALAPPDATA\Programs\Microsoft VS Code\Code.exe" test\kontrola.test.js
& "$env:LOCALAPPDATA\Programs\Microsoft VS Code\Code.exe" test\casovac.test.js
```
`test/compile_check.js <priečinok>` preloží ukážkové sketche do `.c` súborov, ktoré sa dajú skompilovať `avr-gcc`.

Test v skutočnom VS Code (otvorí sa a zavrie samostatné okno; výsledok v `test/integration/result.json`):
```
& "$env:LOCALAPPDATA\Programs\Microsoft VS Code\Code.exe" --user-data-dir "$env:TEMP\avr-test-user" `
  --extensionDevelopmentPath="$PWD" --extensionTestsPath="$PWD\test\integration\index.js"
```

## Súbory

- `translator.js` – samotný preklad (bez závislosti na VS Code)
- `registers.js` – texty nápovedy k registrom
- `extension.js` – napojenie na editor (písanie, kláves §, uart_init, Alt+Enter, hover, príkazy, stavový riadok)
- `oprava.js` – oprava cez Copilot: prompt, spracovanie odpovede, minimálne zmeny riadkov
- `aktualizacia.js` – kontrola a stiahnutie novej verzie z GitHub Releases
- `kontrola.js` – kontroly bez AI (~40 typických chýb: prerušenia, bity a porty, časovače, ADC, čísla, syntax, knižnice) s rýchlymi opravami
- `casovac.js` – kalkulačka časovača (CTC / PWM) a generovanie nastavenia registrov
- `preklad.js` – kontrola prekladu cez avr-gcc z PlatformIO
- `instalacia/` – inštalačné skripty (`nainstaluj.ps1/.cmd/.sh`), `aktualizuj.cmd` a `NAVOD.txt`
- `templates/` – knižnica UART, ktorú rozšírenie vie vložiť do projektu
