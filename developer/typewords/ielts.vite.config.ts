import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import Vue from '@vitejs/plugin-vue'
import VueJsx from '@vitejs/plugin-vue-jsx'
import VueMacros from 'vue-macros/vite'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import Icons from 'unplugin-icons/vite'
import IconsResolver from 'unplugin-icons/resolver'
import UnoCSS from 'unocss/vite'

const appSource = fileURLToPath(new URL('./app', import.meta.url))

export default defineConfig({
  base: './',
  publicDir: false,
  resolve: { alias: { '@': appSource, '~': appSource, '@ielts': fileURLToPath(new URL('./ielts', import.meta.url)) } },
  define: { 'import.meta.client': 'true', 'import.meta.server': 'false', 'process.env.NODE_ENV': JSON.stringify('production') },
  plugins: [
    VueMacros({ plugins: { vue: Vue(), vueJsx: VueJsx() } }),
    AutoImport({ imports: ['vue', { 'vue-router': ['useRoute', 'useRouter'] }], dts: false }),
    Components({ dirs: ['app/components'], directoryAsNamespace: false, resolvers: [IconsResolver({ prefix: 'Icon' })], dts: false }),
    Icons(),
    UnoCSS(),
  ],
  build: {
    outDir: '.ielts-dist',
    lib: { entry: 'ielts/main.ts', name: 'IELTSTypeWordsApp', formats: ['iife'], fileName: () => 'typewords.js', cssFileName: 'typewords' },
  },
})
