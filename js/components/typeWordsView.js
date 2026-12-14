/** Host the local TypeWords practice page and save its results with AppData. */
(function (global) {
    'use strict';

    const modes = ['smart', 'follow', 'listen', 'identify', 'dictation'];
    const scopes = ['list', 'wrong', 'favorite', 'mastered'];
    const stages = ['follow', 'spell', 'listen', 'identify', 'dictation'];
    let lexiconPromise;
    let catalogPromise;
    let cachedBook;
    let bookLoadChain = Promise.resolve();
    let closeFrame = () => {};

    function wordKey(word) {
        return word.trim().toLowerCase().replace(/\s+/g, ' ');
    }

    function loadLocalScript(filename, read) {
        return new Promise(resolve => {
            const script = document.createElement('script');
            script.src = new URL('TypeWords/local/' + filename, global.location.href).href;
            script.onload = () => {
                script.remove();
                resolve(read());
            };
            script.onerror = () => {
                script.remove();
                resolve(null);
            };
            document.head.appendChild(script);
        });
    }

    function indexEntries(rows) {
        return new Map(rows.map(row => [wordKey(row.word), row]));
    }

    function loadLexicon() {
        if (!lexiconPromise) {
            lexiconPromise = loadLocalScript('ielts-lexicon.js', () => {
                const { primary, supplement } = global.__TYPEWORDS_IELTS_LEXICON__ || {};
                return Array.isArray(primary) && primary.length
                    ? { primary, index: indexEntries(primary.concat(supplement || [])) } : null;
            }).then(result => {
                if (!result) lexiconPromise = null;
                return result;
            }, () => {
                lexiconPromise = null;
                return null;
            });
        }
        return lexiconPromise;
    }

    function loadCatalog() {
        if (!catalogPromise) {
            catalogPromise = loadLocalScript('catalog.js', () => global.__TYPEWORDS_LOCAL_CATALOG__)
                .then(result => {
                    if (!Array.isArray(result)) catalogPromise = null;
                    return Array.isArray(result) ? result : null;
                }, () => {
                    catalogPromise = null;
                    return null;
                });
        }
        return catalogPromise;
    }

    function loadBook(book) {
        if (cachedBook?.id === book.id) return Promise.resolve(cachedBook);
        if (!book.ready || !/^books\/\d+\.js$/.test(book.asset)) {
            return Promise.reject(new Error('此词库的本地文件未安装'));
        }
        const task = bookLoadChain.catch(() => {}).then(async () => {
            if (cachedBook?.id === book.id) return cachedBook;
            delete global.__TYPEWORDS_LOCAL_BOOK__;
            const payload = await loadLocalScript(book.asset, () => {
                const data = global.__TYPEWORDS_LOCAL_BOOK__;
                delete global.__TYPEWORDS_LOCAL_BOOK__;
                return data;
            });
            if (payload?.id !== book.id || !Array.isArray(payload.rows) || !payload.rows.length) {
                throw new Error(`无法读取「${book.name}」的本地词库`);
            }
            cachedBook = { id: book.id, rows: payload.rows, index: indexEntries(payload.rows) };
            return cachedBook;
        });
        bookLoadChain = task.then(() => {}, () => {});
        return task;
    }

    function findEntry(lexicon, word) {
        if (!lexicon) return undefined;
        const key = wordKey(word);
        return lexicon.index.get(key) || lexicon.index.get(key.replace(/([a-z])-(?=[a-z])/g, '$1 '));
    }

    function entryMeaning(entry) {
        return (entry.trans || []).filter(item => typeof item.cn === 'string' && item.cn.trim())
            .map(item => [item.pos, item.cn].filter(Boolean).join(' ')).join('；');
    }

    async function extendDefaultList(vocab, list, lexicon) {
        const present = new Set(list.words.map(word => findEntry(lexicon, word.word)));
        const additions = lexicon.primary.filter(entry => !present.has(entry)).map(entry => ({
            id: 'typewords-ielts:' + wordKey(entry.word),
            source: 'typewords-ielts',
            word: entry.word,
            meaning: entryMeaning(entry) || '待补充释义',
            phonetic: entry.phonetic1 || entry.phonetic0,
            example: entry.sentences[0]?.c || ''
        }));
        if (additions.length) await vocab.mergeListWords({ listId: list.id, words: additions, onlyAdd: true });
    }

    function availableLists(local, catalog, lexicon) {
        const official = Array.isArray(catalog) ? catalog.map(book => book.id === 'default'
            ? { ...book, name: lexicon ? 'TypeWords 雅思词库' : 'IELTS 核心词表' }
            : book) : [];
        const officialIds = new Set(official.map(book => book.id));
        const originals = local.filter(list => !officialIds.has(list.id)).map(list => ({
            ...list, name: lexicon && list.id === 'default' ? 'TypeWords 雅思词库' : list.name,
            category: '我的词表', tags: [], recommended: true, ready: true
        }));
        return [...originals, ...official];
    }

    function mount(view, { initialListId, returnView = 'more' } = {}) {
        closeFrame();
        const store = global.VocabStore;
        const vocab = global.AppData.vocab;
        const localLists = store.getAvailableLists();
        let activeList;
        let activeLexicon;
        const host = document.createElement('div');
        host.className = 'typewords-host';
        const frame = document.createElement('iframe');
        frame.title = 'TypeWords 单词练习';
        const status = document.createElement('div');
        status.className = 'typewords-startup';
        status.setAttribute('role', 'status');
        status.textContent = '正在打开 TypeWords…';
        host.append(frame, status);
        view.classList.add('typewords-active');

        const url = new URL('TypeWords/index.html', global.location.href);
        const currentBgTheme = () => document.body?.getAttribute('data-bg-theme') || 'floral-bloom';
        url.searchParams.set('bgTheme', currentBgTheme());
        const targetOrigin = url.protocol === 'file:' ? '*' : url.origin;
        const channel = new MessageChannel();
        let opened = false;
        let connected = false;
        function syncTheme() {
            if (!opened || !frame.contentWindow) return;
            try {
                frame.contentWindow.postMessage({ type: 'ielts-theme-sync', bgTheme: currentBgTheme() }, targetOrigin);
            } catch (_) { }
        }

        function navigate(destination) {
            closeFrame();
            if (destination === 'legacy') {
                global.VocabSessionView.mount(view);
                return;
            }
            global.app.navigateToView(destination === 'practice' ? 'practice' : returnView);
        }

        async function load({ listId, mode, scope = 'list', after = [], remember = false } = {}) {
            await store.init();
            const [config, lexicon, catalog] = await Promise.all([vocab.getConfig(), loadLexicon(), loadCatalog()]);
            const lists = availableLists(localLists, catalog, lexicon);
            const restoring = listId === undefined && !initialListId;
            if (listId === undefined) {
                const saved = lists.find(list => list.id === config?.typeWordsListId && list.ready);
                listId = initialListId || saved?.id || store.getActiveListId();
            }
            if (mode === undefined) mode = modes.includes(config?.typeWordsMode) ? config.typeWordsMode : 'smart';
            const selected = lists.find(list => list.id === listId);
            if (!selected || !modes.includes(mode) || !scopes.includes(scope)) {
                throw new Error('词表或练习方式不可用');
            }

            let words, storageIds, book;
            if (selected.asset) {
                try {
                    book = await loadBook(selected);
                } catch (error) {
                    if (restoring) return load({ listId: store.getActiveListId(), mode, scope });
                    throw error;
                }
                const stored = await vocab.readList(listId);
                const previous = new Map((stored?.words || []).map(word => [word.id, word]));
                words = book.rows.map((details, index) => ({
                    ...previous.get(details.id), id: details.id, word: details.word,
                    meaning: entryMeaning(details) || '待补充释义',
                    freq: 1 - index / book.rows.length, details
                }));
                storageIds = new Map(words.map(word => [word.id, word]));
            } else {
                let list = await store.loadList(listId);
                if (listId === 'default' && lexicon && list.words.length) {
                    await extendDefaultList(vocab, list, lexicon);
                    list = await store.loadList(listId);
                }
                if (listId !== store.getActiveListId() && !await store.setActiveList(list)) throw new Error('词表切换失败');
                const stored = await vocab.readList(listId);
                const rows = Array.isArray(stored) ? stored : stored?.words || [];
                const ids = new Map(rows.filter(Boolean).map(row => [String(row.id || '').trim(), String(row.id || '')]));
                const terms = new Map(rows.filter(Boolean).map(row => [String(row.word || '').trim(), String(row.id || row.word || '')]));
                storageIds = new Map(list.words.map(word => [word.id, ids.get(word.id) || terms.get(word.word) || word.id]));
                words = list.words.map(word => {
                    const details = findEntry(lexicon, word.word);
                    return details ? { ...word, word: details.word, meaning: entryMeaning(details) || word.meaning, details } : word;
                });
            }
            const configPatch = {};
            if (mode !== config?.typeWordsMode) configPatch.typeWordsMode = mode;
            if (remember === true && listId !== config?.typeWordsListId) configPatch.typeWordsListId = listId;
            if (Object.keys(configPatch).length) await vocab.patchConfig(configPatch);
            activeList = { id: listId, name: selected.name, storageIds, totalWords: words.length, catalog: Boolean(book) };
            activeLexicon = book || lexicon;

            const eligible = words.filter(word => {
                if (scope === 'mastered') return word.typeWordsMastered === true;
                if (word.typeWordsMastered === true) return false;
                if (scope === 'wrong') return word.typeWordsWrong === true;
                if (scope === 'favorite') return word.typeWordsFavorite === true;
                return true;
            });
            const { dailyNew, reviewLimit } = store.getConfig();
            const cap = Math.min(24, reviewLimit);
            const prior = new Set(Array.isArray(after) ? after : []);
            const candidates = eligible.filter(word => !prior.has(word.id));
            let task = mode === 'smart' && scope === 'list'
                ? global.VocabScheduler.pickDailyTask(candidates, cap, { newLimit: dailyNew })
                : candidates.slice(0, cap);
            if (!task.length && prior.size && (mode !== 'smart' || scope !== 'list')) task = eligible.slice(0, cap);
            return { lists, listId, mode, scope, words, taskIds: task.map(word => word.id),
                audio: config?.typeWordsAudio };
        }

        async function saveAudio({ accent, voice, rate, volume }) {
            if (!['us', 'uk'].includes(accent) || typeof voice !== 'string' || voice.length > 150
                || !Number.isFinite(rate) || rate < 0.5 || rate > 3
                || !Number.isFinite(volume) || volume < 0 || volume > 100) throw new Error('音效设置无效');
            await vocab.patchConfig({ typeWordsAudio: { accent, voice, rate, volume } });
        }

        async function save({ listId, wordId, id, kind, value, stage, attempts, reviewedAt, selfAssessed }) {
            const row = activeList?.id === listId && activeList.storageIds.get(wordId);
            if (!row || typeof id !== 'string' || !id) throw new Error('当前词条不可用');
            const command = { listId, wordId: activeList.catalog ? row.id : row, operationId: 'typewords:' + id };
            if (activeList.catalog) {
                command.catalogEntry = { word: row.word, meaning: row.meaning, listName: activeList.name,
                    totalWords: activeList.totalWords };
            }
            if (kind === 'review') {
                if (!stages.includes(stage) || !Number.isSafeInteger(attempts) || attempts < 0) throw new Error('练习结果无效');
                command.review = { id: command.operationId, reviewedAt, typeWordsMode: stage,
                    quality: attempts ? 'hard' : 'good', spellingAttempts: attempts,
                    spellingCorrect: selfAssessed ? null : attempts === 0 };
                command.scheduleReview = true;
                if (attempts || (stage !== 'follow' && !selfAssessed)) command.patch = { typeWordsWrong: attempts > 0 };
            } else {
                const fields = { wrong: 'typeWordsWrong', favorite: 'typeWordsFavorite', mastered: 'typeWordsMastered', note: 'note' };
                if (!Object.hasOwn(fields, kind) || (kind === 'note' ? typeof value !== 'string' : typeof value !== 'boolean')) {
                    throw new Error('词条更新无效');
                }
                command.patch = { [fields[kind]]: value };
            }
            await vocab.patchWord(command);
        }

        async function lookup(term, collect) {
            if (typeof term !== 'string' || term.length > 100) throw new Error('词条无效');
            const official = findEntry(activeLexicon, term) || findEntry(await loadLexicon(), term);
            const meaning = official && entryMeaning(official);
            const entry = meaning
                ? { found: true, term: official.word, zh: meaning, phonetic: official.phonetic1 || official.phonetic0,
                    example: official.sentences?.[0]?.c || '' }
                : (await global.ensureReadingDictionary()).lookup(term);
            if (collect) {
                const meaning = entry.zh || entry.en;
                if (!entry.found || !meaning) throw new Error('本地词典暂无释义');
                await vocab.mergeListWords({ listId: 'custom', words: [{ id: 'typewords-lookup:' + entry.term,
                    word: entry.term, meaning, phonetic: entry.phonetic || '', example: entry.example || '' }] });
            }
            return entry;
        }

        const timeout = global.setTimeout(() => {
            if (connected) return;
            const fallback = document.createElement('button');
            fallback.type = 'button';
            fallback.textContent = '打开原单词工具';
            fallback.addEventListener('click', () => navigate('legacy'));
            status.replaceChildren('TypeWords 页面加载失败。', fallback);
        }, 8000);
        channel.port1.onmessage = async ({ data }) => {
            const { id, action, payload } = data || {};
            if (typeof id !== 'string') return;
            try {
                let result;
                if (action === 'load') result = await load(payload);
                else if (action === 'save') await save(payload);
                else if (action === 'audio') await saveAudio(payload);
                else if (action === 'lookup' || action === 'collect') result = await lookup(payload, action === 'collect');
                else if (action !== 'navigate') throw new Error('请求不可用');
                connected = true;
                status.remove();
                channel.port1.postMessage({ id, result });
                if (action === 'navigate') navigate(payload?.destination);
            } catch (error) {
                connected = true;
                status.remove();
                channel.port1.postMessage({ id, error: error.message || 'IELTS 保存失败' });
            }
        };
        frame.addEventListener('load', () => {
            if (opened) return;
            opened = true;
            frame.contentWindow.postMessage({ type: 'ielts-typewords-connect' }, targetOrigin, [channel.port2]);
            syncTheme();
        });

        const observer = new MutationObserver(() => { if (!view.classList.contains('active')) closeFrame(); });
        observer.observe(view, { attributes: true, attributeFilter: ['class'] });
        const themeObserver = new MutationObserver(syncTheme);
        if (document.body) themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-bg-theme'] });
        closeFrame = () => {
            observer.disconnect();
            themeObserver.disconnect();
            global.clearTimeout(timeout);
            channel.port1.close();
            host.remove();
            view.classList.remove('typewords-active');
            closeFrame = () => {};
        };
        frame.src = url.href;
        view.appendChild(host);
    }

    global.TypeWordsView = { mount };
})(window);
