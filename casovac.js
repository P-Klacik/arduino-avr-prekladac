'use strict';
// Kalkulačka časovača ATmega328P: z času / frekvencie vypočíta preddeličku a TOP a vygeneruje nastavenie registrov.
// Čisté funkcie bez vscode.

const PRESC = { 0: [1, 8, 64, 256, 1024], 1: [1, 8, 64, 256, 1024], 2: [1, 8, 32, 64, 128, 256, 1024] };
const CS_BITS = {
  0: { 1: [0], 8: [1], 64: [1, 0], 256: [2], 1024: [2, 0] },
  1: { 1: [0], 8: [1], 64: [1, 0], 256: [2], 1024: [2, 0] },
  2: { 1: [0], 8: [1], 32: [1, 0], 64: [2], 128: [2, 0], 256: [2, 1], 1024: [2, 1, 0] },
};
const PWM_PIN = { 0: { reg: 'D', bit: 'PD6', pin: 'D6', oc: 'OC0A' }, 1: { reg: 'B', bit: 'PB1', pin: 'D9', oc: 'OC1A' },
  2: { reg: 'B', bit: 'PB3', pin: 'D11', oc: 'OC2A' } };

const UNITS = { s: 1, ms: 1e-3, us: 1e-6, 'µs': 1e-6, 'μs': 1e-6 };
const FREQ = { hz: 1, khz: 1e3, mhz: 1e6 };

/**
 * „1 ms“, „250us“, „0,5 s“, „1 kHz“, „50 Hz“ → { period (s), freq (Hz) } alebo null.
 * Číslo bez jednotky: bareUnit ('ms' alebo 'Hz').
 */
function parse(str, bareUnit = 'ms') {
  const m = /^\s*(\d+(?:[.,]\d+)?|[.,]\d+)\s*([a-zA-Zµμ]*)\s*$/.exec(String(str || ''));
  if (!m) return null;
  const v = parseFloat(m[1].replace(',', '.'));
  if (!(v > 0)) return null;
  let u = m[2] || bareUnit;
  const ul = u.toLowerCase();
  if (ul in FREQ) return { freq: v * FREQ[ul], period: 1 / (v * FREQ[ul]) };
  if (u in UNITS || ul in UNITS) { const p = v * (UNITS[u] || UNITS[ul]); return { period: p, freq: 1 / p }; }
  return null;
}

const num = (x, d) => x.toFixed(d).replace(/\.?0+$/, '').replace('.', ',');
function fmtTime(s) {
  if (s >= 1) return `${num(s, 4)} s`;
  if (s >= 1e-3) return `${num(s * 1e3, 3)} ms`;
  return `${num(s * 1e6, 2)} µs`;
}
function fmtFreq(f) {
  if (f >= 1e6) return `${num(f / 1e6, 3)} MHz`;
  if (f >= 1e3) return `${num(f / 1e3, 3)} kHz`;
  return `${num(f, 2)} Hz`;
}
function fmtErr(e) {
  if (Math.abs(e) < 1e-9) return 'presne';
  if (Math.abs(e) < 5e-5) return 'odchýlka < 0,01 %';
  return `odchýlka ${e > 0 ? '+' : ''}${num(e * 100, 2)} %`;
}

/** CTC: prerušenie každých `period` s. Pre každý časovač najmenšia preddelička, pri ktorej sa TOP zmestí. */
function ctcOptions(period, fcpu = 16e6) {
  const res = [];
  for (const t of [0, 2, 1]) {
    const max = t === 1 ? 65535 : 255;
    for (const p of PRESC[t]) {
      const top = Math.round((fcpu * period) / p) - 1;
      if (top > max) continue;
      if (top < 1) break;
      const actual = ((top + 1) * p) / fcpu;
      res.push({ mode: 'ctc', timer: t, presc: p, top, actual, err: (actual - period) / period });
      break;
    }
  }
  return res.sort((a, b) => Math.abs(a.err) - Math.abs(b.err));
}

