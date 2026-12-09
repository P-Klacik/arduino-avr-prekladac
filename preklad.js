'use strict';
// Rýchla kontrola prekladom (avr-gcc -fsyntax-only) – overí, že oprava od AI sa dá preložiť.
// Používa avr-gcc z PlatformIO (~/.platformio/packages/toolchain-atmelavr), inak z PATH. Bez vscode.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const BOARDS = { uno: 'atmega328p', nanoatmega328: 'atmega328p', nanoatmega328new: 'atmega328p', pro16MHzatmega328: 'atmega328p',
  megaatmega2560: 'atmega2560', leonardo: 'atmega32u4', micro: 'atmega32u4', ATmega328P: 'atmega328p' };

function findAvrGcc() {
  const exe = process.platform === 'win32' ? 'avr-gcc.exe' : 'avr-gcc';
  const home = process.env.PLATFORMIO_CORE_DIR || path.join(os.homedir(), '.platformio');
  const pio = path.join(home, 'packages', 'toolchain-atmelavr', 'bin', exe);
  if (fs.existsSync(pio)) return pio;
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (dir && fs.existsSync(path.join(dir, exe))) return path.join(dir, exe);
  }
  return null;
}

/** mcu, f_cpu a include priečinky projektu (platformio.ini: board, board_build.mcu, board_build.f_cpu). */
function projectInfo(root) {
  let mcu = 'atmega328p', fcpu = 16000000;
  const inc = [];
  if (root) {
    try {
      const ini = fs.readFileSync(path.join(root, 'platformio.ini'), 'utf8');
      const get = (k) => { const m = new RegExp(String.raw`^\s*${k.replace('.', '\\.')}\s*=\s*(\S+)`, 'm').exec(ini); return m && m[1]; };
      const board = get('board');
      if (board && BOARDS[board]) mcu = BOARDS[board];
      if (get('board_build.mcu')) mcu = get('board_build.mcu').toLowerCase();
      if (get('board_build.f_cpu')) fcpu = parseInt(get('board_build.f_cpu'), 10) || fcpu;
    } catch { /* bez platformio.ini */ }
    for (const d of ['include', 'src']) if (fs.existsSync(path.join(root, d))) inc.push(path.join(root, d));
    const lib = path.join(root, 'lib');
    try {
      for (const l of fs.readdirSync(lib)) {
        for (const d of [path.join(lib, l, 'src'), path.join(lib, l)]) if (fs.existsSync(d) && fs.statSync(d).isDirectory()) inc.push(d);
      }
    } catch { /* bez lib */ }
  }
  return { mcu, fcpu, inc };
}

let seq = 0;
/**
 * Skontroluje preklad textu. opts: { root, dir (priečinok súboru), cpp }.
 * Vráti { tool: cesta|null, errors: [{ line, col, msg }] } – tool null = avr-gcc nie je k dispozícii.
 */
function syntaxCheck(code, opts = {}) {
  const gcc = opts.gcc !== undefined ? opts.gcc : findAvrGcc();
  if (!gcc) return Promise.resolve({ tool: null, errors: [] });
  const info = projectInfo(opts.root);
  const file = path.join(os.tmpdir(), `avr-kontrola-${process.pid}-${++seq}.${opts.cpp ? 'cpp' : 'c'}`);
  fs.writeFileSync(file, code);
  const inc = [...new Set([opts.dir, ...info.inc].filter(Boolean))];
  const args = ['-fsyntax-only', '-Os', `-mmcu=${info.mcu}`, `-DF_CPU=${info.fcpu}UL`, ...inc.map((d) => `-I${d}`), file];
  return new Promise((resolve) => {
    execFile(gcc, args, { timeout: 15000, windowsHide: true }, (err, _out, stderr) => {
      fs.unlink(file, () => {});
      if (err && err.code === 'ENOENT') { resolve({ tool: null, errors: [] }); return; }
      if (err && err.killed) { resolve({ tool: null, errors: [] }); return; }
      const errors = [];
      const base = path.basename(file);
      for (const l of String(stderr).split(/\r?\n/)) {
        const m = /^(.*?):(\d+):(\d+):\s*(?:fatal\s+)?error:\s*(.*)$/.exec(l);
        if (m) errors.push({ line: +m[2], col: +m[3], msg: m[4].trim(), own: path.basename(m[1]) === base });
      }
      if (err && !errors.length) errors.push({ line: 0, col: 0, msg: String(stderr).trim().split(/\r?\n/).pop() || 'preklad zlyhal', own: false });
      resolve({ tool: gcc, errors });
    });
  });
}

/** Chyby v `after`, ktoré v `before` neboli (porovnáva text chyby, nie číslo riadka). */
function newErrors(before, after) {
  const pool = before.map((e) => e.msg);
  return after.filter((e) => { const i = pool.indexOf(e.msg); if (i >= 0) { pool.splice(i, 1); return false; } return true; });
}

module.exports = { findAvrGcc, projectInfo, syntaxCheck, newErrors };
