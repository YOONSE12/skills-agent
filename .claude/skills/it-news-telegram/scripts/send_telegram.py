#!/usr/bin/env python3
"""마크다운 보고서를 텔레그램으로 전송한다. 표준 라이브러리만 사용.

사용법:
  send_telegram.py <report.md>            보고서 전송
  send_telegram.py <report.md> --force    이미 보낸 보고서를 처음부터 다시 전송
  send_telegram.py <report.md> --from N   N번째 메시지부터 전송
  send_telegram.py --check                토큰/챗 ID 설정 확인 (전송 없음)
  send_telegram.py --get-chat-id          봇에게 온 최근 메시지에서 chat id 찾기

설정값 TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID 를 다음 순서로 찾는다:
  1) 환경변수  2) 현재 폴더의 .env  3) ~/.config/it-news-telegram/.env

전송 기록: 보고서 옆에 `.sent-<파일명>` 을 남긴다. 같은 내용의 보고서는 두 번 보내지 않고,
중간에 실패했으면 같은 명령을 다시 실행할 때 실패한 메시지부터 이어 보낸다.
보고서 내용이 바뀌면 새 보고서로 보고 처음부터 보낸다.

종료 코드: 0 성공(또는 이미 보냄) / 1 API·네트워크 오류 / 2 사용법·파일 오류 / 3 설정 없음·형식 오류
"""
import hashlib
import html
import http.client
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

LIMIT = 4000  # 텔레그램 한도는 UTF-16 단위로 4096. 여유를 둔다.
ENV_FILES = [Path.cwd() / ".env", Path.home() / ".config/it-news-telegram/.env"]


def load_config():
    cfg = {}
    for f in reversed(ENV_FILES):  # 앞쪽 파일이 우선하도록 뒤에서부터 덮어쓴다
        if f.is_file():
            for line in f.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line.startswith("export "):
                    line = line[len("export "):].lstrip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    v = re.sub(r"\s+#.*$", "", v.strip())  # 줄 끝 주석 제거
                    cfg[k.strip()] = v.strip("'\"")
    for k in ("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"):
        if os.environ.get(k):
            cfg[k] = os.environ[k]
    return cfg.get("TELEGRAM_BOT_TOKEN"), cfg.get("TELEGRAM_CHAT_ID")


def api(token, method, params=None):
    """텔레그램 API 호출. 어떤 실패든 예외 대신 {"ok": False, "description": ...}로 돌려준다.

    429(요청 과다)만 자동으로 다시 시도한다. 이 경우는 메시지가 전달되지 않은 것이 확실하다.
    타임아웃은 전달 여부를 알 수 없어 다시 보내면 중복될 수 있으므로 여기서 재시도하지 않는다.
    요청 주소에 토큰이 들어 있으므로, 오류 문구에 토큰이 섞이면 가린다.
    """
    url = f"https://api.telegram.org/bot{token}/{method}"
    data = urllib.parse.urlencode(params).encode() if params else None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, data=data), timeout=30) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            try:
                body = json.load(e)
            except Exception:
                return {"ok": False, "description": f"HTTP {e.code}"}
            if e.code == 429 and attempt < 2:
                wait = (body.get("parameters") or {}).get("retry_after", 5)
                time.sleep(min(int(wait), 60) + 1)
                continue
            return body
        except (OSError, ValueError, http.client.HTTPException) as e:
            # URLError, 타임아웃, 연결 끊김, JSON이 아닌 응답, 잘못된 주소
            msg = str(getattr(e, "reason", None) or repr(e)).replace(token, "***")
            return {"ok": False, "description": f"네트워크 오류: {msg}"}
    return {"ok": False, "description": "요청 과다(429)로 전송하지 못했습니다"}


