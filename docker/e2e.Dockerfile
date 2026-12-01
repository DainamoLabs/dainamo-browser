# Linux e2e image: runs `npm run test:e2e` under Xvfb with Chromium's sandbox ON.
#
# UNVERIFIED: written without a Docker host (docs/development.md, "Linux e2e in Docker").
# Expect to adjust package names or the seccomp profile on first use.
#
#   docker build -f docker/e2e.Dockerfile -t dainamo-e2e .
#   docker run --rm --security-opt seccomp=docker/seccomp-chromium.json dainamo-e2e
#
# docker/seccomp-chromium.json is generated from Docker's default profile (see the docs);
# it only adds the namespace syscalls Chromium's sandbox needs.
#
# Never add --no-sandbox, and never run the app as root (Chromium then refuses to start
# without --no-sandbox).
FROM node:24-bookworm

# Electron's runtime libraries, Xvfb, and a session bus for Chromium.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    xvfb xauth dbus-x11 \
    libgtk-3-0 libnss3 libgbm1 libasound2 libxss1 libxtst6 libatk-bridge2.0-0 \
    libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 libcups2 libsecret-1-0 \
  && rm -rf /var/lib/apt/lists/*

# npm 11 honours the allowScripts list in package.json (D-008).
RUN npm install -g npm@11

USER node
WORKDIR /home/node/app
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci
COPY --chown=node:node . .

CMD ["xvfb-run", "--auto-servernum", "--server-args=-screen 0 1280x800x24", "npm", "run", "test:e2e"]
