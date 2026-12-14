#!/usr/bin/env python3
"""Extract CET-6 past-paper reading and translation from lazynote for local practice.

Requires beautifulsoup4. No generated data or materials are uploaded. Sections
without a complete passage, choices, source answer and explanation are excluded.
"""
import concurrent.futures
import json
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parents[4]
OUTPUT = ROOT / 'CET6Practice' / 'reading-translation.json'
REPORT = ROOT / 'CET6Practice' / 'reading-translation-coverage.json'
BASE = 'https://english-exam.lazynote.cn/cet6/sections/'
TYPES = ('part3-section-a', 'part3-section-b', 'part3-section-c-1', 'part3-section-c-2', 'part-iv')
REGULAR = [f'{year}-{month}' for year in range(2016, 2027) for month in ('06', '12') if not (year == 2020 and month == '06') and not (year == 2026 and month == '12')]
DEFERRED = ['2020-07', '2020-09', '2022-09', '2023-03']
DATES = [f'{date}-{number}' for date in sorted(REGULAR + DEFERRED) for number in (1, 2, 3)]

def txt(element):
    return element.get_text(' ', strip=True) if element else ''

def paragraph_text(element):
    fragment = BeautifulSoup(str(element), 'html.parser')
    for el in fragment.select('.lt-zh, .exam-pno'):
        el.decompose()
    for slot in fragment.select('u'):
        number = txt(slot)
        if re.fullmatch(r'2[6-9]|3[0-5]', number):
            slot.replace_with(f'__({number})__')
    return txt(fragment)

def text_or_error(node, selector):
    result = txt(node.select_one(selector))
    if not result:
        raise ValueError(f'missing {selector}')
    return result

