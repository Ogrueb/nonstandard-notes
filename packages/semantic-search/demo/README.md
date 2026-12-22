# Web demo

A static page that searches the mock notes corpus (1,080 notes by a fictional person) with this library. The model runs
in the visitor's browser, in the same worker as in the app; nothing typed leaves the page.

It can rank by meaning and words, by either alone, or filter as the original app does, so they can be compared. The
evaluation's questions show their expected answer and mark the notes that hold it. A visitor can add a note, or
rebuild the index in the browser.

"Meaning and words" follows the app's order: notes with every search word first, then the hybrid ranking. The app
also appends matches on parts of words, which the demo leaves out.

## Building

```sh
packages/semantic-search/demo/build.sh <corpus folder>
```

The folder holds `corpus-backup.json` and `questions.json` (not in this repository). The script downloads the model from
Hugging Face, or takes it from `MODEL_DIR`, and writes `dist/`, about 42 MB. Any web server can host it; opening
`index.html` from disk does not work, because browsers block file reads there.

`dist/` is git-ignored. Don't commit it: GitHub's push protection flags the bundled Transformers.js (a false positive).
