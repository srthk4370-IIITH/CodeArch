"""CodeArch onboarding: pick a local model, add API keys, verify everything, launch.

Run:  python onboarding/onboard.py
Standard library only. The window is a local page (ui.html) opened as an app window in Edge or
Chrome; this file serves it on 127.0.0.1 with a per-run token and does the work. Writes the same
git-ignored .env the app reads. Keys are never printed, logged or written to the report.
"""
import ctypes
import json
import os
import platform
import queue
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from datetime import datetime
from pathlib import Path
import secrets
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = Path(os.environ.get('CODEARCH_ENV_FILE') or ROOT / '.env')  # same override as src/env.js
WIN = sys.platform == 'win32'
NPM = 'npm.cmd' if WIN else 'npm'
NO_WINDOW = 0x08000000 if WIN else 0

# Same models as src/local.js, chosen with scripts/bench-models.js (scores in scripts/bench-results.md).
# Best first, then the middle option, then the small one for a CPU or a slow GPU.
LADDER = [
    ('qwen3:1.7b', 1.4, 'Best answers. Quick with a GPU.'),
    ('qwen3.5:0.8b', 1.3, 'Newer and lighter. Between the two.'),
    ('qwen3:0.6b', 0.5, 'Smallest and fastest on a CPU.'),
]
# Pulled with any chat model: meaning search over function names and summaries, offline.
EMBED = ('nomic-embed-text', 0.3)



# ---------------------------------------------------------------- .env (same rules as src/env.js)
def read_env():
    out = {}
    try:
        for line in ENV_FILE.read_text(encoding='utf8').splitlines():
            m = re.match(r'^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$', line)
            if m and not line.strip().startswith('#'):
                out[m.group(1)] = re.sub(r'^([\'"])(.*)\1$', r'\2', m.group(2))
    except FileNotFoundError:
        pass
    return out


def write_env(updates):
    for k, v in updates.items():
        if v and not re.fullmatch(r'[\x21-\x7e]+', v):
            raise ValueError(f'{k} contains spaces or invalid characters.')
    lines = ENV_FILE.read_text(encoding='utf8').splitlines() if ENV_FILE.exists() else []
    while lines and not lines[-1].strip():
        lines.pop()
    for k, v in updates.items():
        i = next((n for n, l in enumerate(lines) if re.match(rf'^\s*{k}\s*=', l)), None)
        if i is None:
            lines.append(f'{k}={v or ""}')
        else:
            lines[i] = f'{k}={v or ""}'
    ENV_FILE.write_text('\n'.join(lines) + '\n', encoding='utf8')
    try:
        os.chmod(ENV_FILE, 0o600)
    except OSError:
        pass


# ---------------------------------------------------------------- HTTP and processes
def http(method, url, headers=None, body=None, timeout=20):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={'Content-Type': 'application/json', **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read().decode('utf8', 'replace')
        return r.status, (json.loads(raw) if raw.strip().startswith(('{', '[')) else raw)


def http_error(e):
    if isinstance(e, urllib.error.HTTPError):
        try:
            detail = json.loads(e.read().decode('utf8', 'replace'))
            msg = detail.get('error', {}).get('message') if isinstance(detail.get('error'), dict) else detail.get('error') or detail.get('message')
        except Exception:
            msg = None
        return f'{e.code} {msg or e.reason}'
    if isinstance(e, urllib.error.URLError):
        return f'cannot connect ({e.reason})'
    return str(e)


def run(cmd, cwd=ROOT, timeout=900, env=None):
    p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout, creationflags=NO_WINDOW,
                       env={**os.environ, **(env or {})}, encoding='utf8', errors='replace')
    return p.returncode, (p.stdout or '') + (p.stderr or '')


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    port = s.getsockname()[1]
    s.close()
    return port


# ---------------------------------------------------------------- machine facts
def total_ram_gb():
    try:
        if WIN:
            class MS(ctypes.Structure):
                _fields_ = [('l', ctypes.c_ulong), ('load', ctypes.c_ulong), ('total', ctypes.c_ulonglong), ('avail', ctypes.c_ulonglong),
                            ('tp', ctypes.c_ulonglong), ('ap', ctypes.c_ulonglong), ('tv', ctypes.c_ulonglong), ('av', ctypes.c_ulonglong), ('ae', ctypes.c_ulonglong)]
            m = MS(); m.l = ctypes.sizeof(MS)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
            return m.total / 2**30
        if sys.platform == 'darwin':
            return int(subprocess.check_output(['sysctl', '-n', 'hw.memsize'])) / 2**30
        for line in open('/proc/meminfo'):
            if line.startswith('MemTotal'):
                return int(line.split()[1]) / 2**20
    except Exception:
        return None


