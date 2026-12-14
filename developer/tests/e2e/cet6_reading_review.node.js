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
    const type = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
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
const output = process.env.CET6_REVIEW_ARTIFACT_DIR;
try {
    for (const [mode, base] of [['file', pathToFileURL(root + path.sep).href], ['http', `http://127.0.0.1:${server.address().port}/`]]) {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(base + 'index.html'); await ready(page);
        await navigate(page, 'cet6');
        await page.evaluate(() => CET6View.ensureBankLoaded());
        for (const kind of ['section-a', 'section-b', 'section-c-1']) {
            const exam = await page.evaluate(kind => CET6_BANK.exams.find(e => e.id.endsWith(kind) && e.section === 'reading'), kind);
            await page.evaluate(id => CET6View.openExam(id), 'cet6-' + exam.id);
            const expected = exam.questions[0].answer;
            await page.locator('.cet6-question').nth(0).locator(`input[value="${expected}"]`).check();
            const wrong = exam.questions[1].options.find(o => o.value !== exam.questions[1].answer).value;
            await page.locator('.cet6-question').nth(1).locator(`input[value="${wrong}"]`).check();
            const original = await page.locator('.cet6-passage').textContent();
            assert.ok(original.includes(exam.passageParagraphs[0].label));
            if (exam.passageTitle) assert.equal(await page.locator('.cet6-passage-title').textContent(), exam.passageTitle);
            if (kind === 'section-a') assert.ok(original.includes('__(26)__'));
            // A manual mark must survive submission and source locator rendering.
            await page.evaluate(() => {
                const node = document.querySelector('.cet6-passage').firstChild;
                const start = node.data.indexOf('\n') + 1;
                const range = document.createRange(); range.setStart(node, start); range.setEnd(node, start + 8);
                getSelection().removeAllRanges(); getSelection().addRange(range);
            });
            await page.locator('.cet6-highlight-toolbar [data-action="highlight"]').click();
            await page.locator('.cet6-submit').click();
            await page.getByText('练习记录已保存。').waitFor();
            assert.equal(await page.locator('.cet6-review-summary').count(), 1);
            assert.equal(await page.locator('.cet6-answer-table tbody tr').count(), exam.questions.length);
            assert.match(await page.locator('.cet6-score').textContent(), new RegExp(`1 / ${exam.questions.length}`));
            const first = page.locator('.cet6-question').nth(0);
            const second = page.locator('.cet6-question').nth(1);
            assert.ok(await first.locator('.cet6-option-correct input').getAttribute('value') === expected);
            assert.ok(await second.locator('.cet6-option-wrong input').getAttribute('value') === wrong);
            assert.equal(await page.locator('.cet6-result').count(), exam.questions.length);
            assert.ok((await first.locator('.cet6-explanation').textContent()).includes(exam.questions[0].explanation.split('\n')[0]));
            assert.match(await page.locator('.cet6-answer-table tbody tr').nth(2).textContent(), /未作答/);
            const key = exam.questions[1].id;
            await page.locator(`[data-review-question="${key}"]`).click();
            assert.ok((await second.getAttribute('class')).includes('cet6-review-focus'));
            await first.getByRole('button', { name: /定位原文/ }).first().click();
            assert.match(await page.locator('.cet6-locator-status').textContent(), new RegExp('第 ' + exam.questions[0].id + ' 题'));
            assert.equal(await page.evaluate(() => CSS.highlights.has('cet6-locator')), true);
            assert.equal(await page.locator('.cet6-passage mark.cet6-highlight').count(), 1);
            assert.equal(await page.locator('.cet6-passage').textContent(), original);
            const locatorText = await page.evaluate(() => Array.from(CSS.highlights.get('cet6-locator'))[0].toString());
            assert.ok(locatorText.length > 15);
            assert.ok(exam.passageParagraphs.find(p => p.id === exam.questions[0].locators[0].paragraphId).text.includes(locatorText));
            const records = await page.evaluate(() => AppData.practice.list());
            const record = records.find(r => r.examId === 'cet6-' + exam.id);
            assert.ok(record);
            if (output && kind === 'section-c-1') {
                await page.locator('.cet6-review-summary').scrollIntoViewIfNeeded();
                await page.screenshot({ path: path.join(output, mode + '-desktop-review.png') });
                await first.locator('.cet6-explanation').scrollIntoViewIfNeeded();
                await page.screenshot({ path: path.join(output, mode + '-desktop-explanation.png') });
            }
            await page.reload(); await ready(page);
            // Re-enter via the existing Practice Records UI, including its full-record load.
            await navigate(page, 'practice');
            const row = page.locator(`#history-list [data-record-id="${record.id}"]`);
            await row.locator('[data-record-action="details"]').click();
            await page.waitForSelector('#practice-record-modal.show');
            await page.locator('#practice-record-modal .record-summary-replay-trigger').click();
            await page.waitForSelector('#cet6-view.active .cet6-review-summary');
            assert.match(await page.locator('.cet6-score').textContent(), new RegExp(`1 / ${exam.questions.length}`));
            assert.equal(await page.locator('.cet6-question').first().locator('input:checked').inputValue(), expected);
            assert.equal(await page.locator('.cet6-question input:not(:disabled)').count(), 0);
            assert.equal(await page.locator('.cet6-timer').count(), 0);
            assert.equal(await page.locator('.cet6-question').nth(1).locator('input:checked').inputValue(), wrong);
            const after = await page.evaluate(() => AppData.practice.list());
            assert.equal(after.length, records.length, 'replay must not create another attempt');
            assert.equal(after.find(r => r.id === record.id).duration, record.duration);
            console.log('PASS', mode, kind, 'source passage, comparison, explanations, locators, history replay');
        }
        // Historical answers are authoritative, even if the current bank key changes.
        const historicalAnswer = await page.evaluate(async () => {
            const record = (await AppData.practice.list()).find(r => r.examId.endsWith('section-c-1'));
            const exam = CET6_BANK.exams.find(e => 'cet6-' + e.id === record.examId);
            exam.questions[0].answer = exam.questions[0].options.find(o => o.value !== exam.questions[0].answer).value;
            await window.app.openPracticeRecordReplay(record);
            return record.answerComparison[exam.questions[0].id].correctAnswer;
        });
        assert.match(await page.locator('.cet6-question .cet6-result').first().textContent(), /正确/);
        assert.equal(await page.locator('.cet6-question').first().locator('.cet6-option-correct input').inputValue(), historicalAnswer);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.locator('.cet6-review-summary').scrollIntoViewIfNeeded();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await page.locator('.cet6-question').first().getByRole('button', { name: /定位原文/ }).first().click();
        assert.equal(await page.evaluate(() => CSS.highlights.has('cet6-locator')), true);
        if (output) await page.screenshot({ path: path.join(output, mode + '-mobile-locator.png') });
        await page.getByRole('button', { name: /返回第 .* 题/ }).click();
        assert.ok((await page.locator('.cet6-question').first().getAttribute('class')).includes('cet6-review-focus'));
        await page.getByRole('button', { name: '← 返回题目列表' }).click();
        assert.equal(await page.evaluate(() => CSS.highlights.has('cet6-locator')), false);
        assert.equal(await page.locator('.cet6-review-summary').count(), 0);
        await page.evaluate(() => {
            CET6_BANK.exams.push({ id: 'review-edge', title: '复盘边界测试', section: 'reading', year: 2020,
                passage: 'Repeated paragraph.\n\nRepeated paragraph.',
                passageParagraphs: [{ id: 'p-1', label: 'P1', text: 'Repeated paragraph.' }, { id: 'p-2', label: 'P2', text: 'Repeated paragraph.' }],
                questions: [{ prompt: 'Implicit question number', answer: 'A', options: [{ value: 'A', text: 'Correct' }, { value: 'B', text: 'Wrong' }],
                    locators: [{ paragraphId: 'p-2', quote: '' }] },
                { prompt: 'Second implicit number', answer: 'B', options: [{ value: 'A', text: 'Wrong' }, { value: 'B', text: 'Correct' }] }] });
            CET6View.openExam('cet6-review-edge');
        });
        await page.locator('.cet6-question').first().locator('input[value="A"]').check();
        await page.locator('.cet6-submit').click();
        await page.getByText('练习记录已保存。').waitFor();
        assert.match(await page.locator('.cet6-review-summary').textContent(), /未作答 1 题/);
        await page.getByRole('button', { name: '定位原文 · P2', exact: true }).click();
        assert.equal(await page.evaluate(() => {
            const range = Array.from(CSS.highlights.get('cet6-locator'))[0];
            const before = document.createRange(); before.selectNodeContents(document.querySelector('.cet6-passage'));
            before.setEnd(range.startContainer, range.startOffset);
            return before.toString().endsWith('P2\n');
        }), true, 'identical paragraphs must use their source paragraph IDs');
        const beforeIncomplete = await page.evaluate(async () => {
            const count = (await AppData.practice.list()).length;
            CET6_BANK.exams.find(e => e.id === 'review-edge').questions[1].answer = '';
            CET6View.openExam('cet6-review-edge'); return count;
        });
        await page.locator('.cet6-submit').click();
        assert.match(await page.locator('.cet6-results').textContent(), /暂不判分/);
        assert.match(await page.locator('.cet6-result').nth(1).textContent(), /参考答案：暂无/);
        assert.equal(await page.evaluate(async () => (await AppData.practice.list()).length), beforeIncomplete);
        console.log('PASS', mode, 'implicit IDs, repeated paragraphs, incomplete answer guard');
        assert.deepEqual(errors, []);
        await context.close();
    }
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}

