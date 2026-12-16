from __future__ import annotations

import json
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlencode, urlparse
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo


HOST = "127.0.0.1"
PORT = 8765
TIMEOUT = 12

IRP_FUNDS = {
    "K55101EA4772": ("한국투자미국나스닥+ETF모으기증권투자신탁(주식-재간접형)(C-Re)", ("미국나스닥+ETF모으기", "나스닥ETF모으기", "나스닥+ETF모으기", "한국투자나스닥", "나스닥모으기")),
    "K55303DV8031": ("마이다스기본적격TDF2050혼합자산자투자신탁C-Pe2", ("마이다스기본적격TDF2050", "마이다스TDF2050", "TDF2050")),
}

SYMBOL_ALIASES = {
    "삼성전자": {"name": "삼성전자", "symbol": "005930.KS"},
    "삼전": {"name": "삼성전자", "symbol": "005930.KS"},
    "sk하이닉스": {"name": "SK하이닉스", "symbol": "000660.KS"},
    "하이닉스": {"name": "SK하이닉스", "symbol": "000660.KS"},
    "tiger미국s&p500": {"name": "TIGER 미국S&P500", "symbol": "360750.KS"},
    "tiger미국sp500": {"name": "TIGER 미국S&P500", "symbol": "360750.KS"},
    "tigers&p500": {"name": "TIGER 미국S&P500", "symbol": "360750.KS"},
    "tigersp500": {"name": "TIGER 미국S&P500", "symbol": "360750.KS"},
    "미국s&p500": {"name": "TIGER 미국S&P500", "symbol": "360750.KS"},
    "미국sp500": {"name": "TIGER 미국S&P500", "symbol": "360750.KS"},
}


def normalize_query(value: str) -> str:
    return re.sub(r"\s+", "", value or "").lower().replace("(주)", "").replace("㈜", "")


