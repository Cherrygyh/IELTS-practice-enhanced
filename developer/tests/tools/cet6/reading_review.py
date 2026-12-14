#!/usr/bin/env python3
"""Refresh the existing local reading passages and source-backed review anchors."""
import concurrent.futures
import json
from reading_translation import ROOT, get_one


def refresh(exam):
    date, kind = exam['id'].removeprefix('cet6-').split('-part', 1)
    fresh, error = get_one(date, 'part' + kind)
    if error:
        return exam, {'id': exam['id'], 'error': str(error)}
    # A new source answer must never silently change an existing local key.
    fields = ('id', 'prompt', 'options', 'answer')
    old_questions = [{k: q[k] for k in fields} for q in exam['questions']]
    new_questions = [{k: q[k] for k in fields} for q in fresh['questions']]
    if old_questions != new_questions:
        return exam, {'id': exam['id'], 'error': 'source questions or answers changed'}
    exam['passage'] = fresh['passage']
    exam['passageParagraphs'] = fresh['passageParagraphs']
    if fresh.get('passageTitle'):
        exam['passageTitle'] = fresh['passageTitle']
    for old, new in zip(exam['questions'], fresh['questions']):
        old['locators'] = new['locators']
    return exam, None


def main():
    folder = ROOT / 'CET6Practice'
    path = folder / 'reading-translation.json'
    records = json.loads(path.read_text())
    reading = [e for e in records if e['section'] == 'reading']
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(refresh, reading))
    errors = [error for _, error in results if error]
    if errors:
        raise RuntimeError(json.dumps(errors, ensure_ascii=False))
    replacements = {exam['id']: exam for exam, _ in results}
    bank_path = folder / 'bank.js'
    bank = json.loads(bank_path.read_text().removeprefix('window.CET6_BANK = ').removesuffix(';\n'))
    bank['exams'] = [replacements.get(e['id'], e) for e in bank['exams']]
    path.write_text(json.dumps(records, ensure_ascii=False, indent=2) + '\n')
    bank_path.write_text('window.CET6_BANK = ' + json.dumps(bank, ensure_ascii=False) + ';\n')
    report = {'readingUnits': len(reading), 'paragraphs': sum(len(e['passageParagraphs']) for e in reading),
              'questions': sum(len(e['questions']) for e in reading),
              'withLocators': sum(bool(q['locators']) for e in reading for q in e['questions']),
              'sources': [e['source'] for e in reading]}
    (folder / 'reading-review-report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps({k: v for k, v in report.items() if k != 'sources'}))


if __name__ == '__main__':
    main()
