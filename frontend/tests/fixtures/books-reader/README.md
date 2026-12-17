# Original PDF browser fixture

Run from the repository root after the existing frontend dependencies and pinned PDF.js runtime are materialized:

```sh
node frontend/tests/fixtures/books-reader/server.cjs
node frontend/tests/fixtures/books-reader/server.cjs --write-pdf /absolute/path/original.pdf
```

Open http://127.0.0.1:3187 in an owned test tab. The source generates original text, not third-party book content. Only the surrounding fixture shell is synthetic: it uses actual PdfReader.js, progress helpers, Books.less, React and PDF.js. Test-only account IDs are `a` or `b` repeated 64 times. The fixture never contacts the live gateway, installs dependencies or accepts uploads. It listens on loopback only and supports GET/HEAD only. Stop it with Ctrl-C after testing.

Test curated opening, page navigation, close/reopen, Start over, Finish, Clear and 100/200% zoom. Select the generated PDF through the local input and reselect it to verify local resume. Switch account and language, inspect the Storage audit, and test measured CSS widths 390, 768 and desktop. Existing browser zoom can alter effective CSS width; measure it and restore any viewport override when finished. Browser-local progress in this test origin is distinct from production.

See the Books resume review receipt for executed results and limits. This fixture is not a production gateway or full-application end-to-end test.