def gpu():
    if shutil.which('nvidia-smi'):
        try:
            out = subprocess.check_output(['nvidia-smi', '--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], text=True, timeout=8, creationflags=NO_WINDOW)
            name, mem = out.strip().splitlines()[0].rsplit(',', 1)
            return {'name': name.strip(), 'vram': int(mem) / 1024}
        except Exception:
            pass
    if sys.platform == 'darwin' and platform.machine() == 'arm64':
        return {'name': 'Apple Silicon (shared memory)', 'vram': (total_ram_gb() or 8) * 0.6}
    return None


def gpu_load():
    """Load from other programs (memory Ollama itself holds is not counted). None without nvidia-smi."""
    if not shutil.which('nvidia-smi'):
        return None
    try:
        out = subprocess.check_output(['nvidia-smi', '--query-gpu=utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'], text=True, timeout=8, creationflags=NO_WINDOW)
        util, used, total = [float(x) for x in out.strip().splitlines()[0].split(',')]
    except Exception:
        return None
    own = 0
    try:
        _, ps = http('GET', ollama_url() + '/api/ps', timeout=3)
        own = sum(m.get('size_vram', 0) for m in ps.get('models', [])) / 2**20
    except Exception:
        pass
    others = max(0, used - own)
    busy = total - others < 1600 or (util >= 80 and others > 1536)
    return {'util': int(util), 'others': others / 1024, 'total': total / 1024, 'busy': busy,
            'text': f'{int(util)}% in use, {others / 1024:.1f} of {total / 1024:.1f} GB held by other programs'}


def ollama_url():
    return (os.environ.get('CODEARCH_LOCAL_URL') or read_env().get('CODEARCH_LOCAL_URL') or 'http://127.0.0.1:11434').rstrip('/')


def ollama_exe():
    found = shutil.which('ollama')
    if found:
        return found
    for p in [Path(os.environ.get('LOCALAPPDATA', '')) / 'Programs' / 'Ollama' / 'ollama.exe', Path('/usr/local/bin/ollama'), Path('/Applications/Ollama.app/Contents/Resources/ollama')]:
        if p.exists():
            return str(p)
    return None


def start_ollama():
    if ollama_models() is not None:
        return 0, 'Ollama is running'
    subprocess.Popen([ollama_exe(), 'serve'], creationflags=(0x00000008 | NO_WINDOW) if WIN else 0, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=not WIN)
    for _ in range(60):
        if ollama_models() is not None:
            return 0, 'Ollama is running'
        time.sleep(0.5)
    return 1, 'Ollama did not start. Open it from the Start menu.'


def install_ollama(emit):
    """Installs Ollama: the official installer on Windows (direct download with progress; winget can stall
    with no output), Homebrew on macOS, the official script on Linux. Then starts it."""
    if WIN:
        exe = Path(tempfile.gettempdir()) / 'OllamaSetup.exe'
        part = exe.with_suffix('.part')
        # About 1.6 GB. A stopped download resumes from the .part file; a finished one is reused.
        try:
            have = part.stat().st_size if part.exists() else 0
            headers = {'User-Agent': 'codearch-setup', **({'Range': f'bytes={have}-'} if have else {})}
            with urllib.request.urlopen(urllib.request.Request('https://ollama.com/download/OllamaSetup.exe', headers=headers), timeout=60) as r:
                resumed = r.status == 206
                done = have if resumed else 0
                total = done + int(r.headers.get('Content-Length') or 0)
                if not resumed and exe.exists() and exe.stat().st_size == total:
                    pass
                else:
                    with open(part, 'ab' if resumed else 'wb') as f:
                        while True:
                            chunk = r.read(1 << 20)
                            if not chunk:
                                break
                            f.write(chunk)
                            done += len(chunk)
                            emit({'status': 'Downloading Ollama', 'completed': done, 'total': total})
                    if done != total:
                        return 1, 'Download stopped. Press Install again to continue where it left off.'
                    part.replace(exe)
        except Exception as e:
            return 1, 'Download stopped: ' + http_error(e) + '. Press Install again to continue where it left off.'
        emit({'status': 'Installing'})
        code, out = run([str(exe), '/VERYSILENT', '/NORESTART', '/SUPPRESSMSGBOXES'], timeout=1200)
    elif sys.platform == 'darwin' and shutil.which('brew'):
        emit({'status': 'Installing with Homebrew'})
        code, out = run(['brew', 'install', 'ollama'], timeout=1200)
    elif sys.platform.startswith('linux'):
        emit({'status': 'Installing with the official script; it may ask for your password in the terminal'})
        code, out = run(['sh', '-c', 'curl -fsSL https://ollama.com/install.sh | sh'], timeout=1200)
    else:
        webbrowser.open('https://ollama.com/download')
        return 1, 'Install Ollama from the page that just opened, then press Start Ollama.'
    if code != 0:
        return code, out
    for _ in range(20):
        if ollama_exe():
            break
        time.sleep(0.5)
    if not ollama_exe():
        return 1, 'Installed, but Ollama was not found. Restart setup.'
    return start_ollama()


def ollama_models():
    try:
        _, d = http('GET', ollama_url() + '/api/tags', timeout=3)
        return [m['name'] for m in d.get('models', [])]
    except Exception:
        return None


def survey():
    node = None
    try:
        node = subprocess.check_output(['node', '-v'], text=True, timeout=8, creationflags=NO_WINDOW).strip()
    except Exception:
        pass
    models = ollama_models()
    return {
        'os': f'{platform.system()} {platform.release()}', 'cpus': os.cpu_count(), 'ram': total_ram_gb(), 'gpu': gpu(), 'gpuLoad': gpu_load(),
        'disk': shutil.disk_usage(Path.home()).free / 2**30, 'node': node, 'deps': (ROOT / 'node_modules').exists(),
        'ollama': ollama_exe(), 'running': models is not None, 'models': models or [],
    }


def recommend(m):
    """The best model when a usable GPU is found, the smaller one otherwise. The person can
    switch on the Local model step."""
    best, small = LADDER[0][0], LADDER[-1][0]
    g = m.get('gpu')
    if (m.get('disk') or 99) < 3:
        return small
    return best if g and g['vram'] >= 2 else small



def default_main(pid, models):
    if pid == 'anthropic':
        return next((m for m in ['claude-opus-5-5', 'claude-sonnet-5-5'] if m in models), models[0])
    if 'gpt-5.4-mini' in models:
        return 'gpt-5.4-mini'
    return next((m for m in models if re.match(r'^gpt-', m) and not re.search(r'mini|nano|preview|-\d{4}-\d{2}-\d{2}$', m)), models[0])


def default_fast(pid, models):
    if pid == 'anthropic':
        return next((m for m in ['claude-haiku-5-5'] if m in models), next((m for m in models if 'haiku' in m), models[0]))
    if 'gpt-5.4-nano' in models:
        return 'gpt-5.4-nano'
    return next((m for m in models if re.match(r'^gpt-.*mini', m) and not re.search(r'-\d{4}-\d{2}-\d{2}$', m)), models[0])


def list_models(pid, key):
    if pid == 'anthropic':
        _, d = http('GET', 'https://api.anthropic.com/v1/models?limit=100', {'x-api-key': key, 'anthropic-version': '2023-06-01'})
        return [m['id'] for m in d.get('data', [])]
    _, d = http('GET', 'https://api.openai.com/v1/models', {'Authorization': f'Bearer {key}'})
    ids = sorted((m for m in d.get('data', []) if re.match(r'^(gpt-|chatgpt|o\d)', m['id']) and not re.search(r'audio|realtime|transcribe|tts|image|search|embedding|instruct|moderation|codex', m['id'])), key=lambda m: -m.get('created', 0))
    return [m['id'] for m in ids]


SUGGESTED = {
    'anthropic': ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-1'],
    'openai': ['gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-5.4', 'gpt-5-mini', 'gpt-5-nano'],
}


def ordered(pid, models):
    top = [m for m in SUGGESTED.get(pid, []) if m in models]
    return top + [m for m in models if m not in top]


def env_key(pid):
    return 'ANTHROPIC_API_KEY' if pid == 'anthropic' else 'OPENAI_API_KEY'


def settings_from(c, env):
    """The .env updates for the choices made in the window. Empty key fields keep saved keys."""
    pid = c.get('provider')
    u = {'CODEARCH_SETUP_DONE': '1', 'CODEARCH_PREFS': '1'}
    if pid in ('anthropic', 'openai'):
        u['CODEARCH_PROVIDER'] = pid
        if c.get('key'):
            u[env_key(pid)] = c['key'].strip()
        if c.get('main'):
            u['CODEARCH_MODEL'] = c['main']
        if c.get('fast'):
            u['CODEARCH_FAST_MODEL'] = c['fast']
    # Keys for both providers are kept, so switching later needs no new key.
    for p, k in (c.get('keys') or {}).items():
        if p in ('anthropic', 'openai') and str(k or '').strip():
            u[env_key(p)] = str(k).strip()
    budget, upfront = str(c.get('budget') or ''), str(c.get('upfront') or '')
    if re.fullmatch(r'\d+', budget):
        u['CODEARCH_BUDGET'] = budget
    u['CODEARCH_UPFRONT'] = upfront if re.fullmatch(r'\d+', upfront) else ''
    off = not c.get('model')
    u['CODEARCH_LOCAL'] = '0' if off else ''
    u['CODEARCH_LOCAL_MODEL'] = '' if off else c['model']
    u['CODEARCH_LOCAL_BACKGROUND'] = '' if c.get('background', 'auto') == 'auto' else c['background']
    u['CODEARCH_GPU_BUSY'] = c.get('gpu_busy') if c.get('gpu_busy') in ('cpu', 'skip', 'gpu') else ''
    if c.get('github'):
        u['GITHUB_TOKEN'] = c['github'].strip()
    return u


# ---------------------------------------------------------------- checks
def run_checks(c, emit):
    """Saves settings, then checks every part. emit(key, state, text) for each step."""
    results = {}

    def mark(key, state, text):
        results[key] = (state, text)
        emit({'key': key, 'state': state, 'text': text})

    pid = c.get('provider')
    model = c.get('model') or None
    repo = (c.get('repo') or str(ROOT)).strip()
    mark('save', 'run', 'Writing .env')
    try:
        u = settings_from(c, read_env())
        write_env(u)
        env = read_env()
        mark('save', 'ok', f'{len([k for k, v in u.items() if v])} settings written to .env (git ignored)')
    except Exception as e:
        mark('save', 'fail', str(e))
        return results

    mark('node', 'run', 'Checking Node')
    try:
        v = subprocess.check_output(['node', '-v'], text=True, creationflags=NO_WINDOW).strip()
        if int(v.lstrip('v').split('.')[0]) < 18:
            mark('node', 'fail', f'{v}: Node 18 or newer is needed')
            return results
        if not (ROOT / 'node_modules').exists():
            mark('node', 'run', f'{v}, installing dependencies')
            code, out = run([NPM, 'install'])
            if code:
                mark('node', 'fail', 'npm install failed: ' + out.strip().splitlines()[-1][:200])
                return results
        mark('node', 'ok', f'{v}, dependencies installed')
    except Exception as e:
        mark('node', 'fail', f'Node not found ({e})')
        return results

    mark('tests', 'run', 'Running the test suite')
    code, out = run([NPM, 'test'], timeout=900)
    m = re.search(r'(\d+) passed(, some failed)?', out)
    fails = re.findall(r'^FAIL (.+)$', out, re.M)
    if m:
        mark('tests', 'ok' if code == 0 and not m.group(2) else 'fail', f'{m.group(1)} passed' + (f'; failed: {", ".join(fails[:3])}' if fails else ''))
    else:
        mark('tests', 'fail', (out.strip().splitlines() or ['no output'])[-1][:200])

    load = gpu_load()
    busy_choice = (c.get('gpu_busy') or 'ask') if load and load['busy'] else None
    if busy_choice == 'gpu':
        busy_choice = None
    if not model:
        mark('local', 'skip', 'No local model chosen')
    elif busy_choice == 'skip':
        mark('local', 'skip', f"GPU busy ({load['text']}), skipped as chosen")
    else:
        mark('local', 'run', f'Asking {model}' + (' on the CPU: the GPU is busy' if busy_choice else ''))
        try:
            schema = {'type': 'object', 'properties': {'purpose': {'type': 'string'}, 'difficulty': {'type': 'string', 'enum': ['easy', 'hard']}}, 'required': ['purpose', 'difficulty']}
            sample = 'function total(items) {\n  let sum = 0;\n  for (const x of items) if (x.active) sum += x.price * x.qty;\n  return sum;\n}'
            t0 = time.time()
            _, d = http('POST', ollama_url() + '/api/chat', body={'model': model, 'stream': False, 'think': False, 'format': schema, 'options': {'temperature': 0, 'num_predict': 80, 'num_ctx': 4096, **({'num_gpu': 0} if busy_choice else {})},
                                                               'messages': [{'role': 'system', 'content': 'Answer in JSON: "purpose" (what the function is for, at most 20 words) and "difficulty" ("easy" or "hard").'},
                                                                            {'role': 'user', 'content': 'Code:\n```js\n' + sample + '\n```'}]}, timeout=300)
            secs = time.time() - t0
            ans = json.loads(d['message']['content'])
            place = ''
            try:
                _, ps = http('GET', ollama_url() + '/api/ps', timeout=5)
                pm = next((x for x in ps.get('models', []) if model in (x.get('name'), x.get('model'))), None)
                if pm and pm.get('size'):
                    share = pm.get('size_vram', 0) / pm['size']
                    place = ' on GPU' if share > 0.95 else ' on GPU and CPU' if share > 0.05 else ' on CPU'
            except Exception:
                pass
            if busy_choice:
                place += ' (GPU busy)'
            mark('local', 'ok', f'{model}{place}, {secs:.1f}s including load: "{ans.get("purpose", "")[:90]}" ({ans.get("difficulty")})')
        except Exception as e:
            mark('local', 'fail', f'{model}: {http_error(e)}')

    mark('analyze', 'run', f'Analyzing {repo}')
    out_json = Path(tempfile.gettempdir()) / f'codearch-onboard-{os.getpid()}.json'
    code, out = run(['node', 'bin/codearch.js', repo, '--json', str(out_json)], timeout=1200)
    if code == 0 and out_json.exists():
        g = json.loads(out_json.read_text(encoding='utf8'))
        fns = [fn for f in g['files'].values() for fn in f['functions']]
        t = {k: sum(1 for fn in fns if fn.get('tier') == k) for k in ('trivial', 'easy', 'hard')}
        mark('analyze', 'ok', f"{g['stats']['logic']} files, {len(fns)} functions: {t['trivial']} simple, {t['easy']} straightforward, {t['hard']} worth studying")
        try:
            out_json.unlink()
        except OSError:
            pass
    else:
        mark('analyze', 'fail', (out.strip().splitlines() or ['failed'])[-1][:200])

    app_check(repo, model, pid, c.get('cloud_check'), mark)

    if pid not in ('anthropic', 'openai'):
        mark('cloud', 'skip', 'No cloud AI chosen')
    elif not c.get('cloud_check'):
        mark('cloud', 'skip', 'Not selected')
    else:
        key = env.get(env_key(pid), '')
        names = [x for x in [env.get('CODEARCH_MODEL'), env.get('CODEARCH_FAST_MODEL')] if x]
        if not names and key:
            # Verify was not pressed: pick the default models from the key's list and save them.
            try:
                listed = list_models(pid, key)
                names = [default_main(pid, listed), default_fast(pid, listed)]
                write_env({'CODEARCH_MODEL': names[0], 'CODEARCH_FAST_MODEL': names[1]})
            except Exception as e:
                mark('cloud', 'fail', f'Key check failed: {http_error(e)}')
                names = None
        if names is None:
            pass
        elif not names:
            mark('cloud', 'fail', 'No API key saved')
        else:
            notes, ok = [], True
            for name in dict.fromkeys(names):
                try:
                    t0 = time.time()
                    if pid == 'anthropic':
                        http('POST', 'https://api.anthropic.com/v1/messages', {'x-api-key': key, 'anthropic-version': '2023-06-01'}, {'model': name, 'max_tokens': 8, 'messages': [{'role': 'user', 'content': 'Reply with OK.'}]}, timeout=60)
                    else:
                        http('POST', 'https://api.openai.com/v1/chat/completions', {'Authorization': f'Bearer {key}'}, {'model': name, 'max_completion_tokens': 400, **({'reasoning_effort': 'low'} if re.match(r'^(gpt-5|o\d)', name) else {}), 'messages': [{'role': 'user', 'content': 'Reply with OK.'}]}, timeout=60)
                    notes.append(f'{name} {time.time() - t0:.1f}s')
                except Exception as e:
                    ok = False
                    notes.append(f'{name}: {http_error(e)}')
            mark('cloud', 'ok' if ok else 'fail', ', '.join(notes))

    # Every AI feature once, through the app's own API (scripts/test-ai.js), on this project.
    if pid not in ('anthropic', 'openai'):
        mark('aiflow', 'skip', 'No cloud AI chosen')
    elif not c.get('ai_flow'):
        mark('aiflow', 'skip', 'Not selected')
    else:
        mark('aiflow', 'run', 'Explain, concepts, questions, saved answers: a minute or two')
        code, out = run(['node', '--liftoff-only', 'scripts/test-ai.js', str(ROOT)], timeout=900)
        path = ROOT / 'onboarding' / f"ai-{datetime.now().strftime('%Y%m%d-%H%M')}.txt"
        path.write_text(out, encoding='utf8')
        summary = next((l.strip() for l in reversed(out.splitlines()) if 'passed' in l), (out.strip().splitlines() or ['no output'])[-1])
        fails = [l.strip()[6:].split('  (')[0] for l in out.splitlines() if l.startswith('FAIL')]
        mark('aiflow', 'ok' if code == 0 else 'fail', summary[:200] + (f'; failed: {", ".join(fails[:3])}' if fails else '') + f' (answers in onboarding/{path.name})')

    tok = env.get('GITHUB_TOKEN')
    if not tok:
        mark('github', 'skip', 'No token')
    else:
        try:
            _, d = http('GET', 'https://api.github.com/user', {'Authorization': f'Bearer {tok}', 'User-Agent': 'codearch', 'Accept': 'application/vnd.github+json'})
            mark('github', 'ok', f"Signed in as {d.get('login')}")
        except Exception as e:
            mark('github', 'fail', http_error(e))

    if not c.get('bench') or not model:
        mark('bench', 'skip', 'Not selected' if model else 'No local model')
    else:
        mark('bench', 'run', 'Comparing installed models, a few minutes')
        bench_repo = repo if Path(repo).is_dir() else str(ROOT)
        code, out = run(['node', 'scripts/bench-local.js', bench_repo], timeout=3600)
        path = ROOT / 'onboarding' / f"bench-{datetime.now().strftime('%Y%m%d-%H%M')}.txt"
        path.write_text(out, encoding='utf8')
        lines = [l.strip() for l in out.splitlines() if re.search(r'per function|invented names|agreement', l)]
        mark('bench', 'ok' if code == 0 else 'fail', ' · '.join(lines[:5])[:400] + f' (full output in onboarding/{path.name})')
    return results


def app_check(repo, model, pid, cloud, mark):
    mark('app', 'run', 'Starting CodeArch')
    port = free_port()
    proc = subprocess.Popen(['node', 'bin/codearch.js', repo, '--port', str(port), '--no-open'], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NO_WINDOW)
    base = f'http://127.0.0.1:{port}'
    notes = []
    try:
        st = None
        for _ in range(600):
            time.sleep(0.5)
            try:
                _, st = http('GET', base + '/api/status', timeout=3)
                if st.get('phase') in ('ready', 'error'):
                    break
            except Exception:
                pass
        if not st or st.get('phase') != 'ready':
            return mark('app', 'fail', f"Did not get ready ({(st or {}).get('error') or (st or {}).get('phase')})")
        notes.append('analysis ready')
        _, g = http('GET', base + '/api/graph', timeout=30)
        fns = [(p, fn) for p, f in g['files'].items() for fn in f['functions']]
        if model:
            L = {}
            for _ in range(120):
                _, L = http('GET', base + '/api/local', timeout=5)
                if L.get('status') not in ('checking', 'waiting'):
                    break
                time.sleep(0.5)
            if L.get('status') == 'gpu-busy':
                notes.append('GPU busy: the app asked, answered Run on CPU')
                http('POST', base + '/api/local/device', body={'choice': 'cpu'})
                for _ in range(60):
                    time.sleep(0.5)
                    _, L = http('GET', base + '/api/local', timeout=5)
                    if L.get('status') not in ('checking', 'waiting', 'gpu-busy'):
                        break
            if L.get('status') in ('off', 'error'):
                notes.append(f"local model {L.get('status')}: {L.get('reason') or L.get('error')}")
            else:
                target = next((f'{p}#{fn["name"]}' for p, fn in fns if fn.get('tier') == 'easy' and not fn.get('tierFloor')), None)
                if target:
                    mark('app', 'run', f'Local model reading {target.split("#")[1]} through the app')
                    http('POST', base + '/api/local/focus', body={'ids': [target]})
                    got = None
                    for _ in range(240):
                        time.sleep(0.5)
                        _, L = http('GET', base + '/api/local', timeout=5)
                        got = next((u for u in L.get('updates', []) if u.get('id') == target), None)
                        if got:
                            break
                    mode = 'whole repo' if L.get('background') else 'reads what you open'
                    notes.append(f"{L.get('model')} on {L.get('device') or '?'}, {mode}: " + (f'"{(got.get("text") or "")[:60]}"' if got else 'no answer within 2 minutes'))
        if pid in ('anthropic', 'openai') and cloud and st.get('ai'):
            hard = next((f'{p}#{fn["name"]}' for p, fn in fns if fn.get('tier') == 'hard'), None)
            if hard:
                mark('app', 'run', f'Cloud explaining {hard.split("#")[1]}')
                try:
                    _, r = http('POST', base + '/api/explain-fn', body={'id': hard}, timeout=180)
                    u = next((x for x in r.get('updates', []) if x.get('id') == hard), None)
                    notes.append(f'cloud: "{(u or {}).get("text", "")[:60]}"' if u else f"cloud: {r.get('error') or 'no answer'}")
                except Exception as e:
                    notes.append(f'cloud failed: {http_error(e)}')
        _, ans = http('GET', base + '/api/search?q=' + urllib.request.quote('load config'), timeout=30)
        notes.append(f'search {len(ans)} files')
        bad = any(re.search(r'local model (off|error)|no answer|cloud failed', n) for n in notes)
        mark('app', 'warn' if bad else 'ok', ' · '.join(notes))
    except Exception as e:
        mark('app', 'fail', ' · '.join(notes + [http_error(e)]))
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except Exception:
            proc.kill()


# ---------------------------------------------------------------- local web server for the window
TOKEN = secrets.token_urlsafe(24)
LAST_BEAT = [time.time()]
ACTIVE = [0]  # streams in progress (downloads, installs, checks): setup stays open while any runs
LAUNCHED = [False]  # started from `codearch`: it opens the app itself once setup ends
UI_FILE = Path(__file__).with_name('ui.html')


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send_json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def allowed(self):
        # Only this machine, only this window: the token is in the page and nowhere else.
        host = (self.headers.get('Host') or '').split(':')[0]
        return host in ('127.0.0.1', 'localhost') and self.headers.get('X-Token') == TOKEN

    def stream(self):
        self.send_response(200)
        self.send_header('Content-Type', 'application/x-ndjson')
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        lock = threading.Lock()

        def emit(obj):
            LAST_BEAT[0] = time.time()
            with lock:
                try:
                    self.wfile.write((json.dumps(obj) + '\n').encode())
                    self.wfile.flush()
                except OSError:
                    pass
        return emit

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == '/':
            if parse_qs(u.query).get('t', [''])[0] != TOKEN:
                return self.send_json(403, {'error': 'forbidden'})
            html = UI_FILE.read_text(encoding='utf8').replace('__TOKEN__', TOKEN).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            return self.wfile.write(html)
        self.send_json(404, {'error': 'not found'})

    def do_POST(self):
        if not self.allowed():
            return self.send_json(403, {'error': 'forbidden'})
        n = int(self.headers.get('Content-Length') or 0)
        try:
            b = json.loads(self.rfile.read(n) or b'{}')
        except ValueError:
            b = {}
        p = urlparse(self.path).path
        LAST_BEAT[0] = time.time()
        try:
            if p == '/api/beat':
                return self.send_json(200, {'ok': True})
            if p == '/api/state':
                env = read_env()
                m = survey()
                return self.send_json(200, {
                    'machine': m, 'recommended': recommend(m), 'ladder': [{'id': i, 'gb': gb, 'note': n} for i, gb, n in LADDER], 'embed': {'id': EMBED[0], 'gb': EMBED[1]} if EMBED else None, 'repo': str(ROOT), 'platform': sys.platform,
                    'canWinget': bool(WIN and shutil.which('winget')),
                    'saved': {'anthropic': bool(env.get('ANTHROPIC_API_KEY')), 'openai': bool(env.get('OPENAI_API_KEY')), 'github': bool(env.get('GITHUB_TOKEN'))},
                    'env': {k: env.get(k, '') for k in ['CODEARCH_PROVIDER', 'CODEARCH_MODEL', 'CODEARCH_FAST_MODEL', 'CODEARCH_BUDGET', 'CODEARCH_UPFRONT', 'CODEARCH_LOCAL', 'CODEARCH_LOCAL_MODEL', 'CODEARCH_LOCAL_BACKGROUND', 'CODEARCH_GPU_BUSY']},
                })
            if p in ('/api/action', '/api/pull', '/api/checks'):
                ACTIVE[0] += 1
            if p == '/api/action':
                emit = self.stream()
                name = b.get('name')
                if name == 'npm-install':
                    code, out = run([NPM, 'install'])
                elif name == 'install-ollama':
                    code, out = install_ollama(emit)
                elif name == 'start-ollama' and ollama_exe():
                    code, out = start_ollama()
                elif name == 'get-ollama':
                    webbrowser.open('https://ollama.com/download')
                    code, out = 0, 'Opened ollama.com/download'
                else:
                    code, out = 1, 'Not available here'
                tail = [l for l in out.strip().splitlines() if l.strip()][-3:]
                return emit({'done': True, 'ok': code == 0, 'text': '\n'.join(tail)})
            if p == '/api/pull':
                emit = self.stream()
                model = b.get('model')
                if model not in [x[0] for x in LADDER] + ([EMBED[0]] if EMBED else []):
                    return emit({'done': True, 'ok': False, 'text': 'Unknown model'})
                try:
                    req = urllib.request.Request(ollama_url() + '/api/pull', data=json.dumps({'model': model, 'stream': True}).encode(), method='POST', headers={'Content-Type': 'application/json'})
                    with urllib.request.urlopen(req, timeout=3600) as r:
                        for line in r:
                            try:
                                d = json.loads(line)
                            except ValueError:
                                continue
                            if d.get('error'):
                                return emit({'done': True, 'ok': False, 'text': d['error']})
                            emit({'status': d.get('status', ''), 'completed': d.get('completed'), 'total': d.get('total')})
                    return emit({'done': True, 'ok': True})
                except Exception as e:
                    return emit({'done': True, 'ok': False, 'text': http_error(e)})
            if p == '/api/verify-key':
                pid = b.get('provider')
                key = (b.get('key') or '').strip() or read_env().get(env_key(pid), '')
                if not key:
                    return self.send_json(200, {'ok': False, 'error': 'Enter a key first.'})
                try:
                    models = list_models(pid, key)
                except Exception as e:
                    return self.send_json(200, {'ok': False, 'error': http_error(e)})
                if not models:
                    return self.send_json(200, {'ok': False, 'error': 'The key works but has no chat models.'})
                return self.send_json(200, {'ok': True, 'models': ordered(pid, models), 'suggested': [m for m in SUGGESTED.get(pid, []) if m in models], 'main': default_main(pid, models), 'fast': default_fast(pid, models)})
            if p == '/api/verify-github':
                tok = (b.get('token') or '').strip() or read_env().get('GITHUB_TOKEN', '')
                if not tok:
                    return self.send_json(200, {'ok': False, 'error': 'Enter a token first.'})
                try:
                    _, d = http('GET', 'https://api.github.com/user', {'Authorization': f'Bearer {tok}', 'User-Agent': 'codearch', 'Accept': 'application/vnd.github+json'})
                    return self.send_json(200, {'ok': True, 'login': d.get('login')})
                except Exception as e:
                    return self.send_json(200, {'ok': False, 'error': http_error(e)})
            if p == '/api/checks':
                emit = self.stream()
                results = run_checks(b, emit)
                stamp = datetime.now().strftime('%Y%m%d-%H%M')
                report = ROOT / 'onboarding' / f'report-{stamp}.txt'
                m = survey()
                lines = [f'CodeArch setup report {stamp}',
                         f"Machine: {m['os']}, RAM {m['ram'] or 0:.0f} GB, GPU {(m['gpu'] or {}).get('name', 'none')}, disk free {m['disk']:.0f} GB",
                         f"Local model: {b.get('model') or 'off'}, reading {b.get('background', 'auto')}", f"Cloud: {b.get('provider')}, main {b.get('main') or 'default'}, fast {b.get('fast') or 'default'}",
                         f"Repo: {b.get('repo')}", ''] + [f'[{st.upper():4}] {k:8} {t}' for k, (st, t) in results.items()]
                report.write_text('\n'.join(lines) + '\n', encoding='utf8')
                return emit({'done': True, 'report': f'onboarding/{report.name}', 'failed': [k for k, (st, _) in results.items() if st == 'fail']})
            if p == '/api/launch':
                if os.environ.get('CODEARCH_FROM_CLI'):
                    LAUNCHED[0] = True
                    return self.send_json(200, {'ok': True})
                try:
                    http('POST', 'http://127.0.0.1:4317/api/setup/reload', body={}, timeout=3)
                    webbrowser.open('http://127.0.0.1:4317/?home=1')
                    return self.send_json(200, {'ok': True})
                except Exception:
                    pass
                subprocess.Popen(['node', 'bin/codearch.js'], cwd=ROOT, creationflags=0x00000010 if WIN else 0, start_new_session=not WIN)
                return self.send_json(200, {'ok': True})
            return self.send_json(404, {'error': 'not found'})
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            if p in ('/api/action', '/api/pull', '/api/checks'):
                ACTIVE[0] -= 1
                LAST_BEAT[0] = time.time()


def open_window(url):
    """An app window without browser chrome when Edge or Chrome is there, else the default browser."""
    candidates = []
    if WIN:
        for base in [os.environ.get('PROGRAMFILES(X86)', ''), os.environ.get('PROGRAMFILES', ''), os.environ.get('LOCALAPPDATA', '')]:
            candidates += [Path(base) / 'Microsoft/Edge/Application/msedge.exe', Path(base) / 'Google/Chrome/Application/chrome.exe']
    elif sys.platform == 'darwin':
        candidates += [Path('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), Path('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')]
    else:
        candidates += [Path(p) for p in filter(None, [shutil.which('google-chrome'), shutil.which('chromium'), shutil.which('microsoft-edge')])]
    profile = Path(tempfile.gettempdir()) / 'codearch-onboard-window'
    for exe in candidates:
        if exe.exists():
            subprocess.Popen([str(exe), f'--app={url}', '--window-size=1080,760', f'--user-data-dir={profile}', '--no-first-run', '--no-default-browser-check',
                              '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return
    webbrowser.open(url)


def main():
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    url = f'http://127.0.0.1:{server.server_address[1]}/?t={TOKEN}'
    threading.Thread(target=server.serve_forever, daemon=True).start()
    if '--no-window' in sys.argv:
        print(url, flush=True)
    else:
        print(f'CodeArch setup is open in its own window. If it did not open, visit: {url}', flush=True)
        open_window(url)
    # The page beats every few seconds; when the window is closed the setup stops.
    try:
        # A minimized window's timers are slowed by the browser, so a running download also keeps setup open.
        while (time.time() - LAST_BEAT[0] < 45 or ACTIVE[0] > 0) and not LAUNCHED[0]:
            time.sleep(2)
    except KeyboardInterrupt:
        pass
    server.shutdown()


if __name__ == '__main__':
    main()
