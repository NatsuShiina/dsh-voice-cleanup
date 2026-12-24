/**
 * Context-aware repair for homophone mistakes in voice transcripts.
 *
 * The corrector is deliberately conservative: it only rewrites a short Chinese
 * window that is NOT a dictionary word, NOT attested in the recent context,
 * and has a strong homophone/near-homophone candidate that IS attested in the
 * context. Known words and ambiguous candidates are never rewritten.
 *
 * Pure local, zero network. Data: data/pinyin.tsv.gz (from pinyin-data) and
 * data/words.tsv.gz (word frequencies derived from jieba dict).
 */
import fs from 'node:fs'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const HAN_RUN = /[\u3400-\u9fff]+/g
const DATA_URL = (name) => fileURLToPath(new URL(`./data/${name}`, import.meta.url))

let PY = null
let FREQ = null

function stripTone(s) {
  let out = ''
  for (const ch of s.normalize('NFD')) {
    const c = ch.codePointAt(0)
    if (c >= 0x300 && c <= 0x36f) continue
    out += ch
  }
  return out.toLowerCase().replace(/ü/g, 'v').replace(/u:/g, 'v')
}

function ensureData() {
  if (PY && FREQ) return
  const pyText = zlib.gunzipSync(fs.readFileSync(DATA_URL('pinyin.tsv.gz'))).toString('utf8')
  const py = new Map()
  for (const line of pyText.split('\n')) {
    if (!line) continue
    const tab = line.indexOf('\t')
    if (tab < 0) continue
    const ch = line.slice(0, tab)
    const readings = line.slice(tab + 1).split(',').filter(Boolean)
    if (readings.length) py.set(ch, readings)
  }
  const wText = zlib.gunzipSync(fs.readFileSync(DATA_URL('words.tsv.gz'))).toString('utf8')
  const freq = new Map()
  for (const line of wText.split('\n')) {
    if (!line) continue
    const tab = line.indexOf('\t')
    if (tab < 0) continue
    const f = parseInt(line.slice(tab + 1), 10)
    if (Number.isFinite(f)) freq.set(line.slice(0, tab), f)
  }
  PY = py
  FREQ = freq
}

const INITIALS = ['zh', 'ch', 'sh', 'b', 'p', 'm', 'f', 'd', 't', 'n', 'l', 'g', 'k', 'h', 'j', 'q', 'x', 'r', 'z', 'c', 's', 'y', 'w']
const INIT_GROUPS = [
  ['z', 'zh', 'c', 'ch', 's', 'sh'],
  ['c', 'ch', 'z', 'zh', 's', 'sh'],
  ['s', 'sh', 'z', 'zh', 'c', 'ch'],
  ['n', 'l'], ['l', 'n'], ['f', 'h'], ['h', 'f'], ['r', 'l'],
]
const FINAL_GROUPS = [['an', 'ang'], ['en', 'eng'], ['in', 'ing'], ['ian', 'iang'], ['uan', 'uang']]

function splitInitial(syl) {
  for (const ini of INITIALS) {
    if (syl.startsWith(ini) && syl.length > ini.length) return [ini, syl.slice(ini.length)]
  }
  return ['', syl]
}

function similar(a, b) {
  if (a === b) return 2
  const [ia, fa] = splitInitial(a)
  const [ib, fb] = splitInitial(b)
  if (ia === ib && fa !== fb) {
    for (const g of FINAL_GROUPS) if (g.includes(fa) && g.includes(fb)) return 1
  }
  if (fa === fb && ia !== ib) {
    for (const g of INIT_GROUPS) if (g.includes(ia) && g.includes(ib)) return 1
  }
  return 0
}

function readingsOf(ch) {
  ensureData()
  const r = PY.get(ch)
  return r ? [...new Set(r)].slice(0, 4) : []
}

/** Similarity of two same-length words differing in exactly one character (0 = no). */
export function relatedWords(a, b) {
  if (a.length !== b.length) return 0
  let diff = -1
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      if (diff >= 0) return 0
      diff = i
    }
  }
  if (diff < 0) return -99
  const ra = readingsOf(a[diff])
  const rb = readingsOf(b[diff])
  let best = 0
  for (const x of ra) for (const y of rb) {
    const s = similar(x, y)
    if (s > best) best = s
  }
  return best
}

