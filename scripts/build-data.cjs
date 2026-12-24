// Build compact runtime data for dsh-voice-cleanup context correction.
const fs = require('fs')
const zlib = require('zlib')
const path = require('path')
const [PY_SRC, DICT_SRC, OUT_ARG] = process.argv.slice(2)
if (!PY_SRC || !DICT_SRC) {
  console.error('usage: node scripts/build-data.cjs <pinyin.txt> <dict.txt> [outDir]')
  process.exit(1)
}
const OUT = path.resolve(OUT_ARG || path.join(__dirname, '..', 'data'))
fs.mkdirSync(OUT, { recursive: true })

// 1) pinyin: one line per Han character, "字<TAB>reading1,reading2"
const pyOut = []
for (const line of fs.readFileSync(PY_SRC, 'utf8').split(/\r?\n/)) {
  const m = /^U\+([0-9A-F]+):\s*(.*?)\s*(?:#.*)?$/.exec(line)
  if (!m) continue
  const cp = parseInt(m[1], 16)
  if (cp < 0x3400 || cp > 0x9fff) continue
  const ch = String.fromCodePoint(cp)
  const readings = m[2].split(',').map(x => x.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/ü/g, 'v').replace(/u:/g, 'v')).filter(s => /^[a-z]+$/.test(s))
  if (readings.length) pyOut.push(ch + '\t' + [...new Set(readings)].join(','))
}
const pyRaw = Buffer.from(pyOut.join('\n'), 'utf8')
const pyGz = zlib.gzipSync(pyRaw, { level: 9 })
fs.writeFileSync(path.join(OUT, 'pinyin.tsv.gz'), pyGz)

// 2) word frequency: only 2-4 char CJK words, "word<TAB>freq"
const wOut = []
for (const line of fs.readFileSync(DICT_SRC, 'utf8').split(/\r?\n/)) {
  if (!line) continue
  const sp = line.indexOf(' ')
  if (sp < 0) continue
  const word = line.slice(0, sp)
  if (!/^[\u3400-\u9fff]{2,4}$/.test(word)) continue
  const f = parseInt(line.slice(sp + 1), 10)
  if (Number.isFinite(f)) wOut.push(word + '\t' + f)
}
const wRaw = Buffer.from(wOut.join('\n'), 'utf8')
const wGz = zlib.gzipSync(wRaw, { level: 9 })
fs.writeFileSync(path.join(OUT, 'words.tsv.gz'), wGz)

console.log('pinyin entries', pyOut.length, 'raw', pyRaw.length, 'gz', pyGz.length)
console.log('word entries', wOut.length, 'raw', wRaw.length, 'gz', wGz.length)
