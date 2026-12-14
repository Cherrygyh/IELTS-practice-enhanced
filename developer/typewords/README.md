# TypeWords 单词练习

本地页面复用 TypeWords 的 `practice-words` 页面、键入引擎、练习流程、音标和例句组件、词表面板、计时及结算界面。上游版本固定为下列提交，许可随运行文件保存在 `TypeWords/LICENSE`。 [TypeWords 源码与许可](https://github.com/zyronon/TypeWords/tree/1bcc2a2c0a169b37bea26b73f5a46a91d803558f)

IELTS 通过消息端口为页面提供词表和本地词典。练习进度、错词、收藏、掌握标记和笔记均通过 IELTS AppData 保存。智能模式从 IELTS 当前的到期词和新词生成 TypeWords 练习任务。每个已完成的练习阶段独立计入历史，词条到期时更新原有间隔复习计划。刷新页面后，已保存的记录继续有效，页面从当前词表和模式生成任务。

本地优先使用 TypeWords 官网推荐的雅思词库，包括英美音标、词性、双语例句、短语、近义词和词源。旧词条用单词拼写匹配，原来以连字符录入的短语也能匹配用空格分隔的官网写法。匹配保留 IELTS 的词条标识和复习计划，同一份进度继续显示在「练习记录 → 背单词进度与记录」。未匹配的原词继续在同一复习队列里，资料有缺项时沿用已有内容。 [官方推荐词库目录](https://files.typewords.cc/list/recommend_word.json)

在背词页点击顶部当前词库，打开「切换词库」。可以按名称、缩写、标签或分类查找官网词库，也可以切回「我的词表」中的拼写错词、阅读高亮生词和自定义词表。选择词库后刷新会回到上一次选择。官网词库各自保存学习记录，在 IELTS 的「练习记录 → 背单词进度与记录」中可按词库筛选。 [TypeWords 官网完整词库目录](https://files.typewords.cc/list/word.json)

用 Python 3 安装官网完整目录和词库，安装文件写入 `TypeWords/local/`。首次安装约需数百 MB，完成后可离线切换和练习。重新执行可补齐缺失的文件或更新官网修订的词库。

```bash
python3 developer/typewords/install-ielts-lexicon.py --all
```

例句沿用 TypeWords 的浏览器朗读和音效设置。自动选声与英音、美音设置一致，优先使用适合朗读的系统英语音色，也可在「设置 → 音效设置 → TTS 声色」选择和试听。

`upstream.patch` 记录对 TypeWords 的改动，`ielts/` 是本项目接入代码。使用 Node 和 pnpm 运行下列命令可重新编译本地练习页。

```bash
bash developer/typewords/build.sh
node scripts/build-bundles.mjs
```

运行产物在 `TypeWords/`。现有 IELTS `index.html` 入口直接加载本地页面。
