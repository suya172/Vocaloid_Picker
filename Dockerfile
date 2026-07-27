FROM python:3.10-slim

WORKDIR /app

ENV PYTHONUNBUFFERED=1

COPY requirements.txt /app/
RUN pip install --no-cache-dir -r requirements.txt

COPY . /app/

# pklファイルが存在しない場合はPrepare.pyで作成し、Main.pyを実行
CMD ["sh", "-c", "python Prepare.py && python Main.py"]