/** Najdlhší čas CTC (Timer1, preddelička 1024). */
const ctcMax = (fcpu = 16e6) => (65536 * 1024) / fcpu;

/** PWM s frekvenciou `freq`: Timer1 s TOP = ICR1 (ľubovoľná frekvencia), Timer0/2 8-bit (pevné frekvencie). */
function pwmOptions(freq, fcpu = 16e6) {
  const res = [];
  for (const p of PRESC[1]) {
    const top = Math.round(fcpu / (p * freq)) - 1;
    if (top > 65535) continue;
    if (top < 3) break;
    const actual = fcpu / (p * (top + 1));
    res.push({ mode: 'pwm', timer: 1, presc: p, top, actual, err: (actual - freq) / freq });
    break;
  }
  for (const t of [0, 2]) {
    let best = null;
    for (const p of PRESC[t]) {
      const actual = fcpu / (p * 256);
      const err = (actual - freq) / freq;
      if (!best || Math.abs(Math.log(actual / freq)) < Math.abs(Math.log(best.actual / freq))) best = { mode: 'pwm', timer: t, presc: p, top: 255, actual, err };
    }
    if (Math.abs(best.err) <= 0.5) res.push(best);          // pevná frekvencia ďaleko od želanej nemá zmysel
  }
  return res.sort((a, b) => Math.abs(a.err) - Math.abs(b.err) || (a.timer === 1 ? -1 : b.timer === 1 ? 1 : a.timer - b.timer));
}

const csExpr = (t, p) => CS_BITS[t][p].map((k) => `(1 << CS${t}${k})`).join(' | ');

/** Popis voľby do zoznamu. */
function describe(o) {
  const reg = o.mode === 'ctc' ? `OCR${o.timer}A` : o.timer === 1 ? 'ICR1' : 'TOP';
  const label = `Timer${o.timer} – preddelička ${o.presc}, ${reg} = ${o.top}`;
  const value = o.mode === 'ctc' ? fmtTime(o.actual) : fmtFreq(o.actual);
  const extra = o.mode === 'pwm' ? ` na ${PWM_PIN[o.timer].pin}${o.timer === 1 ? `, rozlíšenie ${o.top + 1} krokov` : ', 256 krokov'}` : '';
  return { label, description: `${value} (${fmtErr(o.err)})${extra}` };
}

/** Vygeneruje kód: { init: [riadky], isr: { vector, lines } | null }. */
function code(o) {
  const t = o.timer;
  const cs = csExpr(t, o.presc);
  if (o.mode === 'ctc') {
    const wgm = t === 1 ? ['TCCR1A = 0;', `TCCR1B = (1 << WGM12) | ${cs};`] : [`TCCR${t}A = (1 << WGM${t}1);`, `TCCR${t}B = ${cs};`];
    const vector = `TIMER${t}_COMPA_vect`;
    return {
      init: [
        `// Timer${t}: CTC, preddelička ${o.presc}, OCR${t}A = ${o.top} → prerušenie každých ${fmtTime(o.actual)} (${fmtErr(o.err)})`,
        `${wgm[0]}${' '.repeat(Math.max(1, 40 - wgm[0].length))}// CTC režim (počíta 0 … OCR${t}A)`,
        `${wgm[1]}${' '.repeat(Math.max(1, 40 - wgm[1].length))}// preddelička ${o.presc}`,
        `OCR${t}A = ${o.top};`,
        `TIMSK${t} |= (1 << OCIE${t}A);${' '.repeat(Math.max(1, 40 - `TIMSK${t} |= (1 << OCIE${t}A);`.length))}// prerušenie pri zhode`,
      ],
      isr: { vector, lines: [`ISR(${vector}) {`, `    // každých ${fmtTime(o.actual)}`, '}'] },
    };
  }
  const pin = PWM_PIN[t];
  if (t === 1) {
    const duty = Math.round((o.top + 1) / 2);
    return {
      init: [
        `// Timer1: Fast PWM (TOP = ICR1), preddelička ${o.presc}, ICR1 = ${o.top} → ${fmtFreq(o.actual)} (${fmtErr(o.err)}) na ${pin.pin}`,
        `DDR${pin.reg} |= (1 << ${pin.bit});                    // ${pin.oc} = ${pin.pin} ako výstup`,
        'TCCR1A = (1 << COM1A1) | (1 << WGM11);',
        `TCCR1B = (1 << WGM13) | (1 << WGM12) | ${cs};`,
        `ICR1 = ${o.top};`,
        `OCR1A = ${duty};${' '.repeat(Math.max(1, 40 - `OCR1A = ${duty};`.length))}// strieda 50 % (0 … ${o.top})`,
      ],
      isr: null,
    };
  }
  return {
    init: [
      `// Timer${t}: Fast PWM 8-bit, preddelička ${o.presc} → ${fmtFreq(o.actual)} (${fmtErr(o.err)}) na ${pin.pin}`,
      `DDR${pin.reg} |= (1 << ${pin.bit});                    // ${pin.oc} = ${pin.pin} ako výstup`,
      `TCCR${t}A = (1 << COM${t}A1) | (1 << WGM${t}1) | (1 << WGM${t}0);`,
      `TCCR${t}B = ${cs};`,
      `OCR${t}A = 128;${' '.repeat(Math.max(1, 40 - `OCR${t}A = 128;`.length))}// strieda 50 % (0 … 255)`,
    ],
    isr: null,
  };
}

