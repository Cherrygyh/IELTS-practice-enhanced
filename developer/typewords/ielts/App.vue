<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue'
import Practice from '../app/pages/(words)/practice-words/[id].vue'
import LibraryPicker from './LibraryPicker.vue'
import { getDefaultDict, getDefaultWord } from '@/core/types/func.ts'
import type { TaskWords } from '@/core/types/types.ts'
import { WordPracticeMode } from '@/core/types/enum.ts'
import { useBaseStore } from '@/core/stores/base.ts'
import { useSettingStore } from '@/core/stores/setting.ts'
import { getBrowserKey } from '@/core/hooks/sound.ts'
import { useDisableEventListener } from '@/core/hooks/event.ts'
import useTheme from '@/core/hooks/theme.ts'
import { Toast } from '@/base'
import { loadTask, navigate, saveAudioSettings, saveField, type AudioSettings, type IELTSWord, type Mode, type Scope, type Task } from './bridge'

const modes: Record<Mode, [string, WordPracticeMode]> = {
  smart: ['智能学习', WordPracticeMode.System],
  follow: ['跟写', WordPracticeMode.Free],
  listen: ['听写', WordPracticeMode.ListenOnly],
  identify: ['自测', WordPracticeMode.IdentifyOnly],
  dictation: ['默写', WordPracticeMode.DictationOnly],
}
const scopes: Record<Scope, string> = { list: '当前词表', wrong: '错词复练', favorite: '收藏', mastered: '已掌握' }
const store = useBaseStore()
const settings = useSettingStore()
const { setTheme } = useTheme()
const embedded = parent !== window
const book = shallowRef<Task>()
const task = shallowRef<TaskWords>()
const listId = ref('')
const mode = ref<Mode>('smart')
const scope = ref<Scope>('list')
const busy = ref(true)
const saving = ref(false)
const error = ref('')
const choosing = ref(false)
const choiceError = ref('')
const pendingListId = ref('')
const listName = computed(() => book.value?.lists.find(list => list.id === listId.value)?.name)
useDisableEventListener(() => choosing.value)
let audioLoaded = false
const browserKey = getBrowserKey()

watch(() => [
  settings.soundType,
  settings.ttsVoiceMap.find(item => item.key === browserKey)?.voice ?? '',
  settings.sentenceSoundSpeed,
  settings.sentenceSoundVolume,
] as const, ([accent, voice, rate, volume]) => {
  if (audioLoaded) void saveAudioSettings({ accent, voice, rate, volume }).catch(() => Toast.error('音效设置保存失败'))
}, { flush: 'sync' })

function restoreAudioSettings(audio?: AudioSettings) {
  if (audio) settings.$patch({
    soundType: audio.accent,
    ttsVoiceMap: audio.voice ? [{ key: browserKey, voice: audio.voice }] : [],
    sentenceSoundSpeed: audio.rate,
    sentenceSoundVolume: audio.volume,
  })
  audioLoaded = true
}

function convert(row: IELTSWord) {
  const phonetic = row.phonetic?.replace(/^\/(.+)\/$/, '$1') || ''
  const details = row.details
  return getDefaultWord({
    ...details, id: row.id, word: row.word,
    phonetic0: details?.phonetic0 || phonetic,
    phonetic1: details?.phonetic1 || phonetic,
    trans: details?.trans?.some(item => item.cn) ? details.trans : [{ pos: '', cn: row.meaning }],
    sentences: details?.sentences?.length ? details.sentences : row.example ? [{ c: row.example, cn: '' }] : [],
  })
}

async function start(after?: string[], choice?: string) {
  busy.value = true
  error.value = ''
  if (!choice) await stopPractice()
  try {
    const data = await loadTask(listId.value ? {
      listId: choice || listId.value, mode: mode.value, scope: choice ? 'list' : scope.value, after,
      remember: Boolean(choice),
    } : undefined)
    if (choice) {
      choosing.value = false
      await stopPractice()
    }
    if (!audioLoaded) restoreAudioSettings(data.audio)
    book.value = data
    listId.value = data.listId
    mode.value = data.mode
    scope.value = data.scope
    settings.wordPracticeMode = modes[data.mode][1]
    const index = new Map(data.words.map(row => [row.id, convert(row)]))
    const list = getDefaultDict({ id: data.listId, name: listName.value,
      custom: true, words: Array.from(index.values()), length: index.size,
      lastLearnIndex: data.words.filter(row => row.lastReviewed || row.typeWordsMastered).length })
    const previous = store.sdict
    if (previous.id === list.id) list.statistics = previous.statistics
    store.word.bookList.splice(3, 1, list)
    store.word.studyIndex = 3
    store.noteData = Object.fromEntries(data.words.filter(row => row.note).map(row => [row.word, row.note!]))
    store.collectWord.words = data.words.filter(row => row.typeWordsFavorite).map(row => index.get(row.id)!)
    store.wrong.words = data.words.filter(row => row.typeWordsWrong).map(row => index.get(row.id)!)
    store.known.words = data.words.filter(row => row.typeWordsMastered).map(row => index.get(row.id)!)
    if (data.taskIds.length && data.scope !== 'mastered') {
      const fresh = new Set(data.words.filter(row => !row.lastReviewed).map(row => row.id))
      task.value = { new: [], review: [] }
      for (const id of data.taskIds) task.value[fresh.has(id) ? 'new' : 'review'].push(index.get(id)!)
      await nextTick()
      document.getElementById('word-wrap')?.focus({ preventScroll: true })
    }
  } catch (failure) {
    const message = failure instanceof Error ? failure.message : '读取单词失败'
    if (choice) choiceError.value = message
    else error.value = message
  } finally {
    busy.value = false
  }
}

