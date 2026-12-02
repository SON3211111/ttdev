"""t&tech NLU 지도학습: 헤드별 선형 분류기 + 문자 CRF.

사용(일회용 컨테이너): python train.py --data /nlu/data --out /nlu/models [--bge]
- A: 단어 TF-IDF + LR, B: 문자 TF-IDF + LR, B-svm: 문자 TF-IDF + LinearSVC(비교용),
  C: 단어+문자 결합 + LR, D: 결합 + BGE-M3 고정 임베딩(Ollama) + LR
- 모델 선택과 온도 보정은 val만 사용. test/handwritten은 보고용이며 선택에 쓰지 않는다.
- D를 채택하면 텍스트 전용 C도 함께 내보낸다(임베딩 실패·지연 시 대체 경로).
- 결과 모델은 JSON(가중치 float32 base64)으로 저장한다. pickle을 쓰지 않는다.
"""
import argparse, base64, hashlib, json, os, platform, time, urllib.request
from collections import defaultdict

import numpy as np
import scipy.sparse as sp
import sklearn
import sklearn_crfsuite
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, f1_score
from sklearn.svm import LinearSVC

from features import analyze, crf_features, bio

SEED = 20261127
HEADS = ["domain", "intent", "status", "overdue", "scope", "date_field", "group_by", "dialogue", "has_target", "personal"]
KINDS = {"A": "w", "B": "cs", "C": "wcs", "D": "wcs"}


def load(path):
    with open(path, encoding="utf-8") as f:
        return [json.loads(l) for l in f if l.strip()]


def sha(paths):
    h = hashlib.sha256()
    for p in paths:
        with open(p, "rb") as f:
            h.update(f.read())
    return h.hexdigest()[:16]


def b64(arr):
    return base64.b64encode(np.ascontiguousarray(arr, dtype="<f4").tobytes()).decode()


def embed_all(texts, cache_path, url):
    """BGE-M3 임베딩(Ollama). 문장 해시로 캐시한다."""
    cache = {}
    if os.path.exists(cache_path):
        with np.load(cache_path, allow_pickle=False) as z:
            for k, v in zip(z["keys"], z["vecs"]):
                cache[str(k)] = v
    keyed = [hashlib.sha1(t.encode()).hexdigest() for t in texts]
    todo = sorted({i for i, k in enumerate(keyed) if k not in cache})
    t0 = time.time()
    for s in range(0, len(todo), 32):
        batch = [texts[i] for i in todo[s:s + 32]]
        req = urllib.request.Request(url + "/api/embed", data=json.dumps({"model": "bge-m3", "input": batch}).encode(),
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=300) as r:
            vecs = json.loads(r.read())["embeddings"]
        for i, v in zip(todo[s:s + 32], vecs):
            v = np.asarray(v, dtype=np.float32)
            cache[keyed[i]] = v / (np.linalg.norm(v) + 1e-9)
    if todo:
        np.savez(cache_path, keys=np.array(list(cache.keys())), vecs=np.stack(list(cache.values())))
    return np.stack([cache[k] for k in keyed]), {"new": len(todo), "seconds": round(time.time() - t0, 1),
                                                   "ms_per_text": round(1000 * (time.time() - t0) / max(1, len(todo)), 1)}


def fit_head(X, y, Xv, yv, svm=False):
    best = None
    for C in ([0.1, 0.5, 2.0] if svm else [1.0, 4.0, 16.0]):
        m = (LinearSVC(C=C, class_weight="balanced", random_state=SEED, max_iter=5000) if svm
             else LogisticRegression(C=C, class_weight="balanced", max_iter=3000, random_state=SEED))
        m.fit(X, y)
        f = f1_score(yv, m.predict(Xv), average="macro", zero_division=0)
        if best is None or f > best[0]:
            best = (f, C, m)
    return best


def logits2(m, X):
    z = m.decision_function(X)
    if z.ndim == 1:  # 이진: [-z/2, z/2]로 두면 소프트맥스가 시그모이드와 같다
        z = np.stack([-z / 2, z / 2], 1)
    return z


def softmax(z):
    z = z - z.max(1, keepdims=True)
    p = np.exp(z)
    return p / p.sum(1, keepdims=True)


def temperature(m, Xv, yv):
    z = logits2(m, Xv)
    idx = np.array([list(m.classes_).index(v) for v in yv])
    best = (1e9, 1.0)
    for T in np.concatenate([np.linspace(0.3, 1.0, 15), np.linspace(1.1, 5, 40)]):
        nll = -np.log(softmax(z / T)[np.arange(len(idx)), idx] + 1e-12).mean()
        if nll < best[0]:
            best = (nll, float(T))
    return best[1]


def ece(conf, correct, bins=10):
    conf, correct = np.asarray(conf), np.asarray(correct, dtype=float)
    e = 0.0
    for b in range(bins):
        mk = (conf > b / bins) & (conf <= (b + 1) / bins)
        if mk.any():
            e += mk.mean() * abs(conf[mk].mean() - correct[mk].mean())
    return round(float(e), 4)


