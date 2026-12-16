# 1907.fyi brand assets

Copy `public/` into the Astro project public directory, merging existing files. Update references in the layout and existing manifest (do not replace unrelated manifest settings).

- `/brand/logo-light.svg`: transparent logo for light backgrounds.
- `/brand/logo-dark.svg`: transparent logo for dark backgrounds.
- `/brand/logo-navy.svg`: navy-backed logo. PNG equivalents are supplied.
- `/favicon.svg`, `/favicon.ico`: browser favicons. PNG sizes are supplied.
- `/apple-touch-icon.png`: 180px iOS home-screen icon.
- `/icons/icon-192.png`, `/icons/icon-512.png`: general PWA icons.
- `/icons/icon-maskable-512.png`: dedicated maskable icon with safe-area padding.

Suggested head tags:
```html
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="alternate icon" href="/favicon.ico">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
```

Suggested manifest icons array:
```json
[
  {"src":"/icons/icon-192.png","sizes":"192x192","type":"image/png","purpose":"any"},
  {"src":"/icons/icon-512.png","sizes":"512x512","type":"image/png","purpose":"any"},
  {"src":"/icons/icon-maskable-512.png","sizes":"512x512","type":"image/png","purpose":"maskable"}
]
```

Brand colors: navy #16324F, sand #F8F6F1, light river #72B2D3, light pine #8DB39A, dark river #245177, dark pine #3F6B57. Wordmark lettering is outlined, so no external font is required. Based on the approved pine-and-river concept; Inter is used for the lettering.