function closePicker() {
  if (!pendingListId.value) choosing.value = false
}

async function chooseLibrary(id: string) {
  if (pendingListId.value) return
  if (id === listId.value) {
    closePicker()
    return
  }
  pendingListId.value = id
  choiceError.value = ''
  try {
    await start(undefined, id)
  } finally {
    pendingListId.value = ''
  }
}

async function stopPractice() {
  task.value = undefined
  await nextTick()
}

async function restoreWord(row: IELTSWord) {
  saving.value = true
  try {
    await saveField(convert(row), 'mastered', false)
    await start()
  } catch (failure) {
    Toast.error('恢复学习失败，请重试')
  } finally {
    saving.value = false
  }
}

function nextRound() {
  void start(book.value?.taskIds)
}

onMounted(() => {
  setTheme(settings.theme)
  if (embedded) void start()
  else {
    busy.value = false
    error.value = '请从 IELTS 的「单词背诵」入口打开。'
  }
})
</script>

<template>
  <header class="ielts-bar">
    <div class="ielts-bar__left">
      <button type="button" :disabled="saving" @click="navigate('more')">← IELTS</button>
      <strong>TypeWords</strong>
    </div>
    <div v-if="book" class="ielts-bar__filters">
      <button type="button" class="ielts-book-switch" aria-haspopup="dialog" :data-list-id="listId"
              :aria-label="`切换词库，当前 ${listName}`" :title="listName" :disabled="busy || saving"
              @click="choiceError = ''; choosing = true">
        <span class="ielts-book-name">{{ listName }}</span><span aria-hidden="true">⌄</span>
      </button>
      <select v-model="mode" aria-label="练习模式" :disabled="busy || saving || scope === 'mastered'" @change="start()">
        <option v-for="(item, key) in modes" :key="key" :value="key">{{ item[0] }}</option>
      </select>
      <select v-model="scope" aria-label="练习范围" :disabled="busy || saving" @change="start()">
        <option v-for="(label, key) in scopes" :key="key" :value="key">{{ label }}</option>
      </select>
    </div>
    <div class="ielts-bar__right">
      <button type="button" :disabled="saving" @click="navigate('practice')">练习记录</button>
      <button type="button" :disabled="saving" @click="navigate('legacy')">词表管理</button>
    </div>
  </header>
  <LibraryPicker v-if="book" :show="choosing" :libraries="book.lists" :current="listId"
                 :loading="pendingListId" :error="choiceError" @close="closePicker" @select="chooseLibrary" />
  <p v-if="busy" class="ielts-state" role="status">正在读取词表…</p>
  <div v-else-if="error" class="ielts-state" role="alert">
    <p>{{ error }}</p>
    <button v-if="embedded" type="button" @click="start()">重试</button>
  </div>
  <Practice v-if="task" :task="task" @next-round="nextRound" @saving="saving = $event" />
  <div v-else-if="!busy && !error && book" class="ielts-state">
    <template v-if="scope === 'mastered' && book.taskIds.length">
      <h1>已掌握</h1>
      <ul class="ielts-mastered">
        <li v-for="word in book.words.filter(item => book.taskIds.includes(item.id))" :key="word.id">
          <span><strong>{{ word.word }}</strong> {{ word.meaning }}</span>
          <button type="button" :disabled="saving" @click="restoreWord(word)">恢复学习</button>
        </li>
      </ul>
      <button v-if="book.words.filter(word => word.typeWordsMastered).length > book.taskIds.length" type="button" @click="nextRound">下一批</button>
    </template>
    <p v-else>{{ scope === 'list' ? '当前词表没有可练习的单词。' : `当前词表暂无${scopes[scope]}词条。` }}</p>
    <button v-if="scope === 'list' && mode === 'smart' && book.words.some(word => !word.typeWordsMastered)" type="button" @click="mode = 'follow'; start()">跟写复练</button>
  </div>
</template>