def md_to_html(md):
    """텔레그램 HTML 모드가 지원하는 태그 중 b, a, code만으로 변환한다."""
    out = []
    for line in md.splitlines():
        s = html.escape(line, quote=False)
        # URL 안의 괄호 한 쌍(위키백과 등)까지 링크에 포함한다
        s = re.sub(r"\[([^\]]+)\]\((https?://(?:[^()\s]|\([^()\s]*\))+)\)",
                   lambda m: f'<a href="{m.group(2).replace(chr(34), "%22")}">{m.group(1)}</a>', s)
        s = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", s)
        s = re.sub(r"`([^`]+)`", r"<code>\1</code>", s)
        h = re.match(r"^#{1,6}\s+(.*)$", s)
        if h:
            s = f"<b>{h.group(1)}</b>"
        elif re.match(r"^\s*[-*]\s+", s):
            s = re.sub(r"^(\s*)[-*]\s+", r"\1• ", s)
        elif re.match(r"^\s*-{3,}\s*$", s):
            s = "———"
        out.append(s)
    return "\n".join(out)


def html_to_plain(part):
    """서식을 걷어내되 링크 주소는 '제목 (URL)' 꼴로 남긴다."""
    s = re.sub(r'<a href="([^"]*)">(.*?)</a>', r"\2 (\1)", part)
    return html.unescape(re.sub(r"<[^>]+>", "", s))


def tlen(s):
    """텔레그램이 세는 방식(UTF-16 코드 단위)의 길이. 이모지는 2로 센다."""
    return len(s.encode("utf-16-le")) // 2


def chunks(text):
    """태그가 잘리지 않도록 줄 단위로, 가능하면 빈 줄(문단) 경계에서 나눈다."""
    parts, cur = [], ""
    for para in re.split(r"(\n\s*\n)", text):
        if tlen(cur) + tlen(para) <= LIMIT:
            cur += para
            continue
        if cur.strip():
            parts.append(cur.strip())
        cur = ""
        if tlen(para) <= LIMIT:
            cur = para
            continue
        for line in para.splitlines(keepends=True):
            if tlen(cur) + tlen(line) > LIMIT:
                if cur.strip():
                    parts.append(cur.strip())
                cur = ""
            # 한 줄이 한도를 넘는 드문 경우. 태그 중간에서 잘릴 수 있고,
            # 그러면 전송 단계에서 서식 없는 텍스트로 대신 보낸다.
            while tlen(line) > LIMIT:
                cut = LIMIT if tlen(line[:LIMIT]) <= LIMIT else LIMIT // 2
                parts.append(line[:cut])
                line = line[cut:]
            cur += line
    if cur.strip():
        parts.append(cur.strip())
    return parts


def mask(chat_id):
    s = str(chat_id)
    return "…" + s[-4:] if len(s) > 4 else s


def load_state(state_path, digest):
    """이 보고서 내용(digest)에 대한 전송 기록. 내용이 바뀌었거나 기록이 없으면 빈 dict."""
    try:
        state = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return state if isinstance(state, dict) and state.get("sha") == digest else {}


def save_state(state_path, state):
    try:
        state_path.write_text(json.dumps(state), encoding="utf-8")
    except OSError as e:
        print(f"경고: 전송 기록을 저장하지 못했습니다 ({e}). 다시 실행하면 중복 전송될 수 있습니다.", file=sys.stderr)


