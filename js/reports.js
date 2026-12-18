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
  content.replaceChildren(node("p", report.summary));
  for (const [key, title] of Object.entries({assets:"자산 현황", purchasePlan:"매수 계획", listings:"매물 평가", sources:"출처"})) {
    const section = document.createElement("section");
    const list = document.createElement("ul");
    section.append(node("h3", title), list);
    if (!report[key].length) list.append(node("li", "기록 없음"));
    for (const item of report[key]) {
      const li = document.createElement("li");
      if (key === "sources") {
        const link = node("a", item);
        Object.assign(link, {href:item, target:"_blank", rel:"noopener noreferrer"});
        li.append(link);
      } else li.textContent = item;
      list.append(li);
    }
    content.append(section);
  }
}
