#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

DOMAIN=""
EMAIL=""
CONFIRM_FIREWALL=0
DB_ENGINE="sqlite"
DB_NAME="warm"
DB_USER="warm"
DB_PASSWORD=""
PROJECT_ROOT="/srv/warm"
ENV_FILE="/etc/warm/warm.env"
DB_PATH="/var/lib/warm/warm.db"

usage() {
  cat <<'EOF'
用法：
  sudo bash /srv/warm/deploy/deploy-public.sh \
    --domain warm.example.com \
    --email ops@example.com \
    --confirm-firewall \
    [--db sqlite|postgresql] [--db-name warm] [--db-user warm] [--db-password <强密码>]

数据库说明：
  - 默认 --db sqlite，数据文件位于 /var/lib/warm/warm.db。
  - --db postgresql 时必须提供 --db-password；脚本会自动安装 postgresql、创建用户和数据库。
    DATABASE_URL 写入 /etc/warm/warm.env，使用 127.0.0.1:5432 本地连接。

前置条件：
  - Debian/Ubuntu，systemd 正常运行，项目完整复制到 /srv/warm。
  - Node.js >= 22、npm 和 Ollama 已安装；本机 Ollama 可访问且模型已拉取。
  - 域名已解析到本机，80/443 可从公网访问。
  - 云防火墙或 UFW 已限制 3001、11434，仅开放实际 SSH 端口和 80/443。
  - 全新数据库不会写入演示 seed。首次部署前需在 /etc/warm/warm.env 配置：
      BOOTSTRAP_ADMIN_EMAIL=管理员邮箱
      BOOTSTRAP_ADMIN_PASSWORD=至少 12 个字符的独立强密码
      BOOTSTRAP_ADMIN_NAME=可选显示名称
    初始化成功后脚本会移除环境文件中的明文 BOOTSTRAP_ADMIN_PASSWORD。

脚本会安装/确认 nginx、certbot、curl、sqlite3，构建项目，执行迁移，
幂等初始化生产工作区，检查 published AgentVersion 和真实 Ollama 模型，
再启动 API、申请证书并启用 Nginx。
EOF
}

log() { printf '\n[warm-deploy] %s\n' "$*"; }
die() { printf '\n[warm-deploy] 错误：%s\n' "$*" >&2; exit 1; }
trap 'printf "\n[warm-deploy] 在第 %s 行失败，部署未完成。请检查上方错误；不会声称成功。\n" "$LINENO" >&2' ERR

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --email) EMAIL="${2:-}"; shift 2 ;;
    --confirm-firewall) CONFIRM_FIREWALL=1; shift ;;
    --db) DB_ENGINE="${2:-}"; shift 2 ;;
    --db-name) DB_NAME="${2:-}"; shift 2 ;;
    --db-user) DB_USER="${2:-}"; shift 2 ;;
    --db-password) DB_PASSWORD="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数：$1" ;;
  esac
done

[[ "$DB_ENGINE" == "sqlite" || "$DB_ENGINE" == "postgresql" ]] || die "--db 只支持 sqlite 或 postgresql。"
if [[ "$DB_ENGINE" == "postgresql" ]]; then
  [[ -n "$DB_PASSWORD" ]] || die "--db postgresql 时必须提供 --db-password。"
fi

[[ -n "$DOMAIN" && -n "$EMAIL" ]] || { usage; exit 1; }
DOMAIN="${DOMAIN,,}"
[[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]] \
  || die "域名格式无效。"
