// Rule-based cleanup for speech-to-text transcripts.
// Removes hesitation sounds, empty discourse markers and stuttered repetitions
// while keeping the speaker's meaning and wording intact.

const HARD_HESITATIONS = new Set(['呃', '嗯'])

// Characters that only ever occur as hesitation sounds when they make up a
// whole pause-delimited chunk (e.g. "额，", "鹅啊，", "饿，"). These read as
// real words in other contexts, so they are never removed inside a chunk.
const FILLER_CHARS = new Set(Array.from('呃额嗯唔呣厄俄鹅娥饿哦噢喔啊呀哇诶欸唉哎'))

// Interjection syllables that can be stripped from the start of a chunk that
// still has real content behind them ("啊我觉得" -> "我觉得").
const LEADING_PARTICLES = new Set(Array.from('啊呀哦噢喔哇诶欸唉哎'))

// Homophones the recognizer uses for a hesitation before a modal tail:
// "鹅啊", "额呀", "俄哦".
const HOMOPHONE_HESITATIONS = '额俄鹅娥饿'
const HESITATION_TAILS = /[啊呀哦呃额嗯唔噢喔]/

// Words that are pure filler only when they stand alone between pauses.
const SOFT_FILLERS = new Set([
  '这个', '那个', '这个那个', '那个这个', '这个这个', '那个那个',
  '就是', '就是说', '就是那个', '就是这个', '那个就是',
  '然后', '然后呢', '然后就是', '然后那个',
  '所以说', '那个什么', '那个啥',
  '怎么说呢', '怎么讲呢', '你懂吧',
])

// Discourse markers that can be stripped from the start of a chunk even
// without a pause after them ("就是说这个方案" -> "这个方案").
const LEADING_SOFT_PREFIXES = ['就是说', '怎么说呢', '怎么讲呢', '那个什么', '那个啥', '就是']

const ENGLISH_FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'erm', 'hmm', 'hm', 'mmm', 'eh'])

// Laughter and interjections that are legitimate even when repeated.
const PROTECTED_REPEAT_CHARS = new Set(Array.from('哈呵嘿嘻嘎呜哇啊呀哦嗯'))

// Single characters that are almost always a stutter when doubled right next
// to themselves ("你你" -> "你", "这这" -> "这"). Words whose doubled form is
// legitimate (妈妈, 看看, 渐渐, 天天...) are deliberately not in this set.
const STUTTER_PRONE_SINGLE = new Set(Array.from('我你他她它咱您这那就也又很帮'))

// Colloquial reduplications that are real words, not stutters.
const PROTECTED_REPEATED_WORDS = new Set([
  '好的', '好吧', '可以', '很多', '很久', '非常', '特别',
  '恭喜', '加油', '欢迎', '再见', '没事', '算了', '行吧', '知道了',
])

const PUNCT_RE = /[，。！？；：、,.!?;:…—\-–()（）\[\]【】{}｛｝<>《》"'“”‘’~～·]/u
const STUTTER_RE = /([\u3400-\u9fff]{1,4})\1+/g

function isPunct(ch) {
  return PUNCT_RE.test(ch)
}

function isSpace(ch) {
  return /\s/.test(ch)
}

function collapseStutters(text) {
  return text.replace(STUTTER_RE, (match, unit) => {
    const count = match.length / unit.length
    if (unit.length === 1) {
      if (PROTECTED_REPEAT_CHARS.has(unit)) return match
      if (count < 3 && !(count === 2 && STUTTER_PRONE_SINGLE.has(unit))) return match
      return unit
    }
    // Protect idiomatic "一X一X" repetitions such as 一步一步 / 一天一天.
    if (unit[0] === '一') return match
    if (PROTECTED_REPEATED_WORDS.has(unit)) return match
    // Laughter segmented as a multi-character unit ("哈哈哈哈").
    if (Array.from(unit).every((ch) => PROTECTED_REPEAT_CHARS.has(ch))) return match
    return unit
  })
}

function tokenize(text) {
  const tokens = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    const sep = isSpace(ch) || isPunct(ch)
    let j = i + 1
    while (j < text.length) {
      const c = text[j]
      if ((isSpace(c) || isPunct(c)) !== sep) break
      j += 1
    }
    tokens.push({ type: sep ? 'sep' : 'word', value: text.slice(i, j) })
    i = j
  }
  return tokens
}

