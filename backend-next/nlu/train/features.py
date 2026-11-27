"""NLU 특징 추출. runtime/features.mjs 와 1:1로 같아야 한다(파리티 테스트로 확인)."""
import re
import unicodedata

PUNCT = re.compile(r"[?!.,~…\"'()\[\]{}:;/]+")


def normalize(text: str) -> str:
    t = unicodedata.normalize("NFC", text).lower()
    t = PUNCT.sub(" ", t)
    return " ".join(t.split())


def analyze(text: str, kinds: str = "wcs"):
    t = normalize(text)
    toks = t.split(" ") if t else []
    feats = []
    if "w" in kinds:
        feats += ["w:" + x for x in toks]
        feats += ["b:" + a + "_" + b for a, b in zip(toks, toks[1:])]
    if "c" in kinds:
        for x in toks:
            p = list(" " + x + " ")
            for n in (2, 3, 4):
                for i in range(len(p) - n + 1):
                    feats.append("c:" + "".join(p[i:i + n]))
    if "s" in kinds:
        s = list(t.replace(" ", ""))
        for n in (2, 3):
            for i in range(len(s) - n + 1):
                feats.append("s:" + "".join(s[i:i + n]))
    return feats


# ── CRF 문자 특징 ──
def char_type(c: str) -> str:
    if c == " ":
        return "SP"
    o = ord(c)
    if 0xAC00 <= o <= 0xD7A3:
        return "HG"
    if c.isdigit():
        return "DG"
    if c.isascii() and c.isalpha():
        return "LT"
    return "OT"


def crf_features(text: str):
    chars = list(unicodedata.normalize("NFC", text))
    n = len(chars)
    out = []
    for i, c in enumerate(chars):
        g = lambda k: chars[i + k] if 0 <= i + k < n else ("<s>" if i + k < 0 else "</s>")
        f = {
            "b": 1.0,
            "c0=" + c.lower(): 1.0,
            "c-1=" + g(-1).lower(): 1.0,
            "c+1=" + g(1).lower(): 1.0,
            "c-2=" + g(-2).lower(): 1.0,
            "c+2=" + g(2).lower(): 1.0,
            "c-1c0=" + (g(-1) + c).lower(): 1.0,
            "c0c+1=" + (c + g(1)).lower(): 1.0,
            "c+1c+2=" + (g(1) + g(2)).lower(): 1.0,
            "c-2c-1=" + (g(-2) + g(-1)).lower(): 1.0,
            "t0=" + char_type(c): 1.0,
            "t-1=" + (char_type(g(-1)) if 0 <= i - 1 else "BOS"): 1.0,
            "t+1=" + (char_type(g(1)) if i + 1 < n else "EOS"): 1.0,
        }
        out.append(f)
    return out


def bio(text: str, spans, labels=("company", "keyword", "team", "person")):
    chars = list(unicodedata.normalize("NFC", text))
    tags = ["O"] * len(chars)
    # span 오프셋은 JS(UTF-16) 기준이다. 한국어·ASCII는 BMP라 코드포인트 오프셋과 같다.
    for s in spans:
        if s["label"] not in labels:
            continue
        for k in range(s["start"], s["end"]):
            tags[k] = ("B-" if k == s["start"] else "I-") + s["label"]
    return tags
