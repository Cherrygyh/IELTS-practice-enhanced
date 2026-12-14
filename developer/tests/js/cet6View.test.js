import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function load(bank) {
    function node() {
        return { appendChild() {}, append() {}, replaceChildren() {}, setAttribute() {}, addEventListener() {} };
    }
    const host = node();
    const document = { getElementById: () => host, createElement: () => node(), createTextNode: () => node() };
    const window = { CET6_BANK: bank };
    vm.runInNewContext(fs.readFileSync(new URL('../../../js/components/cet6View.js', import.meta.url), 'utf8'), { window, document });
    return window.CET6View;
}

test('empty and missing banks render without creating invented questions', () => {
    assert.ok(load(undefined));
    assert.ok(load({version: 1, exams: []}));
});

test('objective scoring requires a usable answer for every question', () => {
    const view = load({version: 1, exams: []});
    const q = {id: 'q1', answer: 'B', options: [{value: 'A'}, {value: 'B'}]};
    assert.equal(view.hasCompleteAnswers([q]), true);
    assert.equal(view.hasCompleteAnswers([q, {id: 'q2', answer: ''}]), false);
    assert.equal(view.hasCompleteAnswers([{...q, answer: 'C'}]), false);
    assert.equal(view.hasCompleteAnswers([{...q, answer: ['B', 'C']}]), false);
    assert.equal(view.hasCompleteAnswers([q, q]), false);
    assert.equal(view.hasCompleteAnswers([null]), false);
    assert.equal(view.hasCompleteAnswers([]), false);
});

test('lazy-loads CET6 bank on demand and identifies cet6 ids/records without loading bank', async () => {
    const loads = [];
    function node() {
        return {
            children: [],
            classList: { contains: () => false },
            appendChild(c) { this.children.push(c); return c; },
            append(...items) { this.children.push(...items); },
            replaceChildren(...items) { this.children = [...items]; },
            setAttribute() {}, addEventListener() {}, closest: () => null
        };
    }
    const host = node();
    const document = { getElementById: () => host, createElement: () => node(), createTextNode: () => node() };
    const window = {
        location: { href: 'http://localhost:8000/index.html' },
        AppLazyLoader: {
            async loadScript(url) {
                loads.push(url);
                window.CET6_BANK = { version: 1, exams: [{ id: '2024-06-reading', section: 'reading', title: 'Test', year: 2024, questions: [] }] };
            }
        }
    };
    vm.runInNewContext(fs.readFileSync(new URL('../../../js/components/cet6View.js', import.meta.url), 'utf8'), { window, document });
    assert.equal(loads.length, 0, 'bank must not load eagerly at startup');
    assert.equal(window.CET6View.isCet6ExamId('cet6-2024-06-reading'), true);
    assert.equal(window.CET6View.isCet6ExamId('p1-high-01'), false);
    assert.equal(window.CET6View.isCet6Record({ examId: 'x', metadata: { category: 'CET6' } }), true);
    const loaded = await window.CET6View.ensureBankLoaded();
    assert.equal(loads.length, 1);
    assert.equal(loads[0], 'CET6Practice/bank.js');
    assert.equal(loaded.exams.length, 1);
    await window.CET6View.ensureBankLoaded();
    assert.equal(loads.length, 1, 'subsequent calls reuse loaded bank');
});

