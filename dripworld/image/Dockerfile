ARG BASE_IMAGE
FROM ${BASE_IMAGE}
USER root
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN apt-get update && apt-get install -y --no-install-recommends libfaketime \
    && ln -s "$(find /usr/lib -path '*/faketime/libfaketime.so.1' -print -quit)" /usr/local/lib/libfaketime.so.1 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /dw
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
ARG BROWSER=true
RUN if [ "$BROWSER" = true ]; then \
    DEBIAN_FRONTEND=noninteractive ./node_modules/.bin/playwright install --with-deps chromium \
    && chmod -R a+rX "$PLAYWRIGHT_BROWSERS_PATH" \
    && rm -rf /var/lib/apt/lists/*; fi
COPY . .
USER node
WORKDIR /app
