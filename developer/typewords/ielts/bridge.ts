import { nanoid } from 'nanoid'
import type { Word } from '@/core/types/types.ts'

export interface IELTSWord {
  id: string
  word: string
  meaning: string
  phonetic?: string
  example?: string
  details?: Partial<Word>
  note?: string
  lastReviewed?: string
  nextReview?: string
  typeWordsWrong?: boolean
  typeWordsFavorite?: boolean
  typeWordsMastered?: boolean
}

export type Mode = 'smart' | 'follow' | 'listen' | 'identify' | 'dictation'
export type Scope = 'list' | 'wrong' | 'favorite' | 'mastered'
export interface AudioSettings {
  accent: string
  voice: string
  rate: number
  volume: number
}
export interface Library {
  id: string
  name: string
  enName?: string
  description?: string
  length?: number
  category: string
  tags: string[]
  recommended: boolean
  ready: boolean
}
export interface Task {
  listId: string
  lists: Library[]
  words: IELTSWord[]
  taskIds: string[]
  mode: Mode
  scope: Scope
  audio?: AudioSettings
}

let activeListId = ''
let channel: MessagePort | null = null
const pending = new Map<string, (data: { result?: unknown; error?: string }) => void>()
const connected = new Promise<void>(resolve => {
  function connect(event: MessageEvent) {
    const trustedOrigin = event.origin === location.origin || (location.protocol === 'file:' && event.origin === 'null')
    if (event.source !== parent || parent === window || !trustedOrigin ||
        event.data?.type !== 'ielts-typewords-connect' || !event.ports[0]) return
    window.removeEventListener('message', connect)
    channel = event.ports[0]
    channel.onmessage = ({ data }) => { pending.get(data?.id)?.(data) }
    resolve()
  }
  window.addEventListener('message', connect)
})

async function request<T>(action: string, payload?: unknown): Promise<T> {
  await connected
  const id = nanoid()
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(id)
      reject(new Error('等待 IELTS 响应超时，请重试'))
    }, 15000)
    pending.set(id, data => {
      clearTimeout(timeout)
      pending.delete(id)
      if (data.error) reject(new Error(data.error))
      else resolve(data.result as T)
    })
    channel!.postMessage({ id, action, payload })
  })
}

export async function loadTask(options?: { listId: string; mode: Mode; scope: Scope; after?: string[]; remember?: boolean }) {
  const task = await request<Task>('load', options)
  activeListId = task.listId
  return task
}

export function navigate(destination: 'more' | 'practice' | 'legacy') {
  return request('navigate', { destination })
}

export function saveAudioSettings(audio: AudioSettings) {
  return request('audio', audio)
}

export function saveField(word: Word, kind: 'wrong' | 'favorite' | 'mastered' | 'note', value: boolean | string) {
  return request('save', { listId: activeListId, wordId: word.id, id: nanoid(), kind, value })
}

export function saveReview(word: Word, result: { id: string; stage: string; attempts: number; reviewedAt: string; selfAssessed: boolean }) {
  return request('save', { listId: activeListId, wordId: word.id, kind: 'review', ...result })
}

export function lookup(term: string) {
  return request<{ found: boolean; term: string; zh?: string; en?: string; phonetic?: string; example?: string; pos?: string }>('lookup', term)
}

export function collectLookup(term: string) {
  return request('collect', term)
}