function createMiniDom() {
    class MiniClassList {
        constructor(el) { this.el = el; }
        _set() { return new Set(String(this.el.className || '').split(/\s+/).filter(Boolean)); }
        _write(set) { this.el.className = Array.from(set).join(' '); }
        add(...names) { const s = this._set(); names.forEach(n => n && s.add(n)); this._write(s); }
        remove(...names) { const s = this._set(); names.forEach(n => s.delete(n)); this._write(s); }
        contains(name) { return this._set().has(name); }
        toggle(name, force) {
            const s = this._set();
            const next = force === undefined ? !s.has(name) : Boolean(force);
            if (next) s.add(name); else s.delete(name);
            this._write(s);
            return next;
        }
    }
    class MiniNode {
        constructor(tagName) {
            this.tagName = String(tagName || '').toUpperCase();
            this.nodeType = this.tagName === '#TEXT' ? 3 : (this.tagName === '#FRAGMENT' ? 11 : 1);
            this.children = [];
            this.childNodes = [];
            this.parentElement = null;
            this.attributes = {};
            this.dataset = {};
            this.listeners = new Map();
            this.className = '';
            this.classList = new MiniClassList(this);
            this.hidden = false;
            this.disabled = false;
            this.checked = false;
            this.readOnly = false;
            this.value = '';
            this.type = '';
            this.name = '';
            this._text = '';
        }
        get textContent() {
            if (this.nodeType === 3) return this._text;
            if (!this.childNodes.length) return this._text;
            return this.childNodes.map(c => c.textContent).join('');
        }
        set textContent(val) {
            this._text = String(val == null ? '' : val);
            this.childNodes = [];
            this.children = [];
        }
        get childElementCount() { return this.children.length; }
        appendChild(child) {
            if (!child) return child;
            if (child.nodeType === 11) {
                child.childNodes.slice().forEach(n => this.appendChild(n));
                child.childNodes = [];
                child.children = [];
                return child;
            }
            if (child.parentElement) child.remove();
            child.parentElement = this;
            this.childNodes.push(child);
            if (child.nodeType === 1) this.children.push(child);
            return child;
        }
        append(...items) { items.forEach(item => this.appendChild(typeof item === 'string' ? createText(item) : item)); }
        prepend(...items) {
            const nodes = items.map(item => (typeof item === 'string' ? createText(item) : item));
            nodes.reverse().forEach(n => {
                n.parentElement = this;
                this.childNodes.unshift(n);
                if (n.nodeType === 1) this.children.unshift(n);
            });
        }
        replaceChildren(...items) {
            this.childNodes = [];
            this.children = [];
            this._text = '';
            this.append(...items);
        }
        before(node) {
            if (!this.parentElement) return;
            const p = this.parentElement;
            const idx = p.childNodes.indexOf(this);
            node.parentElement = p;
            if (idx >= 0) p.childNodes.splice(idx, 0, node);
            else p.childNodes.unshift(node);
            if (node.nodeType === 1) {
                const eIdx = p.children.indexOf(this);
                if (eIdx >= 0) p.children.splice(eIdx, 0, node);
                else p.children.unshift(node);
            }
        }
        remove() {
            if (!this.parentElement) return;
            const p = this.parentElement;
            p.childNodes = p.childNodes.filter(n => n !== this);
            p.children = p.children.filter(n => n !== this);
            this.parentElement = null;
        }
        setAttribute(k, v) {
            this.attributes[k] = String(v);
            if (k.startsWith('data-')) {
                const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
                this.dataset[camel] = String(v);
            }
        }
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; }
        addEventListener(type, fn) {
            if (!this.listeners.has(type)) this.listeners.set(type, []);
            this.listeners.get(type).push(fn);
        }
        removeEventListener(type, fn) {
            if (!this.listeners.has(type)) return;
            this.listeners.set(type, this.listeners.get(type).filter(f => f !== fn));
        }
        dispatchEvent(ev) {
            const event = Object.assign({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} }, ev);
            (this.listeners.get(event.type) || []).slice().forEach(fn => fn(event));
        }
        click() { this.dispatchEvent({ type: 'click' }); }
        scrollIntoView() {}
        focus() {}
        closest(sel) {
            let cur = this;
            while (cur) {
                if (matchesSelector(cur, sel)) return cur;
                cur = cur.parentElement;
            }
            return null;
        }
        querySelectorAll(sel) {
            const out = [];
            const walk = node => {
                for (const c of node.children) {
                    if (matchesSelector(c, sel)) out.push(c);
                    walk(c);
                }
            };
            walk(this);
            return out;
        }
        querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    }
    function matchesSingle(node, sel) {
        if (!node || node.nodeType !== 1) return false;
        const attrMatch = sel.match(/\[([^\]=]+)(?:="([^"]*)")?\]/);
        let base = sel;
        if (attrMatch) {
            const [, attrName, attrVal] = attrMatch;
            const actual = node.getAttribute(attrName);
            if (actual == null) return false;
            if (attrVal !== undefined && actual !== attrVal) return false;
            base = sel.replace(attrMatch[0], '');
        }
        if (!base) return true;
        if (base.startsWith('.')) {
            return base.split('.').filter(Boolean).every(cls => node.classList.contains(cls));
        }
        if (base.includes('.')) {
            const [tag, ...classes] = base.split('.');
            return node.tagName === tag.toUpperCase() && classes.every(cls => node.classList.contains(cls));
        }
        return node.tagName === base.toUpperCase();
    }
    function matchesSelector(node, selector) {
        return String(selector).split(',').some(part => {
            const tokens = part.trim().split(/\s+/).filter(Boolean);
            if (!tokens.length) return false;
            if (!matchesSingle(node, tokens[tokens.length - 1])) return false;
            let cur = node.parentElement;
            for (let i = tokens.length - 2; i >= 0; i--) {
                let matched = false;
                while (cur) {
                    if (matchesSingle(cur, tokens[i])) { matched = true; cur = cur.parentElement; break; }
                    cur = cur.parentElement;
                }
                if (!matched) return false;
            }
            return true;
        });
    }
    function createText(text) {
        const n = new MiniNode('#TEXT');
        n._text = String(text == null ? '' : text);
        return n;
    }
    const view = new MiniNode('section');
    view.className = 'view active';
    const host = new MiniNode('div');
    host.id = 'cet6-practice';
    view.appendChild(host);
    const body = new MiniNode('body');
    body.appendChild(view);
    const document = {
        body,
        getElementById: id => (id === 'cet6-practice' ? host : null),
        createElement: tag => new MiniNode(tag),
        createTextNode: text => createText(text),
        createDocumentFragment: () => new MiniNode('#FRAGMENT'),
        addEventListener() {},
        removeEventListener() {}
    };
    return { document, host, view };
}