[[ "$EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || die "证书邮箱格式无效。"
[[ "$EUID" -eq 0 ]] || die "请通过 sudo 以 root 执行。"
[[ "$CONFIRM_FIREWALL" -eq 1 ]] \
  || die "请先配置云防火墙/UFW，再添加 --confirm-firewall；脚本不会擅自修改 SSH 或防火墙规则。"
[[ -d /run/systemd/system ]] || die "未检测到运行中的 systemd。"
[[ -f /etc/os-release ]] || die "无法识别操作系统。"
# shellcheck disable=SC1091
. /etc/os-release
[[ "${ID:-}" == "debian" || "${ID:-}" == "ubuntu" || "${ID_LIKE:-}" == *debian* ]] \
  || die "此脚本仅支持 Debian/Ubuntu。"
[[ -f "$PROJECT_ROOT/package.json" ]] || die "请将完整项目放到 /srv/warm。"
[[ -f "$PROJECT_ROOT/deploy/systemd/warm-api.service" && -f "$PROJECT_ROOT/deploy/nginx/warm.conf" ]] \
  || die "缺少 deploy/systemd/warm-api.service 或 deploy/nginx/warm.conf。"
command -v node >/dev/null 2>&1 || die "请先安装 Node.js >= 22。"
command -v npm >/dev/null 2>&1 || die "请先安装 npm。"
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[[ "$NODE_MAJOR" =~ ^[0-9]+$ && "$NODE_MAJOR" -ge 22 ]] || die "Node.js 必须 >= 22。"
NPM_PATH="$(command -v npm)"
NODE_PATH="$(command -v node)"
[[ "$NPM_PATH" == /usr/bin/* || "$NPM_PATH" == /usr/local/bin/* ]] \
  || die "npm 必须位于 /usr/bin 或 /usr/local/bin，避免 systemd 沙箱和权限问题。"
[[ "$NODE_PATH" == /usr/bin/* || "$NODE_PATH" == /usr/local/bin/* ]] \
  || die "node 必须位于 /usr/bin 或 /usr/local/bin。"
getent ahosts "$DOMAIN" >/dev/null 2>&1 || die "域名尚未解析，请先配置 DNS。"

log "安装或确认系统依赖"
export DEBIAN_FRONTEND=noninteractive
apt-get update
if [[ "$DB_ENGINE" == "postgresql" ]]; then
  apt-get install -y nginx certbot curl postgresql postgresql-client
else
  apt-get install -y nginx certbot curl sqlite3
fi
command -v ollama >/dev/null 2>&1 || die "未安装 Ollama；请先安装并启动 Ollama。"
curl --fail --silent --show-error --max-time 10 http://127.0.0.1:11434/api/tags >/dev/null \
  || die "本机 Ollama 不可访问；请先启动服务并拉取生产模型。"

log "创建服务账户、目录和受限环境文件"
if ! id warm >/dev/null 2>&1; then
  useradd --system --home-dir /var/lib/warm/home --shell /usr/sbin/nologin warm
fi
mkdir -p /etc/warm /var/lib/warm/home /var/lib/warm/backups \
  /srv/warm/.warm/speech /srv/warm/.warm/training /var/www/certbot
chown -R warm:warm /var/lib/warm /srv/warm/.warm
chown -R warm:warm /srv/warm
chown root:warm /etc/warm
chmod 0750 /etc/warm
touch "$ENV_FILE"

set_env() {
  local key="$1" value="$2"
  if grep -q "^${key}=" "$ENV_FILE"; then
    sed -i "s|^${key}=.*|${key}=${value}|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
  fi
}

set_env NODE_ENV production
set_env DEPLOYMENT_ENV public
set_env APP_ORIGIN "https://${DOMAIN}"
set_env HTTPS_ENABLED true
set_env PORT 3001
set_env DATABASE_URL "file:${DB_PATH}"
set_env AUTH_SESSION_TTL_SECONDS 604800
set_env WARM_MODEL_PROVIDER ollama
set_env WARM_MODEL_NAME qwen2.5:7b
set_env OLLAMA_BASE_URL http://127.0.0.1:11434
set_env ALLOW_TEST_USER_HEADERS false
set_env ALLOW_LOCAL_DEMO_USER false

if [[ "$DB_ENGINE" == "postgresql" ]]; then
  log "初始化 PostgreSQL 数据库和用户"
  systemctl enable --now postgresql
  su - postgres -c "psql -tc \"SELECT 1 FROM pg_roles WHERE rolname='${DB_USER}'\"" | grep -q 1 \
    || su - postgres -c "psql -c \"CREATE USER ${DB_USER} WITH PASSWORD '${DB_PASSWORD}' CREATEDB;\""
  su - postgres -c "psql -tc \"SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'\"" | grep -q 1 \
    || su - postgres -c "psql -c \"CREATE DATABASE ${DB_NAME} OWNER ${DB_USER};\""
  PG_URL="postgresql://${DB_USER}:${DB_PASSWORD}@127.0.0.1:5432/${DB_NAME}?schema=public"
  set_env DATABASE_URL "$PG_URL"
else
  set_env DATABASE_URL "file:${DB_PATH}"
fi
chown root:warm "$ENV_FILE"
chmod 0640 "$ENV_FILE"

as_warm() {
  runuser -u warm -- env PATH="$PATH" HOME=/var/lib/warm/home \
    bash -c 'set -a; . /etc/warm/warm.env; set +a; cd /srv/warm; "$@"' warm-command "$@"
}

as_warm test -x "$NPM_PATH" || die "warm 用户无法执行 npm。"
as_warm test -x "$NODE_PATH" || die "warm 用户无法执行 node。"

log "安装项目依赖并构建"
as_warm npm ci
as_warm npm run build
as_warm npm run db:generate

if [[ "$DB_ENGINE" == "sqlite" && -f "$DB_PATH" ]]; then
  BACKUP_PATH="/var/lib/warm/backups/warm-$(date -u +%Y%m%dT%H%M%SZ).db"
  log "迁移前使用 SQLite 一致性备份：$BACKUP_PATH"
  as_warm sqlite3 "$DB_PATH" ".backup '$BACKUP_PATH'"
elif [[ "$DB_ENGINE" == "postgresql" ]]; then
  BACKUP_PATH="/var/lib/warm/backups/warm-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
  log "迁移前使用 pg_dump 备份：$BACKUP_PATH"
  PGPASSWORD="$DB_PASSWORD" as_warm pg_dump --host 127.0.0.1 --username "$DB_USER" "$DB_NAME" | gzip > "$BACKUP_PATH" \
    || log "警告：pg_dump 失败（可能是首次部署无数据），继续执行迁移。"
fi

log "执行数据库迁移"
if [[ "$DB_ENGINE" == "postgresql" ]]; then
  as_warm npm run db:migrate:postgres
else
  as_warm npm run db:migrate
fi

log "幂等初始化生产工作区，不运行演示 seed"
as_warm npm run bootstrap:production
sed -i '/^BOOTSTRAP_ADMIN_PASSWORD=/d' "$ENV_FILE"

log "核验生产 AgentVersion、ModelConnection 和真实 Ollama 模型"
as_warm node --input-type=module <<'NODE'
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
try {
  const versions = await prisma.agentVersion.findMany({
    where: { status: "published" },
    include: { modelConnection: true }
  });
  if (versions.length === 0) {
    throw new Error("没有 published AgentVersion。禁止运行演示 db:seed；请导入脱敏生产数据或先执行审核过的生产初始化。");
  }
  for (const version of versions) {
    const connection = version.modelConnection;
    if (version.modelProvider === "mock" || !connection || connection.provider !== "ollama") {
      throw new Error(`AgentVersion ${version.id} 未绑定真实 Ollama ModelConnection。`);
    }
    const response = await fetch(new URL("/api/tags", connection.baseUrl), {
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error(`Ollama /api/tags 返回 ${response.status}。`);
    const payload = await response.json();
    const available = new Set((payload.models ?? []).flatMap((model) => [model.name, model.model]).filter(Boolean));
    for (const required of [version.modelName, connection.defaultModel]) {
      if (!available.has(required)) throw new Error(`Ollama 缺少生产模型：${required}`);
    }
  }
  console.log(`已核验 ${versions.length} 个 published AgentVersion 及其真实模型。`);
} finally {
  await prisma.$disconnect();
}
NODE

log "安装并启动 API systemd 服务"
sed "s|^ExecStart=.*|ExecStart=${NPM_PATH} start|" \
  "$PROJECT_ROOT/deploy/systemd/warm-api.service" > /etc/systemd/system/warm-api.service
chmod 0644 /etc/systemd/system/warm-api.service
systemd-analyze verify /etc/systemd/system/warm-api.service
systemctl daemon-reload
systemctl enable warm-api
systemctl restart warm-api

log "等待本机 API 健康检查"
HEALTHY=0
for _ in {1..30}; do
  if curl --fail --silent --show-error --max-time 3 http://127.0.0.1:3001/api/health >/dev/null 2>&1; then
    HEALTHY=1
    break
  fi
  sleep 1
done
[[ "$HEALTHY" -eq 1 ]] || { journalctl -u warm-api -n 60 --no-pager >&2; die "API 健康检查失败。"; }

CERT_FULLCHAIN="/etc/letsencrypt/live/${DOMAIN}/fullchain.pem"
CERT_KEY="/etc/letsencrypt/live/${DOMAIN}/privkey.pem"
if [[ ! -s "$CERT_FULLCHAIN" || ! -s "$CERT_KEY" ]]; then
  log "配置临时 ACME 页面并申请 Let’s Encrypt 证书"
  rm -f /etc/nginx/sites-enabled/warm.conf
  cat > /etc/nginx/sites-available/warm-acme.conf <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};
    location /.well-known/acme-challenge/ { root /var/www/certbot; }
    location / { return 503; }
}
EOF
  ln -sfn /etc/nginx/sites-available/warm-acme.conf /etc/nginx/sites-enabled/warm-acme.conf
  systemctl enable --now nginx
  nginx -t
  systemctl reload nginx
  certbot certonly --webroot -w /var/www/certbot -d "$DOMAIN" \
    --email "$EMAIL" --agree-tos --no-eff-email --non-interactive
fi

log "启用正式 HTTPS Nginx 配置"
sed "s/warm\.example\.com/${DOMAIN}/g" \
  "$PROJECT_ROOT/deploy/nginx/warm.conf" > /etc/nginx/sites-available/warm.conf
chmod 0644 /etc/nginx/sites-available/warm.conf
ln -sfn /etc/nginx/sites-available/warm.conf /etc/nginx/sites-enabled/warm.conf
rm -f /etc/nginx/sites-enabled/warm-acme.conf /etc/nginx/sites-available/warm-acme.conf
nginx -t
systemctl reload nginx

mkdir -p /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/warm-nginx-reload.sh <<'EOF'
#!/bin/sh
systemctl reload nginx
EOF
chmod 0750 /etc/letsencrypt/renewal-hooks/deploy/warm-nginx-reload.sh
if systemctl cat certbot.timer >/dev/null 2>&1; then
  systemctl enable --now certbot.timer
fi

log "配置每日 03:00 数据库备份 cron 任务"
cat > /etc/cron.d/warm-backup <<'EOF'
# warm-companion-platform 每日数据库备份
# 每天 03:00 UTC 执行，保留 7 天每日备份 + 12 个月月度备份
0 3 * * * root /srv/warm/deploy/backup.sh >> /var/log/warm-backup.log 2>&1
EOF
chmod 0644 /etc/cron.d/warm-backup

log "配置 journald 日志轮转（防止 journal 无限增长跑满磁盘）"
# 只写入未设置的字段，不覆盖用户已有配置
if ! grep -q "^SystemMaxUse=" /etc/systemd/journald.conf 2>/dev/null; then
  echo "SystemMaxUse=500M" >> /etc/systemd/journald.conf
fi
if ! grep -q "^MaxRetentionSec=" /etc/systemd/journald.conf 2>/dev/null; then
  echo "MaxRetentionSec=7day" >> /etc/systemd/journald.conf
fi
systemctl restart systemd-journald

log "执行公网 HTTPS 健康检查"
curl --fail --silent --show-error --max-time 20 "https://${DOMAIN}/api/health" >/dev/null \
  || die "本机服务已启动，但公网 HTTPS 健康检查失败；请检查 DNS、防火墙和证书。"

cat <<EOF

部署命令已成功完成：
  站点：https://${DOMAIN}
  健康检查：https://${DOMAIN}/api/health
  API 服务：systemctl status warm-api
  API 日志：journalctl -u warm-api -f

仍需人工完成：
  - 使用初始化管理员账号登录；如开放自助注册，请按运营要求配置入口和套餐策略。
  - 在浏览器验证登录、注册、登出、HttpOnly/Secure Cookie、真实 Run 和 SSE。
  - 检查 /var/lib/warm 与 /srv/warm/.warm 的备份和恢复流程。
EOF
