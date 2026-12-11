#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# warm-companion-platform 数据库备份脚本
# 用法：sudo bash /srv/warm/deploy/backup.sh [--retention-days 7] [--monthly-retention 12]
#
# 备份位置：/var/lib/warm/backups/
# 保留策略：最近 N 天的每日备份 + 每月 1 号的月度备份（保留 M 个月）
#
# 自动检测数据库类型：
#   - /var/lib/warm/warm.db 存在 → SQLite 模式
#   - /etc/warm/warm.env 含 DATABASE_URL=postgresql:// → PostgreSQL 模式

BACKUP_DIR="/var/lib/warm/backups"
DB_PATH="/var/lib/warm/warm.db"
ENV_FILE="/etc/warm/warm.env"
RETENTION_DAYS=7
MONTHLY_RETENTION=12

log() { printf '\n[warm-backup] %s\n' "$*"; }
die() { printf '\n[warm-backup] 错误：%s\n' "$*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --retention-days) RETENTION_DAYS="${2:-}"; shift 2 ;;
    --monthly-retention) MONTHLY_RETENTION="${2:-}"; shift 2 ;;
    -h|--help)
      sed -n '2,12p' "$0"; exit 0 ;;
    *) die "未知参数：$1" ;;
  esac
done

[[ "$EUID" -eq 0 ]] || die "请用 sudo 运行。"

mkdir -p "$BACKUP_DIR"
TIMESTAMP=$(date -u +%Y%m%dT%H%M%SZ)
DAY=$(date -u +%d)
MONTH=$(date -u +%Y%m)

# 检测数据库类型
if [[ -f "$DB_PATH" ]]; then
  DB_ENGINE="sqlite"
elif grep -q "^DATABASE_URL=postgresql://" "$ENV_FILE" 2>/dev/null; then
  DB_ENGINE="postgresql"
  # 从环境文件解析连接参数
  source <(grep "^DATABASE_URL=" "$ENV_FILE" | sed 's/^DATABASE_URL=//' | awk -F'[:@/]' '{printf "PG_USER=%s\nPG_PASSWORD=%s\nPG_HOST=%s\nPG_PORT=%s\nPG_DB=%s\n", $1, $2, $3, $4, $5}')
else
  die "未找到数据库：$DB_PATH 不存在，且 $ENV_FILE 无 postgresql DATABASE_URL。"
fi

log "检测到数据库类型：$DB_ENGINE"

# 执行备份
if [[ "$DB_ENGINE" == "sqlite" ]]; then
  BACKUP_FILE="$BACKUP_DIR/warm-$TIMESTAMP.db"
  log "SQLite 备份：$BACKUP_FILE"
  sqlite3 "$DB_PATH" ".backup '$BACKUP_FILE'"
  [[ -s "$BACKUP_FILE" ]] || die "备份文件为空：$BACKUP_FILE"
else
  BACKUP_FILE="$BACKUP_DIR/warm-$TIMESTAMP.sql.gz"
  log "PostgreSQL 备份：$BACKUP_FILE"
  PGPASSWORD="$PG_PASSWORD" pg_dump \
    --host "$PG_HOST" --port "$PG_PORT" --username "$PG_USER" "$PG_DB" \
    | gzip > "$BACKUP_FILE"
  [[ -s "$BACKUP_FILE" ]] || die "备份文件为空：$BACKUP_FILE"
fi

# 记录备份元数据
echo "$TIMESTAMP $DB_ENGINE $(basename "$BACKUP_FILE") $(stat -c%s "$BACKUP_FILE")" >> "$BACKUP_DIR/backup.log"

# 清理：删除 N 天前的每日备份（但保留每月 1 号）
log "清理 ${RETENTION_DAYS} 天前的每日备份（保留每月 1 号）..."
find "$BACKUP_DIR" -maxdepth 1 -name "warm-*.db" -mtime +${RETENTION_DAYS} -print -delete 2>/dev/null || true
find "$BACKUP_DIR" -maxdepth 1 -name "warm-*.sql.gz" -mtime +${RETENTION_DAYS} -print -delete 2>/dev/null || true

# 清理：删除超过 M 个月的月度备份
log "清理超过 ${MONTHLY_RETENTION} 个月的月度备份..."
CUTOFF_MONTH=$(date -u -d "-${MONTHLY_RETENTION} months" +%Y%m)
for monthly_file in "$BACKUP_DIR"/warm-*01T*.db "$BACKUP_DIR"/warm-*01T*.sql.gz; do
  [[ -f "$monthly_file" ]] || continue
  file_month=$(basename "$monthly_file" | grep -oE '^warm-[0-9]{6}' | cut -c6-11)
  if [[ "$file_month" < "$CUTOFF_MONTH" ]]; then
    log "删除过期月度备份：$(basename "$monthly_file")"
    rm -f "$monthly_file"
  fi
done

log "备份完成：$(basename "$BACKUP_FILE") ($(numfmt --to=iec $(stat -c%s "$BACKUP_FILE")))"
log "总备份数：$(ls -1 "$BACKUP_DIR"/warm-* 2>/dev/null | wc -l)"
