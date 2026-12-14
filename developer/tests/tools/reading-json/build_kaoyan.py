"""Generate the local English I extension using the unified reading schemas."""
import json
import re
from html import escape
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3] / "assets" / "generated"
EXAMS, NOTES = ROOT / "reading-exams", ROOT / "reading-explanations"
CATEGORY = "考研英语一"


def register(folder, registry, payload):
    key = payload["examId"]
    data = json.dumps(payload, ensure_ascii=False, indent=2)
    (folder / f"{key}.js").write_text(
        f'globalThis.__READING_{registry}_DATA__.register("{key}", {data});\n',
        encoding="utf-8",
    )


def extend_manifest(folder, marker, entries):
    path = folder / "manifest.js"
    source = path.read_text(encoding="utf-8")
    start = source.index(marker) + len(marker)
    old, length = json.JSONDecoder().raw_decode(source[start:])
    merged = {k: v for k, v in old.items() if not k.startswith("ky1-")}
    merged.update(entries)
    path.write_text(source[:start] + json.dumps(merged, ensure_ascii=False, indent=2)
                    + source[start+length:], encoding="utf-8")


def render_part_b(row):
    options, order = row["options"], row["order"]
    letters = [k for k in options if k not in order]
    answers = {q["answer"] for q in row["questions"]}
    if len(answers) != 5 or not answers.issubset(letters):
        raise ValueError(f"{row['year']}: invalid Part B choices")
    if order:
        if [s for s in order if s.isdigit()] != list(map(str, range(41, 46))):
            raise ValueError("Incorrect order template")
        passage = [f"<strong>[{k}]</strong> {escape(v)}" for k, v in options.items()]
        chain = " → ".join(f"[{k}]" if k.isdigit() else k for k in order)
        lead = f"<h4>按上下文排列段落，已给出的字母位置固定。</h4><p><strong>{chain}</strong></p>"
        if len(letters) > 5:
            lead += "<p>有一个多余段落。</p>"
    else:
        passage = []
        for i, para in enumerate(row["passage"]):
            text = re.sub(r"{{(4[1-5])}}", r"<strong>[\1]</strong>", escape(para))
            if "\n" in text:
                heading, body = text.split("\n", 1)
                text = f"<strong>{heading}</strong><br>{body}"
            if row["kind"] == "人物观点匹配":
                name = row["questions"][i]["stem"]
                text = f"<strong>[{41+i}] {escape(name)}</strong><br>{text}"
            passage.append(text)
        lead = f"<h4>{row['kind']} · 请选择最符合原文的选项，有两项多余。</h4>"
        lead += "".join(f"<p><strong>{k}</strong>　{escape(v)}</p>" for k, v in options.items())
    return passage, lead, letters