test('CET-6 reading preserves answers and score across list reopen and reload, and supports retake & memorize', async () => {
    const { document, host } = createMiniDom();
    const savedRecords = [];
    const navigated = [];
    const readingExam = {
        id: 'cet6-2024-06-1-part3-section-c-1',
        title: '2024年6月第1套 · 仔细阅读1',
        year: 2024,
        section: 'reading',
        passageTitle: 'AI and Reading',
        passage: 'P1\nArtificial intelligence helps students review passages faster.\n\nP2\nCareful reading still matters for deep comprehension.',
        passageParagraphs: [
            { id: 'p-1', label: 'P1', text: 'Artificial intelligence helps students review passages faster.' },
            { id: 'p-2', label: 'P2', text: 'Careful reading still matters for deep comprehension.' }
        ],
        questions: [
            {
                id: '46',
                prompt: 'What helps students review passages faster?',
                options: [{ value: 'A', text: 'Artificial intelligence' }, { value: 'B', text: 'Manual copying' }],
                answer: 'A',
                explanation: '原文 P1 明确指出 AI 帮助学生更快复习文章。',
                locators: [{ paragraphId: 'p-1', quote: 'Artificial intelligence helps students review passages faster.' }]
            },
            {
                id: '47',
                prompt: 'What still matters for deep comprehension?',
                options: [{ value: 'A', text: 'Skipping lines' }, { value: 'B', text: 'Careful reading' }],
                answer: 'B',
                explanation: '原文 P2 强调精读对深度理解依然重要。',
                locators: [{ paragraphId: 'p-2', quote: 'Careful reading still matters for deep comprehension.' }]
            }
        ]
    };
    const window = {
        CET6_BANK: { version: 1, exams: [readingExam] },
        performance: { now: () => 1000 },
        setInterval: () => 1,
        clearInterval() {},
        setTimeout: () => 1,
        getSelection: () => ({ rangeCount: 0, isCollapsed: true, removeAllRanges() {} }),
        PracticeTimerPreferences: {
            ready: Promise.resolve(),
            read: () => ({ mode: 'elapsed', limitEnabled: false, expiryAction: 'none' }),
            minutesToSeconds: m => m * 60
        },
        PracticeSettingsPanel: { open() {} },
        app: { navigateToView: v => navigated.push(v) },
        AppData: {
            ready: Promise.resolve(),
            practice: {
                async list() { return savedRecords.slice(); },
                async completeAttempt({ record }) {
                    savedRecords.push(record);
                    return record;
                }
            }
        }
    };
    vm.runInNewContext(fs.readFileSync(new URL('../../../js/components/cet6View.js', import.meta.url), 'utf8'), { window, document, MutationObserver: class { observe() {} disconnect() {} } });

    // 1. Start practice, answer Q46 correctly (A) and Q47 wrongly (A), submit
    const card = host.querySelector('.cet6-card');
    assert.equal(card.querySelectorAll('button').length, 1, 'card must contain strictly one button');
    assert.equal(card.querySelector('button').textContent, '开始练习');
    card.querySelector('button').click();

    const qGroups = host.querySelectorAll('.cet6-question');
    assert.equal(qGroups.length, 2);
    const q1RadioA = qGroups[0].querySelectorAll('input')[0];
    q1RadioA.checked = true;
    q1RadioA.dispatchEvent({ type: 'change' });
    const q2RadioA = qGroups[1].querySelectorAll('input')[0];
    q2RadioA.checked = true;
    q2RadioA.dispatchEvent({ type: 'change' });

    host.querySelector('form').dispatchEvent({ type: 'submit' });
    await new Promise(resolve => setTimeout(resolve, 10));

    assert.equal(savedRecords.length, 1);
    assert.match(host.querySelector('.cet6-score').textContent, /1 \/ 2（50%）/);
    assert.ok(host.querySelector('.cet6-retake'), 'retake button shown after submit');
    assert.ok(host.querySelector('.cet6-memorize-switch'), 'memorize button shown after submit');

    // 2. Return to list: badge and action button reflect preserved completion & score
    host.querySelector('.cet6-back').click();
    await new Promise(resolve => setTimeout(resolve, 10));
    const completedCard = host.querySelector('.cet6-card');
    assert.equal(completedCard.querySelectorAll('button').length, 1, 'completed card still has strictly one button');
    assert.match(completedCard.querySelector('.cet6-score-badge').textContent, /已完成 · 1\/2 \(50%\)/);
    assert.equal(completedCard.querySelector('button').textContent, '查看答卷与得分');

    // 3. Reopen completed card restores answers & score without creating new attempt
    completedCard.querySelector('button').click();
    assert.equal(host.querySelector('.cet6-timer'), null, 'restored review has no running timer');
    assert.match(host.querySelector('.cet6-score').textContent, /1 \/ 2（50%）/);
    assert.equal(host.querySelector('.cet6-mode-badge--saved').textContent, '已保留作答');
    const restoredInputs = host.querySelectorAll('.cet6-question input');
    assert.ok(restoredInputs.every(input => input.disabled), 'all inputs read-only in restored review');
    assert.equal(restoredInputs[0].checked, true, 'Q46 user choice A restored');
    assert.equal(restoredInputs[2].checked, true, 'Q47 user choice A restored');
    assert.equal(savedRecords.length, 1, 'reopening saved review must not save duplicate attempt');

    // 4. Retake starts a fresh timed session
    host.querySelector('.cet6-retake').click();
    assert.ok(host.querySelector('.cet6-timer'), 'retake starts fresh timer');
    assert.equal(host.querySelector('.cet6-review-summary'), null, 'retake clears review summary');

    // 5. Switch to memorize mode from CET-6 list and via openMemorize(browse-memorize)
    host.querySelector('.cet6-back').click();
    const memorizeTab = host.querySelector('[data-cet6-mode="memorize"]');
    memorizeTab.click();
    const memCard = host.querySelector('.cet6-card');
    assert.equal(memCard.querySelector('button').textContent, '选择背题');
    memCard.querySelector('button').click();

    assert.equal(host.querySelector('.cet6-timer'), null, 'memorize mode has no timer');
    assert.equal(host.querySelector('.cet6-mode-badge--memorize').textContent, '背题模式');
    assert.equal(host.querySelectorAll('.reading-answer-key-card').length, 2, 'renders green answer key card per question');
    assert.equal(host.querySelectorAll('.reading-locator-highlight').length, 2, 'highlights quoted evidence in passage');
    assert.equal(host.querySelectorAll('.cet6-question input').every(i => i.disabled), true, 'memorize inputs are read-only');
    assert.equal(host.querySelectorAll('.cet6-question')[0].querySelectorAll('input')[0].checked, true, 'Q46 correct answer A checked');
    assert.equal(host.querySelectorAll('.cet6-question')[1].querySelectorAll('input')[1].checked, true, 'Q47 correct answer B checked');

    // Toggle hide/show answers & locators
    const toggleAnswers = host.querySelector('.cet6-memorize-toggle-answers');
    toggleAnswers.click();
    assert.equal(host.querySelector('.cet6-memorize-panel').classList.contains('cet6-memorize-masked'), true);
    assert.equal(host.querySelectorAll('.cet6-question')[0].querySelectorAll('input')[0].checked, false, 'radios unchecked while masked');
    toggleAnswers.click();
    assert.equal(host.querySelector('.cet6-memorize-panel').classList.contains('cet6-memorize-masked'), false);
    assert.equal(host.querySelectorAll('.cet6-question')[0].querySelectorAll('input')[0].checked, true, 'radios restored when unmasked');

    const toggleLocators = host.querySelector('.cet6-memorize-toggle-locators');
    toggleLocators.click();
    assert.equal(host.querySelector('.cet6-memorize-context').classList.contains('cet6-hide-locators'), true);
    assert.equal(savedRecords.length, 1, 'memorize mode never writes practice records');

    // Switch to timed test from memorize mode
    host.querySelector('.cet6-switch-practice').click();
    assert.ok(host.querySelector('.cet6-timer'), '切换测试 launches normal timed practice');

    // Catalog & browse-memorize entrypoint
    const catalog = window.CET6View.getReadingMemorizeCatalog();
    assert.equal(catalog.length, 1);
    assert.equal(catalog[0].id, 'cet6-cet6-2024-06-1-part3-section-c-1');
    assert.equal(catalog[0].isCet6Reading, true);
    assert.match(catalog[0].savedScoreText, /已完成 1\/2 \(50%\)/);

    const opened = window.CET6View.openMemorize(catalog[0].id, { returnTo: 'browse-memorize' });
    assert.equal(opened, true);
    assert.equal(navigated[navigated.length - 1], 'cet6');
    assert.equal(host.querySelector('.cet6-back').textContent, '← 返回背题选题');
    assert.ok(host.querySelector('.cet6-exit-memorize'), 'browse-memorize shows exit memorize button');
});

