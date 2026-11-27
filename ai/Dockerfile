# Python 라이브러리와 코드를 이미지에 복사하고 uvicorn으로 FastAPI 서버를 실행합니다.
# COPY는 이미지 생성 시점의 복사입니다. ai/main.py를 고쳤다면 AI 이미지를 다시 빌드해야 반영됩니다.

FROM python:3.11-slim

WORKDIR /app

# 원문 검색 리랭커 모델(BAAI/bge-reranker-v2-m3 int8 ONNX, 약 570MB)을 이미지에 넣습니다.
# 라이브러리·코드보다 먼저 받아 두어, 다시 빌드할 때 캐시되어 다시 내려받지 않습니다.
ARG RERANK_REPO=onnx-community/bge-reranker-v2-m3-ONNX
RUN pip install --no-cache-dir huggingface_hub \
    && python -c "from huggingface_hub import snapshot_download; snapshot_download('${RERANK_REPO}', local_dir='/models/bge-reranker-v2-m3', allow_patterns=['onnx/model_int8.onnx','tokenizer.json','config.json'])" \
    && pip uninstall -y huggingface_hub

COPY requirements.txt .

RUN pip install --no-cache-dir -r requirements.txt

COPY . .

EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
