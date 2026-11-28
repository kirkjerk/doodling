#!/bin/sh
# Rebuild public/icon.svg from the drawing in art/icon-doodle.png (black ink on white):
# the ink is thickened a little (it thins out when shrunk to icon size), trimmed,
# and embedded in the SVG (favicons can't load outside files) on a white tile
# with an indigo rim. Then run bin/make-icons.sh for the PNGs. Needs ImageMagick.
#
#   THICKEN=4 sh bin/make-icon-svg.sh     # px of extra ink around every line (0 = as drawn)
set -e
cd "$(dirname "$0")/.."
THICKEN=${THICKEN:-4}
TMP=$(mktemp -d)
magick art/icon-doodle.png -alpha off -colorspace gray -negate \
  -morphology Dilate "Disk:$THICKEN" -trim +repage "$TMP/mask.png"
W=$(magick "$TMP/mask.png" -format '%[fx:max(w,h)]' info:)
magick "$TMP/mask.png" -background black -gravity center -extent "${W}x${W}" "$TMP/sq.png"
magick -size "${W}x${W}" xc:'#111111' "$TMP/sq.png" -alpha off -compose CopyOpacity -composite -strip "$TMP/ink.png"
B64=$(base64 < "$TMP/ink.png" | tr -d '\n')
# Note: bin/make-icons.sh edits rx="22" (square corners) and scale(0.92) (maskable),
# so the background keeps those exact strings; the rim uses its own rx.
cat > public/icon.svg <<SVG
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <!-- Art: Kirk's running doodle (art/icon-doodle.png). Rebuild: bin/make-icon-svg.sh -->
  <rect width="100" height="100" rx="22" fill="#fff"/>
  <rect x="3" y="3" width="94" height="94" rx="19.5" fill="none" stroke="#3F48CC" stroke-width="6"/>
  <g transform="translate(50 50) scale(0.92) translate(-50 -50)">
    <image x="7" y="7" width="86" height="86" href="data:image/png;base64,$B64"/>
  </g>
</svg>
SVG
rm -rf "$TMP"
echo "wrote public/icon.svg; now run bin/make-icons.sh"
