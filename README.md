# doodling

A pencil-first drawing page for the iPad, made for quick daily doodles that get texted
to family. Live at **https://kirk.is/doodling/**.

It's a static page in plain HTML, CSS and JavaScript, with no framework, no build step and
no server code. Add it to the iPad home screen and it runs full-screen, like an app, and
works offline.

## What it does (as of 2026-12-20)

- **Tool button (lower left):** the current tool's icon plus a sample of what it would draw.
  Tapping it opens a menu with a row each for Pen, Marker and Eraser. Each row is: the tool
  button (the current one outlined), then a square of that tool's color (on the Eraser row,
  its "object" mode instead), then five size dots. A tool button switches to that tool at the size it last had; that
  last size is shown with a light box on the other tools' rows. Each tool keeps its own color and size.
  The menu stays open while you pick; a tap anywhere else (or on the tool button) closes it.
  So does just starting to draw: the stroke counts, but a tap (under `TAP_SLOP`) leaves no
  mark. The object eraser is the exception: it works with a tap, so the tap that closes the
  tool menu erases too. (A tap that closes the ⋯ menu never does anything else.)
- **Colors:** a popover from a row's color square. It opens over the tool menu, a bit up and to
  the right; tapping the bit of menu still showing goes back to it.
  Choosing a color switches to that row's tool (looking without choosing doesn't). Tapping a swatch
  closes just the palette; shading and the native picker leave it open. Left: a lighter button, a big box of the
  current color (tap it to use it and close the palette), a darker button, and a rainbow swatch that opens the native
  color picker (starting at the current color). Lighter/darker step HSL lightness by `SHADE_STEP`,
  counted from the color you started at, so stepping back lands on it exactly. Right: MS Paint's
  20 colors, then up to 10 recent colors you drew with, Paint ones included (kept in
  localStorage). Only drawing adds to Recent (picking or shading doesn't), and the row only
  changes between openings. The matching Paint swatch is outlined, or else the matching recent one.
- **Marker goes under pen.** Marker strokes are on their own layer, below the pens.
- **Consistent marker.** Each marker stroke is drawn opaque, in exactly the picked color.
  Coloring over a spot never darkens it; a new color simply covers the old one.
- **Eraser:** "object" mode (the pointer icon) removes whole strokes it touches, like Apple
  Notes. The five sizes are a pixel eraser. Each pixel-eraser stroke is saved as an `erase`
  stroke that cuts through both layers (`destination-out`), so it can be undone and exports
  correctly. Object mode ignores erase strokes, so it can't un-erase anything.
- **Rotate drawing** (⋯ menu): for straightening a drawing done at an angle. Guide lines stay
  fixed to the screen; press anywhere and move around the dot (it starts at the drawing's
  center) like a dial. Drag the dot itself to turn around a different spot. It catches at
  level and quarter turns (`ROTATE_SNAP`). While dragging it's a CSS turn of the canvases; on
  lift they're redrawn sharp. Done moves every stroke's points once (one undo step); Cancel
  leaves it as it was. Turns around different spots are kept as one turn plus a shift, so
  nothing piles up.
- **Move drawing** (⋯ menu): drag anywhere to slide the whole drawing. Same panel, Done/Cancel
  and single undo step as Rotate. Parts past the screen's edge aren't lost; they show up
  when you lift.
- **Paper** (⋯ menu): a background color and an optional grid. Colors: ten mostly pale papers plus black, and the rainbow for any color.
  Choosing a color or grid closes the panel; the rainbow picker keeps it open, and everything
  tried there in one visit is one undo step.
  It's a background, not ink: the eraser reveals it, Rotate and Move leave it alone, and
  Share/Copy/Download include it. Plain white is the default, and Clear page goes back to it.
  The grid comes in three sizes (`GRIDS`), with lines that suit light or dark paper. It's
  counted from the center, like the strokes, so drawings stay lined up with it when the
  screen rotates. On graph paper, Rotate drops its guide lines and you use the paper's.
- **Undo/redo** covers strokes, erasing, rotating, moving, paper changes and Clear page. Cmd-Z / Shift-Cmd-Z work on desktop.
- **Pencil only, once a Pencil is seen.** Until then fingers draw. The first Pencil touch
  switches fingers off, so a resting palm can't draw. The ⋯ menu has a "Fingers draw" toggle.
- **Share button** (shown only if the browser can share image files): crops to the drawing
  plus padding, renders a 2× PNG on the paper color, and opens the share sheet (e.g. to Messages).
  The ⋯ menu also has Copy image and Download image. (In an iOS home-screen app, a download
  shows a full-screen file preview over the app until you close it.)
- **About:** the top of the ⋯ menu ("kirk.is/doodling") opens a short how-to.
- **Saved on this device** (localStorage), so closing the app or reloading keeps the drawing.
- **Phones:** the bar's end buttons are pulled in from the rounded screen corners, and the
  bar, palette and tool menu are a bit more compact.
- **App-like:** a bottom bar in Paint's indigo, with popovers that open upward from it.
  Standalone mode when added to the home screen. No scrolling, zooming, text selection or
  long-press menus. Works offline (service worker).

## How strokes are drawn

- Pointer Events with `getCoalescedEvents()`, so all of the Pencil's input is used, not just
  one point per frame (that's the main cause of jagged lines in canvas drawing apps).
- Light smoothing toward the pencil (`SMOOTHING`), then points closer than 1.5px are dropped.
- Drawn as a Catmull-Rom curve, sampled every ~1.5px.
- No pressure or speed effects. The pen tapers slightly at both ends (`PEN_TAPER`, `TAPER_MIN`).
- Points are stored relative to the center of the drawing area, so rotating the screen keeps
  the drawing centered at the same size (edges that don't fit are cropped) and rotating back
  restores it exactly. Saves from before v1.1 (top-left origin) are converted once on load.
- Strokes are stored as point lists, not pixels, which is what makes the object eraser,
  undo and auto-cropped export simple.
- All the knobs are constants at the top of `public/app.js`.

## No fill tool (tried and dropped, 2026-12)

A Paint-style bucket was built and shipped briefly, then removed: it felt less handmade
than coloring in with the marker, small gaps wanted zooming the app deliberately doesn't
have, and a fourth tool made the menu busier. Drawings made while it existed can contain
fills (`{ tool: 'fill', color, w: 0, pts, rings: [n, ...] }`: outlines, `n` points at a
time, drawn even-odd on the marker layer), so `app.js` still draws, rotates and erases
them. The fill engine itself (scanline fill, edge tracing, simplifying) is in git history:
commit 1f6bd01.

## Layout

```
art/      icon-doodle.png: the app icon's source drawing (black ink on white)
public/   webroot (all static)
  index.html, style.css, app.js
  icons.svg             Lucide icons used in the UI (one <symbol> each)
  sw.js                 service worker (offline, network-first, skips the HTTP cache)
  .htaccess             Cache-Control: no-cache, so deploys show up right away (Apache)
  manifest.webmanifest, icon.svg + *.png
bin/
  make-icon-svg.sh      rebuild public/icon.svg from art/icon-doodle.png (THICKEN=n to adjust)
  make-icons.sh         regenerate PNG icons from public/icon.svg (Mac: Chrome + ImageMagick)
```

To add a UI icon, copy its paths from [lucide-static](https://lucide.dev) into a new
`<symbol>` in `public/icons.svg` and use it with `<svg class="i"><use href="icons.svg#name"/></svg>`.

## Local dev

```
php -S localhost:8000 -t public
```

Any static file server works. Share, clipboard and the service worker need HTTPS (or
localhost), so test on the iPad against an HTTPS copy rather than your computer's LAN address.

## Deploy

`public/` is the webroot; deploying is a `git pull` on the server, where the site path is
a symlink to `public/`. There's no data folder or config yet (no server-side saving).

- **Staging:** https://kirk.is/staging/doodling/ follows the `staging` branch. Work there first,
  then fast-forward `main` to it for the live site. The staging copy keeps its own drawing and
  settings (`staging.`-prefixed localStorage keys), its own offline cache, and shows an orange
  stripe on the bar.

## Ideas / later

- Saving and an archive of past doodles (would need login and server storage).
- Two-finger tap to undo (Notes does this).
- Text tool.

## Credits

- UI icons: [Lucide](https://lucide.dev) (ISC; `share` and `trash-2` from Feather, MIT).
  See `LICENSE-lucide.txt`.
- Palette: the 20 default colors of Microsoft Paint.
- App icon: drawn by Kirk.

MIT licensed (see `LICENSE`).
