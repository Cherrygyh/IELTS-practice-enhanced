#!/usr/bin/env python3
"""Match optional independent explanations against CET-6 source options and keys."""
import concurrent.futures
import html
import json
import re
import shutil
import unicodedata
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
BANK = ROOT / 'CET6Practice'
bank_path = BANK / 'bank.js'
contents = bank_path.read_text()
data = json.loads(contents.removeprefix('window.CET6_BANK = ').removesuffix(';\n'))


def text(s):
    return ' '.join(html.unescape(re.sub(r'<[^>]+>', '', s)).split())


def norm(s):
    return ''.join(c.casefold() for c in unicodedata.normalize('NFKC', s) if c.isalnum())


def download(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=40) as response:
        return response.read().decode('utf-8')


def extract(page):
    markers = list(re.finditer(r'<div id="q-(\d+)" class="lqp-unit"', page))
    found = {}
    for i, m in enumerate(markers):
        no = int(m.group(1))
        if not 1 <= no <= 25 or no in found:
            continue
        block = page[m.end():markers[i + 1].start() if i + 1 < len(markers) else m.end() + 25000]
        opts = re.findall(r'<span data-pdh-letter="([A-D])">(.*?)</span>', block, re.S)
        ans = re.search(r'<strong class="rp-ans"[^>]*>\s*([A-D])\s*</strong>', block)
        stem = re.search(r'<p class="rp-stem-en"[^>]*>(.*?)</p>', block, re.S)
        evidence = re.search(r'<p class="rp-locate-en"[^>]*>(.*?)</p>', block, re.S)
        analysis = re.search(r'<p class="rp-text"[^>]*>(.*?)</p>', block, re.S)
        if [x[0] for x in opts] != list('ABCD') or not ans:
            continue
        found[no] = {'options': [text(x[1]) for x in opts], 'answer': ans.group(1),
                     'prompt': text(stem.group(1)) if stem else '',
                     'evidence': text(evidence.group(1)) if evidence else '',
                     'analysis': text(analysis.group(1)) if analysis else ''}
    return found


def verify(exam, page):
    found = extract(page)
    matched = 0
    for q in exam['questions']:
        q2 = found.get(int(q['id']))
        if not q2 or q['answer'] != q2['answer']:
            continue
        if [norm(x['text']) for x in q['options']] != [norm(x) for x in q2['options']]:
            continue
        if q2['prompt']:
            q['prompt'] = q2['prompt']
        parts = []
        if q2['evidence']:
            parts.append('原文定位：' + q2['evidence'])
        if q2['analysis']:
            parts.append('解析：' + q2['analysis'])
        if parts:
            q['explanation'] = '\n'.join(parts)
            matched += 1
    return matched


def work(exam):
    m = re.fullmatch(r'cet6-(\d{4})-(\d{2})-set(\d)-listening', exam['id'])
    if not m:
        return exam['id'], 0, None, '无法确定来源页面'
    year, month, number = m.groups()
    url = f'https://english-exam.lazynote.cn/cet6/sections/listening/{year}-{month}-{number}/'
    try:
        count = verify(exam, download(url))
        if count:
            exam['explanationSource'] = url
        return exam['id'], count, url, None
    except Exception as e:
        return exam['id'], 0, url, str(e)


print('Checking independent question explanations...', flush=True)
results = []
with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
    futures = [pool.submit(work, exam) for exam in data['exams']]
    for i, future in enumerate(concurrent.futures.as_completed(futures), 1):
        results.append(future.result())
        print(f'Checked {i}/{len(futures)}', flush=True)

# 2026 first listening paper: independent references match all 25 answer letters,
# and the two independently hosted MP3 files have identical SHA-256 digests.
page = Path('/tmp/cet6-nju2026-1.html').read_text()
start = page.index('<section class="part" id="listening">')
end = page.index('</section>', start)
listening = page[start:end]
markers = list(re.finditer(r'<div class="q" data-no="(\d+)" data-ans="([A-D])">', listening))
expected = list('BCADACBAAD CDBDAACBBCDDBAC'.replace(' ', ''))
questions = []
assert len(markers) == 25 and len(expected) == 25
for i, m in enumerate(markers):
    assert int(m.group(1)) == i + 1 and m.group(2) == expected[i]
    block = listening[m.end():markers[i + 1].start() if i + 1 < len(markers) else len(listening)]
    labels = re.findall(r'<label class="opt" data-key="([A-D])">.*?<span class="otext">(.*?)</span>', block, re.S)
    assert [a for a, b in labels] == list('ABCD') and all(text(b) for a, b in labels)
    # The page appends the next section's directions to these two D options.
    if i + 1 in (8, 15):
        section = 'B' if i + 1 == 8 else 'C'
        prefix, separator, _ = text(labels[3][1]).partition(f' Section {section} Directions:')
        assert separator and prefix
        labels[3] = ('D', prefix)
    questions.append({'id': str(i + 1), 'prompt': f'第 {i + 1} 题（问题请听录音）',
                      'options': [{'value': a, 'text': text(b)} for a, b in labels], 'answer': m.group(2)})
exam = {'id': 'cet6-2026-06-set1-listening', 'title': '2026年6月六级听力 第1套',
        'year': 2026, 'section': 'listening', 'audio': 'CET6Practice/audio/CET6_2026.06_set1_listening.mp3',
        'source': 'https://eol.nju.edu.cn/cet6/papers/202606-1.html', 'questions': questions}
lazy = Path('/tmp/cet6-lazy-202606-1.html').read_text()
count = verify(exam, lazy)
assert count == 25, f'2026 full question/answer cross-check failed: {count}/25'
transcript = [text(re.sub(r'<span class="exam-pno[^>]*>.*?</span>', '', x, flags=re.S))
              for x in re.findall(r'<p\b[^>]*class="lt-en"[^>]*>(.*?)</p>', lazy, re.S)]
assert len(transcript) >= 10
exam['transcript'] = '\n\n'.join(transcript)
exam['explanationSource'] = 'https://english-exam.lazynote.cn/cet6/sections/listening/2026-06-1/'
shutil.copy2('/tmp/cet6-202606-nju.mp3', ROOT / exam['audio'])
data['exams'].append(exam)
data['exams'].sort(key=lambda x: x['id'])
bank_path.write_text('window.CET6_BANK = ' + json.dumps(data, ensure_ascii=False) + ';\n')
report_path = BANK / 'source-report.json'
report = json.loads(report_path.read_text())
report['listeningSets'] = len(data['exams'])
report['explanationCrossCheck'] = {'site': 'https://english-exam.lazynote.cn/',
                                   'matchedQuestions': sum(x[1] for x in results) + count,
                                   'criterion': '题号、全部四个选项文字和正确答案与题库一致才使用该题解析',
                                   'results': sorted(results)}
report['added2026'] = {'source': exam['source'], 'independentAnswers': 'https://sjds.net/846317.html',
                       'independentAudio': 'https://www.eduaah.com/2026/10/939/',
                       'audioSha256': '408b12bf018af7053270b270d51267e901f17a7ea8d5b87f528d733352b8b4bd',
                       'answersMatched': 25, 'explanationsMatched': count}
report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
print(json.dumps({'listeningSets': len(data['exams']), 'matchedExplanations': sum(x[1] for x in results) + count}, ensure_ascii=False), flush=True)
