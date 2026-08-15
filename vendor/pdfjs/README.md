# Vendored pdf.js

Source: [`pdfjs-dist@6.2.108`](https://www.npmjs.com/package/pdfjs-dist) (Apache-2.0, see `LICENSE`).

Vendored so that redline has **zero runtime dependencies and makes no network
requests**. Nothing here is modified except for the removal of
`//# sourceMappingURL=` comments (the `.map` files are not shipped, and the
comments would make DevTools request a file that does not exist).

| Path in this folder | Copied from the npm package |
| --- | --- |
| `pdf.mjs` | `build/pdf.min.mjs` |
| `pdf.worker.mjs` | `build/pdf.worker.min.mjs` |
| `standard_fonts/` | `standard_fonts/` (Foxit + Liberation substitutes for the 14 standard PDF fonts) |
| `wasm/` | `wasm/jbig2.wasm`, `wasm/openjpeg.wasm`, `wasm/qcms_bg.wasm` + licences |
| `iccs/` | `iccs/` (CGATS001 CMYK profile) |

Deliberately **not** vendored:

- `cmaps/` (~1.6 MB) — predefined CJK character maps. Without them, PDFs that use
  a predefined CJK encoding (rather than an embedded font with a ToUnicode map)
  extract as garbled text. Documented as a limitation in the README.
- `wasm/*_nowasm_fallback.js` — JS fallbacks for browsers without WebAssembly;
  every browser redline supports has WebAssembly.
- `wasm/quickjs-eval.*` — runs JavaScript embedded in PDF forms. redline never
  enables PDF scripting.
- `legacy/` builds — redline targets current browsers.

## Updating

```sh
npm pack pdfjs-dist@<version>
tar xzf pdfjs-dist-<version>.tgz
sed 's|^//# sourceMappingURL=.*$||' package/build/pdf.min.mjs        > vendor/pdfjs/pdf.mjs
sed 's|^//# sourceMappingURL=.*$||' package/build/pdf.worker.min.mjs > vendor/pdfjs/pdf.worker.mjs
cp package/standard_fonts/* vendor/pdfjs/standard_fonts/
cp package/wasm/{jbig2,openjpeg,qcms_bg}.wasm package/wasm/LICENSE_* vendor/pdfjs/wasm/
cp package/iccs/* vendor/pdfjs/iccs/
cp package/LICENSE vendor/pdfjs/LICENSE
```

Then bump `CACHE_VERSION` in `sw.js` so the service worker re-primes its cache.
