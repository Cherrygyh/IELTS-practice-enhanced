#!/usr/bin/env python3
"""Import and validate the local CET-6 listening source archive."""
import concurrent.futures
import hashlib
import json
import re
import time
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[4]
BANK = ROOT / 'CET6Practice'
ARCHIVE = Path('/tmp/cet6-zenodo.zip')
SOURCE = 'https://github.com/Ysoseri1224/CET-6-Listening-10-Years-Resources-and-Analysis'
MEDIA = 'https://media.githubusercontent.com/media/Ysoseri1224/CET-6-Listening-10-Years-Resources-and-Analysis/v1.0.0/'


def parse_questions(stem, answer):
    markers = list(re.finditer(r'(?m)^\s*(\d{1,2})\.\s*', stem))
    if [int(x.group(1)) for x in markers] != list(range(1, 26)):
        raise ValueError('题号不是唯一的 1–25')
    answers = re.findall(r'(?m)^\s*(\d{1,2})\.\s*([A-D])\s*$', answer)
    if [int(x[0]) for x in answers] != list(range(1, 26)):
        raise ValueError(f'答案缺失或重复（找到 {len(answers)} 题）')
    questions = []
    for i, marker in enumerate(markers):
        block = stem[marker.end():markers[i + 1].start() if i + 1 < len(markers) else len(stem)]
        options = list(re.finditer(r'(?m)^\s*([A-D])\)\s*', block))
        if [x.group(1) for x in options] != list('ABCD'):
            raise ValueError(f'第 {i + 1} 题选项缺失或重复')
        parsed = []
        for j, option in enumerate(options):
            text = ' '.join(block[option.end():options[j + 1].start() if j + 1 < 4 else len(block)].split())
            if not text:
                raise ValueError(f'第 {i + 1} 题选项为空')
            parsed.append({'value': option.group(1), 'text': text})
        questions.append({'id': str(i + 1), 'prompt': f'第 {i + 1} 题（问题请听录音）',
                          'options': parsed, 'answer': answers[i][1]})
    return questions


def main():
    BANK.mkdir(parents=True, exist_ok=True)
    audio_dir = BANK / 'audio'
    audio_dir.mkdir(exist_ok=True)
    candidates, skipped = [], []
    with zipfile.ZipFile(ARCHIVE) as archive:
        names = archive.namelist()
        for stem_path in (x for x in names if x.endswith('_q_stem.txt')):
            filename = PurePosixPath(stem_path).name
            match = re.search(r'(\d{4})\.(\d{2})(?:_set(\d))?_q_stem', filename, re.I)
            if not match:
                skipped.append({'file': filename, 'reason': '无法确定考次和套次'})
                continue
            year, month, set_no = match.groups()
            set_no = set_no or '1'
            try:
                questions = parse_questions(archive.read(stem_path).decode('utf-8-sig'),
                                            archive.read(stem_path.replace('_q_stem.txt', '_q_answer.txt')).decode('utf-8-sig'))
            except (ValueError, KeyError) as e:
                skipped.append({'file': filename, 'reason': str(e)})
                continue
            folder = PurePosixPath(stem_path).parent
            local = [x for x in names if PurePosixPath(x).parent == folder]
            key = rf'{year}\.{month}_set{set_no}'
            audio = [x for x in local if re.search(key + r'_listening\.(mp3|m4a)$', x, re.I)]
            transcript = [x for x in local if re.search(key + r'_transcript\.(md|lrc|txt)$', x, re.I)]
            if len(audio) != 1 or len(transcript) != 1:
                skipped.append({'file': filename, 'reason': '未找到唯一匹配的同套音频和原文'})
                continue
            pointer = archive.read(audio[0]).decode('ascii')
            digest = re.search(r'oid sha256:([a-f0-9]{64})', pointer)
            size = re.search(r'(?m)^size (\d+)$', pointer)
            if not digest or not size:
                skipped.append({'file': filename, 'reason': '音频校验信息缺失'})
                continue
            remote = '/'.join(PurePosixPath(audio[0]).parts[1:])
            dest = audio_dir / PurePosixPath(audio[0]).name
            entry = {'id': f'cet6-{year}-{month}-set{set_no}-listening',
                     'title': f'{year}年{int(month)}月六级听力 第{set_no}套',
                     'year': int(year), 'section': 'listening',
                     'audio': f'CET6Practice/audio/{dest.name}',
                     'transcript': archive.read(transcript[0]).decode('utf-8-sig'),
                     'source': SOURCE, 'questions': questions}
            candidates.append((entry, remote, dest, digest.group(1), int(size.group(1))))

    def download(item):
        entry, remote, dest, digest, size = item
        def valid():
            return dest.exists() and dest.stat().st_size == size and hashlib.sha256(dest.read_bytes()).hexdigest() == digest
        if valid():
            return entry, None
        url = MEDIA + urllib.parse.quote(remote, safe='/')
        temp = dest.with_suffix(dest.suffix + '.part')
        for attempt in range(3):
            try:
                with urllib.request.urlopen(url, timeout=60) as response, temp.open('wb') as out:
                    while chunk := response.read(1024 * 1024):
                        out.write(chunk)
                if temp.stat().st_size != size or hashlib.sha256(temp.read_bytes()).hexdigest() != digest:
                    raise ValueError('音频文件校验不匹配')
                temp.replace(dest)
                return entry, None
            except Exception as error:
                temp.unlink(missing_ok=True)
                if attempt == 2:
                    return None, {'file': remote, 'reason': str(error)}
                time.sleep(1 + attempt)

    imported = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        futures = [pool.submit(download, item) for item in candidates]
        for i, future in enumerate(concurrent.futures.as_completed(futures), 1):
            entry, error = future.result()
            if entry:
                imported.append(entry)
            else:
                skipped.append(error)
            print(f'已核验音频 {i}/{len(candidates)}，成功 {len(imported)}', flush=True)
    imported.sort(key=lambda x: x['id'])
    (BANK / 'bank.js').write_text('window.CET6_BANK = ' + json.dumps({'version': 1, 'exams': imported}, ensure_ascii=False) + ';\n')
    report = {'source': SOURCE, 'archive': 'https://zenodo.org/records/20474009',
              'archiveSha256': hashlib.sha256(ARCHIVE.read_bytes()).hexdigest(),
              'sourceLicenseClaim': 'CC BY 4.0（资料整理者声明；原真题及第三方材料权利归其权利人）',
              'listeningSets': len(imported), 'questionsPerSet': 25,
              'note': '答案来自来源答案表；来源未提供逐题解析，未生成或虚构解析。', 'skipped': skipped}
    (BANK / 'source-report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps({'imported': len(imported), 'skipped': len(skipped)}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