def get_one(date, kind):
    url = f'{BASE}{date}/{kind}/'
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 CET6 local learning'})
            with urllib.request.urlopen(req, timeout=25) as response:
                soup = BeautifulSoup(response.read(), 'html.parser')
            break
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return None, (date, kind, 'source absent')
            if attempt == 2:
                return None, (date, kind, f'HTTP {exc.code}')
        except Exception as exc:
            if attempt == 2:
                return None, (date, kind, str(exc))
        time.sleep(1 + attempt)
    try:
        year, month, number = date.split('-')
        label = f'{year}年{int(month)}月第{number}套'
        title = {'part3-section-a':'选词填空','part3-section-b':'长篇匹配','part3-section-c-1':'仔细阅读（一）','part3-section-c-2':'仔细阅读（二）','part-iv':'汉译英'}[kind]
        record = {'id':f'cet6-{date}-{kind}','title':f'{label} · {title}','year':int(year),'section':'translation' if kind == 'part-iv' else 'reading','source':url,'questions':[]}
        paper = soup.select_one('.exam-paper-surface')
        if not paper:
            raise ValueError('missing exam paper')
        if kind == 'part-iv':
            original = text_or_error(paper, '#stem')
            reference = text_or_error(soup, '#translation .tp-para')
            record['translation'] = {'prompt':original,'reference':reference}
            return record, None
        paras = paper.select('[id^="p-"]')
        if not paras:
            raise ValueError('missing passage paragraphs')
        passage = '\n\n'.join(paragraph_text(node) for node in paras)
        if len(passage) < 100:
            raise ValueError('passage too short')
        record['passage'] = passage
        if kind == 'part3-section-b':
            title_node = paras[0].find_previous_sibling('div')
            if title_node and txt(title_node):
                record['passageTitle'] = txt(title_node)
        record['passageParagraphs'] = []
        for index, node in enumerate(paras):
            letter = node.select_one('[data-pdh-letter]') if kind == 'part3-section-b' else None
            label = letter['data-pdh-letter'] if letter else f'P{index + 1}'
            text = paragraph_text(node)
            if letter:
                text = re.sub(r'^[A-Z]\)\s*', '', text)
            record['passageParagraphs'].append({'id': node['id'], 'label': label, 'text': text})
        if kind == 'part3-section-a':
            options=[]
            for row in paper.select('.exam-c-block .flex'):
                spans = row.find_all('span', recursive=False)
                if len(spans) == 2 and re.fullmatch(r'[A-O]\)',txt(spans[0])):
                    options.append({'value':txt(spans[0])[0], 'text':txt(spans[1])})
            if len(options) != 15 or {o['value'] for o in options} != set('ABCDEFGHIJKLMNO'):
                raise ValueError('incomplete word bank')
            units = soup.select('.rp-unit[id^="q-"]')
            expected = list(range(26,36))
        elif kind == 'part3-section-b':
            options=[]
            for p in paras:
                e=p.select_one('[data-pdh-letter]')
                if e:
                    options.append({'value':e['data-pdh-letter'],'text':f"段落 {e['data-pdh-letter']}"})
            units = soup.select('.lqp-unit[id^="q-"]')
            expected = list(range(36,46))
        else:
            units = soup.select('.lqp-unit[id^="q-"]')
            expected = list(range(46,51)) if kind.endswith('-1') else list(range(51,56))
        if [int(x['id'][2:]) for x in units] != expected:
            raise ValueError('question numbers incomplete')
        for unit in units:
            num = unit['id'][2:]
            answer_text = text_or_error(unit, '.rp-ans')
            match = re.match(r'^([A-Z])(?:\)|\b)', answer_text)
            if not match:
                raise ValueError(f'{num}: invalid answer {answer_text!r}')
            answer = match.group(1)
            if kind == 'part3-section-a':
                prompt = re.sub(r'^\d+\.\s*','',text_or_error(unit,'.rp-cloze-stem'))
                opts=options
            elif kind == 'part3-section-b':
                prompt=text_or_error(unit,'[data-pdh-stem]');opts=options
            else:
                prompt=text_or_error(unit,'[data-pdh-stem]')
                opts=[{'value':o['data-pdh-letter'],'text':txt(o)} for o in unit.select('.lqp-paper [data-pdh-letter]')]
            if not opts or len({o['value'] for o in opts})!=len(opts) or answer not in {o['value'] for o in opts}:
                raise ValueError(f'{num}: options missing or answer absent')
            if kind.startswith('part3-section-c') and (len(opts)!=4 or {o['value'] for o in opts}!=set('ABCD')):
                raise ValueError(f'{num}: incomplete options')
            explanation='\n'.join(txt(row) for row in unit.select('.rp-row:not(.rp-row--answer)') if txt(row))
            if not explanation:
                raise ValueError(f'{num}: missing explanation')
            locators = []
            for link in unit.select('.rp-locate a[href^="#p-"]'):
                paragraph_id = link['href'][1:]
                if paragraph_id in {p['id'] for p in record['passageParagraphs']}:
                    locators.append({'paragraphId': paragraph_id, 'quote': txt(link.parent.select_one('.rp-locate-en'))})
            if kind == 'part3-section-a':
                locators = [{'paragraphId': p['id'], 'quote': prompt} for p in record['passageParagraphs'] if f'__({num})__' in p['text']]
            record['questions'].append({'id':num,'prompt':prompt,'options':opts,'answer':answer,'explanation':explanation,'locators':locators})
        return record, None
    except Exception as exc:
        return None, (date, kind, str(exc))

def main():
    jobs=[(date,kind) for date in DATES for kind in TYPES]
    records=[];errors=[]
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        for item,error in pool.map(lambda x:get_one(*x),jobs):
            if item: records.append(item)
            else: errors.append(error)
    OUTPUT.parent.mkdir(parents=True,exist_ok=True)
    OUTPUT.write_text(json.dumps(records,ensure_ascii=False,indent=2)+'\n')
    REPORT.write_text(json.dumps({'source':BASE,'dates':DATES,'records':len(records),'missing':errors},ensure_ascii=False,indent=2)+'\n')
    print(json.dumps({'records':len(records),'questions':sum(len(x['questions']) for x in records),'missing':len(errors),'report':str(REPORT)},ensure_ascii=False))

if __name__ == '__main__': main()