def main():
    args = sys.argv[1:]
    if not args or args[0] in ("-h", "--help"):
        print(__doc__)
        return 0 if args else 2

    token, chat_id = load_config()
    if not token:
        print("오류: TELEGRAM_BOT_TOKEN 이 설정되지 않았습니다.", file=sys.stderr)
        return 3
    if not re.fullmatch(r"\d+:[A-Za-z0-9_-]+", token):
        # 값을 그대로 주소에 넣으면 오류 문구에 토큰이 드러날 수 있으므로 호출 전에 막는다
        print("오류: TELEGRAM_BOT_TOKEN 형식이 올바르지 않습니다 (숫자:문자열 꼴이어야 함). "
              "설정 파일의 해당 줄에 공백이나 다른 글자가 섞였는지 확인하세요.", file=sys.stderr)
        return 3

    if args[0] == "--get-chat-id":
        r = api(token, "getUpdates")
        if not r.get("ok"):
            print(f"오류: {r.get('description')}", file=sys.stderr)
            return 1
        seen = {}
        for u in r.get("result", []):
            c = (u.get("message") or u.get("channel_post") or {}).get("chat")
            if c:
                seen[c["id"]] = c.get("title") or c.get("username") or c.get("first_name") or ""
        if not seen:
            print("메시지가 없습니다. 텔레그램에서 봇에게 아무 메시지나 보낸 뒤 다시 실행하세요.")
            return 1
        for cid, name in seen.items():
            print(f"{cid}\t{name}")
        return 0

    if not chat_id:
        print("오류: TELEGRAM_CHAT_ID 가 설정되지 않았습니다.", file=sys.stderr)
        return 3
    if not re.fullmatch(r"-?\d+|@\w+", chat_id):
        print("오류: TELEGRAM_CHAT_ID 형식이 올바르지 않습니다 (숫자 또는 @채널이름).", file=sys.stderr)
        return 3

    if args[0] == "--check":
        r = api(token, "getMe")
        if not r.get("ok"):
            print(f"오류: 봇 토큰 확인 실패 ({r.get('description')})", file=sys.stderr)
            return 1
        c = api(token, "getChat", {"chat_id": chat_id})
        if not c.get("ok"):
            print(f"오류: chat id 확인 실패 ({c.get('description')})", file=sys.stderr)
            return 1
        print(f"OK: 봇 @{r['result'].get('username')}, chat_id {mask(chat_id)}")
        return 0

    if args[0].startswith("--"):
        print(__doc__, file=sys.stderr)
        return 2
    start, force, rest = None, False, args[1:]
    while rest:
        if rest[0] == "--force":
            force, rest = True, rest[1:]
        elif rest[0] == "--from" and len(rest) > 1 and rest[1].isdigit() and int(rest[1]) >= 1:
            start, rest = int(rest[1]), rest[2:]
        else:
            print(__doc__, file=sys.stderr)
            return 2

    path = Path(args[0])
    if not path.is_file():
        print(f"오류: 파일이 없습니다: {path}", file=sys.stderr)
        return 2
    md = path.read_text(encoding="utf-8").strip()
    if not md:
        print("오류: 보고서가 비어 있습니다.", file=sys.stderr)
        return 2

    parts = chunks(md_to_html(md))
    digest = hashlib.sha256(md.encode("utf-8")).hexdigest()
    state_path = path.parent / f".sent-{path.name}"
    state = load_state(state_path, digest)

    if start is None:
        if force:
            start = 1
        elif state.get("done"):
            print("이미 전송한 보고서입니다. 다시 보내려면 --force 를 붙이세요.")
            return 0
        else:
            start = int(state.get("next", 1))
            if start > 1:
                print(f"지난번에 {start - 1}개까지 전송됐습니다. {start}번째 메시지부터 이어 보냅니다.")
    if start > len(parts):
        print(f"오류: 시작 번호 {start} 이 메시지 개수({len(parts)})보다 큽니다.", file=sys.stderr)
        return 2

    base = {"chat_id": chat_id, "disable_web_page_preview": "true"}
    degraded = 0
    for i, part in enumerate(parts, 1):
        if i < start:
            continue
        r = api(token, "sendMessage", {**base, "text": part, "parse_mode": "HTML"})
        if not r.get("ok") and "can't parse" in str(r.get("description", "")).lower():
            # HTML 해석 실패일 때만 서식 없는 텍스트로 다시 보낸다.
            # 다른 실패(타임아웃 등)에서 다시 보내면 같은 메시지가 두 번 갈 수 있다.
            print(f"경고: {i}/{len(parts)}번째 메시지는 서식 없이 전송합니다.", file=sys.stderr)
            r = api(token, "sendMessage", {**base, "text": html_to_plain(part)})
            degraded += 1
        if not r.get("ok"):
            print(f"오류: {i}/{len(parts)}번째 메시지 전송 실패: {r.get('description')}", file=sys.stderr)
            save_state(state_path, {"sha": digest, "next": i})
            if i > 1:
                print(f"앞의 {i - 1}개는 이미 전송됐습니다. 같은 명령을 다시 실행하면 {i}번째부터 이어 보냅니다.",
                      file=sys.stderr)
            return 1
    save_state(state_path, {"sha": digest, "done": True})
    sent = len(parts) - start + 1
    note = f" (그중 {degraded}개는 서식 없이 전송됨)" if degraded else ""
    print(f"전송 완료: 메시지 {sent}개, {len(md)}자{note}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
