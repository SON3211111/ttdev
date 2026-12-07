// Kaggle 추론 노트북 생성(2026-12-07). 사용: node scripts/assistant-eval/finetune/kaggle-eval/make-notebook.mjs → kaggle-eval/kaggle-infer.ipynb
// 노트북은 프롬프트를 만들지 않는다. 붙인 데이터셋의 requests.jsonl 본문을 /api/chat에 그대로 보내고 원문을 outputs-<라벨>.jsonl로 적는다.
// 엔진 설정(Ollama 버전·GGUF/Modelfile 해시·문맥 길이·병렬 수·flash attention)은 export가 쓴 manifest.json에서 읽는다(값의 출처: lib.mjs ENGINE).
import { writeFileSync } from 'node:fs'
import { HERE } from './lib.mjs'

const lines = src => src.trim().split('\n').map((l, i, a) => i < a.length - 1 ? l + '\n' : l)
const code = src => ({ cell_type: 'code', execution_count: null, metadata: {}, outputs: [], source: lines(src) })
const md = src => ({ cell_type: 'markdown', metadata: {}, source: lines(src) })

const cells = [
  md(`# t&tech 비서 평가 — Kaggle GPU 추론(원문 생성만)
설정: 오른쪽 패널 **Accelerator = GPU T4 x2**(한 장만 씀), **Internet = On**.
Add Input: ① 모델 데이터셋(\`v2-e2-q4_k_m.gguf\`), ② 요청 데이터셋(export.mjs가 만든 \`upload/<라벨>/\` 폴더: requests.jsonl·manifest.json·Modelfile.e2). 요청 데이터셋은 여러 개 붙여도 된다(라벨마다 따로 돈다).
**Run All** → 끝나면 마지막 셀 링크로 \`outputs-<라벨>.jsonl\`과 \`run-info-<라벨>.json\`을 받는다. 세션이 끊기면 다시 Run All(이미 적힌 id는 건너뛴다).
서버 실행·SQL·검산·채점은 여기서 하지 않는다(로컬 replay.mjs).`),
  code(`# ── 설정(보통 그대로) ──
LABELS = None        # None이면 붙인 요청 데이터셋 전부. 일부만: ['parity10-r1']
GPU = '0'            # T4 한 장만 쓴다(두 장에 나눠 올리면 계산 순서가 달라질 수 있다)`),
  code(`import glob, json, os, hashlib, subprocess, time, urllib.request
def sha256_file(path, chunk=1 << 24):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for b in iter(lambda: f.read(chunk), b''): h.update(b)
    return h.hexdigest()
jobs = []
for mf in sorted(glob.glob('/kaggle/input/**/manifest.json', recursive=True)):
    m = json.load(open(mf))
    if LABELS and m['label'] not in LABELS: continue
    d = os.path.dirname(mf)
    req = os.path.join(d, 'requests.jsonl')
    got = sha256_file(req)
    assert got == m['requestsSha'], f"requests.jsonl 해시 불일치 {m['label']}: {got}"
    jobs.append({'label': m['label'], 'dir': d, 'manifest': m, 'requests': [json.loads(l) for l in open(req, encoding='utf-8') if l.strip()]})
assert jobs, '요청 데이터셋(manifest.json)을 찾지 못함'
ENGINE = jobs[0]['manifest']['engine']
for j in jobs:
    e = j['manifest']['engine']
    assert all(e[k] == ENGINE[k] for k in ['ollamaVersion', 'contextLength', 'numParallel', 'flashAttention', 'kvCacheType']), f"라벨마다 엔진 설정이 다름: {j['label']}"
MODELS = {}
for j in jobs: MODELS.update(j['manifest']['engine']['models'])
for j in jobs: print(j['label'], j['manifest']['job'], len(j['requests']), '요청', '가명' if j['manifest']['pseudonymized'] else '원본')
print('엔진:', {k: v for k, v in ENGINE.items() if k != 'models'}, '모델:', list(MODELS))`),
  code(`# GGUF 확인: 올린 파일이 로컬 e2와 같은 바이트인지(sha256). 다르면 여기서 멈춘다.
GGUF = {}
for name, spec in MODELS.items():
    if spec['source'] != 'gguf': continue
    found = glob.glob(f"/kaggle/input/**/{spec['ggufFile']}", recursive=True)
    assert len(found) == 1, f"{spec['ggufFile']}를 하나만 붙여야 함: {found}"
    size = os.path.getsize(found[0])
    assert size == spec['ggufBytes'], f'크기 불일치 {size} != {spec["ggufBytes"]}'
    t = time.time(); got = sha256_file(found[0])
    print(name, found[0], size, got, f'{time.time() - t:.0f}s')
    assert got == spec['ggufSha'], f"GGUF sha256 불일치: {got} != {spec['ggufSha']}"
    GGUF[name] = found[0]`),
  code(`# Ollama 설치(로컬과 같은 버전으로 고정)
import subprocess
subprocess.run('apt-get install -y -qq zstd pciutils > /dev/null 2>&1 || true', shell=True)
r = subprocess.run(f"curl -fsSL https://ollama.com/install.sh | OLLAMA_VERSION={ENGINE['ollamaVersion']} sh", shell=True, capture_output=True, text=True)
print(r.stdout[-1500:], r.stderr[-1500:])
print(subprocess.run(['ollama', '--version'], capture_output=True, text=True).stdout)`),
  code(`# 서버 시작: 로컬 dev-ollama와 같은 서버 설정(병렬 1, flash attention 끔, KV 캐시 기본, 문맥 기본값 고정)
env = dict(os.environ, OLLAMA_HOST='127.0.0.1:11434', OLLAMA_NUM_PARALLEL=str(ENGINE['numParallel']), OLLAMA_CONTEXT_LENGTH=str(ENGINE['contextLength']),
           OLLAMA_FLASH_ATTENTION='1' if ENGINE['flashAttention'] else '0', OLLAMA_KV_CACHE_TYPE=ENGINE['kvCacheType'], OLLAMA_MAX_LOADED_MODELS='2',
           OLLAMA_KEEP_ALIVE='60m', CUDA_VISIBLE_DEVICES=GPU)
subprocess.run('pkill -f "ollama serve" || true', shell=True)
serve_log = open('/kaggle/working/ollama-serve.log', 'w')
server = subprocess.Popen(['ollama', 'serve'], env=env, stdout=serve_log, stderr=subprocess.STDOUT)
API = 'http://127.0.0.1:11434'
def call(path, body=None, timeout=900):
    req = urllib.request.Request(API + path, data=None if body is None else json.dumps(body).encode('utf-8'), headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as res: return json.loads(res.read().decode('utf-8'))
for _ in range(60):
    try: version = call('/api/version')['version']; break
    except Exception: time.sleep(1)
print('ollama', version)
assert version == ENGINE['ollamaVersion'], f"Ollama 버전 불일치 {version} != {ENGINE['ollamaVersion']}"`),
  code(`# 모델 만들기: e2는 올린 GGUF + 같은 Modelfile(TEMPLATE·PARAMETER), qwen2.5:7b는 공식 저장소에서 받는다. 만든 뒤 해시로 확인한다.
def modelfile_check(name, spec):
    text = subprocess.run(['ollama', 'show', name, '--modelfile'], capture_output=True, text=True, env=env).stdout.replace('\\r\\n', '\\n')
    ls = text.split('\\n')
    frm = next(l for l in ls if l.startswith('FROM '))
    rest = '\\n'.join(l for l in ls if not l.startswith('#') and not l.startswith('FROM ')).strip()
    blob_ok = frm.strip().endswith('sha256-' + spec['ggufSha'])
    mf = hashlib.sha256(rest.encode('utf-8')).hexdigest()
    print(name, '| 가중치 블롭', '일치' if blob_ok else '불일치 ' + frm, '| 템플릿·파라미터', '일치' if mf == spec['modelfileSha'] else '불일치 ' + mf)
    assert blob_ok and mf == spec['modelfileSha'], f'{name}: 로컬과 다른 모델'
for name, spec in MODELS.items():
    if spec['source'] == 'gguf':
        src = glob.glob(f"/kaggle/input/**/{spec['modelfile']}", recursive=True)[0]
        body = open(src, encoding='utf-8').read().split('\\n')
        assert body[0].startswith('FROM ')
        body[0] = 'FROM ' + GGUF[name]
        os.makedirs('/kaggle/working/model', exist_ok=True)
        path = f'/kaggle/working/model/Modelfile-{name}'
        open(path, 'w', encoding='utf-8').write('\\n'.join(body))
        r = subprocess.run(['ollama', 'create', name, '-f', path], capture_output=True, text=True, env=env)
    else:
        r = subprocess.run(['ollama', 'pull', name], capture_output=True, text=True, env=env)
    print(r.stdout[-500:], r.stderr[-500:])
    modelfile_check(name, spec)`),
  code(`# 실행: 요청 본문을 그대로 /api/chat에 보낸다(한 번에 하나). 모델별로 묶어 돌리되 모델 안의 순서는 그대로. 이미 적힌 id는 건너뛴다.
def body_of(r):
    b = {'model': r['model'], 'messages': r['messages']}
    if r['format'] is not None: b['format'] = r['format']
    if r['options'] is not None: b['options'] = r['options']
    b.update(r['extra']); b['stream'] = False
    return b
for j in jobs:
    out = f"/kaggle/working/outputs-{j['label']}.jsonl"
    done = set(r['id'] for r in (json.loads(l) for l in open(out, encoding='utf-8')) if not r['error']) if os.path.exists(out) else set()  # 실패한 줄은 다시 시도
    todo = sorted([r for r in j['requests'] if r['id'] not in done], key=lambda r: list(MODELS).index(r['model']))
    # 미리 올리기(시간 측정에서 적재 시간 빼기): 모델·num_ctx 조합마다 빈 생성 한 번
    for key in sorted(set((r['model'], json.dumps((r['options'] or {}).get('num_ctx'))) for r in todo)):
        opts = {} if json.loads(key[1]) is None else {'num_ctx': json.loads(key[1])}
        t = time.time(); call('/api/generate', {'model': key[0], 'prompt': '', 'options': opts, 'keep_alive': '60m', 'stream': False}); print('적재', key, f'{time.time() - t:.1f}s')
    print(j['label'], '남은 요청', len(todo))
    with open(out, 'a', encoding='utf-8') as f:
        for n, r in enumerate(todo, 1):
            t = time.time()
            try:
                d = call('/api/chat', body_of(r))
                row = {'id': r['id'], 'sha': r['sha'], 'content': d.get('message', {}).get('content', ''), 'eval_count': d.get('eval_count'), 'prompt_eval_count': d.get('prompt_eval_count'),
                       'total_duration': d.get('total_duration'), 'load_duration': d.get('load_duration'), 'seconds': round(time.time() - t, 3), 'done_reason': d.get('done_reason'), 'error': None}
            except Exception as e:
                row = {'id': r['id'], 'sha': r['sha'], 'content': None, 'seconds': round(time.time() - t, 3), 'error': repr(e)[:500]}
            f.write(json.dumps(row, ensure_ascii=False) + '\\n'); f.flush()
            if n % 10 == 0 or n == len(todo) or row['error']: print(n, r['id'], row['seconds'], 's', row['error'] or '')`),
  code(`# 요약·환경 기록: GPU에 다 올라갔는지(PROCESSOR 100% GPU), 문맥 길이, 잘린 입력이 있는지(prompt_eval_count가 문맥 길이에 닿음)
ps = subprocess.run(['ollama', 'ps'], capture_output=True, text=True, env=env).stdout; print(ps)
serve_log.flush()
runner = [l.strip() for l in open('/kaggle/working/ollama-serve.log', encoding='utf-8', errors='replace') if 'starting llama-server' in l]
print('
'.join(runner))  # 로컬 dev-ollama 로그의 같은 줄과 비교: -c, -np, --flash-attn, -b/-ub, --context-shift
gpu = subprocess.run(['nvidia-smi', '--query-gpu=name,driver_version,memory.total', '--format=csv,noheader'], capture_output=True, text=True).stdout.strip(); print(gpu)
for j in jobs:
    out = f"/kaggle/working/outputs-{j['label']}.jsonl"
    rows = list({r['id']: r for r in (json.loads(l) for l in open(out, encoding='utf-8'))}.values())  # 같은 id는 마지막 줄
    ok = [r for r in rows if not r['error']]
    secs = sorted(r['seconds'] for r in ok)
    ctx = {r['id']: (r['options'] or {}).get('num_ctx', ENGINE['contextLength']) for r in j['requests']}
    near = [r['id'] for r in ok if r.get('prompt_eval_count') and r['prompt_eval_count'] >= ctx[r['id']] - 16]
    info = {'label': j['label'], 'rows': len(rows), 'errors': len(rows) - len(ok), 'median_seconds': secs[len(secs) // 2] if secs else None, 'total_seconds': round(sum(secs), 1),
            'ollama_version': version, 'gpu': gpu, 'ollama_ps': ps, 'models': MODELS, 'requestsSha': j['manifest']['requestsSha'],
            'server_env': {k: env[k] for k in ['OLLAMA_NUM_PARALLEL', 'OLLAMA_CONTEXT_LENGTH', 'OLLAMA_FLASH_ATTENTION', 'OLLAMA_KV_CACHE_TYPE', 'CUDA_VISIBLE_DEVICES']},
            'context_limit_hits': near, 'llama_server_cmds': runner}
    json.dump(info, open(f"/kaggle/working/run-info-{j['label']}.json", 'w'), ensure_ascii=False, indent=1)
    print(j['label'], {k: info[k] for k in ['rows', 'errors', 'median_seconds', 'total_seconds', 'context_limit_hits']})`),
  code(`from IPython.display import FileLink, display
for p in sorted(glob.glob('/kaggle/working/outputs-*.jsonl') + glob.glob('/kaggle/working/run-info-*.json')): display(FileLink(os.path.relpath(p, '/kaggle/working')))`),
]
const nb = { cells, metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' }, language_info: { name: 'python' },
  kaggle: { accelerator: 'nvidiaTeslaT4', isInternetEnabled: true, isGpuEnabled: true } }, nbformat: 4, nbformat_minor: 4 }
writeFileSync(`${HERE}/kaggle-infer.ipynb`, JSON.stringify(nb, null, 1) + '\n')
console.log('saved', `${HERE}/kaggle-infer.ipynb`)
