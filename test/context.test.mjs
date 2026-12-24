import { repairTranscript, readSessionContext, latestLiveSession } from '../context.js'
import { apply } from '../index.js'
import assert from 'node:assert/strict'

const ctxRaw = '我们刚才说到语音清洁插件里会把「水词」去掉。这个水词功能就是把你说话时的口水词清理掉，水词就是口头禅。水词插件会把水词删掉。'

// --- context repair: the motivating case -----------------------------------
{
  const r = repairTranscript('你能不能把这个水字插件的水字功能打开', ctxRaw)
  assert.equal(r.text, '你能不能把这个水词插件的水词功能打开')
  assert.equal(r.changes.length, 2)
  assert.deepEqual(r.changes.map(c => [c.from, c.to]), [['水字', '水词'], ['水字', '水词']])
}

// without context nothing changes
assert.equal(repairTranscript('你能不能把这个水字插件打开', '').text, '你能不能把这个水字插件打开')

// keepWords protects an explicit word
assert.equal(repairTranscript('这个水字插件', ctxRaw, { keepWords: ['水字'] }).text, '这个水字插件')

// OOV term needs to appear at least 3 times in context
assert.equal(repairTranscript('这个水字插件', '水词 水词').text, '这个水字插件')
assert.equal(repairTranscript('这个水字插件', '水词 水词 水词').text, '这个水词插件')

// dictionary words are never auto-rewritten (还行 is a real word even with tiny frequency)
assert.equal(repairTranscript('这个我觉得还行', '这个不行，不行，不行').text, '这个我觉得还行')
assert.equal(repairTranscript('这个水渍插件不错', ctxRaw).text, '这个水渍插件不错')

// contrast guard: two different source forms mapping to the same target
assert.equal(repairTranscript('不是水刺也不是水字插件的那个', ctxRaw).text, '不是水刺也不是水字插件的那个')

// cross-word slices must not be rewritten
assert.equal(repairTranscript('就是说就直接开始吧', '我们最近一直在直接处理，就直接这样做。').text, '就是说就直接开始吧')
assert.equal(repairTranscript('这个成本太高了', '成本很高，太高了不划算。').text, '这个成本太高了')
assert.equal(repairTranscript('也许是我想多了', '也许吧，也就是说，我想多了。').text, '也许是我想多了')

// ordinary sentences stay intact
for (const s of [
  '我觉得这个方案挺好的，今天下午开会',
  '我们来做一次实践测试，现在时间很紧',
  '我想问一下，就是说，这个怎么弄？',
  '嗯，那我们开始吧。',
  '我现在说的这句话没有问题。',
]) {
  assert.equal(repairTranscript(s, ctxRaw).text, s, `unchanged: ${s}`)
}

// ambiguous candidates: two OOV targets with equal support are not guessed
{
  const ctx = '水词水词水词 水磁水磁水磁'
  assert.equal(repairTranscript('这个水字插件', ctx).text, '这个水字插件')
}

// --- session context reading ------------------------------------------------
const events = [
  { seq: 0, type: 'system/message', time: 1, data: { message: { content: [{ type: 'text', text: 'system prompt' }] } } },
  { seq: 1, type: 'user/message', time: 2, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '我们刚才说到水词插件。' }] } },
  { seq: 2, type: 'assistant/message', time: 3, data: { message: { content: [{ type: 'text', text: '好的，水词插件刚才提到过。' }] } } },
  { seq: 3, type: 'user/message', time: 4, data: { role: 'user', source: { kind: 'agent.inject' }, content: [{ type: 'text', text: 'INJECTED CONTEXT MUST BE IGNORED' }] } },
  { seq: 4, type: 'user/message', time: 5, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '这个水词功能测一下。' }] } },
]
const session = {
  seq: events.length,
  surface: { nodes: events.map(e => e.seq) },
  async readEvents(from = 0, to = events.length) {
    return events.filter(e => e.seq >= from && e.seq < to)
  },
}
{
  const cx = await readSessionContext(session, { maxMessages: 3, maxChars: 4000 })
  assert.ok(cx.includes('这个水词功能测一下。'))
  assert.ok(cx.includes('我们刚才说到水词插件。'))
  assert.ok(!cx.includes('INJECTED CONTEXT MUST BE IGNORED'))
  assert.ok(!cx.includes('system prompt'))
  // maxMessages limits the number of texts
  const cx1 = await readSessionContext(session, { maxMessages: 1 })
  assert.equal(cx1, '这个水词功能测一下。')
}

// latestLiveSession picks the session with the newest event
{
  const mk = (id, time) => ({ id, seq: 9, surface: { nodes: [] }, async readEvents(from, to) { return from === 8 ? [{ seq: 8, time }] : [] } })
  const store = { list: () => [mk('old', 100), mk('new', 300), mk('mid', 200)] }
  const s = await latestLiveSession(store)
  assert.equal(s.id, 'new')
}

// --- plugin wiring: transcribe gets filler-cleaned + context-repaired ------
{
  const received = []
  const service = {
    async transcribe(req) { received.push(req); return { text: '嗯，你能不能把这个水字插件的水字功能打开', extra: 1 } },
  }
  const store = { list: () => [session] }
  const ctx = {
    speechToText: service,
    get(name) { return name === 'sessions' ? store : undefined },
    effect(fn) { this.dispose = fn() },
  }
  apply(ctx, {})
  const out = await ctx.speechToText.transcribe({ audioBase64: '' })
  assert.equal(out.text, '你能不能把这个水词插件的水词功能打开')
  assert.equal(out.extra, 1)
  assert.equal(received.length, 1)
}

// plugin wiring: contextCorrection:false disables the repair
{
  const service = { async transcribe() { return { text: '这个水字插件' } } }
  const store = { list: () => [session] }
  const ctx = { speechToText: service, get(name) { return name === 'sessions' ? store : undefined }, effect(fn) { this.dispose = fn() } }
  apply(ctx, { contextCorrection: false })
  assert.equal((await ctx.speechToText.transcribe({})).text, '这个水字插件')
}

// plugin wiring: session store missing / throwing must not fail transcription
{
  const service = { async transcribe() { return { text: '这个水字插件' } } }
  const ctx = { speechToText: service, get() { throw new Error('boom') }, effect(fn) { this.dispose = fn() } }
  apply(ctx, {})
  assert.equal((await ctx.speechToText.transcribe({})).text, '这个水字插件')
}

console.log('context tests passed')