def build(row, exams, explanations):
    year, part = row["year"], row["text"]
    key = f"ky1-{year}-{part}"
    translation = part == "c"
    part_a = isinstance(part, int)
    label = f"Text {part}" if part_a else f"Part {part.upper()}"
    title = f"{year} 考研英语一 · {label} · " + ("" if part_a else row["kind"] + " · ") + row["title"]
    start = 21 + (part - 1) * 5 if part_a else (46 if translation else 41)
    questions, paragraphs = row["questions"], row["passage"]
    if key in exams or not paragraphs or [q["number"] for q in questions] != list(range(start, start+5)):
        raise ValueError(f"{key}: invalid passage or question range")
    if translation:
        if re.findall(r"<u>(.*?)</u>", " ".join(paragraphs)) != [q["evidence"] for q in questions]:
            raise ValueError(f"{key}: translation targets do not match underlined text")
        numbers = iter(range(46, 51))

        def underline(match):
            return f"<strong>[{next(numbers)}]</strong> <u>{match[1]}</u>"

        lines = [re.sub(r"&lt;u&gt;(.*?)&lt;/u&gt;", underline, escape(p)) for p in paragraphs]
        lead = "<h4>将原文划线部分译成中文。提交时对照参考译文自评，每题 2 分。</h4>"
    elif part == "b":
        lines, lead, letters = render_part_b(row)
    else:
        lines = [escape(p) for p in paragraphs]
        lead = "<h4>Choose the best answer, A, B, C or D.</h4>"
    passage = f"<h3>{year} · {label}</h3>" + "".join(
        f'<p data-paragraph="{i}">{line}</p>' for i, line in enumerate(lines, 1))
    answers, labels, items, blocks = {}, {}, [], []
    for i, q in enumerate(questions, 1):
        qid, number, answer = f"q{i}", q["number"], q["answer"]
        evidence = q["evidence"]
        matches = [j for j, p in enumerate(paragraphs, 1) if evidence in p]
        if (not answer or not q["analysis"] or len(evidence) < 10 or len(matches) != 1
                or any(x["evidence"] == evidence for x in items)):
            raise ValueError(f"{key} Q{number}: invalid answer or passage locator")
        answers[qid], labels[qid] = answer, str(number)
        if translation:
            blocks.append(f'<div class="question-item translation-item" id="{qid}-anchor">'
                          f'<p><strong>{number}</strong> {escape(evidence)}</p>'
                          f'<textarea rows="4" name="{qid}" aria-label="第 {number} 题译文" '
                          f'placeholder="输入你的译文"></textarea></div>')
            note = q["analysis"]
        else:
            if part_a:
                if (list(q["options"]) != list("ABCD") or answer not in q["options"]
                        or not all(q["options"].values()) or not q["stem"]):
                    raise ValueError(f"{key} Q{number}: invalid choice")
                letters = q["options"]
                note = f"{q['kind']} · 第 {matches[0]} 段 · 答案 {answer}\n{q['analysis']}"
            else:
                note = f"{row['kind']} · 答案 {answer}\n{q['analysis']}"
                if not row["order"]:
                    note += "\n" + row["options"][answer]
            choices = "".join(
                f'<label class="mc-option"><input type="radio" name="{qid}" value="{letter}"> '
                f'{letter}' + (f' &nbsp; {escape(q["options"][letter])}' if part_a else '') + '</label>'
                for letter in letters)
            if not part_a:
                choices = f'<div class="reading-letter-options">{choices}</div>'
            blocks.append(f'<div class="mc-question-item" id="{qid}-anchor">'
                          f'<p><strong>{number}</strong> {escape(q["stem"])}</p>{choices}</div>')
        items.append(dict(questionId=qid, questionNumber=number, evidence=evidence, text=note))

    kind = "short_answer" if translation else "single_choice"
    question_type = {"小标题匹配": "heading-matching", "人物观点匹配": "matching-people-ideas",
                     "英译汉": "short-answer"}.get(row.get("kind"), "multiple-choice")
    entry = dict(examId=key, dataKey=key, title=title)
    exams[key] = dict(entry, script=f"./{key}.js", category=CATEGORY, hasHtml=True, hasPdf=False,
                      sourceKind="generated-reading", questionTypes=[question_type],
                      questionTypeDetails={question_type: [kind]})
    explanations[key] = dict(entry, script=f"../reading-explanations/{key}.js")
    meta = dict(title=title, category=CATEGORY, partLabel=label)
    if translation:
        meta["selfAssessment"] = "translation"
    group = dict(groupId="group-1", kind=kind, questionIds=list(answers),
                 bodyHtml='<div class="group">' + lead + "".join(blocks) + "</div>")
    if not part_a:
        group["questionType"] = question_type
    ref = "a" + ("" if year == 2026 and part == 1 else f"-{part}") if part_a else part
    refs = dict(pdf=f"https://static.zmxiaodao.com/downloads/{year}-eng1.pdf",
                reference=f"https://english-exam.lazynote.cn/kaoyan/sections/{year}-english-one/section2-part-{ref}/")
    if year < 2026:
        refs["questions"] = ("https://github.com/LIziak112/structured-kaoyan-english/blob/"
                             f"ce0e9ac7c48e74738ffaeb04ff7033e69ea314c9/data/{year}-1/{year}-1.json")
    register(EXAMS, "EXAM", dict(schemaVersion="ReadingExamSourceV1", examId=key, meta=meta,
             passage=dict(blocks=[dict(blockId="passage-main", kind="html", html=passage)]),
             questionGroups=[group], answerKey=answers, questionOrder=list(answers),
             questionDisplayMap=labels, sourceRefs=refs))
    register(NOTES, "EXPLANATION", dict(schemaVersion="ReadingExplanationV1", examId=key, meta=meta,
             questionExplanations=[dict(mode="per_question", questionRange=dict(start=start, end=start+4),
                                        items=items)]))


if __name__ == "__main__":
    exams, explanations = {}, {}
    rows = json.loads((HERE / "local/kaoyan.json").read_text(encoding="utf-8"))
    rows.extend(json.loads((HERE / "local/kaoyan-bc.json").read_text(encoding="utf-8")))
    by_part = {(r["year"], r["text"]): r for r in rows}
    if len(by_part) != len(rows):
        raise ValueError("Duplicate English I readings")
    for year in range(2026, 2009, -1):
        for part in (1, 2, 3, 4, "b", "c"):
            build(by_part[year, part], exams, explanations)
    extend_manifest(EXAMS, "const manifest = ", exams)
    extend_manifest(NOTES, "global.__READING_EXPLANATION_MANIFEST__ = ", explanations)
    print(f"{len(exams)} texts, {len(exams)*5} questions")
