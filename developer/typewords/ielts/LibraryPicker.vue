<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Book from '@/components/Book.vue'
import type { Library } from './bridge'

const props = defineProps<{
  show: boolean
  libraries: Library[]
  current: string
  loading: string
  error: string
}>()
const emit = defineEmits<{ close: []; select: [id: string] }>()
const dialog = ref<HTMLDialogElement>()
const searchInput = ref<HTMLInputElement>()
const search = ref('')
const category = ref('推荐')
const categories = computed(() => ['推荐', '全部', ...new Set(props.libraries.map(item => item.category))])
const matches = computed(() => {
  const query = search.value.trim().toLowerCase()
  return props.libraries.filter(item => {
    if (category.value === '推荐' && (!item.recommended || (!item.length && item.id !== props.current))) return false
    if (!['推荐', '全部'].includes(category.value) && item.category !== category.value) return false
    return !query || [item.name, item.enName, item.description, item.category, ...item.tags]
      .some(value => value?.toLowerCase().includes(query))
  })
})
const groups = computed(() => [
  matches.value.filter(item => item.category === '我的词表'),
  matches.value.filter(item => item.category !== '我的词表'),
].filter(group => group.length))

watch(() => props.show, show => {
  if (show) {
    search.value = ''
    category.value = '推荐'
    dialog.value?.showModal()
    searchInput.value?.focus({ preventScroll: true })
  } else dialog.value?.close()
})
</script>

<template>
  <dialog ref="dialog" class="library-picker" aria-labelledby="typewords-library-title" @cancel.prevent="emit('close')">
    <header>
      <h2 id="typewords-library-title">切换词库</h2>
      <button type="button" class="library-close" :disabled="!!loading" @click="emit('close')">关闭</button>
    </header>
    <input ref="searchInput" v-model="search" type="search" aria-label="搜索词库" placeholder="搜索名称、缩写或标签"
           @input="category = '全部'">
    <nav aria-label="词库分类">
      <button v-for="item in categories" :key="item" type="button" :aria-pressed="category === item"
              @click="category = item">{{ item }}</button>
    </nav>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="loading" role="status">正在打开 {{ libraries.find(item => item.id === loading)?.name }}…</p>
    <p v-if="!matches.length" class="library-empty">没有找到匹配的词库。</p>
    <div class="library-results" aria-label="词库列表">
      <div v-for="group in groups" :key="group[0].id" class="library-result-row">
        <button v-for="item in group" :key="item.id" type="button" class="library-choice"
                :data-list-id="item.id" :aria-label="[item.name, ...item.tags].join(' · ')"
                :aria-current="item.id === current ? 'true' : undefined" :title="item.description"
                :disabled="!item.ready || !!loading" @click="emit('select', item.id)">
          <Book v-if="item.length" :item="item" :is-add="false" :selected="item.id === current"
                :show-progress="false" quantifier=" 词" />
          <span v-else class="library-local">{{ item.name }}</span>
          <small v-if="!item.ready">本地文件待安装</small>
          <small v-else-if="item.tags.length">{{ item.tags.join(' · ') }}</small>
        </button>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.library-picker {
  --book-width: 8.6rem;
  box-sizing: border-box;
  width: min(58rem, calc(100% - 2rem));
  max-height: 84dvh;
  margin: auto;
  padding: 1.25rem;
  border: 1px solid var(--color-line);
  border-radius: 12px;
  color: var(--color-main-text);
  background: var(--color-second);
}
.library-picker::backdrop { background: rgb(0 0 0 / .45); }
.library-picker header, .library-picker nav { display: flex; align-items: center; gap: .5rem; }
.library-picker header { justify-content: space-between; margin-bottom: .8rem; }
.library-picker h2 { font-size: 1.25rem; font-weight: 650; }
.library-picker input, .library-close, .library-picker nav button {
  padding: .45rem .7rem;
  border: 1px solid var(--color-line);
  border-radius: 7px;
  background: var(--color-primary2);
  color: inherit;
}
.library-picker input { width: 100%; }
.library-picker nav { flex-wrap: wrap; margin: .85rem 0; }
.library-picker nav button[aria-pressed="true"] { background: var(--btn-primary); color: white; }
.library-results { display: grid; gap: .75rem; }
.library-result-row { display: flex; flex-wrap: wrap; align-items: flex-start; gap: .75rem; }
.library-choice { border: 0; background: transparent; color: inherit; padding: 0; text-align: left; }
.library-choice:focus-visible { outline: 2px solid var(--btn-primary); outline-offset: 3px; }
.library-choice[aria-current="true"] .library-local { border-color: var(--btn-primary); }
.library-choice:disabled { opacity: .6; }
.library-choice small { display: block; width: var(--book-width); margin-top: .25rem; }
.library-local {
  display: block; padding: .65rem .8rem; border: 1px solid var(--color-line); border-radius: 8px;
  background: var(--color-primary2);
}
.library-empty { margin: 1rem 0; }
@media (max-width: 520px) {
  .library-picker { --book-width: 7.5rem; width: calc(100% - 1rem); padding: .8rem; }
  .library-picker :deep(.book) { font-size: .88rem; }
}
</style>
