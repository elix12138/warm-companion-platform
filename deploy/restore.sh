#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# warm-companion-platform 数据库恢复脚本
# 用法：sudo bash /srv/warm/deploy/restore.sh --backup /var/lib/warm/backups/warm-YYYYMMDDTHHMMSSZ.db
#
# 警告：这会覆盖当前数据库！执行前请确认：
#   1. API 服务已停止（systemctl stop warm-api）
#   2. 已备份当前数据库（以防恢复失败）
#   3. 恢复文件确实来自可信来源

BACKUP_DIR="/var/lib/warm/backups"
DB_PATH="/var/lib/warm/warm.db"
ENV_FILE="/etc/warm/warm.env"
BACKUP_FILE=""

log() { printf '\n[warm-restore] %s\n' "$*"; }
die() { printf '\n[warm-restore] 错误：%s\n' "$*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --backup) BACKUP_FILE="${2:-}"; shift 2 ;;
    -h|--help)
      sed -n '2,16p' "$0"; exit 0 ;;
    *) die "未知参数：$1" ;;
  esac
done

[[ "$EUID" -eq 0 ]] || die "请用 sudo 运行。"
[[ -n "$BACKUP_FILE" ]] || die "必须指定 --backup <文件路径>。"
[[ -f "$BACKUP_FILE" ]] || die "备份文件不存在：$BACKUP_FILE"

# 检测备份类型
if [[ "$BACKUP_FILE" == *.db ]]; then
  BACKUP_TYPE="sqlite"
elif [[ "$BACKUP_FILE" == *.sql.gz ]]; then
  BACKUP_TYPE="postgresql"
else
  die "无法识别备份类型（应为 .db 或 .sql.gz）：$BACKUP_FILE"
fi

log "备份类型：$BACKUP_TYPE"
log "备份文件：$BACKUP_FILE ($(numfmt --to=iec $(stat -c%s "$BACKUP_FILE")))"

# 检查 API 是否已停止
if systemctl is-active --quiet warm-api 2>/dev/null; then
  die "warm-api 正在运行，请先执行：sudo systemctl stop warm-api"
fi

# 执行恢复
if [[ "$BACKUP_TYPE" == "sqlite" ]]; then
  log "恢复 SQLite 数据库..."
  # 备份当前数据库（以防万一）
  if [[ -f "$DB_PATH" ]]; then
    SAFE_COPY="$DB_PATH.pre-restore-$(date -u +%Y%m%dT%H%M%SZ)"
    log "当前数据库备份到：$SAFE_COPY"
    cp "$DB_PATH" "$SAFE_COPY"
  fi
  # 恢复
  cp "$BACKUP_FILE" "$DB_PATH"
  chown warm:warm "$DB_PATH"
  chmod 600 "$DB_PATH"
else
  log "恢复 PostgreSQL 数据库..."
  # 从环境文件解析连接参数
  source <(grep "^DATABASE_URL=" "$ENV_FILE" | sed 's/^DATABASE_URL=//' | awk -F'[:@/]' '{printf "PG_USER=%s\nPG_PASSWORD=%s\nPG_HOST=%s\nPG_PORT=%s\nPG_DB=%s\n", $1, $2, $3, $4, $5}')
  # 清空当前数据库（drop & recreate）
  log "清空当前数据库..."
  PGPASSWORD="$PG_PASSWORD" psql --host "$PG_HOST" --port "$PG_PORT" --username "$PG_USER" --dbname postgres -c "DROP DATABASE IF EXISTS $PG_DB;"
  PGPASSWORD="$PG_PASSWORD" psql --host "$PG_HOST" --port "$PG_PORT" --username "$PG_USER" --dbname postgres -c "CREATE DATABASE $PG_DB OWNER $PG_USER;"
  # 恢复
  log "导入备份..."
  gunzip -c "$BACKUP_FILE" | PGPASSWORD="$PG_PASSWORD" psql --host "$PG_HOST" --port "$PG_PORT" --username "$PG_USER" --dbname "$PG_DB"
fi

log "恢复完成。"
log "请执行以下命令重启服务并验证："
log "  sudo systemctl start warm-api"
log "  curl http://localhost:3001/api/health"
