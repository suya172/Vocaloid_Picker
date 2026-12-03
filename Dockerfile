FROM python:3.12-slim

WORKDIR /app

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

ARG UID=1000
ARG GID=1000
RUN groupadd -g "${GID}" appuser \
    && useradd -u "${UID}" -g "${GID}" --create-home --shell /usr/sbin/nologin appuser

COPY requirements.txt /app/
RUN pip install --no-cache-dir -r requirements.txt

COPY Main.py /app/
COPY vocaloid_picker /app/vocaloid_picker

RUN mkdir -p /app/data && chown -R appuser:appuser /app

USER appuser

CMD ["python", "Main.py"]
