import json
import subprocess
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]


class Cet6BankTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source = "const fs=require('fs'),vm=require('vm');let c={window:{}};vm.runInNewContext(fs.readFileSync(process.argv[1],'utf8'),c);process.stdout.write(JSON.stringify(c.window.CET6_BANK));"
        cls.bank = json.loads(subprocess.check_output(['node', '-e', source, str(ROOT / 'CET6Practice/bank.js')], text=True))

    def test_unique_complete_exams_and_grading_answers(self):
        self.assertEqual(self.bank['version'], 1)
        exams = self.bank['exams']
        self.assertEqual(len(exams), len({exam['id'] for exam in exams}))
        self.assertEqual({exam['section'] for exam in exams}, {'reading', 'listening', 'translation'})
        for exam in exams:
            with self.subTest(exam=exam['id']):
                self.assertTrue(exam.get('title') and exam.get('source'))
                self.assertTrue(2016 <= int(exam['year']) <= 2026)
                questions = exam.get('questions', [])
                if exam['section'] == 'translation':
                    self.assertTrue(exam['translation'].get('prompt'))
                    self.assertTrue(exam['translation'].get('reference'))
                    continue
                self.assertTrue(questions)
                if exam['section'] == 'reading':
                    self.assertTrue(exam.get('passage'))
                ids = [str(question['id']) for question in questions]
                self.assertEqual(len(ids), len(set(ids)))
                for question in questions:
                    options = question.get('options', [])
                    self.assertGreaterEqual(len(options), 2)
                    self.assertTrue(question.get('prompt'))
                    values = [str(option['value']).strip().lower() for option in options]
                    self.assertEqual(len(values), len(set(values)))
                    self.assertTrue(all(str(option.get('text', '')).strip() for option in options))
                    accepted = question['answer'] if isinstance(question['answer'], list) else [question['answer']]
                    self.assertTrue(accepted)
                    self.assertTrue(all(str(answer).strip().lower() in values for answer in accepted))

    def test_listening_audio_exists_and_is_not_a_git_lfs_pointer(self):
        exams = [exam for exam in self.bank['exams'] if exam['section'] == 'listening']
        self.assertTrue(exams)
        for exam in exams:
            with self.subTest(exam=exam['id']):
                audio = (ROOT / exam['audio']).resolve()
                self.assertTrue(audio.is_relative_to(ROOT))
                self.assertTrue(audio.is_file())
                self.assertGreater(audio.stat().st_size, 100_000)
                with audio.open('rb') as stream:
                    self.assertNotIn(b'git-lfs.github.com', stream.read(256))

    def test_reading_review_paragraphs_and_source_locators(self):
        reading = [e for e in self.bank['exams'] if e['section'] == 'reading']
        mirror = json.loads((ROOT / 'CET6Practice/reading-translation.json').read_text())
        self.assertEqual(reading, [e for e in mirror if e['section'] == 'reading'])
        for exam in reading:
            with self.subTest(exam=exam['id']):
                paragraphs = exam['passageParagraphs']
                ids = {p['id'] for p in paragraphs}
                self.assertEqual(len(ids), len(paragraphs))
                self.assertTrue(all(p['text'] and p['label'] for p in paragraphs))
                self.assertTrue(all(p['text'] in exam['passage'] for p in paragraphs))
                if exam['id'].endswith('section-b'):
                    self.assertTrue(exam['passageTitle'])
                    self.assertTrue(all(not p['text'].startswith(p['label'] + ')') for p in paragraphs))
                for question in exam['questions']:
                    self.assertTrue(question['explanation'])
                    self.assertTrue(all(loc['paragraphId'] in ids for loc in question['locators']))
                    if exam['id'].endswith('section-a'):
                        self.assertIn('__({})__'.format(question['id']), exam['passage'])
                        self.assertEqual(len(question['locators']), 1)


if __name__ == '__main__':
    unittest.main()
