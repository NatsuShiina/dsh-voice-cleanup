# 内置数据

上下文纠错用到的两份压缩词表都在这里，插件**只读本地数据、不联网**。它们是 UTF-8 的 TSV，用 gzip 压过，运行时通过 Node 内置 `zlib` 解压后缓存在内存里。

| 文件 | 内容 | 来源 |
| --- | --- | --- |
| `pinyin.tsv.gz` | 常见汉字的多音读音（去声调），每行 `字<TAB>读音1,读音2` | [mozillazg/pinyin-data](https://github.com/mozillazg/pinyin-data) 0.16.2（MIT） |
| `words.tsv.gz` | 2–4 字中文词的词频，每行 `词<TAB>频次` | [fxsjy/jieba](https://github.com/fxsjy/jieba) 的 `dict.txt`（MIT） |

两份词表只用于判断「转写里某个片段是不是常见的词」以及「它和上下文里出现过的词读音是否相近」，不会改变对话记录，也不会发送到网络。

重新生成（需要先准备好上游的 `pinyin.txt` 和 `dict.txt`）：

```sh
node scripts/build-data.cjs pinyin.txt dict.txt data
```
