import { cleanTranscript } from './cleaner.js'
import { repairTranscript, readSessionContext, latestLiveSession } from './context.js'

export const name = 'voice-cleanup'
export const inject = ['speechToText']

function clampInt(value, min, max, fallback) {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

export function apply(ctx, config) {
  const cfg = config && typeof config === 'object' ? config : {}
  if (cfg.enabled === false) return
  const options = {
    extraFillers: Array.isArray(cfg.extraFillers) ? cfg.extraFillers : [],
    keepWords: Array.isArray(cfg.keepWords) ? cfg.keepWords : [],
  }
  const contextCorrection = cfg.contextCorrection !== false
  const contextMessages = clampInt(cfg.contextMessages, 1, 50, 6)
  const contextChars = clampInt(cfg.contextChars, 200, 20000, 4000)
  const contextTerms = Array.isArray(cfg.contextTerms) ? cfg.contextTerms.filter(t => typeof t === 'string' && t) : []

  ctx.effect(() => {
    const service = ctx.speechToText
    if (!service || typeof service.transcribe !== 'function') return

    const hadOwn = Object.prototype.hasOwnProperty.call(service, 'transcribe')
    const original = service.transcribe
    if (original.__voiceCleanupWrapped) return

    const wrapped = async function voiceCleanupTranscribe(...args) {
      const result = await original.apply(service, args)
      if (!result || typeof result.text !== 'string' || result.text.length === 0) return result
      let cleaned
      try {
        cleaned = cleanTranscript(result.text, options)
      } catch {
        return result
      }
      if (contextCorrection) {
        try {
          const sessions = (typeof ctx.get === 'function' ? ctx.get('sessions') : undefined) ?? ctx.sessions
          const session = await latestLiveSession(sessions)
          if (session) {
            const recent = await readSessionContext(session, { maxMessages: contextMessages, maxChars: contextChars })
            const context = contextTerms.length ? (recent + '\n' + contextTerms.join('\n')) : recent
            if (context && context.trim()) {
              const repaired = repairTranscript(cleaned, context, { keepWords: options.keepWords })
              if (repaired && typeof repaired.text === 'string' && repaired.text.length) cleaned = repaired.text
            }
          }
        } catch {
          // Context is best-effort: keep the filler-cleaned transcript on any failure.
        }
      }
      if (cleaned === result.text) return result
      return { ...result, text: cleaned }
    }
    wrapped.__voiceCleanupWrapped = true
    service.transcribe = wrapped

    return () => {
      if (hadOwn) service.transcribe = original
      else delete service.transcribe
    }
  })
}
