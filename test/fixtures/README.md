# Fixtures

Almost everything the tests use is built by `generate.js`:

```sh
node test/fixtures/generate.js
```

It writes to `generated/`, which is **not** committed — the script has no
dependencies, so anyone can reproduce the files byte for byte, and a diff of
this repository never contains a wall of binary.

## Committed by hand

| File | Why it cannot be generated |
| --- | --- |
| `encrypted.pdf` | A password-protected PDF. Producing one means implementing the PDF standard security handler (RC4 + MD5) purely to make a test file; this one was exported once from LibreOffice (`--convert-to 'pdf:writer_pdf_Export:{"EncryptFile":…,"DocumentOpenPassword":…}'`, password `secret`) and committed at 14 KB. |

If you add another hand-made fixture, record here what made it necessary.
