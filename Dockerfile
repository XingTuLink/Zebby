# syntax=docker/dockerfile:1

# ---------- 构建阶段：前端产物 + Linux 单文件服务端 ----------
FROM node:24-bookworm-slim AS build

# Bun 只用于编译服务端单文件；pnpm 负责 workspace 依赖
COPY --from=oven/bun:1.4.2 /usr/local/bin/bun /usr/local/bin/bun
RUN npm install -g pnpm@12.9.1

WORKDIR /src

# 依赖层：只复制清单文件，源码改动不会触发重新安装
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/desktop/package.json apps/desktop/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/model-gateway/package.json packages/model-gateway/
COPY packages/prompts/package.json packages/prompts/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build && pnpm build:exe:linux

# ---------- 运行阶段：只放二进制、前端产物与迁移 ----------
FROM debian:bookworm-slim AS runtime

# ffmpeg 用于语音识别转码（浏览器 webm/mp4/ogg → 厂商要求的 mp3/wav）。
# 默认**不**装进镜像，原因有两个：
#   1) Debian 源在国内常因签名/代理问题装不上，会把整个构建卡死；
#   2) 它会让镜像多出约 100MB。
# 需要转码时二选一：
#   A) 构建时装入：docker compose build --build-arg INSTALL_FFMPEG=1
#   B) 用宿主机的静态 ffmpeg 挂进容器（国内推荐，见 docker-compose.yml 注释）：
#      - /path/to/ffmpeg:/usr/local/bin/ffmpeg:ro
#   /usr/local/bin 在 PATH 里，挂进去就能直接被调用。
ARG INSTALL_FFMPEG=0
RUN if [ "$INSTALL_FFMPEG" = "1" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends ffmpeg \
      && rm -rf /var/lib/apt/lists/*; \
    fi

# 基础镜像已含 glibc、libstdc++6、bash；CA 证书与时区数据从 Bun 镜像按数据拷贝，
# 避免构建期依赖系统包源
COPY --from=oven/bun:1.4.2 /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=oven/bun:1.4.2 /usr/share/zoneinfo /usr/share/zoneinfo

RUN groupadd --gid 10001 zebby \
  && useradd --uid 10001 --gid 10001 --create-home --shell /usr/sbin/nologin zebby

WORKDIR /app
COPY --from=build /src/release/zebby-server /app/zebby-server
COPY --from=build /src/release/web/dist /app/web/dist
COPY --from=build /src/release/migrations /app/migrations
RUN mkdir -p /data && chown -R 10001:10001 /data

ENV ZEBBY_COMPILED=1 \
    ZEBBY_HOST=0.0.0.0 \
    ZEBBY_PORT=45321 \
    ZEBBY_OPEN_BROWSER=0 \
    ZEBBY_DATA_DIR=/data \
    ZEBBY_WEB_DIST=/app/web/dist \
    ZEBBY_MIGRATIONS_DIR=/app/migrations

EXPOSE 45321
# 运行镜像不含 curl，用 bash 的 /dev/tcp 发一次 HTTP/1.1 请求探测健康接口
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/45321 && printf 'GET /api/health HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n' >&3 && timeout 3 head -n 1 <&3 | grep -q '200 OK'"]

USER 10001:10001
ENTRYPOINT ["/app/zebby-server"]
