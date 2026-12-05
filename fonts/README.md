# HaoLi self-hosted Chinese web font

These variable WOFF2 subsets derive from Adobe **Source Han Sans SC** (思源黑体), weight range 250–900, under the included SIL Open Font License 1.1.

- Source: https://github.com/adobe-fonts/source-han-sans
- Upstream revision: `a4f7cf94edfb9d7ffbdfc4841de276358bd7e0f2`
- Input: `Variable/TTF/SourceHanSansSC-VF.ttf`
- Input SHA-256: `68f866374d8ff04d2103c5b2907f1cab2dbec91ac0fb6ad0b801c6db0c1faa80`
- Modification: Unicode subsetting and WOFF2 compression. Family and PostScript names are changed to **HaoLi Han Sans** to respect the reserved font name “Source”. Glyph designs are unchanged.
- 44,853 supported characters are split into 22 disjoint Unicode ranges. The common UI/catalog subset is about 795 KiB; other subsets load only when their characters appear.
- Desktop font stack prefers locally installed 思源黑体, then these self-hosted glyphs. Mobile prefers system PingFang SC (苹方) and falls back to this font. No proprietary PingFang font files are distributed.

Regenerate with build-time `fonttools[woff]` and the upstream input:

```bash
python3 scripts/subset-font.py /path/to/SourceHanSansSC-VF.ttf
```

The usual Node frontend build copies these already generated assets and does not need Python or external font services.