function stripLeadingHesitation(word) {
  let i = 0
  while (i < word.length) {
    const ch = word[i]
    if (HARD_HESITATIONS.has(ch)) {
      i += 1
      continue
    }
    if (LEADING_PARTICLES.has(ch)) {
      i += 1
      continue
    }
    if (HOMOPHONE_HESITATIONS.includes(ch) && i + 1 < word.length && HESITATION_TAILS.test(word[i + 1])) {
      i += 2
      continue
    }
    break
  }
  return word.slice(i)
}

function isFillerChunk(word, extraFillers) {
  if (word.length === 0) return true
  let allFiller = true
  for (const ch of word) {
    if (!FILLER_CHARS.has(ch)) {
      allFiller = false
      break
    }
  }
  if (allFiller) return true
  if (SOFT_FILLERS.has(word)) return true
  if (extraFillers.has(word)) return true
  if (ENGLISH_FILLERS.has(word.toLowerCase())) return true
  return false
}

function cleanWord(word, extraFillers, keepWords) {
  if (keepWords.some((k) => word.includes(k))) return word

  let w = word
  // Strip interjections and discourse prefixes from the front, repeatedly:
  // "呃就是说这个方案" -> "这个方案".
  for (let guard = 0; guard < 10; guard += 1) {
    if (w.length === 0 || isFillerChunk(w, extraFillers)) return ''
    const lead = stripLeadingHesitation(w)
    if (lead !== w) {
      w = lead
      continue
    }
    let stripped = false
    for (const prefix of LEADING_SOFT_PREFIXES) {
      if (w.startsWith(prefix) && w.length > prefix.length) {
        w = w.slice(prefix.length)
        stripped = true
        break
      }
    }
    if (!stripped) break
  }

  // Trailing hesitation sound: "我们开始吧呃" -> "我们开始吧".
  w = w.replace(/[呃嗯]+$/u, '')

  if (isFillerChunk(w, extraFillers)) return ''
  return w
}

function tidy(text) {
  let t = text
  // Drop spaces before punctuation, collapse doubled pause marks.
  t = t.replace(/\s+([，。！？；：、,.!?;:…])/gu, '$1')
  t = t.replace(/([，,、；;])(?:\s*[，,、；;])+/gu, '$1')
  t = t.replace(/[，,、；;]\s*(?=[。！？!?…])/gu, '')
  t = t.replace(/([。！？!?…])\s*[，,、；;]+/gu, '$1')
  t = t.replace(/([。！？!?…])\s*\1+/gu, '$1')
  // Empty brackets / quotes left behind after a filler was dropped.
  t = t.replace(/（\s*）|\(\s*\)|“\s*”|""|「\s*」|【\s*】/gu, '')
  // Leading/trailing punctuation that only exists because a filler chunk was
  // removed next to it.
  t = t.replace(/^[\s，,。.、；;：:！!？?…\-–—~～]+/u, '')
  t = t.replace(/[\s，,、；;：:\-–—]+$/u, '')
  t = t.replace(/[ \t]{2,}/gu, ' ').trim()
  if (t.replace(/[\s\p{P}\p{S}]/gu, '') === '') return ''
  return t
}

const PROTECTED_REPEAT_SPAN_RE = /^[哈呵嘿嘻嘎呜哇啊呀哦嗯]+$/u

function isAsciiWordChar(ch) {
  return /[A-Za-z0-9]/.test(ch)
}

// A short connector the speaker drops in when restarting a phrase:
// "你觉得哪里是，就哪里是水渍" -> the second copy starts with "就".
// Only tried for three-or-more-character phrases, and never after a
// conditional/volitional lead-in, where "X，就X" is a real construction
// ("要是想这样，就这样吧").
const REPEAT_CONNECTORS = ['就是', '那就', '就', '那', '然后', '所以', '但是', '其实']
const REPEAT_CONNECTOR_GUARDS = [
  '要是', '如果', '假如', '只要', '既然', '因为', '虽然', '无论', '不管',
  '即使', '哪怕', '不过', '可是', '但是', '本来', '原本',
  '想', '想要', '愿意', '喜欢', '觉得', '希望', '需要', '打算',
]

