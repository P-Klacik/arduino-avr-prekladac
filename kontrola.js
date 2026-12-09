'use strict';
// Kontroly AVR C kódu bez AI – typické chyby z cvičení (zobrazia sa ako vlnovky, Ctrl+. ponúkne opravu).
// Čisté funkcie bez vscode: lint(text) -> [{ start, end, code, message, fix? }] (offsety v texte).

/** Komentáre a reťazce nahradí medzerami (dĺžka a nové riadky ostanú), aby sa v nich nič nehľadalo. */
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
          let j = i + 1, d = 1;
          while (j < b.length && d) { if (b[j] === '{') d++; else if (b[j] === '}') d--; j++; }
          const isr = /\bISR\s*\(\s*(\w+)/.exec(head);
          const nm = /(\w+)\s*\([^()]*\)\s*$/.exec(head);
          res.push({ name: isr ? 'ISR' : nm && nm[1], isr: isr ? isr[1] : null,
            head: stmtStart + head.search(/\S/), open: i, close: j - 1 });
          i = j - 1;
          stmtStart = j;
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
const DECL = new RegExp(String.raw`^([ \t]*)((?:(?:static|volatile|const|extern)\s+)*)(${TYPE}(?:\s+${TYPE})*)\s+([^;]*);`, 'gm');

/** Globálne premenné: { name, volatile, constant, nameStart, typeStart, type }. */
function globals(b, fns) {
  const inside = (o) => fns.some((f) => o > f.open && o < f.close);
  const res = [];
  let m;
  DECL.lastIndex = 0;
  while ((m = DECL.exec(b))) {
    if (inside(m.index)) continue;
    const quals = m[2];
    const body = m[4];
    if (/^\s*\**\s*\w+\s*\(/.test(body)) continue;      // prototyp / definícia funkcie
    const typeStart = m.index + m[1].length + quals.length;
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
      res.push({ name: nm[2], volatile: /\bvolatile\b/.test(quals), constant: /\bconst\b/.test(quals),
        nameStart: pos + s + nm[1].length, typeStart, type: m[3] });
    }
  }
  return res;
}

const word = (name) => new RegExp(String.raw`\b${name}\b`);
const lineStart = (t, o) => t.lastIndexOf('\n', o - 1) + 1;
const indentAt = (t, o) => /^[ \t]*/.exec(t.slice(lineStart(t, o)))[0];

function lint(text) {
  const b = blank(text);
  const fns = functions(b);
  const isrs = fns.filter((f) => f.isr);
  const others = fns.filter((f) => !f.isr);
  const bodyOf = (f) => b.slice(f.open + 1, f.close);
  const diags = [];
  const add = (start, end, code, message, fix) => diags.push({ start, end, code, message, fix });
  const vars = globals(b, fns);

  // 1) premenná zdieľaná s prerušením bez volatile
  for (const v of vars) {
    if (v.volatile || v.constant) continue;
    const re = word(v.name);
    if (isrs.some((f) => re.test(bodyOf(f))) && others.some((f) => re.test(bodyOf(f)))) {
      add(v.nameStart, v.nameStart + v.name.length, 'avr-volatile',
        `„${v.name}“ sa používa v prerušení aj v programe – musí byť volatile, inak kompilátor zmenu z prerušenia nemusí vidieť.`,
        { title: `Pridať volatile k „${v.name}“`, edits: [{ start: v.typeStart, end: v.typeStart, text: 'volatile ' }] });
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
        add(opOff, opOff + 2, 'avr-rovna-sa',
          `„${name}“ rastie v prerušení – kým program príde na túto podmienku, hodnota už môže byť ďalej a == ju preskočí. Použi ${left ? '>=' : '<='} (a stav/fázu, aby sa akcia vykonala len raz).`,
          { title: `Zmeniť == na ${left ? '>=' : '<='}`, edits: [{ start: opOff, end: opOff + 2, text: left ? '>=' : '<=' }] });
      }
    }
  }

  // 3) opätovné povolenie INTn bez zmazania starého príznaku INTFn
  for (const n of ['0', '1']) {
    const masked = new RegExp(String.raw`\bEIMSK\s*&=\s*~[^;]*\bINT${n}\b`).test(b);
    if (!masked) continue;
    const re = new RegExp(String.raw`\bEIMSK\s*\|=[^;]*\bINT${n}\b[^;]*;`, 'g');
    let m, first = true;
    while ((m = re.exec(b))) {
      if (first) { first = false; continue; }                // prvé povolenie pri inicializácii je v poriadku
      const ls = lineStart(b, m.index);
      if (/\bEIFR\b/.test(b.slice(0, m.index).split('\n').slice(-4).join('\n'))) continue;
      add(m.index, m.index + m[0].length, 'avr-eifr',
        `Kým bolo INT${n} vypnuté, zákmity tlačidla mohli nastaviť príznak INTF${n} – po povolení sa prerušenie hneď vyvolá. Pred povolením zmaž príznak: EIFR = (1 << INTF${n});`,
        { title: `Pridať EIFR = (1 << INTF${n}); pred povolenie`,
          edits: [{ start: ls, end: ls, text: `${indentAt(text, m.index)}EIFR = (1 << INTF${n});   // zmazať starý príznak\n` }] });
    }
  }

  // 4) pomalé volania v prerušení
  for (const f of isrs) {
    const re = /\b(uart_\w+|printf|sprintf|_delay_ms|_delay_us|delay|Serial\s*\.\s*\w+)\s*\(/g;
    const body = bodyOf(f);
    let m;
    while ((m = re.exec(body))) {
      if (/^uart_(init|send|putc|rx\w*|receive\w*|read\w*|available)$/.test(m[1])) continue;   // 1 znak je rýchly
      const s = f.open + 1 + m.index;
      const wait = /delay/.test(m[1]);
      add(s, s + m[1].length, 'avr-isr-pomale',
        wait ? `Čakanie v prerušení (${m[1]}) zastaví celý program – v prerušení len nastav príznak, čakaj v hlavnej slučke.`
          : `Výpis v prerušení (${m[1]}) trvá milisekundy a blokuje ostatné prerušenia – nastav príznak a vypíš v hlavnej slučke.`);
    }
  }

  // 5) ISR bez sei()
  if (isrs.length && !/\bsei\s*\(\s*\)/.test(b) && !/\bSREG\s*\|=/.test(b)) {
    const f = isrs[0];
    const main = others.find((g) => g.name === 'main');
    let fix;
    if (main) {
      const body = bodyOf(main);
      const w = /\bwhile\s*\(|\bfor\s*\(\s*;\s*;\s*\)/.exec(body);
      if (w) {
        const at = lineStart(text, main.open + 1 + w.index);
        fix = { title: 'Pridať sei(); pred hlavnú slučku',
          edits: [{ start: at, end: at, text: `${indentAt(text, at)}sei();   // povoliť prerušenia\n` }] };
      }
    }
    add(f.head, f.head + 3, 'avr-sei', 'Prerušenia nie sú povolené – chýba sei(); (prerušenie sa nikdy nespustí).', fix);
  }

  // 6) 16-bit pretečenie pri násobení hodnoty z ADC
  const adcVars = new Set();
  {
    const re = /\b([A-Za-z_]\w*)\s*=\s*(?:\(\s*\w+\s*\)\s*)?(?:adc_read\s*\(|ADCW?\b)/g;
    let m;
    while ((m = re.exec(b))) {
      if (!new RegExp(String.raw`\b(long|u?int32_t|float|double)\s+${m[1]}\b`).test(b)) adcVars.add(m[1]);
    }
  }
  const operand = String.raw`(?:adc_read\s*\([^()]*\)|\bADCW?\b${adcVars.size ? `|\\b(?:${[...adcVars].join('|')})\\b` : ''})`;
  const cast = /\(\s*(?:unsigned\s+)?long\s*\)\s*$|\(\s*u?int32_t\s*\)\s*$|\(\s*(?:float|double)\s*\)\s*$/;
  for (const [re, opFirst] of [[new RegExp(`(${operand})\\s*\\*\\s*(\\d+)\\b(?!\\.)`, 'g'), true],
                               [new RegExp(`\\b(\\d+)\\b(?![.uUlL])\\s*\\*\\s*(${operand})`, 'g'), false]]) {
    let m;
    while ((m = re.exec(b))) {
      const k = Number(opFirst ? m[2] : m[1]);
      if (k < 65) continue;
      const opStart = opFirst ? m.index : m.index + m[0].length - m[2].length;
      if (cast.test(b.slice(Math.max(0, opStart - 30), opStart))) continue;
      add(m.index, m.index + m[0].length, 'avr-pretecenie',
        `Pretečenie: ADC môže byť až 1023 a 1023 × ${k} = ${1023 * k} > 65535 – int má na AVR len 16 bitov. Násob v 32 bitoch: (long).`,
        { title: 'Pretypovať na (long)', edits: [{ start: opStart, end: opStart, text: '(long)' }] });
    }
  }

  return diags.sort((x, y) => x.start - y.start);
}

module.exports = { lint, blank, functions, globals };