function addWindowCounts(text, counts) {
  for (const m of text.matchAll(HAN_RUN)) {
    const run = m[0]
    for (let L = 2; L <= 4; L++) {
      for (let i = 0; i + L <= run.length; i++) {
        const w = run.slice(i, i + L)
        counts.set(w, (counts.get(w) || 0) + 1)
      }
    }
  }
}

function maskedIndex(counts) {
  // shape -> key -> [{ cw, cc }], lets matching candidates share 2-3 anchor characters
  const index = new Map()
  for (const [cw, cc] of counts) {
    const L = cw.length
    for (let p = 0; p < L; p++) {
      const key = cw.slice(0, p) + '\u0000' + cw.slice(p + 1)
      let bucket = index.get(key)
      if (!bucket) index.set(key, bucket = [])
      bucket.push({ cw, cc, p })
    }
  }
  return index
}

export const CONTEXT_DEFAULTS = Object.freeze({
  commonMin: 60,
  minCtx: 2,
  commonCtx: 50,
  oovCtx: 3,
})

/**
 * Repair likely homophone slips in `text` using words that appear in `context`.
 *
 * @param {string} text transcript text
 * @param {string} context recent conversation text
 * @param {{keepWords?: string[], commonMin?: number, minCtx?: number, commonCtx?: number, oovCtx?: number}} [options]
 * @returns {{ text: string, changes: Array<object> }}
 */
export function repairTranscript(text, context, options = {}) {
  if (typeof text !== 'string' || text.length === 0) return { text: typeof text === 'string' ? text : '', changes: [] }
  if (typeof context !== 'string' || context.length === 0) return { text, changes: [] }
  ensureData()
  const opts = { ...CONTEXT_DEFAULTS, ...options }
  const keep = new Set(Array.isArray(opts.keepWords) ? opts.keepWords : [])

  const counts = new Map()
  addWindowCounts(context.slice(-20000), counts)

  const index = maskedIndex(counts)
  const cands = []
  for (const m of text.matchAll(HAN_RUN)) {
    const run = m[0]
    const base = m.index
    for (let L = 2; L <= 4; L++) {
      for (let i = 0; i + L <= run.length; i++) {
        const w = run.slice(i, i + L)
        if (keep.has(w)) continue
        if (FREQ.has(w)) continue // a known dictionary word is never auto-rewritten
        if (counts.has(w)) continue // the form itself is attested in context: leave it alone
        // the window must not be a slice through a common longer word
        // (就直接 = 就是|直接, 成本太高 = 成本|太高)
        let embedded = false
        for (let j = Math.max(0, i - 3); j + 2 <= Math.min(run.length, i + L + 3) && !embedded; j++) {
          for (let lu = 2; lu <= 4; lu++) {
            if (j + lu > run.length) break
            if (j >= i + L || j + lu <= i) continue
            if (j === i && lu === L) continue
            const u = run.slice(j, j + lu)
            if ((FREQ.get(u) || 0) >= opts.commonMin) { embedded = true; break }
          }
        }
        if (embedded) continue

        const seen = new Set()
        const choices = []
        for (let p = 0; p < L; p++) {
          const key = w.slice(0, p) + '\u0000' + w.slice(p + 1)
          const bucket = index.get(key)
          if (!bucket) continue
          for (const { cw, cc, p: cp } of bucket) {
            if (cp !== p || cw === w || seen.has(cw)) continue
            seen.add(cw)
            const sim = relatedWords(w, cw)
            if (sim <= 0) continue
            const cf = FREQ.get(cw) || 0
            const viable = cf >= opts.commonCtx || (cf > 0 && cc >= opts.minCtx) || (cf === 0 && cc >= opts.oovCtx)
            if (!viable) continue
            choices.push({ cw, cc, cf, sim, score: L * 10 + sim * 3 + Math.min(10, Math.log10(cc + 1) * 5) + Math.min(6, Math.log10(cf + 1)) })
          }
        }
        if (!choices.length) continue
        choices.sort((a, b) => b.score - a.score)
        if (choices.length > 1 && choices[0].score - choices[1].score < 2) continue
        cands.push({ start: base + i, end: base + i + L, w, ...choices[0] })
      }
    }
  }
  if (!cands.length) return { text, changes: [] }

  cands.sort((a, b) => b.score - a.score || (b.end - b.start) - (a.end - a.start))
  const chosen = []
  for (const c of cands) {
    if (chosen.some(x => c.start < x.end && c.end > x.start)) continue
    chosen.push(c)
  }
  // Two different source forms in one utterance mapping to the same target reads
  // like an explicit contrast ("不是水渍也不是水字"): leave all of them alone.
  const srcByTarget = new Map()
  for (const c of chosen) {
    if (!srcByTarget.has(c.cw)) srcByTarget.set(c.cw, new Set())
    srcByTarget.get(c.cw).add(c.w)
  }
  const finalChosen = chosen.filter(c => srcByTarget.get(c.cw).size <= 1)
  if (!finalChosen.length) return { text, changes: [] }

  const changes = finalChosen.map(c => ({
    from: c.w,
    to: c.cw,
    start: c.start,
    end: c.end,
    contextCount: c.cc,
    frequency: c.cf,
    similarity: c.sim,
    score: Math.round(c.score * 10) / 10,
  }))
  finalChosen.sort((a, b) => b.start - a.start)
  let out = text
  for (const c of finalChosen) out = out.slice(0, c.start) + c.cw + out.slice(c.end)
  return { text: out, changes }
}

