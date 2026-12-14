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

async function selectText(page, text, occurrence = 0, selector = '.cet6-context .cet6-passage') {
    await page.evaluate(({ text, occurrence, selector }) => {
        const passage = document.querySelector(selector);
        const walker = document.createTreeWalker(passage, NodeFilter.SHOW_TEXT);
        const nodes = []; let node;
        while ((node = walker.nextNode())) nodes.push(node);
        const all = nodes.map(item => item.data).join('');
        let start = -1;
        for (let i = 0; i <= occurrence; i++) start = all.indexOf(text, start + 1);
        if (start < 0) throw new Error('Text not found: ' + text);
        const end = start + text.length;
        let offset = 0, startNode, endNode, startOffset, endOffset;
        for (const item of nodes) {
            const next = offset + item.data.length;
            if (!startNode && start >= offset && start < next) { startNode = item; startOffset = start - offset; }
            if (end > offset && end <= next) { endNode = item; endOffset = end - offset; break; }
            offset = next;
        }
        const range = document.createRange();
        range.setStart(startNode, startOffset); range.setEnd(endNode, endOffset);
        const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
        passage.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
        passage.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    }, { text, occurrence, selector });
}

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
            await CET6View.ensureBankLoaded();
            const questions = [
                { id: '26', prompt: 'Question one', options: [{ value: 'A', text: 'First' }, { value: 'B', text: 'Second' }], answer: 'A' },
                { id: '27', prompt: 'Question two', options: [{ value: 'A', text: 'First' }, { value: 'B', text: 'Second' }], answer: 'B' }
            ];
            CET6_BANK.exams.unshift(
                { id: 'test-highlight-a', title: '高亮测试 A', year: 2020, section: 'reading', passage: 'First learning passage. A complete sentence contains repeated words for selection.\n\nA second learning paragraph ends here.', questions },
                { id: 'test-highlight-b', title: '高亮测试 B', year: 2020, section: 'reading', passage: 'A different learning passage.', questions }
            );
            CET6View.showList();
        });
        await page.locator('nav [data-view="cet6"]').evaluate(node => node.click());
        await page.waitForSelector('#cet6-view.active');
        await page.locator('.cet6-card').filter({ hasText: '高亮测试 A' }).locator('button').click();
        const passage = page.locator('.cet6-context .cet6-passage');
        const original = await passage.textContent();

        await passage.scrollIntoViewIfNeeded();
        const points = await passage.evaluate(node => {
            const text = node.firstChild, start = text.data.indexOf('learning'), range = document.createRange();
            range.setStart(text, start); range.setEnd(text, start + 1); const first = range.getBoundingClientRect();
            range.setStart(text, start + 'learning'.length - 1); range.setEnd(text, start + 'learning'.length); const last = range.getBoundingClientRect();
            return { x1: first.left + .2, y1: first.top + first.height / 2, x2: last.right - .2, y2: last.top + last.height / 2 };
        });
        await page.mouse.move(points.x1, points.y1);
        await page.mouse.down();
        await page.mouse.move(points.x2, points.y2, { steps: 12 });
        await page.mouse.up();
        assert.equal(await page.evaluate(() => window.getSelection().toString()), 'learning');
        await page.locator('.cet6-highlight-toolbar [data-action="highlight"]').click();
        assert.equal(await passage.locator('mark.cet6-highlight').count(), 1);
        assert.equal(await passage.locator('mark.cet6-highlight').first().textContent(), 'learning');

        await selectText(page, 'passage.');
        await page.locator('.cet6-highlight-toolbar [data-action="highlight"]').waitFor({ state: 'visible' });
        const toolbarButton = await page.locator('.cet6-highlight-toolbar [data-action="highlight"]').boundingBox();
        await page.mouse.move(toolbarButton.x + toolbarButton.width / 2, toolbarButton.y + toolbarButton.height / 2);
        await page.mouse.down();
        await page.mouse.move(10, 10);
        await page.mouse.up();
        await selectText(page, 'First learning passage.');
        await page.locator('.cet6-highlight-toolbar [data-action="highlight"]').click();
        assert.equal(await passage.locator('mark.cet6-highlight').count(), 1, 'overlapping ranges merge');
        assert.equal(await passage.locator('mark.cet6-highlight').first().textContent(), 'First learning passage.');
        await selectText(page, 'A complete sentence contains repeated words for selection.');
        await page.locator('.cet6-highlight-toolbar [data-action="highlight"]').click();
        assert.equal(await passage.locator('mark.cet6-highlight').count(), 2);
        await selectText(page, 'learning', 1);
        await page.locator('.cet6-highlight-toolbar [data-action="highlight"]').click();
        assert.equal(await passage.locator('mark.cet6-highlight').count(), 3, 'repeated words use their actual position');
        assert.equal(await passage.textContent(), original, 'highlighting must not alter article text');

        await passage.locator('mark.cet6-highlight').first().click();
        await page.locator('.cet6-highlight-toolbar [data-action="remove-highlight"]').click();
        assert.equal(await passage.locator('mark.cet6-highlight').count(), 2);
        assert.equal(await passage.textContent(), original);

        await selectText(page, 'Question one', 0, '.cet6-question legend');
        await page.locator('.cet6-highlight-toolbar [data-action="highlight"]').click();
        assert.equal(await page.locator('.cet6-question legend mark.cet6-highlight').textContent(), 'Question one');
        await selectText(page, 'First', 0, '.cet6-question .cet6-option-text');
        await page.locator('.cet6-highlight-toolbar [data-action="highlight"]').click();
        assert.equal(await page.locator('.cet6-question .cet6-option-text mark.cet6-highlight').textContent(), 'First');
        await page.locator('.cet6-question').first().locator('input[value="A"]').check();
        await page.locator('#cet6-practice form button[type="submit"]').click();
        assert.match(await page.locator('.cet6-score').textContent(), /1\s*\/\s*2/);
        await page.getByText('练习记录已保存。').waitFor();
        const records = await page.evaluate(() => AppData.practice.list());
        const record = records.find(row => row.examId === 'cet6-test-highlight-a');
        assert.equal(record.correctAnswers, 1); assert.equal(record.totalQuestions, 2);
        await selectText(page, 'First learning passage.');
        await page.locator('.cet6-highlight-toolbar [data-action="highlight"]').click();
        assert.equal(await passage.locator('mark.cet6-highlight').count(), 3, 'highlight still works after submission');
        const reviewMark = passage.locator('mark.cet6-highlight').filter({ hasText: 'First learning passage.' });
        await reviewMark.scrollIntoViewIfNeeded();
        const reviewPoints = await reviewMark.evaluate(mark => {
            const text = mark.firstChild, range = document.createRange();
            range.setStart(text, 0); range.setEnd(text, 1); const first = range.getBoundingClientRect();
            range.setStart(text, text.length - 1); range.setEnd(text, text.length); const last = range.getBoundingClientRect();
            return { x1: first.left + .2, y1: first.top + first.height / 2, x2: last.right - .2, y2: last.top + last.height / 2 };
        });
        await page.mouse.move(reviewPoints.x1, reviewPoints.y1); await page.mouse.down();
        await page.mouse.move(reviewPoints.x2, reviewPoints.y2, { steps: 12 }); await page.mouse.up();
        await page.locator('.cet6-highlight-toolbar [data-action="remove-highlight"]').click();
        assert.equal(await passage.locator('mark.cet6-highlight').count(), 2, 'review text can still be selected and unhighlighted');
        assert.equal(await page.locator('#review-highlight-dictionary-bubble:visible').count(), 0);

        await page.getByRole('button', { name: '← 返回题目列表' }).click();
        await page.locator('.cet6-card').filter({ hasText: '高亮测试 B' }).locator('button').click();
        assert.equal(await page.locator('.cet6-context mark.cet6-highlight').count(), 0, 'highlights do not leak into another article');
        await page.getByRole('button', { name: '← 返回题目列表' }).click();
        await page.locator('.cet6-card').filter({ hasText: '高亮测试 A' }).locator('button').click();
        assert.equal(await page.locator('.cet6-context mark.cet6-highlight').count(), 0, 'returning starts a fresh session');
        await page.reload({ waitUntil: 'load' });
        await page.waitForFunction(() => window.app?.isInitialized && window.AppData && window.CET6View, null, { timeout: 60000 });
        const persisted = await page.evaluate(() => AppData.practice.list());
        assert.equal(persisted.find(row => row.examId === 'cet6-test-highlight-a').correctAnswers, 1);
        await page.evaluate(async () => {
            await CET6View.ensureBankLoaded();
            CET6_BANK.exams.unshift({ id: 'test-highlight-a', title: '高亮测试 A', year: 2020, section: 'reading',
                passage: 'First learning passage.', questions: [{ id: '26', prompt: 'Question one',
                    options: [{ value: 'A', text: 'First' }, { value: 'B', text: 'Second' }], answer: 'A' }] });
            CET6View.showList();
            document.querySelector('nav [data-view="cet6"]').click();
        });
        await page.locator('.cet6-card').filter({ hasText: '高亮测试 A' }).locator('button').click();
        assert.equal(await page.locator('.cet6-context mark.cet6-highlight').count(), 0, 'refresh starts a fresh session');
        assert.deepEqual(errors, []);
        console.log(`${mode}: select, highlight, remove, isolation and grading passed`);
        await context.close();
    }
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await mobile.newPage();
    await page.goto(pathToFileURL(root + path.sep).href + 'index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => window.app?.isInitialized && window.CET6View && window.AppData, null, { timeout: 60000 });
    await page.evaluate(async () => { await AppData.ready; if (window.LicenseModal) await window.LicenseModal.accept(); document.querySelector('nav [data-view="cet6"]').click(); });
    await page.locator('.cet6-card button').first().click();
    const passage = page.locator('.cet6-context .cet6-passage');
    await passage.scrollIntoViewIfNeeded();
    const text = (await passage.textContent()).slice(0, 12);
    await selectText(page, text);
    await page.locator('.cet6-highlight-toolbar [data-action="highlight"]').tap();
    assert.equal(await passage.locator('mark.cet6-highlight').first().textContent(), text);
    await passage.locator('mark.cet6-highlight').first().tap();
    await page.locator('.cet6-highlight-toolbar [data-action="remove-highlight"]').tap();
    assert.equal(await passage.locator('mark.cet6-highlight').count(), 0);
    console.log('mobile: touch toolbar and removal passed');
    await mobile.close();
} finally { await browser.close(); server.close(); }
