# Brand assets

The Hegemann Technologies mark, in the forms the app and its documentation
need.

| File | Use it for |
| --- | --- |
| `hegemann-mark.svg` | **The source.** Drawn entirely in `currentColor`, so it takes the colour of whatever it is placed in. This is what the app uses (`.brandmark` in `styles/main.css` paints it as a CSS mask). |
| `hegemann-mark-black.svg` / `-white.svg` | Fixed-colour copies for places that cannot style an SVG — READMEs, slides, email signatures. Black for light backgrounds, white for dark. |
| `hegemann-mark-black.png` / `-white.png` | The same at 512 px with a transparent background, for anything that will not take an SVG. |

Only `hegemann-mark.svg` is edited by hand. The other four are generated:

```sh
node scripts/make-icons.mjs
```

## One file, both backgrounds

Where the orbit crosses the monogram, the artwork is *cut away* with a mask
rather than painted over in white. A white halo would only look right on a
white background; a hole looks right on every background. That is why a single
single-colour file covers both cases, and why the fixed-colour copies are
derived from it rather than drawn separately.

## Provenance — please read

`hegemann-mark.svg` is a **redraw**, not the original artwork. It was
reconstructed by eye from the logo as supplied, because the original files were
not available to the person building this. It is close in composition —
hexagon, NH monogram, orbit, circuit nodes — but the letterforms, the curve of
the orbit and the arrow are approximations.

**To put the real artwork in:** replace `hegemann-mark.svg` with the original,
drawn in a single colour with `fill="currentColor"` (and a `viewBox`, so it
scales), then run `node scripts/make-icons.mjs` to regenerate the four derived
files. Nothing else in the repository needs to change — the app, the service
worker and the README all point at these paths already.

If the original is only available as a raster image, drop it in as
`hegemann-mark-black.png` / `hegemann-mark-white.png` and change the
`.brandmark` rule in `styles/main.css` from a mask to two images swapped by
`prefers-color-scheme`.
