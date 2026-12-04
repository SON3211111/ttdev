// Kaggle 노트북 생성(2026-12-04): Qwen2.5-7B-Instruct QLoRA(Unsloth) → val 채점 → GGUF(q4_k_m) 내보내기.
// 2판(2026-12-04): 설정 셀(RUN·EPOCHS·PACKING), packing 기본 끔, 손실 대상 확인(시스템 프롬프트가 섞이면 멈춤),
// val 요약·설정·손실 기록을 {RUN}-report.json으로 저장, 결과 파일 이름에 RUN, 마지막에 다운로드 링크 셀.
// 사용: node make-notebook.mjs → kaggle/ttech-planner-7b.ipynb
import { mkdirSync, writeFileSync } from 'node:fs'

const code = src => ({ cell_type: 'code', execution_count: null, metadata: {}, outputs: [], source: src.trim().split('\n').map((l, i, a) => i < a.length - 1 ? l + '\n' : l) })
const md = src => ({ cell_type: 'markdown', metadata: {}, source: src.trim().split('\n').map((l, i, a) => i < a.length - 1 ? l + '\n' : l) })

const cells = [
  md(`# t&tech 업무 비서 질문 이해 모델 — Qwen2.5-7B QLoRA (시험용)
설정: 오른쪽 패널 **Accelerator = GPU T4 x2**, **Internet = On**. 데이터셋(train.jsonl, val.jsonl)을 Add Input으로 붙인 뒤 **Run All**.
첫 코드 셀의 **RUN·EPOCHS**만 바꿔 여러 번 돌려 설정을 비교한다(예: v2-e1, v2-e2). 끝나면 마지막 셀의 링크로 \`{RUN}-q4_k_m.gguf\`(약 4.7GB)와 \`{RUN}-report.json\`을 받는다.`),
  code(`# ── 설정(여기만 바꾼다) ──
RUN = 'v2-e1'      # 결과 파일 이름 앞부분: 데이터 버전·에폭 (두 번째 노트북은 'v2-e2')
EPOCHS = 1         # 두 번째 노트북은 2
PACKING = False    # 켜면 예시 둘을 한 줄로 붙인다. 시스템 프롬프트가 손실에 섞일 수 있어 끈다
LR = 2e-4
MAX_LEN = 4096     # v2 입력(시스템+이름 목록+별칭)이 길다. 아래 길이 확인 셀이 넘는 예시가 있으면 멈춘다`),
  code(`%%capture
!pip install -q unsloth
!pip install -q --upgrade --no-deps "trl>=0.15" "datasets>=3.0"`),
  code(`import glob, json, os, time
# 데이터셋이 여럿 붙어 있으면 이름에 DATA가 들어간 것만 쓴다(2026-12-04: v1 데이터셋 628개로 잘못 학습할 뻔했다)
DATA = 'v2'
TRAIN = [p for p in glob.glob('/kaggle/input/**/train.jsonl', recursive=True) if DATA in p]
VAL = [p for p in glob.glob('/kaggle/input/**/val.jsonl', recursive=True) if DATA in p]
assert len(TRAIN) == 1 and len(VAL) == 1, f'이름에 {DATA!r}가 든 데이터셋이 하나여야 함: {TRAIN} {VAL}'
TRAIN, VAL = TRAIN[0], VAL[0]
print(TRAIN, VAL, sum(1 for _ in open(TRAIN)), sum(1 for _ in open(VAL)))`),
  code(`from unsloth import FastLanguageModel
import torch
model, tokenizer = FastLanguageModel.from_pretrained('unsloth/Qwen2.5-7B-Instruct-bnb-4bit', max_seq_length=MAX_LEN, load_in_4bit=True, dtype=None)
model = FastLanguageModel.get_peft_model(model, r=16, lora_alpha=16, lora_dropout=0, bias='none',
    target_modules=['q_proj','k_proj','v_proj','o_proj','gate_proj','up_proj','down_proj'],
    use_gradient_checkpointing='unsloth', random_state=3407)`),
  code(`from datasets import load_dataset
ds = load_dataset('json', data_files={'train': TRAIN, 'validation': VAL})
fmt = lambda ex: {'text': tokenizer.apply_chat_template(ex['messages'], tokenize=False)}
ds = ds.map(fmt)
lens = [len(tokenizer(t).input_ids) for t in list(ds['train']['text']) + list(ds['validation']['text'])]  # datasets 4: 열(Column)은 +로 못 붙인다
print('tokens per example: max', max(lens), 'avg', sum(lens)//len(lens))
# 잘리면 답(JSON)이 손실에서 빠진다: 하나라도 MAX_LEN을 넘으면 멈춘다
assert max(lens) < MAX_LEN, f'MAX_LEN({MAX_LEN})보다 긴 예시가 있음: {max(lens)}'`),
  code(`from trl import SFTTrainer, SFTConfig
from unsloth.chat_templates import train_on_responses_only
import inspect
# 라이브러리 판 차이 흡수(2026-12-04 Kaggle: transformers 5·최신 trl): 길이 칸 이름(max_length/max_seq_length)과 토크나이저 인자(processing_class/tokenizer)
_cfg = inspect.signature(SFTConfig.__init__).parameters
_len = {'max_length': MAX_LEN} if 'max_length' in _cfg else {'max_seq_length': MAX_LEN}
args = SFTConfig(dataset_text_field='text', **_len, per_device_train_batch_size=1, gradient_accumulation_steps=8,
    num_train_epochs=EPOCHS, learning_rate=LR, packing=PACKING, warmup_steps=10, lr_scheduler_type='linear', logging_steps=10,
    fp16=not torch.cuda.is_bf16_supported(), bf16=torch.cuda.is_bf16_supported(), optim='adamw_8bit', weight_decay=0.01,
    output_dir='/tmp/out', report_to='none', seed=3407, save_strategy='no')
_tr = inspect.signature(SFTTrainer.__init__).parameters
_tok = {'tokenizer': tokenizer} if 'tokenizer' in _tr and 'processing_class' not in _tr else {'processing_class': tokenizer}
trainer = SFTTrainer(model=model, train_dataset=ds['train'], args=args, **_tok)
# 답(assistant) 부분만 학습한다(시스템·질문은 손실에서 뺀다)
trainer = train_on_responses_only(trainer, instruction_part='<|im_start|>user\\n', response_part='<|im_start|>assistant\\n')
# 손실 대상 확인: 첫 예시에서 학습하는 토큰만 디코드한다. JSON 답만 있어야 한다(시스템 프롬프트·질문이 섞이면 멈춘다)
row = trainer.train_dataset[0]
learned = tokenizer.decode([i for i, l in zip(row['input_ids'], row['labels']) if l != -100])
print('학습 대상 토큰:', learned[:300])
assert '변환기' not in learned and '질문:' not in learned, '시스템 프롬프트나 질문이 학습 대상에 섞였다. PACKING=False로 다시 실행'
t = time.time(); stats = trainer.train(); TRAIN_MIN = round((time.time()-t)/60, 1); print('train minutes', TRAIN_MIN)`),
  code(`model.save_pretrained(f'/kaggle/working/{RUN}-lora'); tokenizer.save_pretrained(f'/kaggle/working/{RUN}-lora')`),
  md(`## val 채점(질문 이해만): 요청 목록이 정답과 같은지, 항목별로 얼마나 맞는지`),
  code(`FastLanguageModel.for_inference(model)
rows = [json.loads(l) for l in open(VAL)]
# 비교 항목: 정답에 있는 항목 중 근거 말(*_text)·clarify를 뺀 것(v1·v2 스키마 모두에 맞는다)
FIELDS = sorted({k for r in rows for q in json.loads(r['messages'][-1]['content'])['requests'] for k in q if not k.endswith('_text') and k != 'clarify'})
exact, field_ok, field_all, times, bad = 0, 0, 0, [], []
for r in rows:
    msgs = r['messages'][:-1]; want = json.loads(r['messages'][-1]['content'])['requests']
    # transformers 5는 apply_chat_template가 사전(BatchEncoding)을 돌려준다: 글자로 만든 뒤 직접 토큰화한다(판에 상관없이 같음)
    prompt = tokenizer.apply_chat_template(msgs, add_generation_prompt=True, tokenize=False)
    enc = tokenizer(prompt, return_tensors='pt', add_special_tokens=False).to('cuda'); ids = enc['input_ids']
    t = time.time(); out = model.generate(input_ids=ids, attention_mask=enc['attention_mask'], max_new_tokens=400, do_sample=False); times.append(time.time()-t)
    text = tokenizer.decode(out[0][ids.shape[1]:], skip_special_tokens=True)
    try: got = json.loads(text)['requests']
    except Exception: got = []
    same = len(got) == len(want) and all(all(g.get(f) == w.get(f) for f in FIELDS) for g, w in zip(got, want))
    exact += same
    for g, w in zip(got + [{}]*(len(want)-len(got)), want):
        for f in FIELDS: field_all += 1; field_ok += g.get(f) == w.get(f)
    if not same: bad.append((msgs[-1]['content'].split('질문: ')[-1], [{f: g.get(f) for f in FIELDS if g.get(f) != w.get(f)} for g, w in zip(got, want)]))
summary = f'val exact {exact}/{len(rows)} = {exact/len(rows):.1%}, field {field_ok/field_all:.1%}, gen sec avg {sum(times)/len(times):.2f}'
print(summary)
for q, d in bad[:30]: print('-', q, d)
# 결과를 파일로 남긴다(편집 화면 출력은 세션이 끝나면 사라진다)
report = {'run': RUN, 'epochs': EPOCHS, 'packing': PACKING, 'lr': LR, 'train_rows': len(ds['train']), 'val_rows': len(rows), 'train_minutes': TRAIN_MIN,
          'loss': [(h.get('step'), h.get('loss')) for h in trainer.state.log_history if 'loss' in h], 'val': summary,
          'val_exact': exact, 'val_field': field_ok/field_all, 'bad': [{'q': q, 'diff': d} for q, d in bad]}
json.dump(report, open(f'/kaggle/working/{RUN}-report.json', 'w'), ensure_ascii=False, indent=1, default=str)
print('saved', f'{RUN}-report.json')`),
  md(`## GGUF 내보내기(q4_k_m). 중간 파일이 커서 /tmp에서 만들고 결과만 /kaggle/working으로 옮긴다(10~25분)`),
  code(`model.save_pretrained_gguf('/tmp/gguf', tokenizer, quantization_method='q4_k_m')
import shutil
f = [p for p in glob.glob('/tmp/gguf*/**/*.gguf', recursive=True) + glob.glob('/tmp/*.gguf') if 'q4_k_m' in p.lower()]
print(f)
OUT = f'/kaggle/working/{RUN}-q4_k_m.gguf'
shutil.copy(f[0], OUT)
print(os.path.getsize(OUT), 'bytes')  # 내려받은 파일 크기와 바이트 단위로 대조한다`),
  md(`## 내려받기: 링크를 눌러 받는다. 큰 파일이 안 받아지면 아래 셀의 주석을 풀어 900MB 조각으로 나눠 하나씩 받는다(PC에서 합친다)`),
  code(`os.chdir('/kaggle/working')
from IPython.display import FileLink, display
display(FileLink(f'{RUN}-report.json')); display(FileLink(f'{RUN}-q4_k_m.gguf'))`),
  code(`# !cd /kaggle/working && split -b 900M -d {RUN}-q4_k_m.gguf {RUN}-part_ && ls -la {RUN}-part_*`),
]
const nb = { nbformat: 4, nbformat_minor: 5, metadata: { kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' }, language_info: { name: 'python' }, kaggle: { accelerator: 'nvidiaTeslaT4', isInternetEnabled: true } }, cells }
mkdirSync(new URL('./kaggle/', import.meta.url), { recursive: true })
writeFileSync(new URL('./kaggle/ttech-planner-v2.ipynb', import.meta.url), JSON.stringify(nb, null, 1))
console.log('kaggle/ttech-planner-7b.ipynb')
