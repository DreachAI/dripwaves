ARG BASE_IMAGE
FROM ${BASE_IMAGE}
USER root
RUN apt-get update && apt-get install -y --no-install-recommends libfaketime \
    && ln -s "$(find /usr/lib -path '*/faketime/libfaketime.so.1' -print -quit)" /usr/local/lib/libfaketime.so.1 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /dw
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY . .
USER node
WORKDIR /app