function textOf(content) {
  if (!Array.isArray(content)) return ''
  return content.filter(b => b && b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n')
}

/**
 * Read the last `maxMessages` human/assistant text messages from a live DSH
 * `Session` (ctx.sessions.list() items) and return them as one context string.
 *
 * @param {object} session live DSH Session
 * @param {{maxMessages?: number, maxChars?: number}} [options]
 * @returns {Promise<string>}
 */
export async function readSessionContext(session, options = {}) {
  if (!session || !session.surface || typeof session.readEvents !== 'function') return ''
  const nodes = session.surface.nodes
  if (!Array.isArray(nodes) || nodes.length === 0) return ''
  const limit = Math.max(1, Math.min(50, Math.floor(Number(options.maxMessages) || 6)))
  const maxChars = Math.max(100, Math.floor(Number(options.maxChars) || 4000))
  const last = nodes[nodes.length - 1]
  const from = Math.max(0, last - 400)
  const events = await session.readEvents(from, (session.seq ?? last + 1))
  const bySeq = new Map()
  for (const e of events) bySeq.set(e.seq, e)
  const texts = []
  for (let i = nodes.length - 1; i >= 0 && texts.length < limit; i--) {
    const seq = nodes[i]
    if (seq < from) break
    const e = bySeq.get(seq)
    if (!e) continue
    let content = null
    if (e.type === 'user/message') {
      const d = e.data
      if (!d || !d.source || d.source.kind !== 'user') continue
      content = d.content
    } else if (e.type === 'assistant/message') {
      content = e.data && e.data.message && e.data.message.content
    } else continue
    const t = textOf(content)
    if (t.trim()) texts.push(t)
  }
  texts.reverse()
  const joined = texts.join('\n')
  return joined.length > maxChars ? joined.slice(-maxChars) : joined
}

/** Pick the most recently updated live session (event time), or undefined. */
export async function latestLiveSession(store) {
  if (!store || typeof store.list !== 'function') return undefined
  let list = []
  try { list = store.list() || [] } catch { return undefined }
  let best
  let bestTime = -Infinity
  for (const s of list) {
    if (!s || typeof s.readEvents !== 'function') continue
    let t = 0
    try {
      const tail = await s.readEvents(Math.max(0, (s.seq || 0) - 1), s.seq || 0)
      t = tail.length ? Number(tail[tail.length - 1].time) || 0 : 0
    } catch { t = 0 }
    if (best === undefined || t >= bestTime) { best = s; bestTime = t }
  }
  return best
}
