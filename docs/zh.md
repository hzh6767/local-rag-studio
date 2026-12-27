# Local RAG Studio 中文使用说明

[下载单文件版](https://raw.githubusercontent.com/hzh6767/local-rag-studio/34137d1f3597d9be071e0abbcef2ce34ff0893aa/dist/Local-RAG-Studio-1.1.0.zip) · [本版说明](releases/v1.1.0.md) · [多源搜索工具](https://github.com/hzh6767/ai-trend-portfolio/tree/master/skills/wide-web-search) · [检索测试与复测方法](retrieval.md)

这是一个在浏览器里运行的本地知识库。可以搜索自己的笔记，也可以在导入网页搜索记录后离线核对资料。程序会从原文或摘要中摘取相关句子，所有计算都在本地完成。

## 第一次使用

1. 下载发布页中的独立 ZIP，解压后用浏览器打开 `Local-RAG-Studio.html`。使用源代码时，保留同一目录的四个脚本，打开 `index.html`。
2. 用 **Load sample** 载入示例，输入 `privacy` 后点 **Search**。点击答案下方的引用，刚才的那句话会在证据区高亮显示。
3. 用 **Inspect in library** 定位到文档中的相应片段。按 **Previous** 或 **Next** 查看上下文。
4. 将 TXT、Markdown 等文件拖入 **Drop files here**，或者在 **Paste a note** 里粘贴文字并点 **Add pasted note**。每份文本最多 500,000 个 UTF-16 代码单元，部分表情占两个。

## 查一批网页资料

例如将 Wide Web Search 的单文件程序下载到本地，在它所在的目录用 Python 3.10 或更新的版本运行以下命令。

~~~sh
python wide-web-search.pyz demo --out research/demo
python wide-web-search.pyz search "嫦娥六号" --alias "Chang'e 6" --detail "2024-06-25" --detail "月球背面" --out research/moon
~~~

第一条用离线示例演示。第二条会把检索词发给所选的公开搜索服务。可根据实际环境将 `python` 换成 `python3` 或 `py -3`。

在本地知识库里点 **Import web evidence**，选择输出目录里的 `hits.jsonl`。如果浏览器无法读取文件，也可以用文本编辑器打开它，在 **Paste search records** 中粘贴完整记录，每行一条，再点 **Import pasted records**。导入后，**Search and evaluate in** 可以限定查找范围。

| 选项 | 内容 |
| --- | --- |
| All sources | 所有已导入的文本 |
| Local documents | 本地文件和粘贴的笔记 |
| Search snippets | 搜索摘要，可能不完整 |
| Page excerpts | 搜索工具记录的网页摘录 |
| Supplied excerpts | 其他工具或用户提供的摘录 |

直接执行搜索通常只产生摘要。需要查看网页原句时，先按搜索工具的说明使用 `read` 选择可信站点，再导入新目录里的 `hits.jsonl`。把 `results.jsonl` 导入本地知识库时，只把其中的文字当作摘要。

**Open source** 会在新标签页访问对应站点。导入文件里的标注由文件提供，核实事实时还需打开原文检查上下文和日期。只带标题的网址、百科外链和候选官网不会变成正文证据。原检索报告 `report.html` 仍然保留这些线索和未完成的查询。

## 减少遗漏与误引

- 用双引号指定原文，例如 `“月球背面”`。单独输入 `2024-06-25` 会匹配完整日期。如果原文用了其他日期格式，也请试试其他写法。
- **Chunks per page** 决定每页匹配数。自动摘录在第一页选句，最多四句。匹配过少时不会强行凑出答案。下方的 **Next** 可以继续查看所有匹配片段。
- 搜不到横跨片段边界的短语时，展开 **Retrieval settings**，试着调大 **Chunk size** 和 **Overlap**。检索只匹配文字相关性，可能漏掉同义改写。
- **Document Library** 可通过文档名、网站主机名或 W 开头的结果编号筛选。点击引用后仍可返回原始片段查看。

## 保存与恢复

内容保存在当前浏览器。浏览器隐私设置、文件地址、存储额度或清理操作都可能影响本地存储。用 **Export JSON** 保存资料，用 **Import workspace** 恢复或合并。JSON 包含文档正文和来源网址，分享前请检查。

多标签页修改不同笔记时，程序会尝试合并。遇到无法合并的改动会暂停自动保存。这时可先导出当前标签页，再选择 **Use saved copy** 读取已保存的版本，或选择 **Save this tab instead** 用当前标签页内容替换。覆盖前会要求确认。若直接打开文件时无法持久保存，可在解压目录下用 `python -m http.server 8080 --bind 127.0.0.1` 启动本机服务。

## 本地构建

开发者使用 Node.js 18 或更新版本执行 `npm test` 和 `npm run package`。生成的 `dist/Local-RAG-Studio.html` 包含应用及许可证。构建过程不会读取浏览器里保存的文档。