test('BrowseController exposes IELTS and CET-6 reading tabs in memorize mode and ExamActions launches CET-6 memorize', async () => {
    const opened = [];
    const window = {
        __readingMemorizeBrowseMode: true,
        __browseMemorizeFilterMode: 'reading-memorize',
        CET6View: {
            isCet6ExamId: id => typeof id === 'string' && id.startsWith('cet6-'),
            openMemorize: (id, opts) => { opened.push({ id, opts }); return true; }
        }
    };
    const document = { getElementById: () => null };
    vm.runInNewContext(fs.readFileSync(new URL('../../../js/app/browseController.js', import.meta.url), 'utf8'), { window, document, console });
    const controller = new window.BrowseController();
    const visible = controller.getVisibleFilters();
    assert.deepEqual(Array.from(visible, f => [f.id, f.label]), [
        ['reading', '雅思阅读'],
        ['cet6-reading', '六级阅读']
    ]);

    vm.runInNewContext(fs.readFileSync(new URL('../../../js/app/examActions.js', import.meta.url), 'utf8'), { window, document, console });
    assert.equal(window.ExamActions.isReadingMemorizeExam({ id: 'cet6-2024-06', isCet6Reading: true }), true);
    await window.ExamActions.launchReadingMemorizeExam('cet6-2024-06');
    assert.deepEqual(JSON.parse(JSON.stringify(opened)), [{ id: 'cet6-2024-06', opts: { returnTo: 'browse-memorize' } }]);
});
