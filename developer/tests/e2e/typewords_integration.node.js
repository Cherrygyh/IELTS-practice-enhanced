import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { chromium, devices } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const output = process.env.TYPEWORDS_ARTIFACT_DIR;
const officialLexicon = fs.existsSync(path.join(root, 'TypeWords/local/ielts-lexicon.js'));
const catalogPath = path.join(root, 'TypeWords/local/catalog.js');
const officialCatalog = fs.existsSync(catalogPath)
    ? JSON.parse(fs.readFileSync(catalogPath, 'utf8').replace(/^window\.__TYPEWORDS_LOCAL_CATALOG__ = /, '').trim().replace(/;$/, ''))
    : [];
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
    '.json': 'application/json', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };
const server = http.createServer((request, response) => {
    const file = path.resolve(root, '.' + decodeURIComponent(new URL(request.url, 'http://localhost').pathname));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return response.writeHead(404).end();
    response.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(response);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
const httpBase = `http://127.0.0.1:${server.address().port}/`;

async function ready(page) {
    await page.waitForFunction(() => window.app?.isInitialized && window.LicenseModal, null, { timeout: 60000 });
    await page.evaluate(async () => { await AppData.ready; await LicenseModal.accept(); });
}

async function seed(page, mode = 'follow') {
    await page.evaluate(async mode => {
        const old = new Date(Date.now() - 86400000).toISOString();
        const future = new Date(Date.now() + 86400000).toISOString();
        await AppData.vocab.saveWords([
            { id: 'canopy-test', word: 'canopy', meaning: '树冠', example: 'A tree formed a canopy.', phonetic: 'ˈkænəpi', freq: 1 },
            { id: 'beacon-test', word: 'beacon', meaning: '灯塔', phonetic: 'ˈbiːkən', lastReviewed: old, nextReview: future,
                easeFactor: 2.5, correctCount: 4, repetitions: 4 }
        ]);
        await AppData.vocab.patchConfig({ activeListId: 'default', typeWordsMode: mode, dailyNew: 1, reviewLimit: 1 });
        await AppData.vocab.patchWord({ listId: 'default', wordId: 'beacon-test', patch: {},
            review: { id: 'old-review', reviewedAt: old, quality: 'good', spellingCorrect: true } });
        await AppData.vocab.mutateReading('collect', {
            source: { kind: 'builtin', id: 'default' }, article: { examId: 'example', title: '阅读收词测试' },
            word: { word: 'orchard', meaning: '果园', phonetic: 'ˈɔːtʃəd' }
        });
    }, mode);
}

async function enter(page) {
    await page.locator('nav [data-view="more"]').evaluate(node => node.click());
    await page.locator('#more-view [data-action="open-vocab"]').click();
    const frame = page.frameLocator('.typewords-host iframe');
    await frame.locator('.typing-core').waitFor();
    return frame;
}

async function enterLetters(page, frame, word, spaces = 1) {
    await frame.locator('#word-wrap').focus();
    await page.keyboard.type(word);
    for (let i = 0; i < spaces; i++) await page.keyboard.press('Space');
}

function libraryButton(frame) {
    return frame.getByRole('button', { name: /^切换词库，当前/ });
}

async function openLibraries(frame) {
    await libraryButton(frame).click();
    const picker = frame.getByRole('dialog', { name: '切换词库', exact: true });
    await picker.waitFor();
    return picker;
}

async function switchLibrary(frame, book) {
    const picker = await openLibraries(frame);
    await picker.getByRole('searchbox', { name: '搜索词库' }).fill(book.enName);
    await picker.locator(`[data-list-id="${book.id}"]`).click();
    await picker.waitFor({ state: 'hidden' });
    await frame.locator('.typing-core').waitFor();
    assert.equal(await libraryButton(frame).getAttribute('data-list-id'), book.id);
}

async function expectReview(page, mode, word) {
    return poll(page, async ({ mode, word }) => (await AppData.vocab.listReviewHistory()).find(row =>
        row.word === word && row.typeWordsMode === mode), `${mode} review for ${word}`, { mode, word });
}

async function poll(page, predicate, description, argument) {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
        const value = await page.evaluate(predicate, argument);
        if (value) return value;
        await page.waitForTimeout(50);
    }
    assert.fail(`Did not observe ${description}`);
}

async function verifyOfficialLexicon(base, protocol) {
    const context = await browser.newContext({ viewport: { width: 1400, height: 940 } });
    try {
        const page = await context.newPage();
        await page.addInitScript(() => {
            const voices = [
                { name: 'Albert', lang: 'en-US', localService: true },
                { name: 'Samantha', lang: 'en-US', localService: true },
                { name: 'Daniel', lang: 'en-GB', localService: true }
            ];
            window.testUtterances = [];
            window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
            Object.defineProperty(window, 'speechSynthesis', { value: {
                getVoices: () => voices, cancel() {}, addEventListener() {}, removeEventListener() {},
                speak: ({ text, lang, voice, onend, rate }) => {
                    window.testUtterances.push({ text, lang, voice: voice?.name, rate });
                    onend?.();
                }
            } });
        });
        await page.goto(base + 'index.html');
        await ready(page);
        const before = await page.evaluate(async () => {
            const old = new Date(Date.now() - 86400000).toISOString();
            await AppData.vocab.saveWords([
                { id: 'legacy-cancel', word: 'cancel', meaning: '旧释义', example: 'Old IELTS example.', phonetic: 'kænsəl',
                    note: '保留笔记', typeWordsFavorite: true, lastReviewed: old, nextReview: old,
                    interval: 6, repetitions: 2, correctCount: 2, easeFactor: 2.6 },
                { id: 'legacy-phrase', word: 'vice-versa', meaning: '反之亦然', typeWordsMastered: true,
                    lastReviewed: old, nextReview: old }
            ]);
            await AppData.vocab.patchConfig({ activeListId: 'default', typeWordsMode: 'smart', dailyNew: 0, reviewLimit: 1 });
            await AppData.vocab.patchWord({ listId: 'default', wordId: 'legacy-cancel', patch: {},
                review: { id: 'legacy-official-review', reviewedAt: old, quality: 'good' } });
            return { words: await AppData.vocab.listWords(), history: await AppData.vocab.listReviewHistory() };
        });
        const frame = await enter(page);
        const child = page.frames().find(frame => frame.url().includes('/TypeWords/'));
        assert.match(await libraryButton(frame).innerText(), /TypeWords 雅思词库/);
        assert.equal(await frame.locator('.typing-core .letter').innerText(), 'cancel');
        await frame.getByLabel('练习模式', { exact: true }).selectOption('follow');
        const sentence = frame.locator('.sentence-typing').first();
        const translation = sentence.getByText('顾客打电话来取消了。', { exact: true });
        await translation.waitFor();
        assert.match(await frame.locator('.word-meta').innerText(), /终止，废除/);
        const imported = await page.evaluate(async () => ({
            words: await AppData.vocab.listWords(), history: await AppData.vocab.listReviewHistory()
        }));
        assert.deepEqual(imported.words.slice(0, before.words.length), before.words);
        assert.deepEqual(imported.history, before.history);
        assert.ok(imported.words.some(row => row.word === 'population' && row.source === 'typewords-ielts' && !row.lastReviewed));
        assert.equal(imported.words.filter(row => row.word.replace('-', ' ') === 'vice versa').length, 1);
        if (output) await page.screenshot({ path: path.join(output, `${protocol}-official-lexicon.png`) });

        const play = sentence.locator('.typing-sentence .icon-wrapper').last();
        await play.click();
        assert.deepEqual(await child.evaluate(() => window.testUtterances.at(-1)), {
            text: 'The customer called to cancel.', lang: 'en-US', voice: 'Samantha', rate: 1
        });
        // Reuse the TypeWords quick audio settings to switch the sentence accent.
        const sounds = frame.locator('#toolbar-icons .setting');
        await sounds.locator('.icon-wrapper').first().hover();
        await sounds.getByText('美音', { exact: true }).click();
        await frame.getByText('英音', { exact: true }).click();
        await play.click();
        assert.equal(await child.evaluate(() => window.testUtterances.at(-1).voice), 'Daniel');
        await poll(page, async () => (await AppData.vocab.getConfig()).typeWordsAudio?.accent === 'uk', 'saved accent');

        await page.reload();
        await ready(page);
        await translation.waitFor();
        assert.equal((await page.evaluate(() => AppData.vocab.listWords())).length, imported.words.length);
        await play.click();
        assert.equal(await page.frames().find(frame => frame.url().includes('/TypeWords/'))
            .evaluate(() => window.testUtterances.at(-1).lang), 'en-GB');
        await enterLetters(page, frame, 'cancel');
        const review = await expectReview(page, 'follow', 'cancel');
        assert.equal(review.wordId, 'legacy-cancel');
        console.log(`PASS ${protocol}: official material, preserved progress, idempotent import, English example audio`);
    } finally { await context.close(); }
}

async function verifyLibraryPicker(base, protocol) {
    const context = await browser.newContext({ viewport: { width: 1400, height: 940 } });
    try {
        const page = await context.newPage();
        const remote = [];
        await context.route(/^https:\/\/(files\.)?typewords\.cc\//, route => {
            remote.push(route.request().url());
            return route.abort();
        });
        await page.goto(base + 'index.html');
        await ready(page);
        await seed(page);
        const frame = await enter(page);
        // The legacy lexicon can backfill missing phonetics on reopening; compare the saved word records and progress.
        const ieltsWords = () => page.evaluate(async () => (await AppData.vocab.listWords()).map(({ phonetic, ...word }) => word));
        const baselineWords = await ieltsWords();
        const baselineHistory = await page.evaluate(() => AppData.vocab.listReviewHistory());
        const picker = await openLibraries(frame);
        await picker.getByRole('button', { name: '全部', exact: true }).click();
        const displayed = await picker.locator('.library-choice').evaluateAll(nodes => nodes.map(node => node.dataset.listId));
        assert.ok(officialCatalog.every(book => displayed.includes(book.id)));
        await picker.getByRole('button', { name: '代码练习', exact: true }).click();
        assert.equal(await picker.locator('.library-choice').count(), officialCatalog.filter(book => book.category === '代码练习').length);
        await picker.getByRole('searchbox').fill('nothing matches this');
        await picker.getByText('没有找到匹配的词库。').waitFor();
        await picker.getByRole('button', { name: '关闭', exact: true }).focus();
        await page.keyboard.press('Escape');
        await picker.waitFor({ state: 'hidden' });
        assert.equal(await libraryButton(frame).getAttribute('data-list-id'), 'default');

        const cet6 = officialCatalog.find(row => row.enName === 'cet6');
        const toefl = officialCatalog.find(row => row.enName === 'toefl');
        await switchLibrary(frame, cet6);
        assert.equal(await frame.locator('.typing-core .letter').innerText(), 'cancel');
        assert.equal(await page.evaluate(id => AppData.vocab.readList(id), cet6.id), null);
        await frame.locator('[data-action="favorite-word"]').click();
        const favorite = await poll(page, async id => (await AppData.vocab.readList(id))?.words.find(word => word.typeWordsFavorite),
            'saved favorite in selected book', cet6.id);
        await enterLetters(page, frame, 'cancel');
        await poll(page, async id => (await AppData.vocab.listReviewHistory()).find(row => row.listId === id),
            'review saved under CET-6', cet6.id);
        const saved = await page.evaluate(id => AppData.vocab.readList(id), cet6.id);
        assert.equal(saved.words.length, 1);
        assert.equal(saved.words[0].id, favorite.id);
        assert.equal(saved.totalWords, cet6.length);
        await frame.locator('.modal-root').getByText('练习记录', { exact: true }).click();
        await page.waitForSelector('#practice-view.active #vocab-review-history-body');
        await page.selectOption('#vocab-history-list-filter', cet6.id);
        assert.match(await page.locator('#vocab-review-history-body').innerText(), /CET-6/);
        assert.equal(await page.locator('[data-vocab-stat="total"]').innerText(), String(cet6.length));

        await enter(page);
        assert.equal(await libraryButton(frame).getAttribute('data-list-id'), cet6.id);
        await switchLibrary(frame, toefl);
        assert.equal(await frame.locator('.typing-core .letter').innerText(), 'cancel');
        assert.equal(await page.evaluate(id => AppData.vocab.readList(id), toefl.id), null);
        await page.reload();
        await ready(page);
        await frame.locator('.typing-core').waitFor();
        assert.equal(await libraryButton(frame).getAttribute('data-list-id'), toefl.id);
        assert.deepEqual(await ieltsWords(), baselineWords);
        assert.deepEqual(await page.evaluate(async () => (await AppData.vocab.listReviewHistory())
            .filter(row => row.listId === 'default')), baselineHistory);
        assert.deepEqual(remote, []);
        if (output) {
            await openLibraries(frame);
            await page.waitForSelector('#message-container .message', { state: 'hidden' });
            await page.screenshot({ path: path.join(output, `${protocol}-library-picker.png`) });
        }
        console.log(`PASS ${protocol}: catalog search, category, offline switches, sparse progress, resume, preserved IELTS records`);
    } finally { await context.close(); }
}

