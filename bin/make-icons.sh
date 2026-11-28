#!/bin/sh
# Regenerate the home-screen PNG icons from public/icon.svg.
# Run on the Mac after editing the SVG, then commit the PNGs.
# Needs Google Chrome (renders the SVG) and ImageMagick (resizes).
#
#   icon-192.png, icon-512.png   rounded corners, for Android / the manifest
#   icon-maskable-512.png        square, artwork shrunk into Android's safe zone
#   apple-touch-icon.png         180px square; iOS rounds the corners itself
set -e
cd "$(dirname "$0")/../public"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
TMP=$(mktemp -d)

render() { # $1 = svg file, $2 = output png (512x512)
  printf '<html><body style="margin:0"><img src="file://%s" width="512" height="512"></body></html>' "$1" > "$TMP/page.html"
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --default-background-color=00000000 \
    --window-size=512,512 --screenshot="$2" "file://$TMP/page.html" 2>/dev/null
}

# variants: square corners; and square + smaller artwork for maskable
sed 's/rx="22"/rx="0"/' icon.svg > "$TMP/square.svg"
sed -e 's/rx="22"/rx="0"/' -e 's/scale(0.92)/scale(0.8)/' icon.svg > "$TMP/maskable.svg"

render "$PWD/icon.svg" "$TMP/rounded.png"
render "$TMP/square.svg" "$TMP/square.png"
render "$TMP/maskable.svg" icon-maskable-512.png

cp "$TMP/rounded.png" icon-512.png
magick "$TMP/rounded.png" -resize 192x192 icon-192.png
magick "$TMP/square.png" -resize 180x180 apple-touch-icon.png

rm -rf "$TMP"
ls -la icon-*.png apple-touch-icon.png
