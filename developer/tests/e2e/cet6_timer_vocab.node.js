import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const server = http.createServer((req, res) => {
    const file = path.resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://localhost').pathname));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
    const size = fs.statSync(file).size;
    const type = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.mp3': 'audio/mpeg' }[path.extname(file)] || 'application/octet-stream';
    const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    if (match) {
        const start = Number(match[1]), end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
        if (start >= size) return res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
        res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' });
        return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
    fs.createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
async function ready(page) {
    await page.waitForFunction(() => window.app?.isInitialized && window.CET6View, null, { timeout: 60000 });
    await page.evaluate(async () => { await AppData.ready; if (window.LicenseModal) await LicenseModal.accept(); });
}
async function navigate(page, view) {
    await page.locator(`nav [data-view="${view}"]`).evaluate(node => node.click());
    await page.waitForSelector(`#${view}-view.active`);
}
async function installPausedClock(page) {
    const epoch = new Date('2026-11-05T00:00:00.000Z');
    await page.clock.install({ time: epoch });
    await page.clock.pauseAt(new Date(epoch.getTime() + 1000));
}
async function markWord(page, word) {
    await page.locator('.cet6-context .cet6-passage').scrollIntoViewIfNeeded();
    await page.evaluate(word => {
        const root = document.querySelector('.cet6-context .cet6-passage');
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
            const start = node.data.indexOf(word);
            if (start < 0) continue;
            const range = document.createRange(); range.setStart(node, start); range.setEnd(node, start + word.length);
            const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); return;
        }
        throw new Error('word not found: ' + word);
    }, word);
    await page.locator('.cet6-highlight-toolbar [data-action="highlight"]').click();
}

try {
    for (const [mode, base] of [['file', pathToFileURL(root + path.sep).href], ['http', `http://127.0.0.1:${server.address().port}/`]]) {
        const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(base + 'index.html'); await ready(page);
        await installPausedClock(page);
        await page.evaluate(async () => {
            await PracticeTimerPreferences.save('reading', { mode: 'elapsed', limitEnabled: false });
            await AppData.vocab.saveWords([{ id: 'career-existing', word: 'career', meaning: '已有释义',
                correctCount: 4, repetitions: 4, lastReviewed: '2026-10-01T00:00:00.000Z',
                nextReview: '2026-12-01T00:00:00.000Z' }]);
        });
        await navigate(page, 'cet6');
        await page.evaluate(() => CET6View.ensureBankLoaded());
        const exam = await page.evaluate(() => CET6_BANK.exams.find(e => e.section === 'reading'));
        await page.locator('.cet6-card button').first().click();
        const timer = page.locator('.cet6-timer');
        await page.getByRole('button', { name: '计时设置', exact: true }).click();
        await page.waitForSelector('#practice-settings-modal.show');
        await page.locator('#practice-settings-modal .theme-modal-close').click();
        await page.clock.runFor(3000);
        assert.equal(await timer.textContent(), '00:03');
        await timer.click(); await page.clock.runFor(5000);
        assert.equal(await timer.textContent(), '00:03');
        await timer.click(); await page.clock.runFor(2000);
        assert.equal(await timer.textContent(), '00:05');
        await navigate(page, 'more'); await page.clock.runFor(7000);
        await navigate(page, 'cet6');
        assert.equal(await timer.getAttribute('data-running'), 'false');
        assert.equal(await timer.textContent(), '00:05');
        await timer.click(); await page.clock.runFor(1000);
        await markWord(page, 'career');
        await page.locator('.cet6-highlight').filter({ hasText: 'career' }).click();
        assert.equal(await page.locator('#review-highlight-dictionary-bubble:visible').count(), 0, 'dictionary stays closed during the exam');
        await page.mouse.click(10, 10);
        const answer = Array.isArray(exam.questions[0].answer) ? exam.questions[0].answer[0] : exam.questions[0].answer;
        await page.locator('.cet6-question').first().locator(`input[value="${answer}"]`).check();
        await page.locator('.cet6-submit').click();
        await page.getByText('练习记录已保存。').waitFor();
        assert.equal(await timer.textContent(), '00:06');
        await page.clock.runFor(10000);
        assert.equal(await timer.textContent(), '00:06');
        const saved = await page.evaluate(() => AppData.practice.list());
        assert.equal(saved[0].duration, 6, 'pauses are excluded and review time is not added');
        await page.clock.resume();
        for (const word of ['career', 'adolescent']) {
            if (word !== 'career') await markWord(page, word);
            await page.locator('.cet6-highlight').filter({ hasText: word }).click();
            const add = page.locator('#review-highlight-dictionary-bubble [data-vocab-add]');
            await add.waitFor({ state: 'visible', timeout: 60000 });
            assert.ok((await page.locator('#review-highlight-dictionary-bubble').textContent()).includes(word));
            await add.click();
            await page.waitForFunction(() => document.querySelector('[data-vocab-add]')?.textContent === '已加入');
            await page.locator('[data-vocab-close]').click();
        }
        let snapshot = await page.evaluate(() => AppData.vocab.getReadingSnapshot());
        assert.equal(snapshot.snapshot.reading.terms.length, 2);
        const existing = snapshot.snapshot.words.find(word => word.id === 'career-existing');
        assert.equal(existing.correctCount, 4); assert.equal(existing.meaning, '已有释义');
        await page.locator('.cet6-highlight').filter({ hasText: 'career' }).click();
        await page.locator('[data-vocab-add]').click();
        await page.waitForFunction(() => document.querySelector('[data-vocab-add]')?.textContent === '已加入');
        snapshot = await page.evaluate(() => AppData.vocab.getReadingSnapshot());
        assert.equal(snapshot.snapshot.reading.terms.length, 2, 'collecting twice must not duplicate or reset vocabulary');
        await page.reload(); await ready(page);
        snapshot = await page.evaluate(() => AppData.vocab.getReadingSnapshot());
        assert.equal(snapshot.snapshot.reading.terms.length, 2, 'collected words survive reload');
        await navigate(page, 'more');
        await page.locator('#more-view [data-action="open-bookshelf"]').click();
        await page.waitForSelector('#bookshelf-view.active');
        assert.match(await page.locator('.bookshelf-card__badge--category').first().textContent(), /六级/);
        await page.locator('[data-action="open-reading-vocab"]').first().click();
        await page.waitForSelector('#reading-vocab-reader-overlay:not(.is-hidden)');
        await page.waitForFunction(() => document.getElementById('vocab-passage-content')?.textContent.includes('Pursuing a career'));
        assert.match(await page.locator('#vocab-reader-badges').textContent(), /六级/);
        await page.locator('#vocab-reader-back-btn').click();
        await page.locator('[data-action="open-exam-practice"]').first().click();
        await page.waitForSelector('#cet6-view.active');
        assert.ok((await page.locator('.cet6-exam-header h3').textContent()).includes(exam.title));
        assert.equal(await page.locator('.cet6-timer').getAttribute('data-running'), 'true');
        assert.deepEqual(errors, []);
        await context.close();
        console.log(`${mode}: timer, paused duration, original dictionary, durable vocabulary and bookshelf passed`);
    }
    // The original reading preferences also control countdown expiry policies.
    const context = await browser.newContext(); const page = await context.newPage();
    await page.goto(pathToFileURL(root + path.sep).href + 'index.html'); await ready(page); await installPausedClock(page);
    for (const action of ['warn', 'lock', 'auto-submit']) {
        await page.evaluate(async action => PracticeTimerPreferences.save('reading', { mode: 'countdown', countdownMinutes: 1, expiryAction: action }), action);
        await navigate(page, 'cet6');
        await page.locator('.cet6-card button').first().click();
        assert.equal(await page.locator('.cet6-timer').textContent(), '01:00');
        await page.clock.runFor(61000);
        assert.equal(await page.locator('.cet6-timer').textContent(), '00:00');
        if (action === 'warn') assert.equal(await page.locator('.cet6-question input').first().isEnabled(), true);
        if (action === 'lock') assert.equal(await page.locator('.cet6-question input').first().isDisabled(), true);
        if (action === 'auto-submit') await page.getByText('练习记录已保存。').waitFor();
        await page.getByRole('button', { name: '← 返回题目列表' }).click();
    }
    await context.close(); console.log('countdown: warning, lock and automatic submission passed');
    for (const touch of [false, true]) {
        const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: touch, isMobile: touch });
        const page = await mobile.newPage();
        await page.goto(pathToFileURL(root + path.sep).href + 'index.html'); await ready(page);
        await navigate(page, 'cet6'); await page.locator('.cet6-card button').first().click();
        await markWord(page, 'career');
        await page.locator('.cet6-submit').click(); await page.getByText('练习记录已保存。').waitFor();
        if (touch) await page.locator('.cet6-highlight').first().tap();
        else await page.locator('.cet6-highlight').first().click();
        await page.locator('#review-highlight-dictionary-bubble [data-vocab-add]').waitFor({ state: 'visible', timeout: 60000 });
        const bounds = await page.locator('#review-highlight-dictionary-bubble').boundingBox();
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);
        await page.locator('[data-vocab-add]').click();
        await page.waitForFunction(() => document.querySelector('[data-vocab-add]')?.textContent === '已加入');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
        await mobile.close();
        console.log(`narrow ${touch ? 'touch' : 'mouse'}: first-click dictionary and vocabulary save passed`);
    }
} finally { await browser.close(); server.close(); }