/** Časovače, ktoré kód už používa (podľa TCCRnA/B). */
function usedTimers(text) {
  const b = text.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '');
  return [0, 1, 2].filter((t) => new RegExp(String.raw`\bTCCR${t}[AB]\b`).test(b));
}

/**
 * Kam čo vložiť (čísla riadkov pôvodného textu, vkladá sa pred daný riadok):
 * nastavenie na riadok kurzora (s jeho odsadením), ISR pred `int main`, #include <avr/interrupt.h>, sei().
 * Vráti [{ line, text }] (text bez koncového \n; viac riadkov spojených \n).
 */
function planInsert(text, cursorLine, o, indentUnit = '    ', opts = {}) {
  const lines = text.split(/\r?\n/);
  const c = code(o);
  const cur = lines[cursorLine] || '';
  const lead = /^[ \t]*/.exec(cur)[0];
  const ind = /^\s*}/.test(cur) ? lead + indentUnit
    : lead || (lines.slice(0, cursorLine).some((l) => /\bmain\s*\(/.test(l)) ? indentUnit : '');
  const init = c.init.slice();
  const res = [];
  const code0 = text.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '');
  if (c.isr && !/\bsei\s*\(\s*\)/.test(code0)) init.push(`sei();${' '.repeat(34)}// povoliť prerušenia`);
  res.push({ line: cursorLine, text: init.map((l) => ind + l).join('\n') });
  if (c.isr && !new RegExp(String.raw`\bISR\s*\(\s*${c.isr.vector}\b`).test(code0)) {
    const mainLine = lines.findIndex((l) => /^\s*(int|void)\s+main\s*\(/.test(l));
    if (mainLine >= 0) res.push({ line: mainLine, text: c.isr.lines.join('\n') + '\n' });
    else res[0].text += '\n\n' + c.isr.lines.map((l) => ind + l).join('\n');
    if (!/#\s*include\s*<avr\/interrupt\.h>/.test(text)) {
      let inc = -1;
      lines.forEach((l, i) => { if (/^\s*#\s*include\b/.test(l)) inc = i; });
      res.push({ line: inc + 1, text: '#include <avr/interrupt.h>' });
    }
  }
  if (opts.comments === false) for (const r of res) r.text = stripLines(r.text);
  return res;
}

/** Odstráni // komentáre (čisto komentárové riadky vypadnú). */
function stripLines(text) {
  return text.split('\n').filter((l) => !/^\s*\/\//.test(l)).map((l) => l.replace(/\s*\/\/.*$/, '')).join('\n');
}

module.exports = { parse, ctcOptions, ctcMax, pwmOptions, describe, code, usedTimers, planInsert, fmtTime, fmtFreq };