def head_rows(rows, head):
    return [r for r in rows if r.get(head) is not None]


def span_set(tags):
    out, cur = set(), None
    for i, t in enumerate(list(tags) + ["O"]):
        if cur and (t == "O" or t.startswith("B-") or t[2:] != cur[0]):
            out.add((cur[0], cur[1], i))
            cur = None
        if t.startswith("B-") or (t.startswith("I-") and cur is None):
            cur = (t[2:], i)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="/nlu/data")
    ap.add_argument("--out", default="/nlu/models")
    ap.add_argument("--bge", action="store_true")
    ap.add_argument("--ollama", default=os.environ.get("OLLAMA_URL", "http://ollama:11434"))
    ap.add_argument("--extra-train", default="", help="검수 승인된 추가 학습 jsonl(쉼표 구분)")
    args = ap.parse_args()
    np.random.seed(SEED)
    t_start = time.time()
    paths = {s: os.path.join(args.data, f"{s}.jsonl") for s in ["train", "val", "test", "handwritten"]}
    extra = [p for p in args.extra_train.split(",") if p]
    data = {s: load(p) for s, p in paths.items() if os.path.exists(p)}
    for p in extra:
        data["train"] += load(p)
    dataset_hash = sha([paths["train"], paths["val"]] + extra)
    log = {"dataset_hash": dataset_hash, "sizes": {k: len(v) for k, v in data.items()}, "extra_train": extra}
    print(json.dumps(log, ensure_ascii=False), flush=True)

    emb_by_id = {}
    if args.bge:
        allrows = [r for s in data for r in data[s]]
        vecs, info = embed_all([r["text"] for r in allrows], os.path.join(args.data, "bge-cache.npz"), args.ollama)
        emb_by_id = {r["id"]: v for r, v in zip(allrows, vecs)}
        log["bge"] = info
        print("bge", info, flush=True)

    def make_X(variant, vec):
        def X_of(rows):
            X = vec.transform([r["text"] for r in rows])
            if variant == "D":
                X = sp.hstack([X, sp.csr_matrix(np.stack([emb_by_id[r["id"]] for r in rows]))]).tocsr()
            return X
        return X_of

    results, fitted = {}, {}
    for variant in ["A", "B", "B-svm", "C"] + (["D"] if args.bge else []):
        kinds = KINDS[variant.split("-")[0]]
        vec = TfidfVectorizer(analyzer=lambda t, k=kinds: analyze(t, k), sublinear_tf=True, min_df=2, norm="l2", dtype=np.float32)
        vec.fit([r["text"] for r in data["train"]])
        X_of = make_X(variant.split("-")[0], vec)
        res = {"features": len(vec.vocabulary_)}
        fitted[variant] = {"vec": vec, "X": X_of, "heads": {}}
        t0 = time.time()
        for head in HEADS:
            tr, va = head_rows(data["train"], head), head_rows(data["val"], head)
            f, C, m = fit_head(X_of(tr), [r[head] for r in tr], X_of(va), [r[head] for r in va], svm=variant.endswith("svm"))
            row = {"C": C, "val_macro_f1": round(f, 4)}
            for split in ["val", "test", "handwritten"]:
                rs = head_rows(data.get(split, []), head)
                if not rs:
                    continue
                pred = m.predict(X_of(rs))
                gold = [r[head] for r in rs]
                row[f"{split}_acc"] = round(accuracy_score(gold, pred), 4)
                row[f"{split}_f1"] = round(f1_score(gold, pred, average="macro", zero_division=0), 4)
                row[f"{split}_n"] = len(rs)
            res[head] = row
            fitted[variant]["heads"][head] = m
        res["train_seconds"] = round(time.time() - t0, 1)
        results[variant] = res
        print(variant, json.dumps({h: res[h]["val_macro_f1"] for h in HEADS}), res["train_seconds"], "s", flush=True)

    mean = lambda v: float(np.mean([results[v][h]["val_macro_f1"] for h in HEADS]))
    text_best = max([v for v in results if v in ("A", "B", "C")], key=mean)
    chosen = "D" if "D" in results and mean("D") >= mean(text_best) + 0.03 else text_best
    log["variant_mean_val_f1"] = {v: round(mean(v), 4) for v in results}
    log["chosen"], log["fallback"] = chosen, (text_best if chosen == "D" else None)
    print("chosen", chosen, "fallback", log["fallback"], log["variant_mean_val_f1"], flush=True)

    # ── CRF (문자 BIO) ──
    t0 = time.time()
    crf = sklearn_crfsuite.CRF(algorithm="lbfgs", c1=0.05, c2=0.05, max_iterations=200, all_possible_transitions=True)
    crf.fit([crf_features(r["text"]) for r in data["train"]], [bio(r["text"], r["spans"]) for r in data["train"]])
    log["crf_seconds"] = round(time.time() - t0, 1)
    crf_eval = {}
    for split in ["val", "test", "handwritten"]:
        rows = data.get(split, [])
        if not rows:
            continue
        pred = crf.predict([crf_features(r["text"]) for r in rows])
        by = defaultdict(lambda: [0, 0, 0])
        for r, p in zip(rows, pred):
            g, q = span_set(bio(r["text"], r["spans"])), span_set(p)
            for lab in ["company", "keyword", "team", "person"]:
                gs, qs = {x for x in g if x[0] == lab}, {x for x in q if x[0] == lab}
                by[lab][0] += len(gs & qs); by[lab][1] += len(qs); by[lab][2] += len(gs)
        crf_eval[split] = {lab: {"p": round(tp / pp, 3) if pp else None, "r": round(tp / gg, 3) if gg else None,
                                 "f1": round(2 * tp / (pp + gg), 3) if pp + gg else None, "support": gg} for lab, (tp, pp, gg) in by.items()}
    log["crf"] = crf_eval
    state = defaultdict(dict)
    for (attr, label), w in crf.state_features_.items():
        if abs(w) >= 1e-4:
            state[attr][label] = round(float(w), 5)
    crf_export = {"labels": list(crf.classes_), "state": state,
                  "transitions": [[a, b, round(float(w), 5)] for (a, b), w in crf.transition_features_.items()]}
    versions = {"python": platform.python_version(), "sklearn": sklearn.__version__, "numpy": np.__version__,
                "sklearn_crfsuite": getattr(sklearn_crfsuite, "__version__", "0.5.0")}

    os.makedirs(args.out, exist_ok=True)
    log["calibration_ece_val"] = {}
    for variant, filename in [(chosen, "nlu-model.json")] + ([(text_best, "nlu-model-text.json")] if chosen == "D" else []):
        vec, X_of = fitted[variant]["vec"], fitted[variant]["X"]
        vocab = sorted(vec.vocabulary_, key=vec.vocabulary_.get)
        export = {"schemaVersion": "nlu-1", "modelVersion": f"nlu-1-{variant}-{dataset_hash}", "variant": variant,
                  "created": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "datasetHash": dataset_hash,
                  "features": {"kinds": KINDS[variant], "vocab": vocab, "idf": b64(vec.idf_), "sublinear": True, "norm": "l2",
                               "bge": variant == "D", "bgeDims": 1024 if variant == "D" else 0},
                  "heads": {}, "crf": crf_export, "versions": {**versions, "bge": "ollama bge-m3:latest" if variant == "D" else None}}
        calib = {}
        for head in HEADS:
            m = fitted[variant]["heads"][head]
            va = head_rows(data["val"], head)
            Xv = X_of(va)
            T = temperature(m, Xv, [r[head] for r in va])
            classes = [int(c) if isinstance(c, (int, np.integer)) else str(c) for c in m.classes_]
            export["heads"][head] = {"classes": classes, "coef": b64(m.coef_), "shape": list(m.coef_.shape),
                                     "intercept": [float(x) for x in np.atleast_1d(m.intercept_)], "temperature": T}
            z, gold = logits2(m, Xv), [r[head] for r in va]
            calib[head] = {"T": round(T, 3)}
            for name, Tv in [("raw", 1.0), ("calibrated", T)]:
                p = softmax(z / Tv)
                pred = [m.classes_[i] for i in p.argmax(1)]
                calib[head][name] = ece(p.max(1), [a == b for a, b in zip(pred, gold)])
        log["calibration_ece_val"][variant] = calib
        export["metrics"] = {"variant": results[variant], "calibration_ece_val": calib, "crf": crf_eval}
        # 파리티 테스트용: val 앞 40문장의 보정 확률과 CRF 태그
        sample = data["val"][:40]
        Xs = X_of(sample)
        parity = []
        for i, r in enumerate(sample):
            entry = {"text": r["text"], "id": r["id"]}
            for head in HEADS:
                m = fitted[variant]["heads"][head]
                entry[head] = [round(float(x), 5) for x in softmax(logits2(m, Xs[i]) / export["heads"][head]["temperature"])[0]]
            entry["crf"] = crf.predict_single(crf_features(r["text"]))
            parity.append(entry)
        export["parity"] = parity
        export["trainSeconds"] = round(time.time() - t_start, 1)
        name = os.path.join(args.out, filename)
        with open(name, "w", encoding="utf-8") as f:
            json.dump(export, f, ensure_ascii=False)
        print("saved", name, os.path.getsize(name), "bytes", flush=True)
    log["metrics"] = results
    log["versions"] = versions
    log["trainSeconds"] = round(time.time() - t_start, 1)
    with open(os.path.join(args.out, "train-log.json"), "w", encoding="utf-8") as f:
        json.dump(log, f, ensure_ascii=False, indent=1)
    print("done", log["trainSeconds"], "s", flush=True)


if __name__ == "__main__":
    main()
