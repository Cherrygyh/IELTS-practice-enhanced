/* Six-level practice using the same local practice record store. */
(function (global) {
    'use strict';
    const labels = { reading: '阅读', listening: '听力', translation: '翻译' };
    const BANK_SCRIPT = 'CET6Practice/bank.js';
    const TRANSLATION_STORAGE_KEY = 'cet6_translation_self_eval_v1';
    const host = document.getElementById('cet6-practice');
    if (!host) return;
    let section = 'reading';
    let readingStudyMode = 'practice';
    let active = null;
    let selectedYear = '';
    let listRenderedWithBank = false;
    let bankLoadPromise = null;
    let latestReadingRecords = new Map();
    let recordsSyncPromise = null;
    let backupCommitBound = false;
    let disposeHighlights = () => {};
    let disposeTimer = () => {};
    let disposeAudio = () => {};

    function el(tag, text, className) {
        const node = document.createElement(tag);
        if (text != null) node.textContent = String(text);
        if (className) node.className = className;
        return node;
    }
    function button(text, fn) {
        const node = el('button', text, 'cet6-button');
        node.type = 'button';
        node.addEventListener('click', fn);
        return node;
    }
    function hasBankData() {
        const data = global.CET6_BANK;
        return Boolean(data && data.version === 1 && Array.isArray(data.exams));
    }
    function bank() {
        const data = global.CET6_BANK;
        return data && data.version === 1 && Array.isArray(data.exams) ? data.exams : [];
    }
    function isCet6ExamId(examId) {
        return typeof examId === 'string' && examId.startsWith('cet6-');
    }
    function isCet6Record(record) {
        return Boolean(record && (isCet6ExamId(record.examId)
            || record.category === 'CET6'
            || record.metadata?.category === 'CET6'));
    }
    function loadBankScript() {
        if (hasBankData()) return Promise.resolve(global.CET6_BANK);
        if (global.AppLazyLoader && typeof global.AppLazyLoader.loadScript === 'function') {
            return global.AppLazyLoader.loadScript(BANK_SCRIPT, { optional: true })
                .then(() => (hasBankData() ? global.CET6_BANK : null))
                .catch(() => null);
        }
        if (typeof document.head?.appendChild !== 'function' || !global.location) {
            return Promise.resolve(null);
        }
        return new Promise(resolve => {
            const script = document.createElement('script');
            script.src = new URL(BANK_SCRIPT, global.location.href).href;
            script.async = true;
            script.onload = () => resolve(hasBankData() ? global.CET6_BANK : null);
            script.onerror = () => {
                script.remove?.();
                resolve(null);
            };
            document.head.appendChild(script);
        });
    }
    function ensureBankLoaded() {
        if (hasBankData()) return Promise.resolve(global.CET6_BANK);
        if (bankLoadPromise) return bankLoadPromise;
        bankLoadPromise = loadBankScript().then(loaded => {
            if (!loaded) bankLoadPromise = null;
            return loaded;
        }, () => {
            bankLoadPromise = null;
            return null;
        });
        return bankLoadPromise;
    }
    function readTranslationStore() {
        try {
            const raw = global.localStorage?.getItem(TRANSLATION_STORAGE_KEY);
            const parsed = raw ? JSON.parse(raw) : null;
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (_) {
            return {};
        }
    }
    function writeTranslationEntry(examId, patch) {
        if (!examId) return;
        try {
            const store = readTranslationStore();
            const current = store[examId] && typeof store[examId] === 'object' ? store[examId] : {};
            store[examId] = { ...current, ...patch, updatedAt: Date.now() };
            global.localStorage?.setItem(TRANSLATION_STORAGE_KEY, JSON.stringify(store));
        } catch (_) { }
    }
    function recordTimestamp(record) {
        if (!record || typeof record !== 'object') return 0;
        const candidates = [record.endTime, record.timestamp, record.startTime, record.date];
        for (const value of candidates) {
            if (typeof value === 'number' && Number.isFinite(value)) return value;
            if (typeof value === 'string' && value.trim()) {
                const parsed = Date.parse(value);
                if (Number.isFinite(parsed)) return parsed;
            }
        }
        return 0;
    }
    function isSavedCet6ReadingRecord(record) {
        if (!record || typeof record !== 'object') return false;
        if (!isCet6Record(record)) return false;
        const type = String(record.type || record.metadata?.type || '').toLowerCase();
        if (type && type !== 'reading') return false;
        const total = Number(record.totalQuestions);
        const correct = Number(record.correctAnswers);
        if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(correct) || correct < 0) return false;
        const details = record.answerComparison && Object.keys(record.answerComparison).length
            ? record.answerComparison
            : record.answerDetails;
        return Boolean(details && typeof details === 'object' && Object.keys(details).length);
    }
    function recordSignature(map) {
        return Array.from(map.entries())
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([id, rec]) => `${id}:${rec.correctAnswers}/${rec.totalQuestions}:${recordTimestamp(rec)}`)
            .join('|');
    }
    function getLatestReadingRecord(examOrId) {
        if (!examOrId) return null;
        if (typeof examOrId === 'string') {
            return latestReadingRecords.get(examOrId)
                || latestReadingRecords.get('cet6-' + examOrId)
                || null;
        }
        if (examOrId.id != null) {
            const rawId = String(examOrId.id);
            return latestReadingRecords.get('cet6-' + rawId)
                || latestReadingRecords.get(rawId)
                || null;
        }
        return null;
    }
    function rememberReadingRecord(record) {
        if (!isSavedCet6ReadingRecord(record)) return;
        const examId = String(record.examId || '');
        if (!examId) return;
        const prev = latestReadingRecords.get(examId);
        if (!prev || recordTimestamp(record) >= recordTimestamp(prev)) {
            latestReadingRecords.set(examId, record);
        }
    }
    function bindPracticeRecordSync() {
        if (backupCommitBound) return;
        if (global.AppData?.backups?.onDataCommitted) {
            backupCommitBound = true;
            global.AppData.backups.onDataCommitted(event => {
                const touchesPractice = !event?.targets || event.targets.some(target =>
                    !target?.logicalKey || String(target.logicalKey).includes('practice'));
                if (!touchesPractice) return;
                refreshReadingRecords({ rerenderIfIdle: true });
            });
        }
    }
    function refreshReadingRecords(options = {}) {
        bindPracticeRecordSync();
        if (!global.AppData?.practice?.list) return Promise.resolve(latestReadingRecords);
        if (recordsSyncPromise) return recordsSyncPromise;
        recordsSyncPromise = Promise.resolve(global.AppData.ready)
            .catch(() => {})
            .then(() => global.AppData.practice.list())
            .then(records => {
                const next = new Map();
                (Array.isArray(records) ? records : []).forEach(record => {
                    if (!isSavedCet6ReadingRecord(record)) return;
                    const examId = String(record.examId || '');
                    const prev = next.get(examId);
                    if (!prev || recordTimestamp(record) >= recordTimestamp(prev)) {
                        next.set(examId, record);
                    }
                });
                const changed = recordSignature(next) !== recordSignature(latestReadingRecords);
                latestReadingRecords = next;
                if (changed && options.rerenderIfIdle && !active && section === 'reading' && hasBankData()) {
                    renderList();
                }
                return latestReadingRecords;
            })
            .catch(() => latestReadingRecords)
            .finally(() => {
                recordsSyncPromise = null;
            });
        return recordsSyncPromise;
    }
    function scoreToneClass(correct, total) {
        const pct = total > 0 ? Math.round((correct * 100) / total) : 0;
        if (pct >= 80) return 'cet6-score-badge--high';
        if (pct >= 60) return 'cet6-score-badge--mid';
        return 'cet6-score-badge--low';
    }
    function paragraph(parent, text, className) {
        const node = el('p', text, className);
        parent.appendChild(node);
        return node;
    }
    function answers(question) {
        const value = Array.isArray(question.answer) ? question.answer : [question.answer];
        return value.filter(x => x != null && String(x).trim()).map(x => String(x).trim());
    }
    function normalize(value) { return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase(); }
    function hasCompleteAnswers(questions) {
        if (!questions.length || questions.some(q => !q || typeof q !== 'object')) return false;
        const ids = questions.map((q, index) => String(q.id || 'q' + (index + 1)));
        return new Set(ids).size === ids.length && questions.every(q => {
            const accepted = answers(q);
            if (!accepted.length) return false;
            if (!Array.isArray(q.options) || !q.options.length) return true;
            const values = q.options.map(o => normalize(o.value));
            return accepted.every(a => values.includes(normalize(a)));
        });
    }
    function uniqueId() {
        return global.crypto && typeof global.crypto.randomUUID === 'function'
            ? global.crypto.randomUUID() : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    }
    // Use the IELTS reading timer preferences and the same pause-offset clock.
    function setupReadingTimer(attempt, header) {
        const manager = global.PracticeTimerPreferences;
        const startedAt = global.performance.now();
        let pausedAt = null;
        let pausedOffset = 0;
        let stopped = false;
        let expiryHandled = false;
        let interval = null;
        const group = el('div', null, 'cet6-timer-controls');
        const clock = button('00:00', () => setRunning(pausedAt !== null));
        clock.className += ' cet6-timer';
        const status = el('span', '', 'cet6-timer-status');
        status.setAttribute('role', 'status');
        const settings = button('计时设置', () => global.PracticeSettingsPanel.open());
        group.append(clock, settings, status);
        header.appendChild(group);
        function elapsedMs() {
            return Math.max(0, (pausedAt === null ? global.performance.now() : pausedAt) - startedAt - pausedOffset);
        }
        function setRunning(running) {
            if (stopped) return;
            const now = global.performance.now();
            if (!running && pausedAt === null) pausedAt = now;
            else if (running && pausedAt !== null) { pausedOffset += Math.max(0, now - pausedAt); pausedAt = null; }
            render();
        }
        let lastRenderKey = '';
        function render() {
            const preferences = manager.read('reading');
            const elapsed = Math.round(elapsedMs() / 1000);
            const countdown = preferences.mode === 'countdown';
            const limit = countdown ? manager.minutesToSeconds(preferences.countdownMinutes)
                : preferences.limitEnabled ? manager.minutesToSeconds(preferences.limitMinutes) : null;
            const display = countdown ? Math.max(0, limit - elapsed) : elapsed;
            const expired = limit !== null && elapsed >= limit;
            const renderKey = [preferences.mode, preferences.expiryAction, display, stopped ? 1 : 0, pausedAt === null ? 1 : 0, expired ? 1 : 0, expiryHandled ? 1 : 0].join('|');
            if (renderKey === lastRenderKey) return;
            lastRenderKey = renderKey;
            clock.textContent = String(Math.floor(display / 60)).padStart(2, '0') + ':' + String(display % 60).padStart(2, '0');
            clock.dataset.timerMode = preferences.mode;
            clock.dataset.running = String(!stopped && pausedAt === null);
            clock.setAttribute('aria-label', (countdown ? '倒计时 ' : '已用时 ') + clock.textContent + (stopped ? '，已结束' : pausedAt === null ? '，点击暂停' : '，点击继续'));
            clock.title = stopped ? '练习已结束' : pausedAt === null ? '点击暂停' : '点击继续';
            clock.classList.toggle('paused', pausedAt !== null);
            clock.classList.toggle('timer-expired', expired);
            if (expired) {
                if (!expiryHandled && !stopped) {
                    expiryHandled = true;
                    lastRenderKey = '';
                    status.textContent = preferences.expiryAction === 'lock' ? '时间已到，答案已锁定' : '时间已到';
                    if (preferences.expiryAction === 'auto-submit') attempt.form.requestSubmit();
                    if (preferences.expiryAction === 'lock') {
                        attempt.timerLocked = true;
                        attempt.form.querySelectorAll('input').forEach(input => { input.disabled = true; });
                    }
                }
            }
            if (!expiryHandled) status.textContent = stopped ? '已交卷' : pausedAt === null ? '点击计时器可暂停' : '已暂停，点击继续';
        }
        attempt.timer = {
            seconds: () => Math.round(elapsedMs() / 1000),
            stop() {
                if (pausedAt === null) pausedAt = global.performance.now();
                stopped = true;
                global.clearInterval(interval);
                clock.disabled = true;
                render();
            }
        };
        interval = global.setInterval(render, 250);
        const view = host.closest('.view');
        const observer = new MutationObserver(() => { if (!view.classList.contains('active')) setRunning(false); });
        observer.observe(view, { attributes: true, attributeFilter: ['class'] });
        Promise.resolve(manager.ready).then(() => { if (active === attempt) render(); });
        render();
        disposeTimer = () => { attempt.timer.stop(); global.clearInterval(interval); observer.disconnect(); disposeTimer = () => {}; };
    }
    function enhanceReviewHighlights() {
        global.ReviewHighlightDictionary?.attach({
            roots: { cet6: host },
            isEnabled: () => !!active?.reviewReady && host.closest('.view').classList.contains('active'),
            getContext: () => ({ examId: 'cet6-' + String(active.exam.id), libraryConfigurationId: null,
                title: '六级 · ' + String(active.exam.title), submitted: true })
        });
    }
    // Anchor each selected range to offsets in its own original text. This
    // preserves repeated words and keeps answer controls out of the markup.
    function setupPassageHighlights() {
        const scopes = new Map();
        let selected = null;
        let holdingToolbar = false;
        const toolbar = el('div', null, 'cet6-highlight-toolbar');
        toolbar.hidden = true;
        toolbar.setAttribute('role', 'toolbar');
        toolbar.setAttribute('aria-label', '文字高亮');
        const highlight = button('Highlight', apply);
        highlight.dataset.action = 'highlight';
        const remove = button('Remove', unhighlight);
        remove.dataset.action = 'remove-highlight';
        toolbar.append(highlight, remove);
        document.body.appendChild(toolbar);

        function render(scope) {
            const state = scopes.get(scope);
            const fragment = document.createDocumentFragment();
            if (Array.isArray(state.locatorSpans) && state.locatorSpans.length) {
                const points = new Set([0, state.original.length]);
                state.locatorSpans.forEach(span => {
                    points.add(span.start);
                    points.add(span.end);
                });
                state.highlights.forEach(item => {
                    points.add(item.start);
                    points.add(item.end);
                });
                const sorted = Array.from(points).sort((a, b) => a - b);
                for (let i = 0; i < sorted.length - 1; i++) {
                    const segStart = sorted[i];
                    const segEnd = sorted[i + 1];
                    if (segStart >= segEnd) continue;
                    const text = state.original.slice(segStart, segEnd);
                    const loc = state.locatorSpans.find(span => segStart >= span.start && segEnd <= span.end);
                    const hlIndex = state.highlights.findIndex(item => segStart >= item.start && segEnd <= item.end);
                    let contentNode = document.createTextNode(text);
                    if (hlIndex >= 0) {
                        const hlMark = el('mark', text, 'cet6-highlight hl');
                        hlMark.setAttribute('data-highlight-index', String(hlIndex));
                        contentNode = hlMark;
                    }
                    if (loc) {
                        const locMark = el('mark', null, 'reading-locator-highlight');
                        locMark.setAttribute('data-question-id', loc.key);
                        locMark.setAttribute('data-paragraph-id', loc.paragraphId || '');
                        if (segEnd === loc.end) locMark.setAttribute('data-locator-tail', 'true');
                        locMark.setAttribute('tabindex', '0');
                        locMark.setAttribute('role', 'button');
                        locMark.setAttribute('title', '第 ' + loc.key + ' 题原文定位（点击跳至该题）');
                        locMark.appendChild(contentNode);
                        fragment.appendChild(locMark);
                    } else {
                        fragment.appendChild(contentNode);
                    }
                }
                scope.replaceChildren(fragment);
                enhanceReviewHighlights();
                return;
            }
            let position = 0;
            state.highlights.forEach(({ start, end }, index) => {
                fragment.appendChild(document.createTextNode(state.original.slice(position, start)));
                const mark = el('mark', state.original.slice(start, end), 'cet6-highlight hl');
                mark.setAttribute('data-highlight-index', String(index));
                fragment.appendChild(mark);
                position = end;
            });
            fragment.appendChild(document.createTextNode(state.original.slice(position)));
            scope.replaceChildren(fragment);
            enhanceReviewHighlights();
        }
        function hide() { toolbar.hidden = true; selected = null; }
        function show(rect) {
            toolbar.hidden = false;
            const width = toolbar.offsetWidth;
            const height = toolbar.offsetHeight;
            toolbar.style.left = Math.max(8, Math.min(global.innerWidth - width - 8, rect.left + rect.width / 2 - width / 2)) + 'px';
            toolbar.style.top = Math.max(8, rect.top >= height + 12 ? rect.top - height - 8 : Math.min(global.innerHeight - height - 8, rect.bottom + 8)) + 'px';
        }
        function overlaps(scope, start, end) {
            return scopes.get(scope).highlights.some(item => start < item.end && end > item.start);
        }
        function selectionChanged() {
            if (holdingToolbar) return;
            const selection = global.getSelection();
            if (!selection || !selection.rangeCount || selection.isCollapsed) {
                if (!selected?.viaMark) hide();
                return;
            }
            const range = selection.getRangeAt(0);
            const scope = Array.from(scopes.keys()).find(node => node.isConnected && node.contains(range.startContainer) && node.contains(range.endContainer));
            if (!scope || !range.toString().trim()) { hide(); return; }
            const before = document.createRange();
            before.selectNodeContents(scope);
            before.setEnd(range.startContainer, range.startOffset);
            const start = before.toString().length;
            const end = start + range.toString().length;
            if (start >= end || end > scopes.get(scope).original.length) { hide(); return; }
            selected = { scope, start, end };
            remove.hidden = !overlaps(scope, start, end);
            highlight.hidden = false;
            show(range.getBoundingClientRect());
        }
        function finish(scope) {
            global.getSelection()?.removeAllRanges();
            render(scope);
            hide();
            holdingToolbar = false;
        }
        function apply() {
            if (!selected) return;
            const { scope } = selected;
            const state = scopes.get(scope);
            let { start, end } = selected;
            const remaining = [];
            state.highlights.forEach(item => {
                if (start <= item.end && end >= item.start) {
                    start = Math.min(start, item.start);
                    end = Math.max(end, item.end);
                } else remaining.push(item);
            });
            remaining.push({ start, end });
            state.highlights = remaining.sort((a, b) => a.start - b.start);
            finish(scope);
        }
        function unhighlight() {
            if (!selected) return;
            const { scope, start, end } = selected;
            const state = scopes.get(scope);
            state.highlights = state.highlights.filter(item => !(start < item.end && end > item.start));
            finish(scope);
        }
        function clickHighlight(event) {
            const mark = event.target.closest?.('.cet6-highlight');
            const scope = event.currentTarget;
            const state = scopes.get(scope);
            const selection = global.getSelection();
            if (selection && !selection.isCollapsed) {
                if (scope.classList.contains('cet6-option-text')) event.preventDefault();
                if (active?.reviewReady) event.stopPropagation();
                return;
            }
            if (!mark || !scope.contains(mark)) {
                const locMark = event.target.closest?.('.reading-locator-highlight[data-question-id]');
                if (locMark && scope.contains(locMark) && typeof state?.onLocatorJump === 'function') {
                    hide();
                    state.onLocatorJump(locMark.getAttribute('data-question-id'));
                    return;
                }
                hide();
                return;
            }
            if (active?.reviewReady) { hide(); return; }
            event.preventDefault();
            const item = state.highlights[Number(mark.getAttribute('data-highlight-index'))];
            if (!item) return;
            selected = { scope, ...item, viaMark: true };
            highlight.hidden = true;
            remove.hidden = false;
            show(mark.getBoundingClientRect());
        }
        function keydownHighlight(event) {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            const locMark = event.target.closest?.('.reading-locator-highlight[data-question-id]');
            const scope = event.currentTarget;
            const state = scopes.get(scope);
            if (!locMark || !scope.contains(locMark) || typeof state?.onLocatorJump !== 'function') return;
            event.preventDefault();
            state.onLocatorJump(locMark.getAttribute('data-question-id'));
        }
        function outside(event) {
            if (!toolbar.contains(event.target) && !Array.from(scopes.keys()).some(scope => scope.contains(event.target))) hide();
        }
        function hold(event) { holdingToolbar = true; if (event.type === 'mousedown') event.preventDefault(); }
        function release() { global.setTimeout(() => { holdingToolbar = false; }, 0); }
        document.addEventListener('selectionchange', selectionChanged);
        document.addEventListener('click', outside);
        document.addEventListener('pointerup', release);
        document.addEventListener('mouseup', release);
        document.addEventListener('pointercancel', release);
        toolbar.addEventListener('pointerdown', hold);
        toolbar.addEventListener('mousedown', hold);
        disposeHighlights = () => {
            global.ReviewHighlightDictionary?.close();
            document.removeEventListener('selectionchange', selectionChanged);
            document.removeEventListener('click', outside);
            document.removeEventListener('pointerup', release);
            document.removeEventListener('mouseup', release);
            document.removeEventListener('pointercancel', release);
            scopes.forEach((_, scope) => {
                scope.removeEventListener('click', clickHighlight);
                scope.removeEventListener('keydown', keydownHighlight);
            });
            toolbar.remove();
            disposeHighlights = () => {};
        };
        return (scope, scopeOptions) => {
            const locatorSpans = Array.isArray(scopeOptions?.locatorSpans) ? scopeOptions.locatorSpans : null;
            const onLocatorJump = typeof scopeOptions?.onLocatorJump === 'function' ? scopeOptions.onLocatorJump : null;
            scopes.set(scope, { original: scope.textContent, highlights: [], locatorSpans, onLocatorJump });
            scope.addEventListener('click', clickHighlight);
            if (locatorSpans && locatorSpans.length) {
                scope.addEventListener('keydown', keydownHighlight);
                render(scope);
            }
        };
    }
    function renderList() {
        disposeHighlights();
        disposeTimer();
        disposeAudio();
        global.CSS?.highlights?.delete('cet6-locator');
        active = null;
        listRenderedWithBank = hasBankData();
        host.replaceChildren();
        const toolbar = el('div', null, 'cet6-toolbar');
        const tabs = el('div', null, 'cet6-tabs cet6-category-tabs shui-segmented-control');
        Object.entries(labels).forEach(([id, label]) => {
            const tab = button(label, () => { section = id; selectedYear = ''; showList(); });
            tab.className += ' shui-segmented-btn';
            tab.setAttribute('aria-pressed', String(section === id));
            tabs.appendChild(tab);
        });
        toolbar.appendChild(tabs);
        if (section === 'reading') {
            const modeToggle = el('div', null, 'cet6-tabs cet6-mode-tabs shui-segmented-control');
            modeToggle.setAttribute('role', 'group');
            modeToggle.setAttribute('aria-label', '阅读模式切换');
            [['practice', '练习模式'], ['memorize', '背题模式']].forEach(([modeId, modeLabel]) => {
                const modeBtn = button(modeLabel, () => {
                    if (readingStudyMode === modeId) return;
                    readingStudyMode = modeId;
                    renderList();
                });
                modeBtn.className += ' shui-segmented-btn';
                modeBtn.setAttribute('data-cet6-mode', modeId);
                modeBtn.setAttribute('aria-pressed', String(readingStudyMode === modeId));
                modeToggle.appendChild(modeBtn);
            });
            toolbar.appendChild(modeToggle);
        }
        const sectionExams = bank().filter(exam => exam && exam.section === section);
        const years = Array.from(new Set(sectionExams.map(exam => exam.year).filter(Boolean))).sort((a, b) => b - a);
        if (years.length) {
            const filter = el('select', null, 'cet6-year-filter');
            filter.setAttribute('aria-label', '筛选年份');
            const all = el('option', '全部年份');
            all.value = '';
            filter.appendChild(all);
            years.forEach(year => {
                const option = el('option', String(year) + '年');
                option.value = String(year);
                filter.appendChild(option);
            });
            filter.value = selectedYear;
            filter.addEventListener('change', () => { selectedYear = filter.value; showList(); });
            toolbar.appendChild(filter);
        }
        host.appendChild(toolbar);
        const exams = sectionExams.filter(exam => !selectedYear || String(exam.year) === selectedYear);
        if (!exams.length) {
            paragraph(host, '此分类暂无线下题目。');
            if (!hasBankData() && global.location) {
                host.appendChild(button('重新加载题库', () => showList()));
            }
            return;
        }
        const isMemorizeList = section === 'reading' && readingStudyMode === 'memorize';
        const completedCount = section === 'reading'
            ? exams.filter(exam => Boolean(getLatestReadingRecord(exam))).length
            : 0;
        const countLabel = isMemorizeList
            ? '背题模式 · 共 ' + exams.length + ' 篇六级阅读（直接查看答案、解析与原文定位高亮）'
            : (section === 'reading' && completedCount > 0
                ? '共 ' + exams.length + ' 个练习 · 已完成 ' + completedCount + ' 篇（已保留答案与得分）'
                : '共 ' + exams.length + ' 个练习');
        paragraph(host, countLabel, 'cet6-list-count');
        const list = el('div', null, 'cet6-list');
        exams.forEach(exam => {
            const savedRecord = section === 'reading' ? getLatestReadingRecord(exam) : null;
            const item = el('article', null, 'cet6-card'
                + (savedRecord ? ' cet6-card--completed' : '')
                + (isMemorizeList ? ' cet6-card--memorize' : ''));
            const content = el('div', null, 'cet6-card-content');
            content.appendChild(el('h3', exam.title || '六级' + labels[section]));
            const count = Array.isArray(exam.questions) ? exam.questions.length : 0;
            const metaRow = el('div', null, 'cet6-card-meta-row');
            paragraph(metaRow, [exam.year ? String(exam.year) + ' 年' : '', labels[section], section === 'translation' ? '' : count + ' 题'].filter(Boolean).join(' · '), 'cet6-card-meta');
            if (isMemorizeList) {
                metaRow.appendChild(el('span', '背题模式', 'cet6-mode-badge cet6-mode-badge--memorize'));
            }
            if (savedRecord) {
                const total = Number(savedRecord.totalQuestions) || count || 1;
                const correct = Math.max(0, Number(savedRecord.correctAnswers) || 0);
                const pct = Math.round((correct * 100) / total);
                metaRow.appendChild(el('span', '已完成 · ' + correct + '/' + total + ' (' + pct + '%)',
                    'cet6-score-badge ' + scoreToneClass(correct, total)));
            }
            content.appendChild(metaRow);
            const action = isMemorizeList
                ? button('选择背题', () => startMemorize(exam, { returnTo: 'cet6-list' }))
                : savedRecord
                    ? button('查看答卷与得分', () => start(exam, savedRecord))
                    : button('开始练习', () => start(exam));
            action.className += ' cet6-start' + (isMemorizeList ? ' cet6-memorize-start' : '');
            item.append(content, action);
            list.appendChild(item);
        });
        host.appendChild(list);
    }
    function showList() {
        if (hasBankData() || !global.location) {
            renderList();
            if (section === 'reading') refreshReadingRecords({ rerenderIfIdle: true });
            return;
        }
        disposeHighlights();
        disposeTimer();
        disposeAudio();
        global.CSS?.highlights?.delete('cet6-locator');
        active = null;
        host.replaceChildren();
        paragraph(host, '正在加载六级题库…', 'cet6-notice');
        Promise.all([ensureBankLoaded(), refreshReadingRecords()]).then(() => {
            if (!active) renderList();
        });
    }
    function activate() {
        if (active) return Promise.resolve();
        if (hasBankData()) {
            if (!listRenderedWithBank) renderList();
            return refreshReadingRecords({ rerenderIfIdle: true });
        }
        showList();
        return Promise.all([ensureBankLoaded(), refreshReadingRecords()]);
    }
    function attachReadingPostSubmitActions(header, exam, isRestored) {
        if (!header || !exam || exam.section !== 'reading') return;
        header.querySelector?.('.cet6-header-actions')?.remove?.();
        const actions = el('div', null, 'cet6-header-actions');
        if (isRestored) {
            actions.appendChild(el('span', '已保留作答', 'cet6-mode-badge cet6-mode-badge--saved'));
        }
        const retake = button('重新作答', () => start(exam));
        retake.className += ' cet6-retake';
        const memorizeBtn = button('背题模式', () => startMemorize(exam, { returnTo: 'cet6-list' }));
        memorizeBtn.className += ' cet6-memorize-switch';
        actions.append(retake, memorizeBtn);
        header.appendChild(actions);
    }
    function start(exam, reviewRecord) {
        disposeHighlights();
        disposeTimer();
        disposeAudio();
        global.CSS?.highlights?.delete('cet6-locator');
        active = { exam, started: Date.now(), operationId: 'cet6:' + uniqueId(), submitted: false, hasUnsavedWork: () => false };
        host.replaceChildren();
        enhanceReviewHighlights();
        const header = el('div', null, 'cet6-exam-header');
        const back = button('← 返回题目列表', () => {
            if (active && !active.submitted && active.hasUnsavedWork?.() && typeof global.confirm === 'function') {
                if (!global.confirm('当前练习尚未提交，返回列表将清空未提交作答，确定返回吗？')) return;
            }
            showList();
        });
        back.className += ' cet6-back';
        header.append(back, el('h3', exam.title || '六级' + labels[exam.section]));
        host.appendChild(header);
        if (exam.source) {
            const source = el('details', null, 'cet6-source');
            source.appendChild(el('summary', '查看题目来源'));
            const link = el('a', String(exam.source));
            if (/^https?:\/\//i.test(exam.source)) {
                link.href = exam.source;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
            }
            source.appendChild(link);
            host.appendChild(source);
        }
        if (exam.section === 'translation') return translation(exam);
        const registerHighlight = exam.section === 'reading' ? setupPassageHighlights() : null;
        const layout = el('div', null, 'cet6-exercise-layout');
        const context = el('div', null, 'cet6-context');
        if (exam.passage) {
            context.appendChild(el('h4', '阅读原文', 'cet6-context-title'));
            if (exam.passageTitle) {
                const title = el('h5', exam.passageTitle, 'cet6-passage-title');
                context.appendChild(title);
                if (registerHighlight) registerHighlight(title);
            }
            const text = exam.passageParagraphs?.length ? exam.passageParagraphs.map(p => p.label + '\n' + p.text).join('\n\n') : exam.passage;
            const passage = paragraph(context, text, 'cet6-passage');
            if (registerHighlight) registerHighlight(passage);
        }
        if (exam.section === 'listening') {
            context.appendChild(el('h4', '听力音频', 'cet6-context-title'));
            if (exam.audio) {
                const audio = document.createElement('audio');
                audio.controls = true;
                audio.preload = 'metadata';
                audio.src = exam.audio;
                audio.addEventListener('error', () => { audio.after(el('p', '音频加载失败，请检查本地音频文件。', 'cet6-notice')); }, { once: true });
                context.appendChild(audio);
                if (exam.transcript) audio.addEventListener('ended', () => active && active.unlockTranscript && active.unlockTranscript());
                const view = host.closest?.('.view');
                let audioObserver = null;
                if (view && typeof global.MutationObserver === 'function') {
                    audioObserver = new global.MutationObserver(() => {
                        if (!view.classList.contains('active') && !audio.paused) audio.pause();
                    });
                    audioObserver.observe(view, { attributes: true, attributeFilter: ['class'] });
                }
                disposeAudio = () => {
                    audioObserver?.disconnect();
                    try { audio.pause(); } catch (_) { }
                    disposeAudio = () => {};
                };
            } else paragraph(context, '本题暂未提供听力音频。', 'cet6-notice');
            if (exam.transcript) {
                const reveal = button('查看听力原文', () => { transcript.hidden = !transcript.hidden; });
                reveal.disabled = true;
                const transcript = el('p', exam.transcript, 'cet6-passage');
                transcript.hidden = true;
                active.unlockTranscript = () => { reveal.disabled = false; };
                context.append(reveal, transcript);
            } else paragraph(context, '本题暂未提供听力原文。', 'cet6-notice');
        }
        if (exam.passage || exam.section === 'listening') layout.appendChild(context);
        const questions = Array.isArray(exam.questions) ? exam.questions : [];
        if (!questions.length) {
            host.appendChild(layout);
            paragraph(host, '本题暂未提供可作答题目。', 'cet6-notice');
            return;
        }
        const form = document.createElement('form');
        form.className = 'cet6-answer-panel';
        form.appendChild(el('h4', '答题区', 'cet6-context-title'));
        const values = new Map();
        active.hasUnsavedWork = () => Array.from(values.values()).some(value => String(value || '').trim().length > 0);
        questions.forEach((question, index) => {
            const key = String(question.id || 'q' + (index + 1));
            const group = el('fieldset', null, 'cet6-question');
            group.dataset.questionId = key;
            const legend = el('legend', key + '. ' + (question.prompt || '请选择答案'));
            if (registerHighlight) registerHighlight(legend);
            group.appendChild(legend);
            if (Array.isArray(question.options) && question.options.length) {
                question.options.forEach(option => {
                    const label = el('label', null, 'cet6-option');
                    const input = document.createElement('input');
                    input.type = 'radio';
                    input.name = 'cet6-answer-' + index;
                    input.value = String(option.value);
                    input.addEventListener('change', () => values.set(key, input.value));
                    const optionText = el('span', String(option.value) + '. ' + String(option.text || ''), 'cet6-option-text');
                    if (registerHighlight) registerHighlight(optionText);
                    label.append(input, optionText);
                    group.appendChild(label);
                });
            } else {
                const input = document.createElement('input');
                input.type = 'text';
                input.setAttribute('aria-label', '第 ' + key + ' 题答案');
                input.addEventListener('input', () => values.set(key, input.value));
                group.appendChild(input);
            }
            form.appendChild(group);
        });
        const submit = el('button', '提交并查看解析', 'cet6-button');
        submit.className += ' cet6-submit';
        submit.type = 'submit';
        form.appendChild(submit);
        const result = el('div', null, 'cet6-results');
        result.setAttribute('aria-live', 'polite');
        form.appendChild(result);
        form.addEventListener('submit', event => {
            event.preventDefault();
            if (!active || active.exam !== exam || active.submitted) return;
            active.submitted = true;
            active.timer?.stop();
            form.querySelectorAll('input').forEach(input => { input.disabled = true; });
            submit.disabled = true;
            if (active.unlockTranscript) active.unlockTranscript();
            const complete = hasCompleteAnswers(questions);
            const details = {};
            let correct = 0;
            questions.forEach((question, index) => {
                const key = String(question.id || 'q' + (index + 1));
                const actual = String(values.get(key) || '').trim();
                const accepted = answers(question);
                const valid = complete && !!actual && accepted.some(value => normalize(value) === normalize(actual));
                if (valid) correct++;
                details[key] = { questionId: key, question: question.prompt || String(index + 1), userAnswer: actual,
                    correctAnswer: accepted.join(' / '), acceptedAnswers: accepted, isCorrect: valid };
                if (exam.section !== 'reading') result.appendChild(answerReview(question, key, details[key], complete));
            });
            active.reviewReady = exam.section === 'reading';
            if (active.reviewReady) {
                renderReadingReview(details, { correctAnswers: correct, duration: active.timer ? active.timer.seconds() : Math.round((Date.now() - active.started) / 1000) }, complete);
                attachReadingPostSubmitActions(header, exam, false);
            }
            enhanceReviewHighlights();
            if (!complete) {
                result.prepend(el('p', '题目答案不完整或不符合选项，暂不判分或计入练习记录。', 'cet6-notice'));
                return;
            }
            if (exam.section !== 'reading') result.prepend(el('p', '得分：' + correct + ' / ' + questions.length, 'cet6-score'));
            const status = el('p', '正在保存练习记录…', 'cet6-notice');
            result.appendChild(status);
            const snapshot = active;
            const end = Date.now();
            const record = { examId: 'cet6-' + String(exam.id), title: '六级 · ' + String(exam.title || labels[exam.section]),
                type: exam.section, category: 'CET6', timestamp: end, startTime: snapshot.started, endTime: end,
                duration: snapshot.timer ? snapshot.timer.seconds() : Math.round((end - snapshot.started) / 1000), totalQuestions: questions.length,
                correctAnswers: correct, accuracy: correct / questions.length, percentage: Math.round(correct * 100 / questions.length),
                answerDetails: details, answerComparison: details, metadata: { type: exam.section, category: 'CET6', examFamily: 'CET6' } };
            if (exam.section === 'reading') rememberReadingRecord(record);
            async function save() {
                status.replaceChildren(document.createTextNode('正在保存练习记录…'));
                try {
                    if (!global.AppData?.practice?.completeAttempt) throw new Error('practice store unavailable');
                    await global.AppData.practice.completeAttempt({ record, operationId: snapshot.operationId });
                    if (exam.section === 'reading') rememberReadingRecord(record);
                    status.textContent = '练习记录已保存。';
                } catch (_) {
                    status.textContent = '练习记录保存失败，请重试。 ';
                    status.appendChild(button('重试保存', save));
                }
            }
            save();
        });
        layout.appendChild(form);
        host.appendChild(layout);
        active.form = form;
        if (reviewRecord) {
            active.submitted = true;
            active.reviewReady = true;
            if (exam.section === 'reading') rememberReadingRecord(reviewRecord);
            const details = reviewRecord.answerComparison && Object.keys(reviewRecord.answerComparison).length
                ? reviewRecord.answerComparison : reviewRecord.answerDetails || {};
            form.querySelectorAll('.cet6-question').forEach(group => {
                const value = String(details[group.dataset.questionId]?.userAnswer || '');
                group.querySelectorAll('input').forEach(input => {
                    if (input.type === 'radio') input.checked = normalize(input.value) === normalize(value);
                    else input.value = value;
                    input.disabled = true;
                });
            });
            renderReadingReview(details, reviewRecord, true);
            attachReadingPostSubmitActions(header, exam, true);
            enhanceReviewHighlights();
        } else if (exam.section === 'reading') setupReadingTimer(active, header);
    }
    function displayAnswer(question, value) {
        if (!String(value || '').trim()) return '未作答';
        return String(value).split(' / ').map(answer => {
            const option = (question.options || []).find(item => normalize(item.value) === normalize(answer));
            return option ? answer + ' · ' + option.text : answer;
        }).join(' / ');
    }
    function answerReview(question, key, entry, complete) {
        const row = el('section', null, 'cet6-result');
        const known = complete && typeof entry.isCorrect === 'boolean';
        if (known) row.className += entry.isCorrect ? ' cet6-result--correct' : ' cet6-result--incorrect';
        row.appendChild(el('h4', '第 ' + key + ' 题' + (known ? (entry.isCorrect ? ' · 正确' : ' · 错误') : '')));
        paragraph(row, '你的答案：' + displayAnswer(question, entry.userAnswer));
        paragraph(row, '参考答案：' + displayAnswer(question, entry.correctAnswer || answers(question).join(' / ') || '暂无'));
        const explanation = el('div', null, 'cet6-explanation');
        explanation.appendChild(el('h5', '答案解析'));
        paragraph(explanation, question.explanation || '暂无解析');
        row.appendChild(explanation);
        return row;
    }
    function renderReadingReview(details, record, complete) {
        const exam = active.exam;
        const form = active.form;
        const result = form.querySelector('.cet6-results');
        form.classList.add('cet6-review');
        form.querySelector('.cet6-context-title').textContent = '答案与解析';
        form.querySelector('.cet6-submit').hidden = true;
        const summary = el('section', null, 'cet6-review-summary');
        summary.appendChild(el('h4', '阅读复盘', 'cet6-context-title'));
        if (complete) {
            const pct = exam.questions.length ? Math.round((Number(record.correctAnswers || 0) * 100) / exam.questions.length) : 0;
            paragraph(summary, '得分：' + record.correctAnswers + ' / ' + exam.questions.length + '（' + pct + '%）', 'cet6-score');
        }
        const unanswered = exam.questions.filter((q, index) => !String(details[String(q.id || 'q' + (index + 1))]?.userAnswer || '').trim()).length;
        const seconds = Math.max(0, Math.round(Number(record.duration) || 0));
        paragraph(summary, '未作答 ' + unanswered + ' 题 · 用时 ' + Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒', 'cet6-notice');
        paragraph(summary, '点击题号查看解析，点击“定位原文”对照阅读。高亮文字可查词并加入生词本。', 'cet6-notice');
        const navigation = el('nav', null, 'cet6-review-nav');
        navigation.setAttribute('aria-label', '复盘题号');
        const tableWrap = el('div', null, 'cet6-answer-table-wrap');
        const table = el('table', null, 'cet6-answer-table');
        const caption = el('caption', '答案对照');
        table.appendChild(caption);
        const head = document.createElement('thead');
        const heading = document.createElement('tr');
        ['题号', '你的答案', '正确答案', '结果'].forEach(text => {
            const cell = el('th', text); cell.scope = 'col'; heading.appendChild(cell);
        });
        head.appendChild(heading); table.appendChild(head);
        const body = document.createElement('tbody');
        const groups = Array.from(form.querySelectorAll('.cet6-question'));
        exam.questions.forEach((question, index) => {
            const key = String(question.id || 'q' + (index + 1));
            const entry = details[key] || {};
            const known = complete && typeof entry.isCorrect === 'boolean';
            const status = known ? (entry.isCorrect ? '正确' : entry.userAnswer ? '错误' : '未作答') : '待核对';
            const statusClass = known ? (entry.isCorrect ? 'cet6-result--correct' : 'cet6-result--incorrect') : '';
            const group = groups[index];
            const jump = () => {
                groups.forEach(node => node.classList.toggle('cet6-review-focus', node === group));
                navigation.querySelectorAll('button').forEach(node => node.setAttribute('aria-pressed', String(node.dataset.reviewQuestion === key)));
                group.scrollIntoView({ block: 'start' });
                group.focus({ preventScroll: true });
            };
            group.tabIndex = -1;
            const nav = button(key + ' · ' + status, jump);
            nav.dataset.reviewQuestion = key;
            nav.className += ' ' + statusClass;
            nav.setAttribute('aria-pressed', 'false');
            navigation.appendChild(nav);
            const comparison = document.createElement('tr');
            const number = document.createElement('td');
            number.appendChild(button(key, jump)); comparison.appendChild(number);
            [entry.userAnswer || '未作答', entry.correctAnswer || answers(question).join(' / ') || '暂无', status].forEach(text => comparison.appendChild(el('td', text)));
            body.appendChild(comparison);
            const review = answerReview(question, key, entry, complete);
            group.className += ' ' + statusClass;
            group.querySelectorAll('.cet6-option').forEach(option => {
                const value = option.querySelector('input').value;
                const expected = String(entry.correctAnswer || answers(question).join(' / ')).split(' / ');
                option.classList.toggle('cet6-option-correct', complete && expected.some(answer => normalize(answer) === normalize(value)));
                option.classList.toggle('cet6-option-wrong', known && !entry.isCorrect && normalize(entry.userAnswer) === normalize(value));
            });
            (question.locators || []).forEach(locator => {
                const target = exam.passageParagraphs?.find(p => p.id === locator.paragraphId);
                if (target) review.appendChild(button('定位原文 · ' + target.label, () => locatePassage(target, locator.quote, key, jump)));
            });
            if (!question.locators?.length) paragraph(review, '来源解析未标注具体段落，可对照左侧全文。', 'cet6-notice');
            group.appendChild(review);
            result.appendChild(group);
        });
        table.appendChild(body); tableWrap.appendChild(table);
        summary.append(navigation, tableWrap);
        result.prepend(summary);
        summary.scrollIntoView({ block: 'start' });
    }
    function locatePassage(paragraph, quote, key, returnToQuestion) {
        const passage = host.querySelector('.cet6-context .cet6-passage');
        if (!passage) return;
        const text = passage.textContent;
        const paragraphStart = text.indexOf(paragraph.label + '\n' + paragraph.text);
        if (paragraphStart < 0) return;
        let start = paragraphStart + paragraph.label.length + 1;
        let length = paragraph.text.length;
        const quoteStart = quote ? paragraph.text.indexOf(quote) : -1;
        if (quoteStart >= 0) { start += quoteStart; length = quote.length; }
        const range = document.createRange();
        const walker = document.createTreeWalker(passage, NodeFilter.SHOW_TEXT);
        let offset = 0;
        let node;
        let foundStart = false;
        while ((node = walker.nextNode())) {
            const end = offset + node.textContent.length;
            if (!foundStart && start < end) { range.setStart(node, start - offset); foundStart = true; }
            if (foundStart && start + length <= end) { range.setEnd(node, start + length - offset); break; }
            offset = end;
        }
        if (!foundStart || !node) return;
        if (global.CSS?.highlights && global.Highlight) global.CSS.highlights.set('cet6-locator', new global.Highlight(range));
        const context = passage.parentElement;
        let status = context.querySelector('.cet6-locator-status');
        if (!status) {
            status = el('div', null, 'cet6-locator-status');
            status.setAttribute('role', 'status');
            passage.before(status);
        }
        status.replaceChildren(el('span', '第 ' + key + ' 题 · ' + paragraph.label), button('返回第 ' + key + ' 题', returnToQuestion));
        context.scrollIntoView({ block: 'nearest' });
        const rect = range.getBoundingClientRect();
        if (context.scrollHeight > context.clientHeight + 1) context.scrollBy(0, rect.top - context.getBoundingClientRect().top - context.clientHeight / 3);
        else global.scrollBy(0, rect.top - global.innerHeight / 3);
    }
    function pulseJumpTarget(node) {
        if (!node || !node.classList) return;
        host.querySelectorAll?.('.is-review-jump-target')?.forEach(item => item.classList.remove('is-review-jump-target'));
        node.classList.add('is-review-jump-target');
        const current = active;
        if (typeof global.setTimeout === 'function') {
            global.setTimeout(() => {
                if (active === current && node.classList) node.classList.remove('is-review-jump-target');
            }, 1800);
        }
    }
    function buildMemorizeLocatorSpans(text, locators) {
        const candidates = [];
        (locators || []).forEach(locator => {
            if (!locator || !locator.quote) return;
            const idx = text.indexOf(locator.quote);
            if (idx >= 0) {
                candidates.push({
                    start: idx,
                    end: idx + locator.quote.length,
                    key: locator.key,
                    paragraphId: locator.paragraphId
                });
            }
        });
        candidates.sort((a, b) => (a.start - b.start) || ((b.end - b.start) - (a.end - a.start)));
        const accepted = [];
        candidates.forEach(item => {
            if (!accepted.some(prev => item.start < prev.end && item.end > prev.start)) {
                accepted.push(item);
            }
        });
        return accepted;
    }
    function returnToBrowseMemorize() {
        disposeHighlights();
        disposeTimer();
        disposeAudio();
        global.CSS?.highlights?.delete('cet6-locator');
        active = null;
        if (typeof global.setReadingMemorizeBrowseMode === 'function') {
            global.setReadingMemorizeBrowseMode(true);
        } else {
            global.__readingMemorizeBrowseMode = true;
        }
        global.__browseMemorizeFilterMode = 'reading-memorize';
        global.__browseFilterMode = 'default';
        global.__browsePath = null;
        global.__pendingBrowseFilter = {
            category: 'all',
            type: 'cet6-reading',
            filterMode: null,
            path: null
        };
        if (global.browseController) {
            global.browseController.currentMode = 'default';
            global.browseController.activeFilter = 'cet6-reading';
        }
        if (global.app && typeof global.app.navigateToView === 'function') {
            global.app.navigateToView('browse');
        } else if (typeof global.showView === 'function') {
            global.showView('browse', false);
        }
        if (typeof global.applyBrowseFilter === 'function') {
            global.applyBrowseFilter('all', 'cet6-reading', null, null);
        } else if (typeof global.filterByType === 'function') {
            global.filterByType('cet6-reading');
        }
    }
    function startMemorize(exam, options = {}) {
        if (!exam || exam.section !== 'reading') return;
        disposeHighlights();
        disposeTimer();
        disposeAudio();
        global.CSS?.highlights?.delete('cet6-locator');
        const returnTo = options.returnTo || 'cet6-list';
        active = { exam, mode: 'memorize', submitted: true, reviewReady: true, returnTo, hasUnsavedWork: () => false };
        host.replaceChildren();
        enhanceReviewHighlights();

        const header = el('div', null, 'cet6-exam-header cet6-memorize-header');
        const back = button(returnTo === 'browse-memorize' ? '← 返回背题选题' : '← 返回题目列表', () => {
            if (returnTo === 'browse-memorize') returnToBrowseMemorize();
            else showList();
        });
        back.className += ' cet6-back';
        const title = el('h3', exam.title || '六级阅读');
        const modeBadge = el('span', '背题模式', 'cet6-mode-badge cet6-mode-badge--memorize');
        const actions = el('div', null, 'cet6-header-actions');
        const switchPractice = button('切换测试', () => start(exam));
        switchPractice.className += ' cet6-switch-practice';
        actions.appendChild(switchPractice);
        const savedRecord = getLatestReadingRecord(exam);
        if (savedRecord) {
            const viewSaved = button('查看我的答卷', () => start(exam, savedRecord));
            viewSaved.className += ' cet6-open-saved-review';
            actions.appendChild(viewSaved);
        }
        if (returnTo === 'browse-memorize') {
            const exitBtn = button('退出背题', () => {
                disposeHighlights();
                disposeTimer();
                disposeAudio();
                active = null;
                if (global.app && typeof global.app.navigateToView === 'function') {
                    global.app.navigateToView('browse');
                } else if (typeof global.showView === 'function') {
                    global.showView('browse', false);
                }
                if (typeof global.exitReadingMemorizeBrowseMode === 'function') {
                    global.exitReadingMemorizeBrowseMode();
                }
            });
            exitBtn.className += ' cet6-exit-memorize';
            actions.appendChild(exitBtn);
        }
        header.append(back, title, modeBadge, actions);
        host.appendChild(header);

        if (exam.source) {
            const source = el('details', null, 'cet6-source');
            source.appendChild(el('summary', '查看题目来源'));
            const link = el('a', String(exam.source));
            if (/^https?:\/\//i.test(exam.source)) {
                link.href = exam.source;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
            }
            source.appendChild(link);
            host.appendChild(source);
        }

        const questions = Array.isArray(exam.questions) ? exam.questions : [];
        const paragraphs = Array.isArray(exam.passageParagraphs) && exam.passageParagraphs.length
            ? exam.passageParagraphs
            : String(exam.passage || '').split(/\n\s*\n/).filter(Boolean).map((text, idx) => ({
                id: 'p-' + (idx + 1),
                label: 'P' + (idx + 1),
                text
            }));
        const locatorsByParagraph = new Map();
        questions.forEach((question, index) => {
            const key = String(question.id || 'q' + (index + 1));
            (question.locators || []).forEach(locator => {
                if (!locator || !locator.paragraphId) return;
                if (!locatorsByParagraph.has(locator.paragraphId)) {
                    locatorsByParagraph.set(locator.paragraphId, []);
                }
                locatorsByParagraph.get(locator.paragraphId).push({
                    key,
                    quote: String(locator.quote || '').trim(),
                    paragraphId: locator.paragraphId
                });
            });
        });

        const canUseHighlightToolbar = typeof document.body?.appendChild === 'function' && typeof document.addEventListener === 'function';
        const registerHighlight = canUseHighlightToolbar ? setupPassageHighlights() : null;
        const layout = el('div', null, 'cet6-exercise-layout cet6-memorize-layout');
        const context = el('div', null, 'cet6-context cet6-memorize-context');
        context.appendChild(el('h4', '阅读原文 · 定位高亮', 'cet6-context-title'));
        if (exam.passageTitle) {
            const passageTitle = el('h5', exam.passageTitle, 'cet6-passage-title');
            context.appendChild(passageTitle);
            if (registerHighlight) registerHighlight(passageTitle);
        }

        const questionNodes = new Map();
        const navButtons = new Map();
        const paragraphNodes = new Map();

        function jumpToQuestion(key) {
            const target = questionNodes.get(String(key));
            if (!target) return;
            questionNodes.forEach((node, qKey) => node.classList.toggle('cet6-review-focus', qKey === String(key)));
            navButtons.forEach((btn, qKey) => btn.setAttribute('aria-pressed', String(qKey === String(key))));
            target.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
            target.focus?.({ preventScroll: true });
            pulseJumpTarget(target);
        }

        function jumpToPassageLocator(key, paragraphId, label) {
            const qKey = String(key);
            const marks = Array.from(context.querySelectorAll?.('.reading-locator-highlight[data-question-id]') || [])
                .filter(node => node.getAttribute('data-question-id') === qKey);
            const targetMark = marks.find(node => !paragraphId || node.getAttribute('data-paragraph-id') === paragraphId) || marks[0];
            const targetPara = paragraphId ? paragraphNodes.get(paragraphId) : null;
            const target = targetMark || targetPara;
            if (!target) return;
            let status = context.querySelector?.('.cet6-locator-status');
            if (!status) {
                status = el('div', null, 'cet6-locator-status');
                status.setAttribute('role', 'status');
                passageBox.before(status);
            }
            status.replaceChildren(
                el('span', '第 ' + qKey + ' 题 · ' + (label || targetPara?.getAttribute('data-paragraph-label') || '原文定位')),
                button('返回第 ' + qKey + ' 题', () => jumpToQuestion(qKey))
            );
            context.scrollIntoView?.({ block: 'nearest' });
            if (typeof target.getBoundingClientRect === 'function' && context.scrollHeight > context.clientHeight + 1) {
                const rect = target.getBoundingClientRect();
                const ctxRect = context.getBoundingClientRect();
                context.scrollBy?.(0, rect.top - ctxRect.top - context.clientHeight / 3);
            } else {
                target.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
            }
            pulseJumpTarget(target);
        }

        const passageBox = el('div', null, 'cet6-passage cet6-memorize-passage');
        paragraphs.forEach(para => {
            const paraEl = el('div', null, 'cet6-passage-para');
            paraEl.setAttribute('data-paragraph-id', String(para.id || ''));
            paraEl.setAttribute('data-paragraph-label', String(para.label || ''));
            paragraphNodes.set(String(para.id || ''), paraEl);

            const paraLocators = locatorsByParagraph.get(para.id) || [];
            const paraHeader = el('div', null, 'cet6-passage-para-header');
            paraHeader.appendChild(el('span', para.label || '', 'cet6-passage-label'));
            const seenKeys = new Set();
            paraLocators.forEach(loc => {
                if (seenKeys.has(loc.key)) return;
                seenKeys.add(loc.key);
                const pill = button('Q' + loc.key, () => jumpToQuestion(loc.key));
                pill.className = 'cet6-locator-pill';
                pill.title = '跳至第 ' + loc.key + ' 题';
                paraHeader.appendChild(pill);
            });
            paraEl.appendChild(paraHeader);

            const paraText = String(para.text || '');
            const locatorSpans = buildMemorizeLocatorSpans(paraText, paraLocators);
            const paraBody = el('p', paraText, 'cet6-passage-body');
            if (registerHighlight) {
                registerHighlight(paraBody, { locatorSpans, onLocatorJump: jumpToQuestion });
            } else if (locatorSpans.length) {
                const frag = document.createDocumentFragment();
                let pos = 0;
                locatorSpans.forEach(span => {
                    if (span.start > pos) frag.appendChild(document.createTextNode(paraText.slice(pos, span.start)));
                    const locMark = el('mark', paraText.slice(span.start, span.end), 'reading-locator-highlight');
                    locMark.setAttribute('data-question-id', span.key);
                    locMark.setAttribute('data-paragraph-id', span.paragraphId || '');
                    locMark.setAttribute('data-locator-tail', 'true');
                    locMark.setAttribute('tabindex', '0');
                    locMark.setAttribute('role', 'button');
                    locMark.addEventListener('click', () => jumpToQuestion(span.key));
                    frag.appendChild(locMark);
                    pos = span.end;
                });
                if (pos < paraText.length) frag.appendChild(document.createTextNode(paraText.slice(pos)));
                paraBody.replaceChildren(frag);
            }
            paraEl.appendChild(paraBody);
            passageBox.appendChild(paraEl);
        });
        context.appendChild(passageBox);
        layout.appendChild(context);

        const panel = el('div', null, 'cet6-answer-panel cet6-review cet6-memorize-panel');
        panel.appendChild(el('h4', '背题学习 · 答案与解析', 'cet6-context-title'));

        const summary = el('section', null, 'cet6-review-summary cet6-memorize-summary');
        summary.appendChild(el('h4', '阅读背题 · 共 ' + questions.length + ' 题', 'cet6-context-title'));
        paragraph(summary, '参考雅思阅读背题模式：直接展示标准答案、中文解析与原文定位高亮；只读学习，不计入练习记录。点击原文高亮或“定位原文”可双向跳转。', 'cet6-notice');

        const memorizeControls = el('div', null, 'cet6-memorize-actions');
        let answersHidden = false;
        let locatorsHidden = false;
        const syncMaskControls = [];
        const toggleAnswersBtn = button('隐藏答案与解析', () => {
            answersHidden = !answersHidden;
            panel.classList.toggle('cet6-memorize-masked', answersHidden);
            toggleAnswersBtn.textContent = answersHidden ? '显示答案与解析' : '隐藏答案与解析';
            toggleAnswersBtn.setAttribute('aria-pressed', String(answersHidden));
            syncMaskControls.forEach(fn => fn(answersHidden));
        });
        toggleAnswersBtn.className += ' cet6-memorize-toggle-answers';
        toggleAnswersBtn.setAttribute('aria-pressed', 'false');

        const toggleLocatorsBtn = button('隐藏原文高亮', () => {
            locatorsHidden = !locatorsHidden;
            context.classList.toggle('cet6-hide-locators', locatorsHidden);
            toggleLocatorsBtn.textContent = locatorsHidden ? '显示原文高亮' : '隐藏原文高亮';
            toggleLocatorsBtn.setAttribute('aria-pressed', String(locatorsHidden));
        });
        toggleLocatorsBtn.className += ' cet6-memorize-toggle-locators';
        toggleLocatorsBtn.setAttribute('aria-pressed', 'false');
        memorizeControls.append(toggleAnswersBtn, toggleLocatorsBtn);
        summary.appendChild(memorizeControls);

        const navigation = el('nav', null, 'cet6-review-nav');
        navigation.setAttribute('aria-label', '背题题号');
        summary.appendChild(navigation);
        panel.appendChild(summary);

        if (!questions.length) {
            paragraph(panel, '本题暂未提供题目数据。', 'cet6-notice');
        }

        questions.forEach((question, index) => {
            const key = String(question.id || 'q' + (index + 1));
            const accepted = answers(question);
            const answerDisplay = accepted.length ? displayAnswer(question, accepted.join(' / ')) : '暂无答案';

            const navBtn = button(key, () => jumpToQuestion(key));
            navBtn.setAttribute('data-review-question', key);
            navBtn.setAttribute('aria-pressed', 'false');
            if (accepted.length) {
                navBtn.appendChild(el('span', ' · ' + accepted.join('/'), 'cet6-nav-answer'));
            }
            navButtons.set(key, navBtn);
            navigation.appendChild(navBtn);

            const group = el('fieldset', null, 'cet6-question cet6-memorize-question');
            group.setAttribute('data-question-id', key);
            group.tabIndex = -1;
            const legend = el('legend', key + '. ' + (question.prompt || '阅读理解题'));
            if (registerHighlight) registerHighlight(legend);
            group.appendChild(legend);

            if (Array.isArray(question.options) && question.options.length) {
                question.options.forEach(option => {
                    const isCorrect = accepted.some(answer => normalize(answer) === normalize(option.value));
                    const label = el('label', null, 'cet6-option' + (isCorrect ? ' cet6-option-correct' : ''));
                    const input = document.createElement('input');
                    input.type = 'radio';
                    input.name = 'cet6-memorize-' + index;
                    input.value = String(option.value);
                    input.checked = isCorrect;
                    input.disabled = true;
                    if (isCorrect) {
                        syncMaskControls.push(hidden => { input.checked = !hidden; });
                    }
                    const optionText = el('span', String(option.value) + '. ' + String(option.text || ''), 'cet6-option-text');
                    if (registerHighlight) registerHighlight(optionText);
                    label.append(input, optionText);
                    group.appendChild(label);
                });
            } else {
                const input = document.createElement('input');
                input.type = 'text';
                input.value = accepted.join(' / ');
                input.readOnly = true;
                input.disabled = true;
                input.setAttribute('aria-label', '第 ' + key + ' 题参考答案');
                syncMaskControls.push(hidden => { input.value = hidden ? '' : accepted.join(' / '); });
                group.appendChild(input);
            }

            const keyCard = el('div', null, 'reading-answer-key-card');
            keyCard.setAttribute('data-question-id', key);
            keyCard.appendChild(el('div', '第 ' + key + ' 题 答案', 'reading-answer-key-card__label'));
            keyCard.appendChild(el('div', answerDisplay, 'reading-answer-key-card__value'));
            group.appendChild(keyCard);

            const review = el('section', null, 'cet6-result cet6-memorize-result');
            const explanation = el('div', null, 'cet6-explanation');
            explanation.appendChild(el('h5', '答案解析'));
            paragraph(explanation, question.explanation || '暂无解析');
            review.appendChild(explanation);

            const locatorButtons = el('div', null, 'cet6-memorize-locator-actions');
            let locatorCount = 0;
            (question.locators || []).forEach(locator => {
                const target = paragraphs.find(p => p.id === locator.paragraphId);
                if (target) {
                    const locBtn = button('定位原文 · ' + target.label, () => jumpToPassageLocator(key, target.id, target.label));
                    locatorButtons.appendChild(locBtn);
                    locatorCount += 1;
                }
            });
            if (locatorCount > 0) {
                review.appendChild(locatorButtons);
            } else {
                paragraph(review, '来源解析未标注具体段落，可对照左侧全文。', 'cet6-notice');
            }

            group.appendChild(review);
            questionNodes.set(key, group);
            panel.appendChild(group);
        });

        layout.appendChild(panel);
        host.appendChild(layout);
        enhanceReviewHighlights();
    }
    function findReadingExam(examId) {
        return bank().find(item => item && item.section === 'reading'
            && ('cet6-' + String(item.id) === examId || String(item.id) === examId));
    }
    function getReadingMemorizeCatalog() {
        return bank()
            .filter(item => item && item.section === 'reading')
            .map(item => {
                const examId = 'cet6-' + String(item.id);
                const count = Array.isArray(item.questions) ? item.questions.length : 0;
                const saved = getLatestReadingRecord(item);
                const title = '六级 · ' + String(item.title || '六级阅读');
                const yearText = item.year ? String(item.year) + '年' : '';
                let savedScoreText = '';
                if (saved) {
                    const total = Number(saved.totalQuestions) || count || 1;
                    const correct = Math.max(0, Number(saved.correctAnswers) || 0);
                    const pct = Math.round((correct * 100) / total);
                    savedScoreText = '已完成 ' + correct + '/' + total + ' (' + pct + '%)';
                }
                return {
                    id: examId,
                    rawCet6Id: String(item.id),
                    title,
                    category: 'CET6',
                    type: 'reading',
                    year: item.year || null,
                    questionCount: count,
                    hasHtml: true,
                    isCet6Reading: true,
                    sourceKind: 'cet6-reading',
                    savedScoreText,
                    searchText: [title, item.passageTitle || '', yearText, '六级', 'cet6', '六级阅读', String(item.id || '')]
                        .filter(Boolean)
                        .join(' ')
                        .toLowerCase()
                };
            });
    }
    function openMemorize(examId, options = {}) {
        if (!hasBankData() && isCet6ExamId(examId)) {
            global.app?.navigateToView?.('cet6');
            host.replaceChildren();
            paragraph(host, '正在加载六级题库…', 'cet6-notice');
            Promise.all([ensureBankLoaded(), refreshReadingRecords()]).then(() => {
                const loadedExam = findReadingExam(examId);
                if (loadedExam) startMemorize(loadedExam, options);
                else renderList();
            });
            return true;
        }
        const exam = findReadingExam(examId);
        if (!exam) return false;
        global.app?.navigateToView?.('cet6');
        refreshReadingRecords();
        startMemorize(exam, options);
        return true;
    }
    function openReview(record) {
        if (!hasBankData() && isCet6Record(record)) {
            global.app.navigateToView('cet6');
            host.replaceChildren();
            paragraph(host, '正在加载六级题库…', 'cet6-notice');
            ensureBankLoaded().then(() => {
                const loadedExam = bank().find(item => item.section === 'reading' && 'cet6-' + String(item.id) === record.examId);
                if (loadedExam) start(loadedExam, record);
                else renderList();
            });
            return true;
        }
        const exam = bank().find(item => item.section === 'reading' && 'cet6-' + String(item.id) === record.examId);
        if (!exam) return false;
        global.app.navigateToView('cet6');
        start(exam, record);
        return true;
    }
    function translation(exam) {
        const task = exam.translation || {};
        if (!task.prompt) return paragraph(host, '本题暂未提供翻译题目。', 'cet6-notice');
        const examKey = String(exam.id || '');
        const saved = readTranslationStore()[examKey] || {};
        const panel = el('div', null, 'cet6-translation');
        panel.appendChild(el('h4', '翻译原文', 'cet6-context-title'));
        paragraph(panel, task.prompt, 'cet6-passage');
        const label = el('label', '你的译文', 'cet6-translation-label');
        const input = document.createElement('textarea');
        input.rows = 8;
        if (typeof saved.draft === 'string' && saved.draft) input.value = saved.draft;
        input.addEventListener('input', () => {
            writeTranslationEntry(examKey, { draft: input.value });
        });
        label.appendChild(input);
        panel.appendChild(label);
        if (saved.rating) {
            paragraph(panel, '上次自评：' + saved.rating, 'cet6-notice');
        }
        const result = el('div', null, 'cet6-results');
        const show = button('查看参考译文', () => {
            if (active && active.exam === exam) active.submitted = true;
            result.replaceChildren();
            paragraph(result, '参考译文：' + (task.reference || '暂无参考译文'), 'cet6-passage');
            paragraph(result, '解析：' + (task.explanation || '暂无解析'));
            paragraph(result, '翻译存在多种表达，请根据参考译文自行复核。', 'cet6-notice');
            const self = el('div', null, 'cet6-tabs');
            const currentRating = readTranslationStore()[examKey]?.rating || '';
            const feedback = el('p', currentRating ? '本次自评：' + currentRating : '选择本次自评：', 'cet6-notice');
            ['掌握', '基本掌握', '待改进'].forEach(rating => {
                const btn = button(rating, () => {
                    feedback.textContent = '本次自评：' + rating;
                    writeTranslationEntry(examKey, { draft: input.value, rating });
                    self.querySelectorAll('button').forEach(node => node.setAttribute('aria-pressed', String(node === btn)));
                });
                btn.setAttribute('aria-pressed', String(currentRating === rating));
                self.appendChild(btn);
            });
            result.append(feedback, self);
        });
        panel.append(show, result);
        host.appendChild(panel);
    }
    function getReadingPayload(examId) {
        const exam = bank().find(item => item.section === 'reading' && 'cet6-' + String(item.id) === examId);
        if (!exam) return null;
        const body = el('div');
        if (exam.passageTitle) body.appendChild(el('h4', exam.passageTitle));
        String(exam.passage || '').split(/\n\s*\n/).forEach(text => paragraph(body, text));
        const questions = el('div');
        exam.questions.forEach(question => {
            paragraph(questions, String(question.id) + '. ' + question.prompt);
            (question.options || []).forEach(option => paragraph(questions, option.value + '. ' + option.text));
        });
        return { meta: { id: examId, title: '六级 · ' + exam.title, category: '六级阅读' }, passage: { blocks: [{ bodyHtml: body.innerHTML }] },
            questionGroups: [{ bodyHtml: questions.innerHTML }] };
    }
    function openExam(examId) {
        if (!hasBankData() && isCet6ExamId(examId)) {
            global.app.navigateToView('cet6');
            host.replaceChildren();
            paragraph(host, '正在加载六级题库…', 'cet6-notice');
            ensureBankLoaded().then(() => {
                const loadedExam = bank().find(item => 'cet6-' + String(item.id) === examId);
                if (loadedExam) start(loadedExam);
                else renderList();
            });
            return true;
        }
        const exam = bank().find(item => 'cet6-' + String(item.id) === examId);
        if (!exam) return false;
        global.app.navigateToView('cet6');
        start(exam);
        return true;
    }
    const cet6View = host.closest?.('.view');
    if (cet6View && typeof global.MutationObserver === 'function') {
        const viewObserver = new global.MutationObserver(() => {
            if (!cet6View.classList.contains('active') || active) return;
            if (!listRenderedWithBank || !host.childElementCount) {
                activate();
            } else if (section === 'reading') {
                refreshReadingRecords({ rerenderIfIdle: true });
            }
        });
        viewObserver.observe(cet6View, { attributes: true, attributeFilter: ['class'] });
        if (cet6View.classList.contains('active')) {
            activate();
        }
    } else if (hasBankData() || !global.location) {
        renderList();
    }
    global.CET6View = {
        showList,
        activate,
        ensureBankLoaded,
        refreshReadingRecords,
        getLatestReadingRecord,
        getReadingMemorizeCatalog,
        isCet6ExamId,
        isCet6Record,
        hasCompleteAnswers,
        getReadingPayload,
        openExam,
        openReview,
        openMemorize
    };
})(window);
