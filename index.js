import { cleanTranscript } from './cleaner.js'

export const name = 'voice-cleanup'
export const inject = ['speechToText']

export function apply(ctx, config) {
  const cfg = config && typeof config === 'object' ? config : {}
  if (cfg.enabled === false) return
  const options = {
    extraFillers: Array.isArray(cfg.extraFillers) ? cfg.extraFillers : [],
    keepWords: Array.isArray(cfg.keepWords) ? cfg.keepWords : [],
  }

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