// Collapse an immediately repeated span of words: the speaker trailed off,
// paused, and started the same phrase again ("它还是会，它还是会显示两次",
// "把这个，把这个东西", "去水、去水渍"). Word-level stutters are already
// handled by collapseStutters; this handles phrases of two or more
// characters. Punctuation and hesitation chunks between the two copies are
// ignored while matching. The later, complete copy is kept. Distributive
// reduplication like 一步一步 / 一个一个人 and laughter are left alone.
function removeRepeatedPhrases(text) {
  let t = text
  for (let round = 0; round < 80; round += 1) {
    let s = ''
    const idx = []
    for (let i = 0; i < t.length; i += 1) {
      const ch = t[i]
      if (/[\s\p{P}\p{S}]/u.test(ch)) continue
      idx.push(i)
      s += ch.toLowerCase()
    }
    const n = s.length
    let bestB = -1
    let bestL = 0
    let bestSkip = 0
    for (let b = 1; b < n; b += 1) {
      // Never cut inside an ASCII word or number.
      if (idx[b] === idx[b - 1] + 1 && isAsciiWordChar(t[idx[b - 1]]) && isAsciiWordChar(t[idx[b]])) continue
      const maxL = Math.min(b, n - b)
      for (let l = maxL; l >= 2; l -= 1) {
        if (s.slice(b - l, b) !== s.slice(b, b + l)) continue
        const span = s.slice(b - l, b)
        const start = b - l
        // A copy starting in the middle of an ASCII word is not a whole copy.
        if (start > 0 && idx[start] === idx[start - 1] + 1 && isAsciiWordChar(t[idx[start - 1]]) && isAsciiWordChar(t[idx[start]])) break
        if (span[0] === '一' || PROTECTED_REPEAT_SPAN_RE.test(span)) break
        if (PROTECTED_REPEATED_WORDS.has(span)) break
        // Two-character copies must be different characters ("去水" is a
        // restart, "想想" is a reduplication); "XX，XX" is left to the
        // reduplication rules above.
        if (l === 2 && span[0] === span[1]) break
        if (l > bestL) {
          bestL = l
          bestB = b
          bestSkip = 0
        }
        break
      }
      // Restart with a short connector in front of the second copy:
      // "哪里是，就哪里是水渍" -> drop the first copy and the connector.
      for (const connector of REPEAT_CONNECTORS) {
        if (!s.startsWith(connector, b)) continue
        const skip = connector.length
        const skipMaxL = Math.min(b, n - b - skip)
        if (skipMaxL < 3) break
        // The connector has to follow a pause in the original text.
        if (!/[\s\p{P}]/u.test(t.slice(idx[b - 1] + 1, idx[b]))) break
        for (let l = skipMaxL; l >= 3; l -= 1) {
          if (s.slice(b - l, b) !== s.slice(b + skip, b + skip + l)) continue
          const span = s.slice(b - l, b)
          const start = b - l
          if (start > 0 && idx[start] === idx[start - 1] + 1 && isAsciiWordChar(t[idx[start - 1]]) && isAsciiWordChar(t[idx[start]])) break
          if (span[0] === '一' || PROTECTED_REPEAT_SPAN_RE.test(span)) break
          const leadIn = s.slice(Math.max(0, start - 4), start)
          if (REPEAT_CONNECTOR_GUARDS.some((g) => leadIn.endsWith(g))) break
          if (l > bestL) {
            bestL = l
            bestB = b
            bestSkip = skip
          }
          break
        }
        break
      }
    }
    if (bestB < 0) break
    t = t.slice(0, idx[bestB - bestL]) + t.slice(idx[bestB + bestSkip])
  }
  return t
}

/**
 * Clean a raw transcript.
 * @param {string} input
 * @param {{ extraFillers?: string[], keepWords?: string[] }} [options]
 */
export function cleanTranscript(input, options = {}) {
  if (typeof input !== 'string' || input.length === 0) return input

  const extraFillers = new Set(
    (Array.isArray(options.extraFillers) ? options.extraFillers : [])
      .filter((s) => typeof s === 'string' && s.trim().length > 0)
      .map((s) => s.trim()),
  )
  const keepWords = (Array.isArray(options.keepWords) ? options.keepWords : [])
    .filter((s) => typeof s === 'string' && s.length > 0)

  let text = input
    .replace(/[\u200B-\u200D\u2060\uFEFF]/gu, '')
    .replace(/\u00A0/gu, ' ')
    .replace(/[\t\r\n]+/gu, ' ')
    .replace(/ {2,}/gu, ' ')
    .trim()
  if (text.length === 0) return ''

  text = collapseStutters(text)
  // 呃 and 嗯 are never real words on their own, so drop them everywhere.
  text = text.replace(/[呃嗯]+/gu, '')
  text = collapseStutters(text)

  const tokens = tokenize(text)
  const parts = []
  for (const token of tokens) {
    if (token.type === 'sep') {
      parts.push(token.value)
      continue
    }
    parts.push(cleanWord(token.value, extraFillers, keepWords))
  }

  return tidy(removeRepeatedPhrases(tidy(parts.join(''))))
}
