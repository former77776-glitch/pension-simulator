function isReportDate(date) {
  return typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
}

function validReport(data) {
  const text = value => typeof value === "string" && value.trim().length > 0;
  return isReportDate(data?.date) && Object.keys(data).length === 6 && text(data.summary) &&
    ["assets", "purchasePlan", "listings"].every(key => Array.isArray(data[key]) && data[key].every(text)) &&
    Array.isArray(data.sources) && data.sources.every(link => {
      if (!text(link) || !/^https:\/\/[^\s@?#]+$/.test(link)) return false;
      try { return new URL(link).protocol === "https:"; } catch { return false; }
    });
}

if (typeof module !== "undefined") module.exports = {validReport, isReportDate};

let reportRequest = 0;
let lastReport;
async function loadReports() {
  const request = ++reportRequest;
  const select = document.getElementById("reportDate");
  const status = document.getElementById("reportStatus");
  const content = document.getElementById("reportContent");
  const selected = select.value;
  const cacheKey = "pensionLab.lastReport.v1";
  select.onchange = loadReports;
  document.getElementById("refreshReports").onclick = loadReports;
  status.textContent = "보고서를 불러오는 중입니다.";
  const read = async name => {
    try {
      const response = await fetch("./reports/" + name + ".json", {
        cache: "no-store", signal: AbortSignal.timeout(7000)
      });
      if (response.ok) return await response.json();
    } catch { /* Keep the previous valid report on network or JSON errors. */ }
  };
  if (!lastReport) {
    try {
      const cached = JSON.parse(localStorage.getItem(cacheKey));
      if (validReport(cached)) lastReport = cached;
    } catch { /* Storage is optional. */ }
  }
  const [index, latest] = await Promise.all([read("index"), read("latest")]);
  if (request !== reportRequest) return;
  const indexed = Array.isArray(index) && index.every(isReportDate);
  const dates = new Set(indexed ? index : Array.from(select.options, o => o.value).filter(isReportDate));
  if (validReport(latest)) dates.add(latest.date);
  if (lastReport) dates.add(lastReport.date);
  const sorted = [...dates].sort().reverse();
  select.replaceChildren(new Option("최신 보고서", ""), ...sorted.map(date => new Option(date, date)));
  select.value = dates.has(selected) ? selected : "";
  let report = validReport(latest) ? latest : null;
  let fallback = !indexed || !report || report.date !== sorted[0];
  if (fallback) {
    for (const date of sorted) {
      if (request !== reportRequest) return;
      if (report?.date === date) break;
      if (lastReport?.date === date) { report = lastReport; break; }
      const item = await read(date);
      if (validReport(item) && item.date === date) { report = item; break; }
    }
  }
  if (request !== reportRequest) return;
  if (report) {
    lastReport = report;
    try { localStorage.setItem(cacheKey, JSON.stringify(report)); } catch { /* Memory fallback. */ }
  }
  if (select.value) {
    const archive = await read(select.value);
    if (request !== reportRequest) return;
    if (validReport(archive) && archive.date === selected) {
      report = archive;
      fallback = false;
    } else {
      fallback = true;
      select.value = "";
    }
  }
  if (!report) {
    status.textContent = latest === null && indexed && !dates.size ?
      "아직 등록된 보고서가 없습니다." : "보고서를 불러오지 못했습니다. 다시 시도해 주세요.";
    return;
  }
  status.textContent = (fallback ? "갱신 실패 · 마지막 정상 보고서 · " : "조사 기준일 · ") + report.date;
  const node = (tag, text) => {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  };
  renderDailyBrief(content, report, node);
}

// Parse only explicit values in the older prose format. Keep the full source below.
function proseBrief(report) {
  const assets = report.assets.join(" ");
  const plan = report.purchasePlan.join(" ");
  const market = report.listings.join(" ");
  const amount = "([0-9,]+(?:\\.[0-9]+)?(?:억(?: [0-9,]+만)?|만)? 원)";
  const read = (text, prefix) => text.match(new RegExp(prefix + amount))?.[1];
  const cards = ["순자산", "현금", "주식·ETF", "총자산", "금융자산", "연금", "금", "부동산"]
    .map(label => [label, read(assets, "(?:^| )" + label + " (?:약 )?")]);
  cards.push(["부채", read(assets, "부채는 [^.]*?총 ")]);
  const transaction = market.match(new RegExp("지웰시티 1차 전용 ([0-9.]+㎡)는 (\\d+월 \\d+일 \\d+층) " + amount));
  const prices = [
    ["최근 실거래", transaction?.[3], transaction && transaction[1] + " · " + transaction[2]],
    ["KB 매물 평균", read(market, "KB 1차 매물 평균은 ")],
    ["KB 일반가", read(market, "KB 일반가는 ")]
  ];
  const gap = read(report.summary, "대출 한도보다 약 ");
  const scenarios = [
    ["처분", read(plan, "팔면 약 "), read(report.summary, "매도 시 필요한 대출은 약 "), read(report.summary, "월 상환액은 약 "), plan.match(/매도 시 (연 [\d.]+%, \d+년)/)?.[1]],
    ["보유", read(assets, "모두 쓰면 약 "), read(plan, "미처분 시 [^.]*?빼도 약 "), read(plan, "미처분 시 [^.]*?필요합니다\\. 월 약 "), gap && gap + " 부족"]
  ];
  return {cards, prices, scenarios};
}

function renderDailyBrief(content, report, node) {
  const make = (tag, cls, text = "") => {
    const el = node(tag, text);
    el.className = "brief-" + cls;
    return el;
  };
  const rows = (values, kind, count) => values.map(s => s.split("|").map(v => v.trim()))
    .filter(row => row.length === count && row[0] && (!kind || kind.includes(row[0])));
  const old = proseBrief(report);
  const metrics = rows(report.assets, null, 3);
  const prices = rows(report.listings, ["시세"], 4).map(row => row.slice(1));
  const plans = rows(report.purchasePlan, ["처분", "보유"], 5);
  const picks = rows(report.listings, ["추천"], 5);
  const intro = make("div", "intro");
  const short = report.summary.split(/(?<=다\.)\s+/);
  intro.append(make("small", "label", "오늘의 판단"), make("strong", "headline", short[0]));
  if (short.length > 1) intro.append(make("div", "sub", short.slice(1).join(" ")));
  content.replaceChildren(intro);
  function block(title) {
    const el = make("div", "block");
    el.append(node("h3", title));
    content.append(el);
    return el;
  }
  function tiles(title, items) {
    const grid = make("div", "grid");
    for (const [label, value, hint] of items) {
      if (!value) continue;
      const tile = make("div", "tile");
      tile.append(make("small", "label", label), make("strong", "amount", value));
      if (hint) tile.append(make("small", "note", hint));
      grid.append(tile);
    }
    if (grid.childElementCount) block(title).append(grid);
  }
  function notes(lines, title) {
    if (!lines.length) return;
    const group = block(title);
    for (const line of lines) group.append(make("div", "line", line));
  }
  tiles("지웰시티 1차 · 38평", prices.length ? prices : old.prices);
  if (picks.length) {
    const group = block("오늘의 임장 후보");
    picks.forEach(([,home,price,difference,why], i) => {
      const item = make("div", "pick");
      item.append(make("strong", "home", (i+1) + ". " + home), make("strong", "cost", price),
        make("small", "reason", "기준가와 차이 " + difference + " · " + why));
      group.append(item);
    });
  }
  const listingNotes = prices.length || picks.length ? report.listings.filter(s => !/^(시세|추천)\s*\|/.test(s))
    : report.listings.filter(s => /현재 매물 목록|지웰시티 [24]차/.test(s)).map(s => s.split(/(?<=다\.)\s+/)[0]);
  notes(listingNotes, "매물과 분양 소식");
  tiles("가족 자산", metrics.length ? metrics : old.cards);
  const scenarios = plans.length ? plans : old.scenarios.filter(row => row[2]);
  if (scenarios.length) {
    const comparison = make("div", "comparison");
    const table = make("table", "table");
    const head = table.createTHead().insertRow();
    for (const label of ["기존 집", ...scenarios.map(s => s[0])]) head.append(node("th", label));
    const body = table.createTBody();
    ["가용액", "필요 대출", "월 상환", "참고"].forEach((label, i) => {
      const row = body.insertRow();
      row.append(node("th", label));
      for (const s of scenarios) row.append(node("td", s[i+1] || "미확인"));
    });
    comparison.append(table);
    block("매수 자금 비교").append(comparison);
  }
  if (plans.length) notes(report.purchasePlan.filter(s => !/^(처분|보유)\s*\|/.test(s)), "매수 조건과 시장");
  const original = make("details", "original");
  original.open = !content.querySelector(".brief-block");
  original.append(node("summary", "보고서 전문 보기"), node("p", report.summary));
  for (const [key, title] of Object.entries({assets:"자산 현황", purchasePlan:"매수 계획", listings:"매물 평가"})) {
    const list = node("ul", "");
    original.append(node("h3", title), list);
    for (const item of report[key]) list.append(node("li", item));
    if (!report[key].length) list.append(node("li", "기록 없음"));
  }
  content.append(original);
  if (report.sources.length) {
    const links = make("details", "original");
    links.append(node("summary", "출처 " + report.sources.length + "개"));
    for (const item of report.sources) {
      const link = node("a", item);
      Object.assign(link, {href:item, target:"_blank", rel:"noopener noreferrer"});
      links.append(link);
    }
    content.append(links);
  }
}
