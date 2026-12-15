#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
나라장터 입찰공고 키워드 모니터링

사용법
  python g2b_watch.py run                 # 최근 2일 공고 조회 -> 신규만 메일 발송
  python g2b_watch.py run --days 7        # 주간 요약용 (최근 7일)
  python g2b_watch.py run --dry-run       # 메일 대신 화면 출력, DB 저장 안 함
  python g2b_watch.py search 키워드 [--days 30]   # 쌓인 DB에서 검색

환경변수
  G2B_SERVICE_KEY   공공데이터포털 서비스키 (Decoding 키)
  SMTP_USER         발송 계정 (Gmail 주소)
  SMTP_PASS         Gmail 앱 비밀번호
  MAIL_TO           받는 주소 (쉼표로 여러 개 가능, 생략하면 SMTP_USER)
"""
import argparse
import html
import json
import os
import smtplib
import sqlite3
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from pathlib import Path

BASE = "https://apis.data.go.kr/1230000/ad/BidPublicInfoService02"
OPS = {
    "servc": ("용역", "getBidPblancListInfoServcPPSSrch02"),
    "thng": ("물품", "getBidPblancListInfoThngPPSSrch02"),
    "cnstwk": ("공사", "getBidPblancListInfoCnstwkPPSSrch02"),
    "frgcpt": ("외자", "getBidPblancListInfoFrgcptPPSSrch02"),
}
HERE = Path(__file__).resolve().parent
CONFIG = HERE / "config.json"
DB = HERE / "g2b_watch.db"


def load_config():
    with open(CONFIG, encoding="utf-8") as f:
        return json.load(f)


def fetch(kind, keyword, begin, end, key, rows=100):
    """키워드 하나, 업무구분 하나에 대해 전체 페이지를 가져온다."""
    _, op = OPS[kind]
    out, page = [], 1
    while True:
        q = {
            "serviceKey": key,
            "numOfRows": rows,
            "pageNo": page,
            "type": "json",
            "inqryDiv": "1",  # 1: 공고게시일시 기준
            "inqryBgnDt": begin,
            "inqryEndDt": end,
            "bidNtceNm": keyword,
        }
        # 디코딩 키를 쓰므로 여기서 인코딩한다
        url = f"{BASE}/{op}?" + urllib.parse.urlencode(q)
        with urllib.request.urlopen(url, timeout=60) as r:
            data = json.loads(r.read().decode("utf-8"))
        resp = data.get("response", data)
        code = str(resp.get("header", {}).get("resultCode", ""))
        if code == "03":  # 데이터 없음
            break
        if code != "00":
            msg = resp.get("header", {}).get("resultMsg", "")
            raise RuntimeError(f"API 오류 {code}: {msg} ({kind}/{keyword})")
        body = resp.get("body", {})
        items = body.get("items", [])
        if isinstance(items, dict):
            items = items.get("item", [])
            if isinstance(items, dict):
                items = [items]
        out.extend(items)
        total = int(body.get("totalCount", 0) or 0)
        if page * rows >= total or not items:
            break
        page += 1
    return out


def to_row(it, kind, keyword):
    return {
        "id": f"{it.get('bidNtceNo','')}-{it.get('bidNtceOrd','')}",
        "kind": OPS[kind][0],
        "keyword": keyword,
        "title": it.get("bidNtceNm", ""),
        "org": it.get("ntceInsttNm", ""),
        "demand_org": it.get("dminsttNm", ""),
        "posted": it.get("bidNtceDt", ""),
        "closes": it.get("bidClseDt", ""),
        "price": it.get("presmptPrce") or it.get("asignBdgtAmt") or "",
        "url": it.get("bidNtceDtlUrl") or it.get("bidNtceUrl") or "",
    }


def db_conn():
    c = sqlite3.connect(DB)
    c.execute(
        """CREATE TABLE IF NOT EXISTS bids(
        id TEXT PRIMARY KEY, kind TEXT, keyword TEXT, title TEXT, org TEXT,
        demand_org TEXT, posted TEXT, closes TEXT, price TEXT, url TEXT,
        seen_at TEXT)"""
    )
    return c


def fmt_price(p):
    try:
        return f"{int(float(p)):,}원"
    except (TypeError, ValueError):
        return "-"


def build_mail(rows, days):
    head = f"<p>최근 {days}일 신규 공고 {len(rows)}건</p>"
    trs = []
    for r in rows:
        title = html.escape(r["title"])
        if r["url"]:
            title = f'<a href="{html.escape(r["url"])}">{title}</a>'
        trs.append(
            "<tr>"
            f"<td>{r['kind']}</td><td>{html.escape(r['keyword'])}</td>"
            f"<td>{title}</td><td>{html.escape(r['org'])}</td>"
            f"<td>{fmt_price(r['price'])}</td><td>{r['closes']}</td></tr>"
        )
    table = (
        '<table border="1" cellpadding="6" style="border-collapse:collapse;font-size:13px">'
        "<tr><th>구분</th><th>키워드</th><th>공고명</th><th>공고기관</th>"
        "<th>추정가격</th><th>마감</th></tr>" + "".join(trs) + "</table>"
    )
    return head + table


def send_mail(subject, body_html):
    user = os.environ["SMTP_USER"]
    pw = os.environ["SMTP_PASS"]
    to = [a.strip() for a in os.environ.get("MAIL_TO", user).split(",")]
    msg = MIMEMultipart("alternative")
    msg["Subject"], msg["From"], msg["To"] = subject, user, ", ".join(to)
    msg.attach(MIMEText(body_html, "html", "utf-8"))
    with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=60) as s:
        s.login(user, pw)
        s.sendmail(user, to, msg.as_string())


def cmd_run(args):
    cfg = load_config()
    key = os.environ.get("G2B_SERVICE_KEY")
    if not key:
        sys.exit("G2B_SERVICE_KEY 환경변수가 없습니다.")
    now = datetime.now()
    begin = (now - timedelta(days=args.days)).strftime("%Y%m%d%H%M")
    end = now.strftime("%Y%m%d%H%M")
    excludes = [e.lower() for e in cfg.get("exclude", [])]

    found = {}
    errors = []
    for kind in cfg.get("kinds", ["servc"]):
        for kw in cfg["keywords"]:
            try:
                items = fetch(kind, kw, begin, end, key)
            except Exception as e:  # 한 키워드 실패가 전체를 막지 않게
                errors.append(str(e))
                continue
            for it in items:
                row = to_row(it, kind, kw)
                text = (row["title"] + " " + row["org"]).lower()
                if any(x in text for x in excludes):
                    continue
                # 같은 공고가 여러 키워드에 걸리면 키워드를 합친다
                if row["id"] in found:
                    if kw not in found[row["id"]]["keyword"].split(", "):
                        found[row["id"]]["keyword"] += f", {kw}"
                else:
                    found[row["id"]] = row

    con = db_conn()
    seen = {r[0] for r in con.execute("SELECT id FROM bids")}
    new_rows = [r for i, r in found.items() if i not in seen]
    new_rows.sort(key=lambda r: r["posted"], reverse=True)

    if args.dry_run:
        for r in new_rows:
            print(f"[{r['kind']}] {r['title']} | {r['org']} | {fmt_price(r['price'])} | 마감 {r['closes']}")
            print(f"    {r['url']}")
        print(f"\n신규 {len(new_rows)}건 (전체 조회 {len(found)}건), 오류 {len(errors)}건")
        for e in errors:
            print("오류:", e)
        return

    if new_rows:
        subject = f"[나라장터] 신규 공고 {len(new_rows)}건 ({now:%m/%d})"
        send_mail(subject, build_mail(new_rows, args.days))
        con.executemany(
            "INSERT OR IGNORE INTO bids VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            [
                (r["id"], r["kind"], r["keyword"], r["title"], r["org"],
                 r["demand_org"], r["posted"], r["closes"], str(r["price"]),
                 r["url"], now.isoformat())
                for r in new_rows
            ],
        )
        con.commit()
    print(f"신규 {len(new_rows)}건 처리, 오류 {len(errors)}건")
    for e in errors:
        print("오류:", e, file=sys.stderr)


def cmd_search(args):
    con = db_conn()
    since = (datetime.now() - timedelta(days=args.days)).strftime("%Y-%m-%d")
    like = f"%{args.query}%"
    cur = con.execute(
        "SELECT kind,title,org,price,closes,url FROM bids "
        "WHERE (title LIKE ? OR org LIKE ?) AND posted >= ? ORDER BY posted DESC",
        (like, like, since),
    )
    n = 0
    for kind, title, org, price, closes, url in cur:
        n += 1
        print(f"[{kind}] {title} | {org} | {fmt_price(price)} | 마감 {closes}\n    {url}")
    print(f"\n{n}건")


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--days", type=int, default=2)
    r.add_argument("--dry-run", action="store_true")
    r.set_defaults(fn=cmd_run)
    s = sub.add_parser("search")
    s.add_argument("query")
    s.add_argument("--days", type=int, default=30)
    s.set_defaults(fn=cmd_search)
    a = p.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
