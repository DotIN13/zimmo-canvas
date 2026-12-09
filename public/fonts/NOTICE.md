# The fonts the engine draws with

Each family is under the SIL Open Font License 1.1 (https://openfontlicense.org), which lets
the files be kept and served with an app unchanged.

| Folder | Family | From |
|---|---|---|
| `inter/` | Inter, Copyright the Inter Project Authors | Fontsource, `inter` latin files |
| `jetbrains-mono/` | JetBrains Mono, Copyright the JetBrains Mono Project Authors | Fontsource, `jetbrains-mono` latin files |
| `noto-sans-sc/` | Noto Sans SC, Copyright the Noto Project Authors | Fontsource, `noto-sans-sc` chinese-simplified 400 |
| `noto-color-emoji/` | Noto Color Emoji, Copyright Google Inc. | googlefonts/noto-emoji at commit e20cbc2b, `2D/fonts/NotoColorEmoji.ttf` (the CBDT build) |

The engine starts with Inter and JetBrains Mono. The two Noto files are fetched only when a canvas
has words in Chinese or emoji (`src/canvas/stage/fonts.ts`).
