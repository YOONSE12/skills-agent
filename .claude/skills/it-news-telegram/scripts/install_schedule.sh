#!/bin/zsh
# 매일 정해진 시각에 daily_run.sh를 실행하도록 launchd에 등록한다 (macOS 전용).
#
# 사용법:
#   install_schedule.sh [시] [분]     등록 (기본 09:00). 이미 등록돼 있으면 새 설정으로 바꾼다.
#   install_schedule.sh --print [시] [분]   등록하지 않고 plist 내용만 출력
#   install_schedule.sh --uninstall   등록 해제
#
# plist에는 daily_run.sh의 절대 경로가 들어간다. 프로젝트 폴더를 옮기면 다시 실행해야 한다.
set -e
LABEL="com.$USER.it-news-telegram"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/it-news-telegram.log"
RUNNER="${0:A:h}/daily_run.sh"

if [[ "$1" == "--uninstall" ]]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "등록 해제: $LABEL"
  exit 0
fi

print_only=0
if [[ "$1" == "--print" ]]; then
  print_only=1
  shift
fi
HOUR="${1:-9}"
MINUTE="${2:-0}"
if [[ ! "$HOUR" =~ '^[0-9]+$' || ! "$MINUTE" =~ '^[0-9]+$' ]] || (( HOUR > 23 || MINUTE > 59 )); then
  echo "오류: 시(0-23)와 분(0-59)을 숫자로 주세요." >&2
  exit 2
fi

plist_body() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>$RUNNER</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>$((HOUR))</integer>
    <key>Minute</key>
    <integer>$((MINUTE))</integer>
  </dict>
  <key>StandardOutPath</key>
  <string>$LOG</string>
  <key>StandardErrorPath</key>
  <string>$LOG</string>
</dict>
</plist>
EOF
}

if (( print_only )); then
  plist_body
  exit 0
fi

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
plist_body > "$PLIST"
launchctl bootstrap "gui/$(id -u)" "$PLIST"
printf '등록 완료: 매일 %02d:%02d\n  스케줄: %s\n  로그:   %s\n' "$((HOUR))" "$((MINUTE))" "$PLIST" "$LOG"
