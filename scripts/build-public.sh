#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
    printf 'Usage: sh scripts/build-public.sh NEW_OUTPUT_DIRECTORY\n' >&2
    exit 2
fi

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
mkdir -- "$1"
output_dir=$(CDPATH= cd -- "$1" && pwd)
mkdir -- "$output_dir/lib" "$output_dir/lib/map"
for page in index.html mobile.html master.html map.html master-map.html table.html; do
    cp -- "$project_dir/$page" "$output_dir/"
done
for module in access backend card-html card-reader notes supabase table table-board enemy-desk initiative mana tactics table-terrain table-terrain-worker; do
    cp -- "$project_dir/lib/$module.js" "$output_dir/lib/"
done
cp -- "$project_dir/lib/card-reader.css" "$project_dir/lib/mana.css" "$project_dir/lib/table-pass.json" "$project_dir/lib/table-mat.webp" "$project_dir/lib/table-dice.webp" "$project_dir/lib/table-faces.webp" "$project_dir/lib/table-effects.webp" "$project_dir/lib/table-features.webp" "$project_dir/lib/table-ground.webp" "$project_dir/lib/table-materials.webp" "$project_dir/lib/table.css" "$output_dir/lib/"
cp -- "$project_dir"/lib/map/*.js "$project_dir/lib/map/map.css" "$output_dir/lib/map/"
printf 'export const demoEnabled = false;\n' > "$output_dir/lib/site-mode.js"
