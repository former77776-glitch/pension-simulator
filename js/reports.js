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
  const prefix = "메모|채팅본문|";
  let lines = report.listings.filter(x=>x.startsWith(prefix)).map(x=>x.slice(prefix.length));
  // The first chat edition predates embedded report text.
  if (!lines.length && report.date === "2026-12-19") {
    try {
      const res = await fetch("./reports/2026-12-19.md", {signal:AbortSignal.timeout(5000)});
      const body = res.ok ? await res.text() : "";
      if (body.startsWith("# 지웰시티")) lines = body.split("\n");
    } catch { /* Keep the structured archive available offline. */ }
    if (request !== reportRequest) return;
  }
  if (lines.length && !report.assets.length && !report.purchasePlan.length) {
    renderChatReport(content, report, lines);
  } else renderDailyBrief(content, report, node);
}

// Read only the market section of archived mixed reports.
function legacyMarket(lines) {
  const rows = [];
  for (const line of lines) {
    if (line.startsWith("청주 복대동 신영지웰시티 1차 전용 99.13㎡")) {
      for (const [,day,floor,price] of line.matchAll(/(\d+월 \d+일) (\d+층) (\d+억(?: [\d,]+만)? 원)/g)) {
        if (!rows.length) rows.push(["시세","최근 실거래",price,day+" · "+floor]);
        rows.push(["거래",day,floor,price]);
      }
    }
    if (line.startsWith("KB 1차 매물 평균은")) {
      const avg = line.match(/평균은 (.+?)으로 최근 거래보다 (.+?) 높습니다/);
      const kb = line.match(/(\d+월 \d+일) KB 일반가는 (.+?)입니다/);
      if (avg) rows.push(["시세","KB 매물 평균",avg[1],"최근 거래보다 "+avg[2]+" 높음"]);
      if (kb) rows.push(["시세","KB 일반가",kb[2],kb[1]]);
    }
    if (line.startsWith("네이버 현재 매물 목록")) rows.push(["메모",line.split(". ")[0]+"."]);
    if (line.startsWith("두산위브지웰시티 2차")) rows.push(["2차",line.split(". ").slice(0,2).join(". ")+"."]);
  }
  return rows;
}

function renderDailyBrief(content, report, node) {
  const mixed = report.assets.length > 0 || report.purchasePlan.length > 0;
  const rows = mixed ? legacyMarket(report.listings) : report.listings.map(s=>s.split("|").map(x=>x.trim()));
  const get = key => rows.filter(r=>r[0]===key);
  const prices = get("시세").map(r=>r.slice(1));
  const picks = get("추천").slice(0,3);
  const sources = report.sources.filter(url=>!mixed || ["land.jemiboo.com","kbland.kr"].includes(new URL(url).hostname));
  const link = (url,label) => Object.assign(node("a",label),{href:url,target:"_blank",rel:"noopener noreferrer"});
  const make = (tag, cls, text = "") => {
    const el = node(tag, text);
    el.className = "brief-" + cls;
    return el;
  };

  const intro = make("div","intro");
  intro.append(make("small","label","청주 복대동 · 전용 99.13㎡"),make("strong","headline","지웰시티 1차 38평"));
  if (!mixed) intro.append(make("div","sub",report.summary));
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

  tiles("매물·거래 한눈에 보기", prices);
  for (const [,note] of get("메모")) content.append(make("div","line",note));
  if (picks.length) {
    const group = block("오늘의 가성비 매물");
    picks.forEach(([,home,price,difference,why], i) => {
      const item = make("div", "pick");
      item.append(make("strong", "home", (i+1) + ". " + home), make("strong", "cost", price),
        make("small", "reason", "기준가와 차이 " + difference + " · " + why));
      group.append(item);
    });
  }

  function table(title, headers, data) {
    if (!data.length) return;
    const wrap = make("div","comparison");
    const t = make("table","table");
    const head = t.createTHead().insertRow();
    for (const h of headers) head.append(node("th",h));
    for (const cell of head.cells) cell.style.textAlign = "left";
    const body = t.createTBody();
    for (const row of data) {
      const tr = body.insertRow();
      headers.forEach((h,i)=>{
        const td = tr.insertCell();
        td.style.textAlign = "left";
        td.dataset.label = h;
        td.append(row[i] || "미확인");
      });
    }
    wrap.append(t);
    block(title).append(wrap);
  }
  table("오늘의 변화",["구분","동·층·향","이전","현재"],get("변동").map(r=>r.slice(1)));
  table("최근 실거래",["계약일","층","거래가"],get("거래").map(r=>r.slice(1)));
  const listings = get("매물").map(([,home,price,base,diff,date,url],i)=>{
    const label = (i+1)+"위 · "+home;
    return [sources.includes(url)?link(url,label):label,price,base,diff,date];
  });
  table("전체 매물 순위",["동·층·향","호가","기준가","기준가와 차이","확인일"],listings);
  notes(get("2차").map(r=>r[1]),"지웰시티 2차 · 매물과 거래");
  notes(rows.filter(r=>r.length===1).map(r=>r[0]),"조사 메모");
  if (!rows.length) content.append(make("div","line","확인된 매물·거래 자료가 없습니다."));
  if (sources.length) {
    const links = make("details","original");
    links.append(node("summary","출처 "+sources.length+"개"));
    for (const url of sources) links.append(link(url,url));
    content.append(links);
  }
}

