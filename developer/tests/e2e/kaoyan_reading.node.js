import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = new URL(process.argv[2] || '../../../', import.meta.url);
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
const context = await browser.newContext({ viewport: { width: 1370, height: 890 } });
context.setDefaultTimeout(15000);
await context.addInitScript(() => { window.__IELTS_READING_PAGE_TEST_HOOKS__ = true; });
const errors = [];
context.on('page', p => p.on('pageerror', e => errors.push(e.message)));
const page = await context.newPage();
const filter = page.locator('[data-filter-id="kaoyan-reading"]');
const card = page.locator('.exam-item[data-exam-id="ky1-2026-1"]');
const records = () => page.evaluate(() => AppData.practice.list());
async function ready() {
    await page.waitForFunction(() => window.app?.isInitialized);
    await page.evaluate(async () => { await AppData.ready; await LicenseModal.accept(); });
}
async function launch(button) {
    const [paper] = await Promise.all([context.waitForEvent('page'), button.click()]);
    await paper.waitForSelector('#q1-anchor');
    return paper;
}
async function verifyEvidence(paper) {
    await paper.waitForSelector('.reading-question-explanation .question-jump-btn');
    assert.equal(await paper.locator('.reading-question-explanation').count(), 5);
    await paper.locator('#q5-anchor .question-jump-btn').click();
    await paper.waitForSelector('#left .reading-locator-highlight.is-review-jump-target[data-question-id="q5"]');
}
try {
    await page.goto(new URL('index.html', root).href);
    await ready();
    await page.click('nav [data-view="browse"]');
    await filter.click();
    await card.waitFor();
    const ids = await page.evaluate(async () => (await resolveActiveLibraryIndex())
        .filter(e => e.category === '考研英语一' && e.type === 'reading').map(e => e.id));
    assert.equal(new Set(ids).size, 102);
    const parts = page.locator('#kaoyan-part-filter');
    await parts.selectOption('a');
    await page.fill('#exam-search-input', '2026');
    await page.waitForFunction(() => document.querySelectorAll('#exam-list-container .exam-item').length === 4);
    assert.equal(await page.locator('.exam-item[data-exam-id^="ky1-2026-"]').count(), 4);
    const paper = await launch(card.locator('[data-action=start]'));
    await paper.waitForFunction(() => window.__IELTS_UNIFIED_READING_PAGE_TEST__?.getTestState().sessionReadySent);
    assert.equal(await paper.locator('.reading-locator-highlight,.reading-question-explanation').count(), 0);
    assert.deepEqual(await paper.locator('.q-item:visible').allTextContents(), ['21','22','23','24','25']);
    await paper.locator('[name=q1][value=C]').check();
    await paper.locator('[name=q2][value=A]').check();
    await paper.click('#submit-btn');
    await verifyEvidence(paper);
    assert.match(await paper.locator('.results-score-text').innerText(), /1 \/ 5 .*20%/);
    const [record] = await records();
    assert.deepEqual([record.examId, record.score, record.totalQuestions], ['ky1-2026-1', 1, 5]);
    await paper.close();

    const study = await launch(card.locator('[data-action=reading-memorize-select]'));
    await verifyEvidence(study);
    assert.deepEqual(await study.locator('.reading-answer-key-card__value').allTextContents(), ['C','D','A','B','B']);
    await study.close();
    assert.equal((await records()).length, 1);

    const selectPart = async (part) => {
        await parts.selectOption(part);
        const selected = page.locator('.exam-item[data-exam-id="ky1-2026-' + part + '"]');
        await selected.waitFor();
        assert.equal(await page.locator('#exam-list-container .exam-item').count(), 1);
        return selected;
    };
    const partB = await selectPart('b');
    const order = await launch(partB.locator('[data-action=start]'));
    await order.waitForFunction(() => window.__IELTS_UNIFIED_READING_PAGE_TEST__?.getTestState().sessionReadySent);
    assert.deepEqual(await order.locator('.q-item:visible').allTextContents(), ['41','42','43','44','45']);
    assert.deepEqual(await order.locator('input[name=q1]').evaluateAll(nodes => nodes.map(n => n.value)), ['A','B','D','E','G']);
    await order.locator('[name=q1][value=B]').check();
    await order.locator('[name=q2][value=A]').check();
    await order.click('#submit-btn');
    await verifyEvidence(order);
    assert.match(await order.locator('.results-score-text').innerText(), /1 \/ 5 .*20%/);
    await order.close();

    const partC = await selectPart('c');
    const translation = await launch(partC.locator('[data-action=start]'));
    await translation.waitForFunction(() => window.__IELTS_UNIFIED_READING_PAGE_TEST__?.getTestState().sessionReadySent);
    assert.deepEqual(await translation.locator('.q-item:visible').allTextContents(), ['46','47','48','49','50']);
    assert.equal(await translation.locator('#left u').count(), 5);
    assert.equal(await translation.locator('.reading-question-explanation, .reading-answer-key-card').count(), 0);
    const wording = '另一种合理的译法，包含 / 和 <test>。';
    await translation.fill('textarea[name=q1]', '科学素养的定义随时间改变。');
    await translation.fill('textarea[name=q2]', wording);
    await translation.click('#submit-btn');
    const dialog = translation.locator('.translation-review[open]');
    await dialog.waitFor();
    assert.equal(await dialog.locator('.reference').count(), 5);
    assert.equal(await dialog.locator('test').count(), 0);
    await dialog.locator('button[type=button]').click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal((await records()).length, 2);
    assert.equal(await translation.locator('textarea[name=q2]').inputValue(), wording);
    await translation.click('#submit-btn');
    await dialog.locator('select[name=q1]').selectOption('2');
    await dialog.locator('button[type=submit]').click();
    assert.equal(await dialog.locator('select:invalid').count(), 1);
    await dialog.locator('select[name=q2]').selectOption('1');
    assert.equal(await dialog.locator('select:disabled').count(), 3);
    await dialog.locator('button[type=submit]').click();
    await verifyEvidence(translation);
    assert.match(await translation.locator('.results-score-text').innerText(), /自评得分 3 \/ 10 .*30%/);
    assert.equal(await translation.locator('.q-item.partial').innerText(), '47');
    const saved = (await records()).find(row => row.examId === 'ky1-2026-c');
    assert.deepEqual([saved.score, saved.totalQuestions, saved.answers.q2], [3, 10, wording]);
    await translation.close();

    const reference = await launch(partC.locator('[data-action=reading-memorize-select]'));
    await verifyEvidence(reference);
    assert.equal(await reference.locator('.reading-answer-key-card__value').count(), 5);
    await reference.close();
    assert.equal((await records()).length, 3);

    await page.reload();
    await ready();
    await page.click('nav [data-view=practice]');
    await page.locator('#history-list [data-record-id="' + saved.id + '"] [data-record-action=details]').click();
    const modal = page.locator('#practice-record-modal.show');
    await modal.waitFor();
    assert.equal(await modal.locator('.unanswered-count').innerText(), '3');
    assert.deepEqual(await modal.locator('.question-num').allTextContents(), ['46','47','48','49','50']);
    assert.deepEqual(await modal.locator('.result-icon').allTextContents(), ['2/2','1/2','0/2','0/2','0/2']);
    const translationReplay = await launch(modal.locator('.record-summary-replay-trigger'));
    await verifyEvidence(translationReplay);
    assert.match(await translationReplay.locator('.results-score-text').innerText(), /自评得分 3 \/ 10/);
    assert.equal(await translationReplay.locator('textarea[name=q2]').inputValue(), wording);
    assert.equal(await translationReplay.locator('textarea[name=q3]').inputValue(), '');
    assert.equal(await translationReplay.locator('textarea[name=q2]').isDisabled(), true);
    await translationReplay.close();

    await page.reload();
    await ready();
    await page.click('nav [data-view=practice]');
    await page.locator('#history-list [data-record-id="' + record.id + '"] [data-record-action=details]').click();
    const replay = await launch(page.locator('#practice-record-modal.show .record-summary-replay-trigger'));
    await verifyEvidence(replay);
    assert.equal(await replay.locator('input[name=q2]:checked').inputValue(), 'A');
    assert.match(await replay.locator('.results-score-text').innerText(), /1 \/ 5/);
    await replay.close();
    await page.reload();
    await ready();
    await page.click('nav [data-view=more]');
    await page.click('[data-action=open-reading-memorize]');
    await page.waitForSelector('#reading-memorize-exit-btn:visible');
    await filter.click();
    await card.locator('[data-action=reading-memorize-select]').waitFor();
    await page.click('[data-filter-id="reading"]');
    await page.waitForSelector('.exam-item[data-exam-id^=p1-]');
    assert.equal(await page.locator('.exam-item[data-exam-id^=ky1-]').count(), 0);
    assert.equal((await records()).length, 3);
    assert.deepEqual(errors, []);
    console.log('PASS English I reading, search, grading, evidence, study and history replay', root.protocol);
} finally {
    await browser.close();
}
