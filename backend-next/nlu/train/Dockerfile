# 일회용 NLU 학습 이미지. 서비스 이미지와 무관하며 학습 후 컨테이너는 --rm으로 삭제된다.
FROM python:3.11-slim
RUN pip install --no-cache-dir "scikit-learn==1.5.2" "sklearn-crfsuite==0.5.0" "numpy<2.1" "scipy<1.15"
WORKDIR /nlu/train