function renderChatReport(content, report, lines) {
  const article = document.createElement("article");
  article.style.cssText = "max-width:100%;min-width:0;grid-column:1/-1;line-height:1.7;overflow-wrap:anywhere;text-align:left";
  function add(parent, tag, value, style) {
    const el = document.createElement(tag);
    el.style.cssText = style || "";
    parent.append(el);
    if (!value) return el;
    for (const part of value.split(/(\*\*.+?\*\*|\[[^\]]+\]\(https:\/\/[^\s)]+\))/g)) {
      const m = part.match(/^\[([^\]]+)\]\((https:\/\/[^\s)]+)\)$/);
      if (m && report.sources.includes(m[2])) {
        const a = document.createElement("a");
        Object.assign(a,{href:m[2],textContent:m[1],target:"_blank",rel:"noopener noreferrer"});
        a.style.textDecoration = "underline";
        el.append(a);
      } else if (part.startsWith("**") && part.endsWith("**")) {
        const bold = document.createElement("strong");
        bold.textContent = part.slice(2,-2);
        el.append(bold);
      } else el.append(part);
    }
    return el;
  }
  article.className = "gwell-report";
  add(article,"style").textContent = `
    .gwell-report{max-width:100%;font-size:15px;font-variant-numeric:tabular-nums}
    .gwell-report h2{border-top:1px solid #8296ab55;padding-top:1.35em}
    .gwell-report h3{border-left:4px solid #13aa95;padding-left:10px}
    .gwell-report a{color:inherit;text-underline-offset:4px;text-decoration-color:#13aa95!important}
    .gwell-report>p:nth-of-type(2),.gwell-report .pick{background:#14b8a612;padding:16px;border:1px solid #14b8a640;border-radius:14px}
    .gwell-report .picks{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,245px),1fr));gap:12px;margin:18px 0}
    .gwell-report .pick{display:flex;flex-direction:column;text-align:left}
    .gwell-report .pick ul{padding-left:18px;margin:10px 0 16px;font-size:.94em;flex:1}
    .gwell-report .pick>a{align-self:flex-start;border-radius:8px;background:#09685e;color:white;padding:6px 12px;text-decoration:none;font-size:.9em}
    .gwell-report>div:not(.picks){border:1px solid #8996a646;border-radius:12px}
    .gwell-report th{background:#8198b424;color:inherit}
    .gwell-report tbody tr:nth-child(even){background:#8198b40e}
    .gwell-report :is(td,th){padding:11px 12px!important;font-size:inherit;color:inherit}
    .gwell-report tbody tr:hover{background:#14b8a61a}
    .gwell-report{container-type:inline-size}
    #reportContent .gwell-report :is(th,td){text-align:left!important}
    .gwell-report .ranked tr>:first-child{width:1%;white-space:nowrap}
    .gwell-report .value-table tr>:last-child{width:48%;white-space:normal}
    .gwell-report .value-table .pick{background:none;border:none;padding:0;display:grid;grid-template-columns:1fr auto;gap:4px 12px;align-items:center;min-width:330px}
    .gwell-report .pick ul,.gwell-report .report-notes{list-style:disc;padding-left:1.35em;margin:0;font-size:.94em;line-height:1.6}
    .gwell-report .report-notes{margin:12px 0 22px}
    .gwell-report li+li{margin-top:.55em}
    .gwell-report li::marker{color:#119989}
    .gwell-report .value-table .pick>a{grid-column:2;grid-row:1/3;align-self:center;white-space:nowrap;text-decoration:none!important}
    .gwell-report .pick>a:hover{background:#075149}
    @container (max-width:950px){
      .gwell-report .value-table,.gwell-report .value-table tbody{display:block}
      .gwell-report .value-table thead{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
      .gwell-report .value-table tbody tr{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));padding:10px;border-bottom:1px solid #8996a646}
      #reportContent .gwell-report .value-table td{width:auto;border:0!important;padding:6px!important;white-space:normal;min-width:0}
      .gwell-report .value-table td:first-child{grid-column:1/-1;grid-row:1;color:#119989;font-weight:700}
      .gwell-report .value-table td:first-child:after{content:"위"}
      .gwell-report .value-table td:nth-child(2){grid-column:1/-1;grid-row:1;margin-left:3em;font-weight:700}
      .gwell-report .value-table td:nth-child(n+3):not(:last-child):before{content:attr(data-label);display:block;font-size:12px;opacity:.75}
      .gwell-report .value-table td:last-child{grid-column:1/-1}
      .gwell-report .value-table .pick{display:flex;min-width:0;align-items:stretch;gap:10px}
      .gwell-report .value-table .pick>a{align-self:flex-end;padding:10px 14px}
    }
    @media(max-width:600px){.gwell-report{font-size:14px}.gwell-report :is(td,th){padding:9px 6px!important;font-size:13px}}
  `;
  let table, picks, pick, list;
  for (const raw of lines) {
    const s = raw.trim().replace("오늘의 주목 매물","오늘의 가성비 매물");
    if (!s) continue;
    if (s.startsWith("|") && s.endsWith("|")) {
      const cells = s.slice(1,-1).split("|").map(x=>x.trim());
      if (cells.every(x=>/^:?-+:?$/.test(x))) continue;
      const header = !table;
      if (header) table = add(add(article,"div","","overflow-x:auto;margin:12px 0"),"table","","width:100%;border-collapse:collapse;font:inherit;color:inherit");
      const row = (header ? table.createTHead() : table.tBodies[0] || table.createTBody()).insertRow();
      cells.forEach((v,i)=>add(row,header?"th":"td",v,"padding:9px 5px;border-bottom:1px solid #8996a64d;white-space:nowrap;text-align:left"));
    } else {
      table = null;
      const h = s.match(/^(#{1,3}) (.+)/);
      if (/^\*\*[①②③]/.test(s)) {
        picks ||= add(article,"div");
        picks.className = "picks";
        pick = add(picks,"section");
        pick.className = "pick";
        add(pick,"div",s);
        list = add(pick,"ul");
        continue;
      }
      if (pick && s.startsWith("- ")) { add(list,"li",s.slice(2)); continue; }
      if (pick && s.startsWith("[매물 상세보기]")) { add(pick,"span",s).replaceWith(...pick.lastChild.childNodes); continue; }
      picks = pick = null;
      if (h) add(article,"h"+h[1].length,h[2],"margin:1em 0 .4em;font-size:"+[0,1.55,1.3,1.12][h[1].length]+"em;line-height:1.4");
      else add(article,"p",s,"margin:.6em 0;font-size:inherit;color:inherit").dataset.raw = s;
    }
  }
  // Keep the original cards when a report has incomplete or mismatched picks.
  for (const group of article.querySelectorAll(".picks")) {
    let wrap = group.previousElementSibling;
    while (wrap?.matches("p")) wrap = wrap.previousElementSibling;
    const top = wrap?.querySelector("table");
    const cards = [...group.children];
    const rows = [...(top?.tBodies[0]?.rows || [])];
    if (!rows.length || rows.length !== cards.length || !wrap.previousElementSibling?.textContent.includes("가성비 매물")) continue;
    const headers = [...top.tHead.rows[0].cells];
    if (headers.length !== 5 || headers[0].textContent !== "순위") continue;
    const building = s => s.match(/1\d\d(?=동|\s|·|$)/)?.[0];
    const pairs = rows.map(row => {
      const rank = parseInt(row.cells[0].textContent.replace(/\*/g,""),10);
      if (!rank || rank > 3) return null;
      const card = cards.find(c => c.textContent.trim().startsWith("①②③"[rank-1]));
      const dong = building(row.cells[1]?.textContent || "");
      return dong && card && building(card.firstChild.textContent) === dong ? card : null;
    });
    if (pairs.includes(null) || new Set(pairs).size !== rows.length) continue;
    top.className = "value-table";
    add(top.tHead.rows[0],"th","추천 이유 · 확인사항");
    rows.forEach((row,i) => {
      [...row.cells].forEach((cell,j) => cell.dataset.label = headers[j].textContent);
      const card = pairs[i];
      const link = card.querySelector("a");
      if (link) link.setAttribute("aria-label",row.cells[1].textContent+" 매물 상세보기");
      add(row,"td").append(card);
    });
    group.remove();
  }

  // Group consecutive notes under each table without splitting prices or links.
  for (const t of article.querySelectorAll("table")) {
    if (t.tHead?.rows[0].cells[0].textContent === "순위") t.classList.add("ranked");
    let next = t.parentElement.nextElementSibling;
    const notes = [];
    while (next?.matches("p")) {
      notes.push(next);
      next = next.nextElementSibling;
    }
    const parts = notes.flatMap(p=>p.dataset.raw.replace(/^[-•]\s+/,"").split(/(?<=다[.!?])\s+/));
    if (parts.length < 2) continue;
    const ul = document.createElement("ul");
    ul.className = "report-notes";
    notes[0].before(ul);
    parts.forEach(part=>add(ul,"li",part));
    notes.forEach(p=>p.remove());
  }
  content.replaceChildren(article);
}