def http_json(url: str, *, method: str = "GET", data: bytes | None = None, headers: dict[str, str] | None = None, timeout: int = TIMEOUT):
    request_headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept": "application/json,text/plain,*/*",
        "Referer": "https://finance.yahoo.com/",
    }
    if headers:
        request_headers.update(headers)
    request = Request(url, data=data, headers=request_headers, method=method)
    with urlopen(request, timeout=timeout) as response:
        raw = response.read().decode("utf-8", errors="replace")
    return json.loads(raw)


def yahoo_search(query: str):
    normalized = normalize_query(query)
    for code, (name, aliases) in IRP_FUNDS.items():
        if query.upper() == code or normalized in {normalize_query(name), *(normalize_query(alias) for alias in aliases)}:
            return {"name": name, "symbol": code, "source": "irp-fund", "priceUnit": 1000}
    if normalized in SYMBOL_ALIASES:
        return {**SYMBOL_ALIASES[normalized], "source": "alias"}
    if re.fullmatch(r"\d{6}", query):
        return {"name": query, "symbol": f"{query}.KS", "source": "code"}
    if re.fullmatch(r"[A-Za-z0-9.^=-]+(\.[A-Za-z]{1,3})?", query or ""):
        return {"name": query.upper(), "symbol": query.upper(), "source": "symbol"}

    url = (
        "https://query2.finance.yahoo.com/v1/finance/search?"
        + urlencode({"q": query, "quotesCount": 10, "newsCount": 0, "lang": "ko-KR", "region": "KR"})
    )
    data = http_json(url)
    quotes = data.get("quotes") or []
    preferred = next((q for q in quotes if str(q.get("symbol", "")).endswith((".KS", ".KQ"))), None)
    preferred = preferred or next((q for q in quotes if q.get("symbol")), None)
    if not preferred:
        raise ValueError(f"{query} search result not found")
    return {
        "name": preferred.get("shortname") or preferred.get("longname") or query,
        "symbol": preferred["symbol"],
        "source": "yahoo-search",
    }


def irp_fund_close(symbol: str, month: str = ""):
    name, _ = IRP_FUNDS[symbol]
    today = datetime.now(timezone(timedelta(hours=9))).date()
    end = today
    if month:
        if not re.fullmatch(r"[0-9]{4}-(0[1-9]|1[0-2])", month) or month >= today.strftime("%Y-%m"):
            raise ValueError("Invalid or unclosed month")
        start = datetime.strptime(month, "%Y-%m").date()
        end = (start.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1)
    url = f"https://stock.naver.com/api/fund/funds/{symbol}/prices/daily?" + urlencode({"date": end.isoformat(), "size": 10})
    data = http_json(url, headers={"Referer": f"https://stock.naver.com/domestic/fund/{symbol}/total"}, timeout=6)
    if not isinstance(data, dict) or data.get("fundCode") != symbol or not isinstance(data.get("prices"), list):
        raise ValueError("Unexpected fund price response")
    prices = []
    for row in data["prices"]:
        if not isinstance(row, dict):
            continue
        date = row.get("tradeDate", "")
        price = str(row.get("basePrice", "")).replace(",", "")
        if not isinstance(date, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date) or not re.fullmatch(r"\d+(?:\.\d+)?", price):
            continue
        try:
            day = datetime.strptime(date, "%Y-%m-%d").date()
        except ValueError:
            continue
        if day <= end and (day.strftime("%Y-%m") == month if month else (today - day).days <= 10) and float(price) > 0:
            prices.append((date, float(price)))
    if not prices:
        raise ValueError("No recent fund base price for the selected period")
    date, price = max(prices)
    return {"symbol": symbol, "name": name, "price": price, "date": date, "source": "naver-fund", "priceUnit": 1000}


def yahoo_close(symbol: str):
    if symbol.upper() in IRP_FUNDS:
        return irp_fund_close(symbol.upper())
    if symbol.upper() in {"0080X0", "0080X0.KS"}:
        try:
            return pyony_etf_close("0080X0", "SOL 미국S&P500미국채혼합50")
        except Exception:
            try:
                return alphasquare_close("0080X0", "SOL 미국S&P500미국채혼합50")
            except Exception:
                return ketf_close("0080X0", "SOL 미국S&P500미국채혼합50")
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{quote(symbol)}?range=10d&interval=1d"
    data = http_json(url)
    result = ((data.get("chart") or {}).get("result") or [None])[0]
    if not result:
        raise ValueError(f"{symbol} chart result not found")
    closes = (((result.get("indicators") or {}).get("quote") or [{}])[0]).get("close") or []
    timestamps = result.get("timestamp") or []
    for index in range(len(closes) - 1, -1, -1):
        close = closes[index]
        if isinstance(close, (int, float)):
            date = datetime.fromtimestamp(timestamps[index]).strftime("%Y-%m-%d") if index < len(timestamps) else ""
            return {"symbol": symbol, "price": round(close), "date": date, "source": "yahoo-chart"}
    raise ValueError(f"{symbol} close price not found")


def yahoo_month_end_close(symbol: str, month: str):
    if symbol.upper() in IRP_FUNDS:
        return irp_fund_close(symbol.upper(), month)
    if not re.fullmatch(r"[A-Za-z0-9.^=_-]{1,32}", symbol):
        raise ValueError("Invalid symbol")
    if not re.fullmatch(r"[0-9]{4}-(0[1-9]|1[0-2])", month):
        raise ValueError("Invalid month")
    if month >= datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y-%m"):
        raise ValueError("The month has not closed")
    start = datetime.strptime(month, "%Y-%m").replace(tzinfo=timezone.utc)
    end = (start.replace(day=28) + timedelta(days=4)).replace(day=1)
    params = urlencode({
        "period1": int((start - timedelta(days=2)).timestamp()),
        "period2": int((end + timedelta(days=2)).timestamp()),
        "interval": "1d",
    })
    payload = http_json(f"https://query1.finance.yahoo.com/v8/finance/chart/{quote(symbol)}?{params}")
    result = ((payload.get("chart") or {}).get("result") or [None])[0]
    if not result:
        raise ValueError("No trading history for the selected month")
    exchange = ZoneInfo(result["meta"]["exchangeTimezoneName"])
    closes = (((result.get("indicators") or {}).get("quote") or [{}])[0]).get("close") or []
    days = []
    for timestamp, close in zip(result.get("timestamp") or [], closes):
        date = datetime.fromtimestamp(timestamp, exchange).strftime("%Y-%m-%d")
        if date.startswith(month + "-") and isinstance(close, (int, float)) and close > 0:
            days.append((date, close))
    if not days:
        raise ValueError("No closing price for the selected month")
    date, price = max(days, key=lambda day: day[0])
    return {"symbol": symbol, "price": price, "date": date, "source": "yahoo-month-end"}


def ketf_close(code: str, name: str):
    html = http_text(f"https://www.k-etf.com/etf/{code}/")
    # K-ETF pages expose market stats such as NAV and 52-week prices. Prefer a won-denominated
    # current/market price if present, otherwise use NAV as a practical ETF valuation fallback.
    patterns = [
        r"현재가[^0-9]{0,80}([\d,]+)\s*원",
        r"종가[^0-9]{0,80}([\d,]+)\s*원",
        r"NAV[^0-9]{0,80}([\d,]+)",
    ]
    for pattern in patterns:
        match = re.search(pattern, html, re.IGNORECASE | re.DOTALL)
        if match:
            return {
                "symbol": f"{code}.KS",
                "name": name,
                "price": int(match.group(1).replace(",", "")),
                "date": datetime.now().strftime("%Y-%m-%d"),
                "source": "k-etf-page",
            }
    raise ValueError(f"{code} K-ETF price not found")


def alphasquare_close(code: str, name: str):
    html = http_text(f"https://alphasquare.co.kr/home/stock-summary?code={quote(code)}")
    price_match = re.search(r"현재가\s*([\d,]+)\s*원", html)
    date_match = re.search(r"최종 업데이트:\s*([\d.:\s]+)", html)
    if not price_match:
        raise ValueError(f"{code} AlphaSquare price not found")
    date_text = date_match.group(1).strip() if date_match else datetime.now().strftime("%Y-%m-%d")
    return {
        "symbol": f"{code}.KS",
        "name": name,
        "price": int(price_match.group(1).replace(",", "")),
        "date": date_text,
        "source": "alphasquare-page",
    }


def pyony_etf_close(code: str, name: str):
    html = http_text(f"https://pyony.com/finance/etf/{quote(code)}/")
    price_match = re.search(r"현재가</div>\s*<div[^>]*>\s*([\d,]+)", html)
    date_match = re.search(r"updated:\s*([\d/: ]+)", html)
    if not price_match:
        raise ValueError(f"{code} Pyony price not found")
    price_text = price_match.group(1)
    return {
        "symbol": f"{code}.KS",
        "name": name,
        "price": int(price_text.replace(",", "")),
        "date": date_match.group(1).strip() if date_match else datetime.now().strftime("%Y-%m-%d"),
        "source": "pyony-page",
    }


def krx_gold_close():
    sources = (
        ("https://api.stock.naver.com/marketindex/metals/M04020000/prices?page=1&pageSize=3", "naver-krx-gold"),
        ("https://m.stock.naver.com/front-api/marketIndex/prices?category=metals&reutersCode=M04020000&page=1&pageSize=10", "naver-mobile-krx-gold"),
    )
    today = datetime.now(timezone(timedelta(hours=9))).date()
    errors = []
    for url, source in sources:
        try:
            payload = http_json(url, headers={"Referer": "https://m.stock.naver.com/marketindex/metals/M04020000"}, timeout=4)
            rows = payload if isinstance(payload, list) else payload.get("result") if isinstance(payload, dict) and payload.get("isSuccess") else None
            quotes = []
            for row in rows if isinstance(rows, list) else []:
                if not isinstance(row, dict):
                    continue
                date_text = str(row.get("localTradedAt", ""))[:10]
                price_text = str(row.get("closePrice", "")).replace(",", "").strip()
                if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date_text) or not re.fullmatch(r"[0-9]+", price_text):
                    continue
                try:
                    trade_date = datetime.strptime(date_text, "%Y-%m-%d").date()
                except ValueError:
                    continue
                price = int(price_text)
                if price > 0 and 0 <= (today - trade_date).days <= 10:
                    quotes.append((trade_date, price))
            if quotes:
                trade_date, price = max(quotes)
                return {"symbol": "04020000", "price": price, "date": trade_date.isoformat(), "source": source}
            errors.append(f"{source}: no recent valid close")
        except (OSError, ValueError) as exc:
            errors.append(f"{source}: {exc}")
    raise ValueError("KRX gold close unavailable: " + "; ".join(errors))


def http_text(url: str):
    request = Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept": "text/html,*/*",
        },
    )
    with urlopen(request, timeout=TIMEOUT) as response:
        return response.read().decode("utf-8", errors="replace")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        sys.stderr.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    def send_json(self, status: int, payload):
        encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def do_OPTIONS(self):
        self.send_json(200, {"ok": True})

    def do_GET(self):
        parsed = urlparse(self.path)
        params = parse_qs(parsed.query)
        try:
            if parsed.path == "/api/health":
                self.send_json(200, {"ok": True})
            elif parsed.path == "/api/search":
                self.send_json(200, yahoo_search((params.get("q") or [""])[0].strip()))
            elif parsed.path == "/api/close":
                self.send_json(200, yahoo_close((params.get("symbol") or [""])[0].strip()))
            elif parsed.path == "/api/gold":
                self.send_json(200, krx_gold_close())
            else:
                self.send_json(404, {"error": "not found"})
        except Exception as exc:  # noqa: BLE001
            self.send_json(502, {"error": str(exc)})


if __name__ == "__main__":
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Price proxy server running on http://{HOST}:{PORT}", flush=True)
    server.serve_forever()