try {
    for (const [protocol, base] of [['file', pathToFileURL(root + path.sep).href], ['http', httpBase]]) {
        const context = await browser.newContext({ viewport: { width: 1400, height: 940 } });
        try {
            const page = await context.newPage();
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            page.on('console', message => {
                if (message.type() === 'error' && message.location().url.includes('/TypeWords/')
                    && !message.location().url.endsWith('/local/ielts-lexicon.js')) errors.push(message.text());
            });
            await page.addInitScript(() => {
                window.testPronunciations = [];
                Object.defineProperty(window, 'speechSynthesis', { value: {
                    getVoices: () => [], cancel() {},
                    speak: utterance => { window.testPronunciations.push(utterance.text); utterance.onend?.(); }
                } });
            });
            await page.goto(base + 'index.html');
            await ready(page);
            await seed(page);
            const frame = await enter(page);
            assert.equal(await frame.locator('.typing-core .letter').innerText(), 'canopy');
            assert.ok(await frame.locator('[data-action="say-word"] svg').count());
            await frame.getByText('tree', { exact: true }).click();
            await frame.getByRole('button', { name: '加入自定义词表' }).click();
            await poll(page, async () => (await AppData.vocab.readList('custom'))?.words?.some(row => row.word === 'tree'), 'local dictionary collection');
            await frame.locator('#word-wrap').focus();
            await page.keyboard.press('Escape');
            await frame.locator('[data-action="favorite-word"]').click();
            await poll(page, async () => (await AppData.vocab.listWords()).some(row => row.id === 'canopy-test' && row.typeWordsFavorite === true), 'favorite');
            await frame.locator('[data-action="edit-note"]').click();
            await frame.locator('textarea').fill('记住树冠的拼写');
            await frame.getByText('保存', { exact: true }).click();
            await poll(page, async () => (await AppData.vocab.listWords()).some(row => row.id === 'canopy-test' && row.note === '记住树冠的拼写'), 'note');
            if (output) await page.screenshot({ path: path.join(output, `${protocol}-typewords.png`) });

            // A real typing mistake must appear in the wrong list before the word is completed.
            await enterLetters(page, frame, 'cynopy', 0);
            await poll(page, async () => (await AppData.vocab.listWords()).some(row => row.id === 'canopy-test' && row.typeWordsWrong === true), 'wrong word');
            for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace');
            await enterLetters(page, frame, 'canopy');
            const review = await expectReview(page, 'follow', 'canopy');
            assert.equal(review.spellingCorrect, false);
            assert.ok(review.spellingAttempts >= 1);
            assert.equal(review.listId, 'default');

            // Reload the current IELTS view directly and re-practice the wrong word by listening.
            await page.reload();
            await ready(page);
            await frame.locator('.typing-core').waitFor();
            const mode = frame.getByLabel('练习模式', { exact: true });
            const scope = frame.getByLabel('练习范围', { exact: true });
            assert.equal(await libraryButton(frame).getAttribute('data-list-id'), 'default');
            await scope.selectOption('wrong');
            await mode.selectOption('listen');
            await frame.locator('.typing-core .letter').waitFor();
            assert.match(await frame.locator('.typing-core .letter').innerText(), /^_+$/);
            await frame.locator('[data-action="say-word"]').click();
            const childPage = page.frames().find(frame => frame.url().includes('/TypeWords/'));
            await childPage.waitForFunction(() => window.testPronunciations.includes('canopy'));
            await enterLetters(page, frame, 'canopy');
            assert.equal((await expectReview(page, 'listen', 'canopy')).spellingCorrect, true);
            await poll(page, async () => (await AppData.vocab.listWords()).some(row => row.id === 'canopy-test' && row.typeWordsWrong === false), 'corrected wrong word');
            await frame.locator('.modal-root').getByText('练习记录', { exact: true }).click();
            await page.waitForSelector('#practice-view.active #vocab-review-history-body');
            const history = page.locator('#vocab-review-history-body');
            assert.match(await history.innerText(), /TypeWords · 听写/);
            assert.match(await history.innerText(), /TypeWords · 跟写/);
            assert.match(await history.innerText(), /beacon/);
            const persisted = await page.evaluate(() => AppData.vocab.listWords());
            assert.equal(persisted.find(word => word.id === 'canopy-test').correctCount, 1);
            assert.equal(persisted.find(word => word.id === 'beacon-test').correctCount, 4);

            await enter(page);
            await scope.selectOption('favorite');
            await mode.selectOption('identify');
            await frame.getByText('我认识', { exact: true }).click();
            await frame.locator('#word-wrap').focus();
            await page.keyboard.press('Space');
            assert.equal((await expectReview(page, 'identify', 'canopy')).spellingCorrect, null);
            // Close the native round summary through the existing return controls.
            await frame.locator('.modal-root').getByText('练习记录', { exact: true }).click();
            await page.waitForSelector('#practice-view.active');

            await enter(page);
            await scope.selectOption('favorite');
            await frame.locator('[data-action="master-word"]').click();
            await poll(page, async () => (await AppData.vocab.listWords()).some(row => row.id === 'canopy-test' && row.typeWordsMastered === true), 'mastered word');
            await frame.locator('.modal-root').getByText('练习记录', { exact: true }).click();
            await page.waitForSelector('#practice-view.active');
            await enter(page);
            await scope.selectOption('mastered');
            await frame.getByRole('button', { name: '恢复学习', exact: true }).click();
            await poll(page, async () => (await AppData.vocab.listWords()).some(row => row.id === 'canopy-test' && row.typeWordsMastered === false), 'restored word');

            await page.evaluate(() => window.app.navigateToView('reading-notebook'));
            await page.getByRole('button', { name: '用 TypeWords 练习', exact: true }).click();
            await frame.locator('.typing-core').waitFor();
            assert.equal(await libraryButton(frame).getAttribute('data-list-id'), 'reading-highlights');
            await mode.selectOption('dictation');
            await frame.locator('.typing-core .dictation').waitFor();
            await enterLetters(page, frame, 'orchard', 2);
            assert.equal((await expectReview(page, 'dictation', 'orchard')).listId, 'reading-highlights');
            await frame.locator('.modal-root').getByText('练习记录', { exact: true }).click();
            await page.waitForSelector('#practice-view.active');
            assert.equal(await page.evaluate(async () => (await AppData.vocab.getReadingBookshelf()).articles.length), 1);
            assert.deepEqual(errors, []);
            console.log(`PASS ${protocol}: native typing modes, local lookup, notes, favorites, wrong words, notebook, saved history`);
        } finally { await context.close(); }
        if (officialLexicon) await verifyOfficialLexicon(base, protocol);
        if (officialCatalog.length) await verifyLibraryPicker(base, protocol);
    }

    const mobile = await browser.newContext(devices['iPhone 13']);
    try {
        const page = await mobile.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => {
            if (message.type() === 'error' && message.location().url.includes('/TypeWords/')
                && !message.location().url.endsWith('/local/ielts-lexicon.js')) errors.push(message.text());
        });
        await page.goto(httpBase + 'index.html');
        await ready(page);
        await seed(page, 'smart');
        const frame = await enter(page);
        assert.equal(await frame.locator('html').evaluate(el => el.scrollWidth <= innerWidth), true);
        if (officialCatalog.length) {
            const picker = await openLibraries(frame);
            assert.equal(await picker.evaluate(el => el.scrollWidth <= el.clientWidth), true);
            await picker.getByRole('searchbox').fill('CET-6');
            assert.ok(await picker.getByRole('button', { name: /^CET-6/ }).count());
            if (output) {
                await page.waitForSelector('#message-container .message', { state: 'hidden' });
                await page.screenshot({ path: path.join(output, 'mobile-library-picker.png') });
            }
            await picker.getByRole('button', { name: '关闭', exact: true }).click();
            await picker.waitFor({ state: 'hidden' });
        }
        if (output) await page.screenshot({ path: path.join(output, 'mobile-typewords.png') });
        await frame.getByRole('button', { name: '输入', exact: true }).tap();
        const input = frame.locator('#typing-listener');
        assert.equal(await input.evaluate(el => document.activeElement === el), true);
        for (const letter of 'canopy') await page.keyboard.insertText(letter);
        await frame.getByRole('button', { name: '确认 / 下一词', exact: true }).tap();
        await expectReview(page, 'follow', 'canopy');
        assert.deepEqual(errors, []);
        console.log('PASS mobile: native typing listener and visible confirm');
    } finally { await mobile.close(); }
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}
