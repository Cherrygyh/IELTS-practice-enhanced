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
try {
    for (const [mode, base] of [['file', pathToFileURL(root + path.sep).href], ['http', `http://127.0.0.1:${server.address().port}/`]]) {
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(base + 'index.html', { waitUntil: 'load' });
        await page.waitForFunction(() => window.app?.isInitialized && window.CET6View && window.AppData, null, { timeout: 60000 });
        await page.evaluate(async () => {
            await AppData.ready;
            if (window.LicenseModal) await window.LicenseModal.accept();
            await AppData.practice.completeAttempt({ record: { id: 'existing-ielts', examId: 'existing-ielts-exam',
                type: 'reading', title: '原有雅思阅读', dataSource: 'real', status: 'completed',
                totalQuestions: 2, correctAnswers: 1, date: new Date().toISOString() } });
        });
        await page.evaluate(async () => {
            await CET6View.ensureBankLoaded();
            CET6_BANK.exams.unshift({ id: 'test-reading', title: '测试阅读', year: 2020, section: 'reading', passage: '测试文章', questions: [
                { id: '26', prompt: '第一题', options: [{ value: 'A', text: '甲' }, { value: 'B', text: '乙' }], answer: 'A', explanation: '解析一' },
                { id: '27', prompt: '第二题', options: [{ value: 'A', text: '甲' }, { value: 'B', text: '乙' }], answer: 'B' },
                { id: '28', prompt: '第三题', options: [{ value: 'A', text: '甲' }, { value: 'B', text: '乙' }], answer: 'B' }
            ] }, { id: 'test-translation', title: '测试翻译', year: 2020, section: 'translation', translation: { prompt: '测试原文', reference: 'A test.' } });
            CET6View.showList();
        });
        await page.locator('nav [data-view="cet6"]').evaluate(node => node.click());
        await page.waitForSelector('#cet6-view.active');
        await page.locator('#cet6-practice select[aria-label="筛选年份"]').selectOption('2020');
        assert.equal(await page.locator('.cet6-card').filter({ hasText: '测试阅读' }).count(), 1);
        await page.locator('.cet6-card').filter({ hasText: '测试阅读' }).locator('button').click();
        await page.locator('.cet6-question').nth(0).locator('input[value="A"]').check();
        await page.locator('.cet6-question').nth(1).locator('input[value="A"]').check();
        await page.locator('#cet6-practice form button[type="submit"]').click();
        assert.match(await page.locator('.cet6-score').textContent(), /1\s*\/\s*3/);
        assert.match(await page.locator('.cet6-results').textContent(), /解析一/);
        assert.match(await page.locator('.cet6-results').textContent(), /第 26 题/);
        assert.match(await page.locator('.cet6-results').textContent(), /未作答/);
        await page.getByText('练习记录已保存。').waitFor();
        let records = await page.evaluate(() => AppData.practice.list());
        const reading = records.find(r => r.examId === 'cet6-test-reading');
        assert.equal(reading.correctAnswers, 1); assert.equal(reading.totalQuestions, 3);
        assert.equal(reading.metadata.category, 'CET6');
        await page.locator('nav [data-view="practice"]').evaluate(node => node.click());
        await page.waitForSelector('#practice-view.active');
        await page.waitForFunction(() => document.getElementById('history-list')?.textContent.includes('测试阅读'));
        assert.match(await page.locator('#history-list').textContent(), /原有雅思阅读/);
        await page.locator('nav [data-view="cet6"]').evaluate(node => node.click());
        await page.getByRole('button', { name: '← 返回题目列表' }).click();
        await page.locator('.cet6-tabs button').filter({ hasText: '听力' }).click();
        const listening = await page.evaluate(() => CET6_BANK.exams.find(e => e.section === 'listening' && e.audio && e.transcript));
        assert.ok(listening && listening.questions.length >= 2, 'real listening set with audio and transcript is present');
        await page.locator('.cet6-card').filter({ hasText: listening.title }).first().locator('button').click();
        await page.waitForFunction(() => Number.isFinite(document.querySelector('#cet6-practice audio')?.duration), null, { timeout: 20000 });
        assert.equal(await page.getByRole('button', { name: '查看听力原文' }).isDisabled(), true);
        const first = listening.questions[0];
        const correct = Array.isArray(first.answer) ? first.answer[0] : first.answer;
        await page.locator('.cet6-question').first().locator(`input[value="${correct}"]`).check();
        await page.locator('#cet6-practice form button[type="submit"]').click();
        assert.match(await page.locator('.cet6-score').textContent(), new RegExp(`1\\s*\\/\\s*${listening.questions.length}`));
        await page.getByText('练习记录已保存。').waitFor();
        await page.getByRole('button', { name: '查看听力原文' }).click();
        assert.ok((await page.locator('.cet6-passage:visible').textContent()).length > 50);
        await page.getByRole('button', { name: '← 返回题目列表' }).click();
        await page.locator('.cet6-tabs button').filter({ hasText: '翻译' }).click();
        await page.locator('.cet6-card').filter({ hasText: '测试翻译' }).locator('button').click();
        await page.locator('#cet6-practice textarea').fill('A test.');
        await page.getByRole('button', { name: '查看参考译文' }).click();
        assert.match(await page.locator('.cet6-results').textContent(), /A test/);
        await page.getByRole('button', { name: '基本掌握' }).click();
        assert.match(await page.locator('.cet6-results').textContent(), /本次自评：基本掌握/);
        records = await page.evaluate(() => AppData.practice.list());
        assert.equal(records.length, 3, 'subjective translation must not be recorded as an objective score');
        await page.getByRole('button', { name: '← 返回题目列表' }).click();
        await page.locator('.cet6-tabs button').filter({ hasText: '阅读' }).click();
        const actualReading = await page.evaluate(() => CET6_BANK.exams.find(e => e.section === 'reading' && e.id !== 'test-reading'));
        assert.ok(actualReading?.passage && actualReading.questions[0].explanation);
        await page.locator('.cet6-card').filter({ hasText: actualReading.title }).first().locator('button').click();
        const readingAnswer = actualReading.questions[0].answer;
        await page.locator('.cet6-question').first().locator(`input[value="${Array.isArray(readingAnswer) ? readingAnswer[0] : readingAnswer}"]`).check();
        await page.locator('#cet6-practice form button[type="submit"]').click();
        assert.match(await page.locator('.cet6-score').textContent(), new RegExp(`1\\s*\\/\\s*${actualReading.questions.length}`));
        assert.ok((await page.locator('.cet6-result').first().textContent()).includes(actualReading.questions[0].explanation));
        await page.getByText('练习记录已保存。').waitFor();
        await page.getByRole('button', { name: '← 返回题目列表' }).click();
        await page.locator('.cet6-tabs button').filter({ hasText: '翻译' }).click();
        const actualTranslation = await page.evaluate(() => CET6_BANK.exams.find(e => e.section === 'translation' && e.id !== 'test-translation'));
        assert.ok(actualTranslation?.translation?.reference);
        await page.locator('.cet6-card').filter({ hasText: actualTranslation.title }).first().locator('button').click();
        await page.getByRole('button', { name: '查看参考译文' }).click();
        assert.ok((await page.locator('.cet6-results').textContent()).includes(actualTranslation.translation.reference));
        await page.reload({ waitUntil: 'load' });
        await page.waitForFunction(() => window.app?.isInitialized && window.AppData, null, { timeout: 60000 });
        assert.equal((await page.evaluate(() => AppData.practice.list())).length, 4);
        assert.deepEqual(errors, []);
        console.log(`${mode}: reading, listening, translation and persisted records passed`);
        await context.close();
    }
} finally { await browser.close(); server.close(); }
