#!/usr/bin/env python3
"""Builds the Vision Jutsu browser extension.

  python3 build.py          → dist/      (the extension to share: Meet, Teams, Zoom)
  python3 build.py --dev    → dist-dev/  (also runs on http://localhost and 127.0.0.1, for testing)
  python3 build.py --zip    → also writes Vision-Jutsu-extension.zip next to dist/

No third-party tools: page.js is bundled by a tiny module concatenator below.
"""
import json, re, shutil, subprocess, sys, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC, STATIC = ROOT / 'src', ROOT / 'static'
DEV = '--dev' in sys.argv
OUT = ROOT / ('dist-dev' if DEV else 'dist')
VERSION = '1.1.0'

MATCHES = [
    'https://meet.google.com/*',
    'https://teams.microsoft.com/*', 'https://teams.live.com/*', 'https://teams.cloud.microsoft/*',
    'https://zoom.us/*', 'https://*.zoom.us/*', 'https://zoom.com/*', 'https://*.zoom.com/*',
]
if DEV:
    MATCHES += ['http://localhost/*', 'http://127.0.0.1/*']

MODULES = ['effects', 'sound', 'core']  # dependency order


def module(name):
    """Turn an ES module into `const __m_<name> = (() => { …; return {exports}; })();`."""
    code = (SRC / f'{name}.js').read_text()
    exports, out = [], []
    for line in code.splitlines():
        m = re.match(r"import \{([^}]*)\} from '\./(\w+)\.js';", line)
        if m:
            names = ', '.join(p.strip().replace(' as ', ': ') for p in m.group(1).split(','))
            out.append(f'const {{ {names} }} = __m_{m.group(2)};')
            continue
        m = re.match(r"import \* as (\w+) from '\./(\w+)\.js';", line)
        if m:
            out.append(f'const {m.group(1)} = __m_{m.group(2)};')
            continue
        m = re.match(r'export \{ ?([\w, ]+) ?\};', line)
        if m:
            exports += [n.strip() for n in m.group(1).split(',')]
            continue
        m = re.match(r'export (async function|function|const|let) (\w+)', line)
        if m:
            line = line.replace('export ', '', 1)
            decl = line.split('//')[0]
            if m.group(1) in ('const', 'let') and not re.search(r'[(\[{]', decl):
                exports += re.findall(r'(\w+)\s*=', decl.split(' ', 1)[1])  # export const A = 1, B = 2;
            else:
                exports.append(m.group(2))
        out.append(line)
    body = '\n'.join(out)
    return f"const __m_{name} = (() => {{\n{body}\nreturn {{ {', '.join(exports)} }};\n}})();\n"


def bundle():
    core = ''.join(module(m) for m in MODULES)
    hook = (SRC / 'hook.js').read_text()
    return ("// Vision Jutsu – page hook + renderer (built by build.py; edit src/*.js instead)\n"
            "(() => {\n'use strict';\n"
            "// The renderer is only built once a meeting actually opens the Vision Jutsu Camera.\n"
            f"function __loadCore() {{\n{core}return __m_core;\n}}\n"
            f"{hook}\n}})();\n")


def manifest():
    return {
        'manifest_version': 3,
        'name': 'Vision Jutsu' + (' (dev)' if DEV else ''),
        'version': VERSION,
        'description': 'Hand-sign jutsu for your webcam in Google Meet, Teams and Zoom on the web. Runs entirely on your computer.',
        'minimum_chrome_version': '116',
        'icons': {str(s): f'icon-{s}.png' for s in (16, 32, 48, 128)},
        'action': {'default_popup': 'popup.html', 'default_title': 'Vision Jutsu'},
        'background': {'service_worker': 'background.js'},
        'permissions': ['storage', 'activeTab'],
        'content_scripts': [
            {'matches': MATCHES, 'js': ['bridge.js'], 'run_at': 'document_start', 'all_frames': True, 'match_origin_as_fallback': True},
            {'matches': MATCHES, 'js': ['page.js'], 'run_at': 'document_start', 'all_frames': True, 'match_origin_as_fallback': True, 'world': 'MAIN'},
        ],
        'web_accessible_resources': [{'resources': ['engine.html'], 'matches': MATCHES}],
        'commands': {
            'vanish': {'suggested_key': {'default': 'Alt+Shift+V'}, 'description': 'Vanish / reappear'},
            'capture': {'suggested_key': {'default': 'Alt+Shift+C'}, 'description': 'Capture the empty room'},
        },
        # The extension's own pages and the tracking worker may load only the extension's files:
        # no network host at all.
        'content_security_policy': {
            'extension_pages': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; "
                               "img-src 'self' data:; style-src 'self'; object-src 'none'; base-uri 'none'",
        },
    }


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    shutil.copytree(STATIC, OUT)
    (OUT / 'page.js').write_text(bundle())
    for f in ('bridge.js', 'background.js'):
        shutil.copy(SRC / f, OUT / f)
    (OUT / 'manifest.json').write_text(json.dumps(manifest(), indent=2, ensure_ascii=False) + '\n')
    # syntax check every script with node (no execution)
    for js in ['page.js', 'bridge.js', 'background.js', 'popup.js', 'engine.js', 'worker.js']:
        subprocess.run(['node', '--check', OUT / js], check=True)
    print('built', OUT)
    if '--zip' in sys.argv:
        z = ROOT / 'Vision-Jutsu-extension.zip'
        with zipfile.ZipFile(z, 'w', zipfile.ZIP_DEFLATED) as zf:
            for p in sorted(OUT.rglob('*')):
                if p.is_file() and p.name != '.DS_Store':
                    zf.write(p, p.relative_to(OUT))  # files at the top: unzipping makes one folder, the one to load
            zf.write(ROOT / 'README.md', 'README.md')
        print('zipped', z)


main()
