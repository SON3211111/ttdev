# AI 비서 독립형 평가 실행 환경(Python 3.11 + SQL Server 드라이버). 호스트 C 드라이브를 쓰지 않도록 Docker(D 드라이브)에서 실행합니다.
FROM python:3.11-slim
RUN pip install --no-cache-dir pymssql==2.3.*
WORKDIR /work/scripts/assistant-eval/qa
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
ENTRYPOINT ["python"]
