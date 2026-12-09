"""Package the local five-seat table as a single offline HTML file."""
import base64
import json
from pathlib import Path
import re
import sys

root = Path(__file__).resolve().parents[1]
lib = root / 'lib'
parts = []
modules = {}
scene_path = Path(sys.argv[2]) if len(sys.argv) > 2 else None

def bundle(path):
    path = path.resolve()
    if path in modules:
        return modules[path]
    js = path.read_text()
    if scene_path and path == lib/'table-scene.js':
        prepared = json.dumps(json.loads(scene_path.read_text()), ensure_ascii=True).replace('<', r'\u003c')
        js = js.replace('export const preparedScene = null;', 'export const preparedScene = ' + prepared + ';')
    def dependency(match):
        return f'const {{{match[1]}}} = {bundle(path.parent / match[2])};'
    js = re.sub(r"import\s*\{([^}]+)\}\s*from\s*'([^']+)';", dependency, js)
    exports = re.findall(r'export\s+(?:async\s+)?(?:function|const)\s+(\w+)', js)
    js = re.sub(r'^export \{[^}]+\};', '', js, flags=re.M)
    label = f'module{len(modules)}'
    modules[path] = label
    parts.append(f"const {label} = (() => {{\n{js.replace('export ', '')}\nreturn {{{','.join(exports)}}};\n}})();")
    return label

# Build a classic blob worker for the offline page, including the encounter renderer.
renderer = bundle(lib/'table-terrain.js')
worker = (lib/'table-terrain-worker.js').read_text().split('\n', 1)[1]
worker_js = '\n'.join(parts) + f'\nconst {{terrainDrawing}} = {renderer};\n' + worker
js = (lib/'table.js').read_text()
if scene_path:
    js = js.replace("'gempire.table.five-seats.v1'", json.dumps('gempire.table.preview.' + scene_path.stem))
js = re.sub(r"import\s*\{([^}]+)\}\s*from\s*'([^']+)';", lambda m:f'const {{{m[1]}}} = {bundle(lib/m[2])};', js)
js = re.sub(r'^const (demo|sceneEnabled) = .*?;', r'const \1 = true;',js,flags=re.M)
js = js.replace("await import('./table-scene.js')",bundle(lib/'table-scene.js'))
js = js.replace("await fetch(new URL('./table-pass.json', import.meta.url))", "new Response("+json.dumps((lib/'table-pass.json').read_text())+")")
js = js.replace("new Worker(new URL('./table-terrain-worker.js', import.meta.url), {type:'module'})",
                "new Worker(URL.createObjectURL(new Blob([" + json.dumps(worker_js) + "],{type:'text/javascript'})))")
js = js.replace("import('./table-terrain.js')", f"Promise.resolve({renderer})")
for asset in ('table-features.webp','table-effects.webp','table-ground.webp','table-materials.webp'):
    image_uri = 'data:image/webp;base64,' + base64.b64encode((lib/asset).read_bytes()).decode()
    js = js.replace('href="lib/' + asset + '"', 'href="' + image_uri + '"')
html = (root/'table.html').read_text()
if '--initiative' in sys.argv[3:]:
    html = html.replace('<body>', '<body data-initial-panel="initiative">')
for name in ('table','mana'):
    css=(lib/(name+'.css')).read_text()
    for asset in set(re.findall(r"url\('([^']+\.webp)'\)", css)):
        data = base64.b64encode((lib/asset).read_bytes()).decode()
        key = '--inline-'+Path(asset).stem
        css = ':root{'+key+":url('data:image/webp;base64,"+data+"')}\n"+css.replace("url('"+asset+"')",'var('+key+')')
    html=html.replace(f'<link rel="stylesheet" href="lib/{name}.css">','<style>'+css+'</style>')
html=html.replace('<script type="module" src="lib/table.js"></script>', '<script type="module">'+'\n'.join(parts)+'\n'+js+'</script>')
Path(sys.argv[1]).write_text(html)
