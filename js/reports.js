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


    .gwell-report .pick ul,.gwell-report .report-notes{list-style:disc;padding-left:1.35em;margin:0;font-size:.94em;line-height:1.6}
    .gwell-report .report-notes{margin:12px 0 22px}
    .gwell-report li+li{margin-top:.55em}
    .gwell-report li::marker{color:#119989}

    .gwell-report .pick>a:hover{background:#075149}
    @media(max-width:600px){.gwell-report{font-size:14px}.gwell-report :is(td,th){padding:9px 6px!important;font-size:13px}}
  `;
  let table, picks, pick;
  for (const raw of lines) {
    const s = raw.trim().replace("오늘의 주목 매물","오늘의 가성비 매물");
    if (!s) continue;
    if (s.startsWith("|") && s.endsWith("|")) {
      const cells = s.slice(1,-1).split("|").map(x=>x.trim());
      if (cells.every(x=>/^:?-+:?$/.test(x))) continue;
      if (table && cells[0] === "계약일") table = null;
      const header = !table;
      if (header) table = add(add(article,"div","","overflow-x:auto;margin:12px 0"),"table","","width:100%;border-collapse:collapse;font:inherit;color:inherit");
      const row = (header ? table.createTHead() : table.tBodies[0] || table.createTBody()).insertRow();
      cells.forEach((v,i)=>add(row,header?"th":"td",v,"padding:9px 5px;border-bottom:1px solid #8996a64d;white-space:nowrap;text-align:left"));
    } else {
      table = null;
      const h = s.match(/^(#{1,3}) (.+)/);
      if (/^(?:\*\*\s*|#{1,3}\s+)?[①②③]/.test(s)) {
        picks ||= add(article,"div");
        picks.className = "picks";
        pick = add(picks,"section");
        pick.className = "pick";
        add(pick,"div",(h ? h[2] : s).replace(/^\*\*\s*/,"").replace(/\*\*$/,""));

        continue;
      }
      if (pick && s.startsWith("- ")) {
        if (s.includes("[매물 상세보기]")) add(pick,"span",s.slice(2));
        continue;
      }
      if (pick && s.startsWith("[매물 상세보기]")) { add(pick,"span",s).replaceWith(...pick.lastChild.childNodes); continue; }
      picks = pick = null;
      if (h) add(article,"h"+h[1].length,h[2],"margin:1em 0 .4em;font-size:"+[0,1.55,1.3,1.12][h[1].length]+"em;line-height:1.4");
      else add(article,"p",s,"margin:.6em 0;font-size:inherit;color:inherit").dataset.raw = s;
    }
  }
  // The recommendation table keeps its layout even if a report omits detail cards.
  for (const top of article.querySelectorAll("table")) {
    const wrap = top.parentElement;
    let heading = wrap.previousElementSibling;
    while (heading?.matches("p")) heading = heading.previousElementSibling;
    if (!heading?.matches("h2,h3") || !/가성비 매물|주목 매물/.test(heading.textContent)) continue;
    const headers = [...(top.tHead?.rows[0]?.cells || [])];
    const missingBase = headers.length===4 && /차이|차액/.test(headers[3].textContent);
    if ((!missingBase && headers.length !== 5) || !/^(?:임장\s*)?순위$/.test(headers[0]?.textContent.trim() || "")) continue;
    const rows = [...(top.tBodies[0]?.rows || [])];
    if (!rows.length) continue;
    let group = wrap.nextElementSibling;
    while (group?.matches("p")) group = group.nextElementSibling;
    const cards = group?.matches(".picks") ? [...group.children] : [];
    const building = s => s.match(/1\d\d(?=동|\s|·|$)/)?.[0];
    const used = new Set();
    headers[0].textContent = "순위";
    top.className = "value-table";
    if (missingBase) {
      const baseHeader = add(top.tHead.rows[0],"th","기준가");
      headers[3].before(baseHeader);
      headers.splice(3,0,baseHeader);
    }
    add(top.tHead.rows[0],"th","상세보기");
    for (const row of rows) {
      const rank = parseInt(row.cells[0].textContent.replace(/\*/g,""),10);
      const dong = building(row.cells[1]?.textContent || "");
      const card = cards.find(c => !used.has(c) && rank>=1 && rank<=3 &&
        c.textContent.trim().startsWith("①②③"[rank-1]) && dong &&
        building(c.firstChild.textContent) === dong);
      const link = card?.querySelector("a");
      if (missingBase) {
        const diff = row.cells[3];
        const listing = link && report.listings.map(line=>line.split("|")).find(fields=>fields[0]==="매물" && fields.at(-1)===link.href);
        diff.before(add(row,"td",listing?.[3] || "—"));
      }
      [...row.cells].forEach((cell,j) => cell.dataset.label = headers[j].textContent);
      const detail = add(row,"td");
      if (link) {
        link.setAttribute("aria-label",row.cells[1].textContent+" 매물 상세보기");
        link.textContent = "상세보기 ↗";
        detail.append(link);
        used.add(card);
      } else detail.textContent = "—";
    }
    for(const card of used) card.remove();
    if(group?.matches(".picks") && !group.childElementCount) group.remove();
  }

  for (const card of article.querySelectorAll(".picks .pick")) {
    const link = card.querySelector("a");
    if (!link) { card.remove(); continue; }
    link.textContent = (card.textContent.match(/1\d\d동/)?.[0] || "") + " 매물 상세보기";
    card.replaceChildren(link);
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
  organizeGwell(article, report, add);
  for (const table of article.querySelectorAll("table")) {
    if (table.closest(".inventory") || table.matches(".value-table")) continue;
    if (table.tHead?.rows[0]?.cells[0]?.textContent.trim()==="계약일") {
      table.classList.add("sales-table");
      continue;
    }
    table.classList.add("compact");
    for (const row of table.tBodies[0]?.rows || []) {
      [...row.cells].forEach((cell,j)=>cell.dataset.field=table.tHead?.rows[0]?.cells[j]?.textContent || "");
    }
  }
  content.replaceChildren(article);
  const summaryZone = article.querySelector(".zone");
  if (summaryZone) drawGwellHistory(summaryZone,report.date);
}

function organizeGwell(article, report, add) {
  const nodes = [...article.children].filter(el=>el.tagName !== "STYLE");
  if (!nodes.some(el=>el.matches("h2") && /전체.*매물/.test(el.textContent))) return;
  add(article,"style").textContent = `
    .gwell-report .zone{margin:0 0 28px;border:1px solid #8296ab66;border-radius:16px;padding:clamp(12px,2cqw,24px);min-width:0}
    .gwell-report .zone>h2{display:flex;gap:12px;align-items:center;background:#143452;color:white;border:0;border-radius:11px;font-size:1.18em;margin:0 0 18px;padding:12px 16px}
    .gwell-report .zone>h2 span{color:#78e6d4;font-size:.83em;letter-spacing:.08em}
    .gwell-report .flow{background:#11877714;border-left:4px solid #119989;padding:12px 16px;margin:14px 0}
    .gwell-report .tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:14px 0}
    .gwell-report .tools :is(select,button),.gwell-report .local{font:inherit;font-size:14px;background:transparent;color:inherit;border:1px solid #8296ab88;border-radius:8px;padding:7px;cursor:pointer;width:auto}
    .gwell-report option{color:#132f46;background:white}
    .gwell-report .tools output{margin-left:auto;font-weight:700}
    .gwell-report .inventory{max-height:68vh;overflow:auto;border:1px solid #8296ab55;border-radius:10px}
    .gwell-report .inventory th{position:sticky;top:0;background:#e7eff6!important;color:#163451!important;z-index:1}
    .gwell-report .inventory .price-sort{display:block;width:100%;min-height:44px;padding:10px 9px;cursor:pointer;background:transparent;color:inherit;font:inherit;font-weight:700;border:none;white-space:nowrap;border-radius:0}
    .gwell-report .inventory .price-sort:hover,.gwell-report .inventory .price-sort:focus-visible{background:#c3e5ee}
    .gwell-report .inventory th[aria-sort]:not([aria-sort="none"]) .price-sort{background:#09685e;color:white}
    #reportContent .inventory tbody td:nth-child(n+3):nth-child(-n+5){text-align:center!important}
    #reportContent .inventory tbody td:nth-child(3){font-weight:700}
    #reportContent .inventory table{width:100%;min-width:0;table-layout:fixed}
    #reportContent .inventory table :is(th,td){
      box-sizing:border-box;min-width:0;white-space:normal!important;
      overflow-wrap:anywhere;padding:8px 3px!important;font-size:clamp(13px,1.4cqw,15px);line-height:1.45
    }
    #reportContent .inventory table th[aria-sort]{padding:0!important}
    #reportContent .inventory table .price-sort{
      box-sizing:border-box;min-width:0;max-width:100%;padding:6px 1px;
      font-size:inherit;white-space:normal;overflow-wrap:anywhere
    }
    #reportContent .inventory .local{padding:4px 1px;font-size:inherit}
    #reportContent .inventory details>div{max-width:100%;box-sizing:border-box}
    #reportContent .sales-table{width:100%;max-width:435px;margin:0;table-layout:fixed}
    #reportContent .sales-table :is(th,td){padding:7px 4px!important;text-align:center!important;white-space:nowrap!important;font-size:clamp(12px,3.5cqw,15px)}
    #reportContent .sales-table th,#reportContent .value-table th{background:#8296ab20;font-weight:700}
    #reportContent .sales-table td:last-child{font-weight:700}
    #reportContent .inventory,#reportContent .value-table{max-width:780px;margin-left:0}
    #reportContent :is(.value-table,.inventory table),#reportContent :is(.value-table,.inventory table) :is(thead,tbody){display:block}
    #reportContent .inventory thead tr{min-height:44px}
    #reportContent .inventory thead{position:sticky;top:0;z-index:2;background:#e7eff6}
    #reportContent :is(.value-table,.inventory table) tr{height:auto!important;display:grid;grid-template-columns:48px minmax(175px,1.8fr) repeat(2,minmax(88px,1fr)) minmax(120px,1.2fr) 108px;align-items:center;border-bottom:1px solid #8296ab55}
    #reportContent :is(.value-table,.inventory table) tr :is(th,td){position:static;height:auto!important;width:auto;min-width:0;border:0!important;padding:8px 3px!important;text-align:center!important;white-space:normal!important}
    #reportContent :is(.value-table,.inventory table) tr td:nth-child(2){text-align:left!important;font-weight:600}
    #reportContent :is(.value-table,.inventory table) tr td:first-child{color:#119989;font-weight:700}
    #reportContent .value-table tr td:first-child:after{content:"위"}
    #reportContent :is(.value-table,.inventory table) td:last-child a{display:inline-block;color:#119989;font-size:13px;font-weight:600;white-space:nowrap;padding:4px 0}
    #reportContent :is(.value-table,.inventory table) td[colspan]{grid-column:1/-1}
    #reportContent .inventory table tr th[aria-sort]{padding:0!important;align-self:stretch}
    #reportContent .inventory table th[aria-sort] .price-sort{width:100%;height:auto;min-height:44px;white-space:nowrap;font-size:clamp(12px,3.6cqw,14px);line-height:1.4}
    @container(max-width:740px){
      #reportContent :is(.value-table,.inventory table) tr{grid-template-columns:repeat(3,minmax(0,1fr))}
      #reportContent .inventory th:not([aria-sort]),#reportContent .value-table thead{display:none!important}
      #reportContent :is(.value-table,.inventory table) tbody tr{padding:5px 0}
      #reportContent :is(.value-table,.inventory table) tbody tr td{padding:5px 2px!important;font-size:13px}
      #reportContent :is(.value-table,.inventory table) tbody td:first-child:not([colspan]){grid-area:1/1/2/2;justify-self:start}
      #reportContent :is(.value-table,.inventory table) tbody td:nth-child(2){grid-area:1/1/2/3;margin-left:2.2em;overflow-wrap:anywhere}
      #reportContent :is(.value-table,.inventory table) tbody td:nth-child(6){grid-area:1/3/2/4;justify-self:end}
      #reportContent :is(.value-table,.inventory table) tbody td:nth-child(6):has(details[open]){grid-area:3/1/4/4;justify-self:stretch}
      #reportContent :is(.value-table,.inventory table) tbody td:nth-child(n+3):nth-child(-n+5){grid-row:2;background:#8296ab10;text-align:center!important}
      #reportContent .value-table td:nth-child(n+3):nth-child(-n+5):before{content:attr(data-label);display:block;font-size:12px;opacity:.8}
      #reportContent :is(.value-table,.inventory table) td:last-child a{font-size:12px}
    }
      #reportContent .gwell-report table{min-width:0}
      #reportContent .gwell-report .compact,#reportContent .compact tbody{display:block}
      #reportContent .compact thead{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
      #reportContent .compact tr{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));border-bottom:1px solid #8296ab55;padding:6px 0}
      #reportContent .compact tr td{min-width:0;white-space:normal!important;word-break:keep-all;text-align:left!important;border:none!important;padding:5px!important;font-size:14px}
      #reportContent .compact td:before{display:block;content:attr(data-field);font-size:12px;opacity:.8}
      #reportContent .compact tr td:last-child:nth-child(odd){grid-column:1/-1}
    @container (max-width:600px){
      #reportContent .gwell-report .zone{padding:8px}
      #reportContent .gwell-report .gw-box{padding:6px;border:0}
      #reportContent .gw-history .gw-bar button{width:auto;min-width:0;min-height:38px;padding:4px}
      #reportContent .gw-history .gw-dongs{display:grid;grid-template-columns:repeat(auto-fit,minmax(76px,1fr));gap:4px}
      #reportContent .gw-history .gw-dongs button{margin:0!important;white-space:normal;word-break:keep-all}
    }
    .gw-history .gw-key{display:flex;flex-wrap:wrap;gap:4px 12px}
    .gw-history .gw-key span{white-space:nowrap}
    .gw-history .gw-axis{display:flex;justify-content:space-between;font-size:13px;font-weight:600;margin-top:12px}
    .gw-history .gw-box output{background:#8296ab16;padding:8px;border-radius:8px;text-align:center;word-break:keep-all;font-weight:600}
    .gwell-report .inventory td:last-child a{font-weight:600;text-decoration:underline}
    .gwell-report .grade{font-weight:700;padding:2px 5px;border-radius:5px}
    #reportContent .gwell-report .tools button.grade{cursor:pointer;font-size:14px;border:2px solid transparent;padding:6px 12px;width:auto}
    #reportContent .gwell-report .tools button.grade:is(:hover,[aria-pressed="true"]){border-color:currentColor}
    #reportContent .gwell-report .tools button.grade[aria-pressed="true"]::before{content:"✓ "}
    #reportContent .gwell-report .tools button.royal{color:#006455;background:#daf6eb}
    #reportContent .gwell-report .tools button.normal{color:#234fa2;background:#e6efff}
    #reportContent .gwell-report .tools button.avoid{color:#a03827;background:#ffebe6}
    .gwell-report .royal{color:#006455;background:#daf6eb}
    .gwell-report .normal{color:#234fa2;background:#e6efff}
    .gwell-report .avoid{color:#a03827;background:#ffebe6}
  `;
  const titles = ["요약","오늘의 가성비 매물","전체 매물 가격 순위","그 외 분류 기준","지웰 2차 매물·실거래"];
  const zones = titles.map((title,i)=>{
    const zone = add(article,"section");
    zone.className = "zone";
    const heading = add(zone,"h2");
    add(heading,"span","0"+(i+1));
    heading.append(title);
    return zone;
  });
  let index = 0, flow;
  for (const el of nodes) {
    if (el.matches(".report-notes")) {
      for (const li of el.children) {
        if (li.textContent.startsWith("동 링크는")) li.textContent = li.textContent.replace("동 링크는","상세보기 ↗ 링크는");
      }
    }
    const title = el.textContent;
    if (el.matches("h2,h3")) {
      if (/2차/.test(title)) index = 4;
      else if (/가성비|주목 매물/.test(title)) index = 1;
      else if (/전체.*매물/.test(title)) index = 2;
      else if (/평가 기준|분류 기준/.test(title)) index = 3;
      else if (/오늘의 변화|실거래 흐름/.test(title) && index !== 4) {
        index = 0;
        add(zones[0],"h3",title);
      } else { add(zones[index],"h3",title); }
      el.remove();
      continue;
    }
    if (index===0 && !flow && el.matches("p") && el.firstChild?.matches?.("strong")) {
      flow = el;
      flow.className = "flow";
      flow.prepend("오늘의 흐름 · ");
    }
    if (index===2 && el.matches("p") && /위는|위까지/.test(title)) {
      el.textContent = "호가·기준가는 억원, 차이는 만원 단위입니다. 차이가 양수이면 호가가 기준가보다 낮습니다.";
    }
    zones[index].append(el);
  }
  if (!flow) {
    const line = add(zones[0],"p","오늘의 흐름 · "+report.summary);
    line.className = "flow";
    zones[0].firstChild.after(line);
  }
  for (const zone of zones) {
    if (zone.childElementCount===1) add(zone,"p","이 날짜의 보고서에 해당 자료가 없습니다.");
  }
  const grades = {royal:"로얄동",normal:"일반동",avoid:"비선호동"};
  for (const zone of zones.slice(1,3)) {
    const legend = add(zone,"div");
    legend.className = "tools";
    zone.firstChild.after(legend);
    for (const [key,name] of Object.entries(grades)) add(legend,"span",name).className = "grade "+key;
    for (const table of zone.querySelectorAll("table")) {
      const head = table.tHead?.rows[0];
      if (!head || !head.cells[1]?.textContent.includes("동") || !head.cells[2]?.textContent.includes("호가")) continue;
      const full = zone===zones[2];
      head.cells[1].textContent = "동 / 층 / 향";
      if (full) add(head,"th","상세보기");
      const rows = [...table.tBodies[0]?.rows || []];
      for (const row of rows) {
        const cell = row.cells[1];
        if (!cell) continue;
        const link = cell.querySelector("a");
        const match = cell.textContent.replace(/(1\d\d동)([★△])/, "$2$1").match(/([★△]?)(1\d\d)동?[\s·/]+(저|중|고|\d+)층?(?:\s*\/\s*(\d+)층?)?[\s·/]+([동서남북]+)향?/);
        if (match) {
          const [,mark,dong,floor,total,dir] = match;
          const grade = mark==="★" ? "royal" : mark==="△" ? "avoid" : "normal";
          const level = total && /^\d+$/.test(floor) ? ["저","중","고"][Math.ceil(3*Number(floor)/Number(total))-1] || floor : floor;
          Object.assign(row.dataset,{dong:dong+"동",grade:grades[grade],level:level+"층",dir:dir+"향"});
          cell.replaceChildren();
          const badge = add(cell,"span",dong+"동");
          badge.className = "grade "+grade;
          badge.title = grades[grade];
          cell.append(" "+floor+"층 / "+dir+"향");
          if (total) cell.title = "총 "+total+"층";
        }
        if (!full) continue;
        const last = add(row,"td");
        if (link) {

          if (!match) link.before(link.textContent);
          link.textContent = "상세보기 ↗";
          last.append(link);
        } else {
          const details = add(last,"details");
          add(details,"summary","상세보기").className = "local";
          const info = add(details,"div","","white-space:normal;width:170px;padding:8px 0");
          add(info,"strong",cell.textContent+" "+(cell.title || ""));
          add(info,"div","호가 "+row.cells[2].textContent+"억");
          add(info,"div","기준가와 차이 "+row.cells[4].textContent+"만원");
          add(info,"div","개별 광고 링크 미확인");
        }
      }
      if (full) enableGwellFilters(table,rows,add,legend);
    }
  }
}

function enableGwellFilters(table,rows,add,legend) {
  const wrap = table.parentElement;
  wrap.className = "inventory";
  const tools = add(wrap.parentElement,"div");
  tools.className = "tools";
  wrap.before(tools);
  function select(label, options) {
    const input = add(tools,"select");
    input.setAttribute("aria-label",label);
    options.forEach(value=>add(input,"option",value));
    input.onchange = refresh;
    return input;
  }
  let column = 2, sign = 1;
  const headers = table.tHead.rows[0].cells;
  for(let j=headers.length-2;j>=5;j--){
    if(!/확인일|중개사|중개업소/.test(headers[j].textContent)) continue;
    headers[j].remove();
    for(const row of rows) if(row.cells[j] && row.cells[j]!==row.lastElementChild) row.cells[j].remove();
  }
  headers[1].textContent = "동 / 층 / 향";
  const buttons = ["호가(억)", "기준가(억)", "차액(만)"].map((label,i)=>{
    const key = i+2;
    const th = headers[key];
    th.replaceChildren();
    const button = add(th,"button");
    button.className = "price-sort";
    button.type = "button";
    button.onclick = ()=>{
      sign = column === key ? -sign : 1;
      column = key;
      refresh();
    };
    return {key,th,button,label};
  });
  const filters = Object.entries({dong:"동",level:"층",dir:"향"}).map(([key,label])=>{
    const values = [...new Set(rows.map(row=>row.dataset[key]).filter(Boolean))].sort();
    return [key,select(label,["전체 "+label,...values])];
  });
  let grade = "";
  const gradeButtons = [...legend.children].map(badge=>{
    const button = add(legend,"button",badge.textContent);
    button.className = badge.className;
    button.type = "button";
    button.onclick = ()=>{
      grade = grade===button.textContent ? "" : button.textContent;
      refresh();
    };
    badge.remove();
    return button;
  });
  const reset = add(tools,"button","초기화");
  reset.type = "button";
  reset.onclick = ()=>{
    grade = "";
    wrap.scrollLeft = 0;
    column = 2;
    sign = 1;
    tools.querySelectorAll("select").forEach(el=>el.selectedIndex=0);
    refresh();
  };
  const count = add(tools,"output");
  const body = table.tBodies[0] || table.createTBody();
  function refresh() {
    for (const {key,th,button,label} of buttons) {
      const active = key === column;
      th.setAttribute("aria-sort", active ? (sign===1 ? "ascending" : "descending") : "none");
      button.textContent = label+" "+(active ? (sign===1 ? "↑" : "↓") : "↕");
      button.title = label+" "+(active && sign===1 ? "내림차순" : "오름차순")+" 정렬";
    }
    const price = row=>parseFloat((row.cells[column]?.textContent || "").replace(/[,*\s]/g,"").replace(/−/g,"-"));
    gradeButtons.forEach(button=>button.setAttribute("aria-pressed",String(button.textContent===grade)));
    const visible = rows.filter(row=>(!grade || row.dataset.grade===grade) && filters.every(([key,input])=>!input.selectedIndex || row.dataset[key]===input.value));
    visible.sort((a,b)=>{
      const x=price(a), y=price(b);
      return Number.isNaN(x)||Number.isNaN(y) ? Number(Number.isNaN(x))-Number(Number.isNaN(y)) : sign*(x-y);
    });
    visible.forEach((row,i)=>row.cells[0].textContent=i+1);
    body.replaceChildren(...visible);
    count.textContent = visible.length+" / "+rows.length+"개";
    if (!visible.length) add(body.insertRow(),"td","조건에 맞는 매물이 없습니다.").colSpan=table.tHead.rows[0].cells.length;
    wrap.scrollTop = 0;
  }
  refresh();
}

function gwellSeries(db, end, period) {
  const from = new Date(end+"T00:00:00Z");
  from.setUTCFullYear(from.getUTCFullYear()-(period===3?2:1));
  from.setUTCDate(from.getUTCDate()+1);
  const start = period===0 || period===3 ? from.toISOString().slice(0,10) : period===1 ? end.slice(0,4)+"-01-01" : "";
  const include = d=>isReportDate(d) && d>=start && d<=end;
  const sales = db.sales.filter(([d,f,p])=>include(d)&&Number.isInteger(f)&&Number.isFinite(p)&&p>0);
  const asks = Object.entries(db.listings).filter(([d])=>include(d)).sort(([a],[b])=>a.localeCompare(b));
  return [
    asks.filter(([,v])=>Number.isInteger(v[0])&&v[0]>=0).map(([d,v])=>[d,v[0]]),
    asks.filter(([,v])=>Number.isFinite(v[1])&&v[1]>0).map(([d,v])=>[d,v[1]/10000]),
    sales.sort((a,b)=>a[0].localeCompare(b[0])).map(([d,f,p,dong,dir])=>[d,p/10000,f,dong??null,dir])
  ];
}

// Fit once per building selection. Time filters only crop the sampled curve.
function gwellCurve(rows){
  const day=86400000;
  if(rows.length<2)return [];
  const days=rows.map(p=>Date.parse(p[0])/day);
  const span=days.at(-1)-days[0];
  if(!span)return [];
  const width=Math.min(span/3,Math.max(7,Math.min(30,span/16),2*span/rows.length));
  const curve=[];
  let next=1;
  for(let t=days[0];t<=days.at(-1);t++){
    while(days[next]<t)next++;
    let sum=0,total=0;
    for(let k=0;k<rows.length;k++){
      const weight=Math.exp(-0.5*((days[k]-t)/width)**2);
      sum+=rows[k][1]*weight;
      total+=weight;
    }
    if(total)curve.push([t*day,sum/total,days[next]-days[next-1]>60]);
  }
  return curve;
}

// Aptgin 128.722 / 99.126 m², 688 homes. Captured 2026-12-20.
// Sum available 10-day counts per month. Partial months are labelled separately.
function gwellAptginCounts(){
  const months=[
    ["2023-12",null,null,14],
    ["2024-01",46,26,17],
    ["2024-02",37,21,15],
    ["2024-03",38,21,26],
    ["2024-04",51,19,16],
    ["2024-05",57,20,19],
    ["2024-06",46,26,12],
    ["2024-07",51,19,14],
    ["2024-08",39,19,14],
    ["2024-09",42,22,10],
    ["2024-10",34,18,20],
    ["2024-11",43,17,15],
    ["2024-12",45,19,11],
    ["2025-01",31,20,8],
    ["2025-02",44,19,16],
    ["2025-03",45,18,20],
    ["2025-04",42,19,22],
    ["2025-05",39,20,18],
    ["2025-06",30,14,7],
    ["2025-07",29,14,13],
    ["2025-08",32,18,7],
    ["2025-09",35,9,6],
    ["2025-10",26,13,8],
    ["2025-11",30,10,4],
    ["2025-12",23,17,3],
    ["2026-01",20,20,15],
    ["2026-02",17,11,7],
    ["2026-03",18,5,6],
    ["2026-04",25,6,12],
    ["2026-05",13,8,12],
    ["2026-06",5,2,4],
    ["2026-07",7,3,9],
    ["2026-08",15,8,9],
    ["2026-09",18,10,7],
    ["2026-10",29,9,9],
    ["2026-11",26,19,8],
    ["2026-12",39,16,null]
  ];
  return months.flatMap(([month,...counts])=>{
    const observed=counts.filter(Number.isFinite);
    if(!observed.length)return [];
    const total=observed.reduce((sum,n)=>sum+n,0);
    const part=counts[0]==null?"하순":counts[2]==null?"상·중순":"월합계";
    const day=counts[0]==null?"25":counts[2]==null?"10":"15";
    return [[Date.parse(month+"-"+day+"T00:00:00Z"),total,month,part]];
  });
}

// Select a monthly snapshot before clipping so zoom cannot change past month ends.
function gwellListingBars(archive, daily, [begin,end], reportDate, zoomed){
  const current=reportDate.slice(0,7);
  const snapshots=new Map(), detail=[];
  for(const [date,n] of daily){
    if(date<"2026-12-19" || date>reportDate)continue;
    const month=date.slice(0,7);
    const row=[Date.parse(date),n,date,false];
    if(month===current && zoomed)detail.push(row);
    if(!snapshots.has(month)||row[0]>snapshots.get(month)[0])snapshots.set(month,row);
  }
  const bars=archive.filter(([,,month])=>!snapshots.has(month))
    .map(([t,n,month,part])=>[t,n,month+" "+part,true]);
  for(const [month,row] of snapshots){
    if(month===current && zoomed){bars.push(...detail);continue;}
    if(month<current && new Date(row[0]+86400000).getUTCDate()!==1)
      row[2]=new Date(row[0]).toISOString().slice(0,10)+" · 월말 누락";
    bars.push(row);
  }
  return bars.filter(([t])=>t>=begin && t<=end).sort((a,b)=>a[0]-b[0]);
}

async function drawGwellHistory(zone, date) {
  const el = (parent,tag,text="",cls="")=>{
    const n=document.createElement(tag);
    n.className=cls;
    n.textContent=text;
    parent.append(n);
    return n;
  };
  const panel=document.createElement("div");
  panel.className="gw-history";
  const firstHeading=zone.querySelector("h3");
  if(firstHeading) firstHeading.before(panel);
  else zone.append(panel);
  const status=el(panel,"small","시세 기록을 불러오는 중입니다.");
  try {
    const res=await fetch("./reports/gwell-history.json",{cache:"no-store",signal:AbortSignal.timeout(8000)});
    if(!res.ok) throw Error();
    const db=await res.json();
    if(db.area!==99.126 || db.unit!=="만원") throw Error();
    panel.replaceChildren();
    el(panel,"style").textContent = [
      ".gw-history{margin:18px 0 25px;font-variant-numeric:tabular-nums}",
      ".gw-history .gw-bar{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:10px}",
      ".gw-history .gw-bar strong{margin-right:auto;font-size:16px}",
      ".gw-history .gw-bar button{font-size:13px;min-height:32px;padding:4px 10px;background:#8398af1c;color:inherit;border-radius:8px}",
      ".gw-history button[aria-pressed=true]{background:#09685e;color:white}",
      ".gw-history .gw-dongs{margin:8px 0}.gw-history .gw-dongs button{width:auto;min-width:0;white-space:nowrap;padding:3px 7px}",
      ".gw-history .gw-box{border:1px solid #8296ab55;border-radius:12px;padding:12px;min-width:0}",
      ".gw-history .gw-box b{font-size:18px;margin-left:8px}",
      ".gw-history svg{display:block;width:100%;overflow:visible;touch-action:pan-y}",
      ".gw-history output,.gw-history small{display:block;font-size:13px;line-height:1.6}",
      ".gw-history small{opacity:.8;margin-top:6px}",
      "@container(max-width:700px){.gw-history .gw-grid{grid-template-columns:minmax(0,1fr)}.gw-history .gw-bar strong{width:100%}}"
    ].join("");
    const bar=el(panel,"div","","gw-bar");
    el(bar,"strong","지웰 1차 38평 · 매물과 실거래");
    const grid=el(panel,"div","","gw-grid");
    const buttons=["최근 1년","올해","전체","최근 2년"].map((label,i)=>{
      const b=el(bar,"button",label);
      b.type="button";
      b.onclick=()=>{zoom=null;render(i);};
      return b;
    });
    const selectedDongs=new Set();
    const allListings=gwellSeries(db,date,2)[0];
    const latestListing=allListings.at(-1);
    const latestTime=latestListing?Date.parse(latestListing[0]):null;
    const accent="#087c91";
    if(latestListing){
      const [day,n]=latestListing;
      const badge=el(bar,"span",(day===date?"최신":day)+" 매물 "+n+"개");
      badge.setAttribute("style","margin-left:auto;padding:5px 11px;border-radius:8px;background:"+accent+";color:white;font-size:15px;font-weight:700;white-space:nowrap");
    }
    let zoom=null;
    const aptgin=gwellAptginCounts();
    const history=gwellSeries(db,date,2)[2];
    const curves=new Map();
    function curveFor(selection){
      const key=JSON.stringify([...selection].sort());
      if(!curves.has(key)){
        if(curves.size>=16)curves.delete(curves.keys().next().value);
        curves.set(key,gwellCurve(selection.size?history.filter(p=>selection.has(p[3])):history));
      }
      return curves.get(key);
    }
    const dayMs=86400000;
    const iso=t=>new Date(t).toISOString().slice(0,10);
    const dongLabel=d=>d===0?"전체":d?d+"동":"동 미확인";
    const dongColor=d=>!d?"#818b9d":[101,102,108,109].includes(d)?"#098571":[105,106].includes(d)?"#ce6244":"#3874cf";
    function render(period) {
      buttons.forEach((b,i)=>b.setAttribute("aria-pressed",String(i===period)));
      grid.replaceChildren();
      const series=gwellSeries(db,date,period);
      let points=series[2];
      const box=el(grid,"div","","gw-box");
      const label="실거래가";
      const resetZoom=()=>{if(zoom){zoom=null;render(period);}};

      const end=Date.parse(date);
      const start=new Date(end);
      start.setUTCFullYear(start.getUTCFullYear()-(period===3?2:1));
      const from=period===1?Date.parse(date.slice(0,4)+"-01-01"):
        period===2?Math.min(aptgin[0][0],Date.parse(points[0]?.[0]||date),Date.parse(series[0][0]?.[0]||date)):+start+dayMs;
      const domain=zoom || [Math.min(from,end-dayMs),end];
      points=points.filter(([d])=>d>=iso(domain[0])&&d<=iso(domain[1]));
      const allSales=points;
      const inView=t=>t>=domain[0]&&t<=domain[1];
      const bars=gwellListingBars(aptgin,allListings,domain,date,!!zoom);
      const barColor="#5889bd";
      const controls=el(box,"div","","gw-bar gw-dongs");
      controls.setAttribute("aria-label","실거래 동 선택 (복수 선택 가능)");
      controls.setAttribute("role","group");
      const choices=[0,101,102,103,104,105,106,107,108,109,null];
      for(const dong of choices){
        const n=dong===0?allSales.length:allSales.filter(p=>p[3]===dong).length;
        const button=el(controls,"button",dongLabel(dong)+" "+n);
        button.type="button";
        button.setAttribute("aria-pressed",String(dong===0 ? !selectedDongs.size : selectedDongs.has(dong)));
        if(dong)button.setAttribute("style","border-bottom:3px solid "+dongColor(dong));
        button.onclick=()=>{
          if(dong===0)selectedDongs.clear();
          else if(selectedDongs.has(dong))selectedDongs.delete(dong);
          else selectedDongs.add(dong);
          render(period);
          grid.querySelectorAll?.(".gw-dongs button")[choices.indexOf(dong)]?.focus({preventScroll:true});
        };
      }
      const clear=el(controls,"button","동 선택 초기화");
      clear.type="button";
      clear.disabled=!selectedDongs.size;
      clear.style.marginLeft="auto";
      clear.onclick=()=>{
        selectedDongs.clear();
        render(period);
        grid.querySelector(".gw-dongs button")?.focus({preventScroll:true});
      };
      const legend=el(box,"div","","gw-key");
      for(const [key,name] of [[101,"로얄동"],[103,"일반동"],[105,"비선호동"],[null,"동 미확인"]]){
        el(legend,"span","● "+name).setAttribute("style","color:"+dongColor(key));

      }
      if(selectedDongs.size)points=allSales.filter(p=>selectedDongs.has(p[3]));
      const trend=curveFor(selectedDongs).filter(([t])=>inView(t));
      if(trend.length)el(legend,"span","━ 추세　").style.color="#d97706";
      if(bars.length)el(legend,"span","▥ 매물건수").style.color=barColor;
      if(zoom){
        const reset=el(controls,"button","확대 초기화");
        reset.type="button";
        reset.onclick=resetZoom;
        box.oncontextmenu=e=>{
          if(points.length && !e.target.closest("svg"))return;
          e.preventDefault();
          resetZoom();
        };
      }
      const fmt=v=>v.toFixed(2)+"억";
      if(!points.length&&!bars.length&&!trend.length){el(box,"small","기록 없음");return;}
      const note=iso(domain[0])+" ~ "+iso(domain[1])+" · 실거래 "+points.length+"건";
      const axis=el(box,"div","","gw-axis");
      el(axis,"span","실거래가 (억 원)");
      if(bars.length)el(axis,"span","매물 (건/개)").style.color=barColor;
      const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
      box.append(svg);
      const output=el(box,"output");
      const details=k=>{
        const [,,floor,dong,dir]=points[k];
        const facing=/^(동|서|남|북|남동|남서|북동|북서)향?$/.test(dir)?dir.replace(/향?$/,"향"):"";
        return [dongLabel(dong),floor+"층",facing].filter(Boolean).join(" · ");
      };
      const show=k=>{
        const [d,v,f,dong]=points[k];
        output.textContent=d+"  ·  "+details(k)+"  ·  "+fmt(v);
      };
      if(points.length)show(points.length-1);else output.textContent="실거래 0건";
      const draw=()=>{
        const w=Math.max(180,Math.floor(svg.getBoundingClientRect().width)), h=w<480?330:310;
        svg.replaceChildren();
        svg.setAttribute("viewBox","0 0 "+w+" "+h);
        svg.setAttribute("role","img");
        svg.setAttribute("aria-label",label+" "+note+" · 방향키로 이동");
        svg.setAttribute("tabindex","0");
        function shape(tag,attrs,txt=""){
          const n=document.createElementNS(svg.namespaceURI,tag);
          for(const [k,v] of Object.entries(attrs)) n.setAttribute(k,v);
          n.textContent=txt;
          svg.append(n);
          return n;
        }
        const color="#9870cc";
        const values=points.map(p=>p[1]), times=points.map(p=>Date.parse(p[0]));
        const range=[...values,...trend.map(p=>p[1])];
        if(!range.length)range.push(0);
        const min=Math.min(...range), max=Math.max(...range);
        const step=1;
        const lo=Math.max(0,Math.floor(min/step)*step-(min===max?step:0));
        const ticks=Math.max(2,Math.ceil((max-lo)/step-1e-8));

        const left=46,right=w-(bars.length?38:12),bottom=h-30;
        const [begin,end]=domain||[times[0],times.at(-1)];
        const at=t=>begin===end?(left+right)/2:left+(right-left)*(t-begin)/(end-begin);
        const x=k=>at(times[k]);
        const y=v=>bottom-(bottom-14)*(v-lo)/(step*ticks);
        const font={fill:"currentColor","font-size":13,opacity:.95};
        for(let n=0;n<=ticks;n++){
          const v=lo+n*step;
          shape("line",{x1:left,x2:right,y1:y(v),y2:y(v),stroke:"currentColor",opacity:.13});
          if(values.length||trend.length)shape("text",{...font,x:left-7,y:y(v)+4,"text-anchor":"end"},String(v));
        }
        {
          const count=Math.max(1,Math.min(Math.floor((right-left)/84),Math.round((end-begin)/dayMs)));
          for(let j=0;j<=count;j++){
            const t=begin+Math.round((end-begin)/dayMs*j/count)*dayMs;
            shape("text",{...font,x:Math.min(w-33,at(t)),y:h-5,"text-anchor":"middle"},iso(t).slice(2).replaceAll("-","."));
          }
        }
        const drawn=[];
        if(bars.length){
          const maxCount=Math.max(...bars.map(p=>p[1]));
          const countStep=maxCount<=60?10:20;
          const peak=Math.max(countStep,Math.ceil(maxCount/countStep)*countStep);
          const height=bottom-14;
          for(let count=0;count<=peak;count+=countStep){
            const tickY=bottom-height*count/peak;
            shape("line",{x1:right,x2:right+4,y1:tickY,y2:tickY,stroke:barColor,opacity:.55});
            shape("text",{...font,x:w-1,"text-anchor":"end",y:tickY+4,fill:barColor},String(count));
          }
          const dayWidth=(right-left)*dayMs/(end-begin);
          for(const [i,[t,n,caption,monthly]] of bars.entries()){
            const gap=Math.min(t-(bars[i-1]?.[0]??-Infinity),(bars[i+1]?.[0]??Infinity)-t)/dayMs;
            const width=Math.min(20,.72*Math.min(30,gap)*dayWidth);
            const current=t===latestTime;
            const top=bottom-height*n/peak;
            const px=at(t);
            const value=monthly?"부동산지인 "+n+"건":"네이버 매물 "+n+"개";
            shape("rect",{x:px-width/2,y:top,width,height:bottom-top,rx:Math.min(2,width/2),
              fill:barColor,"fill-opacity":current ? .6 : .21,
              stroke:current?barColor:"none","stroke-width":Math.min(.8,width*.15),"aria-label":caption+" "+value});
            drawn.push({px,top,width,caption,value});
          }
        }
        const paths=["",""];
        for(let j=1;j<trend.length;j++){
          const [t,v,gap]=trend[j],prev=trend[j-1];
          const idx=Number(gap);
          if(j===1||prev[2]!==gap)paths[idx]+="M"+at(prev[0])+","+y(prev[1]);
          paths[idx]+="L"+at(t)+","+y(v);
        }
        paths.forEach((d,j)=>{
          if(!d)return;
          const line=shape("path",{
            d,"stroke-dasharray":j?"4 5":"none",
            stroke:"#d97706","stroke-width":2.5,fill:"none","stroke-linejoin":"round",
            "pointer-events":"none"
          });
          line.style.clipPath="inset(12px 0 "+(h-bottom-2)+"px 0) view-box";
        });
        const dots=points.map(([,v],k)=>shape("circle",{cx:x(k),cy:y(v),r:w<480?(points.length>120?2.7:3.8):points.length>120?4:5,stroke:"rgba(255,255,255,.8)","stroke-width":.8,fill:dongColor(points[k][3]),opacity:.9}));
        let selected=points.length-1;
        const ring=shape("circle",{visibility:points.length?"visible":"hidden",r:7.5,stroke:color,fill:"none","stroke-width":2});
        let bubble,caption,info;
        {
          bubble=shape("g",{visibility:"hidden","pointer-events":"none","aria-hidden":"true"});
          const width=Math.min(186,w-4);
          caption=shape("text",{x:width/2,y:17,"text-anchor":"middle",fill:"#cedeee","font-size":13});
          info=shape("text",{x:width/2,y:37,"text-anchor":"middle",fill:"white","font-size":12,"font-weight":700});
          bubble.append(shape("rect",{width,height:48,rx:9,fill:"#172c43",opacity:.96}),caption,info);
          const hide=()=>bubble.setAttribute("visibility","hidden");
          svg.onpointerleave=e=>{if(e.pointerType==="mouse")hide();};
          svg.onblur=svg.onpointercancel=hide;
          svg.onkeyup=e=>{if(e.key==="Escape")hide();};
        }
        function pick(k,reveal=true){
          selected=k;
          ring.setAttribute("stroke",dongColor(points[k][3]));
          ring.setAttribute("cx",x(k));
          ring.setAttribute("cy",y(values[k]));
          show(k);
          if(bubble && reveal){
            const px=x(k),py=y(values[k]);
            const left=Math.max(2,Math.min(w-188,px-93));
            const top=py>=62?py-60:py+12;
            caption.textContent=points[k][0]+"  ·  "+fmt(values[k]);
            info.textContent=details(k);
            bubble.setAttribute("transform","translate("+left+" "+top+")");
            bubble.setAttribute("visibility","visible");
          }
        }
        if(points.length)pick(selected,false);
        svg.onpointermove=svg.onpointerdown=e=>{
          const rect=svg.getBoundingClientRect();
          const px=(e.clientX-rect.left)*w/rect.width,py=(e.clientY-rect.top)*h/rect.height;
          let best=Infinity,idx=0;
          dots.forEach((_,k)=>{
            const dist=(px-x(k))**2+(py-y(values[k]))**2;
            if(dist<best){best=dist;idx=k;}
          });
          if(best>81 && drawn.length && py<=bottom+3){
            const bar=drawn.reduce((a,b)=>Math.abs(a.px-px)<Math.abs(b.px-px)?a:b);
            if(py>=bar.top-3 && Math.abs(bar.px-px)<=Math.max(bar.width/2,4)){
              caption.textContent=bar.caption;
              info.textContent=bar.value;
              bubble.setAttribute("transform","translate("+Math.max(2,Math.min(w-188,bar.px-93))+" "+(py>64?py-60:py+10)+")");
              bubble.setAttribute("visibility","visible");
              return;
            }
          }
          if(!points.length)bubble.setAttribute("visibility","hidden");
          if(points.length)pick(idx);
        };
        {
          svg.style.userSelect="none";
          svg.style.cursor="crosshair";
          const band=shape("rect",{y:14,height:h-40,width:0,fill:"#4384d0",opacity:.22,"pointer-events":"none"});
          const hover=svg.onpointermove, cancel=svg.onpointercancel;
          let drag=null;
          const position=e=>{
            const rect=svg.getBoundingClientRect();
            return Math.max(left,Math.min(right,(e.clientX-rect.left)*w/rect.width));
          };
          svg.onpointerdown=e=>{
            if(e.button!==0 || e.isPrimary===false)return;
            hover(e);
            if(e.pointerType!=="mouse")return;
            svg.setPointerCapture(e.pointerId);
            drag={id:e.pointerId,x:position(e)};
          };
          svg.onpointermove=e=>{
            if(!drag)return hover(e);
            if(e.pointerId!==drag.id)return;
            const px=position(e);
            band.setAttribute("x",Math.min(drag.x,px));
            band.setAttribute("width",Math.abs(px-drag.x));
            if(Math.abs(px-drag.x)>5)cancel();
          };
          svg.onlostpointercapture=svg.onpointercancel=()=>{
            if(drag){drag=null;band.setAttribute("width",0);cancel();}
          };
          svg.onpointerup=e=>{
            if(!drag||drag.id!==e.pointerId)return;
            const a=drag.x,b=position(e);
            drag=null;
            band.setAttribute("width",0);
            if(Math.abs(a-b)<8)return;
            const offset=x=>(x-left)/(right-left)*((end-begin)/dayMs);
            zoom=[begin+Math.floor(offset(Math.min(a,b)))*dayMs,
                  begin+Math.ceil(offset(Math.max(a,b)))*dayMs];
            render(period);
          };
          svg.ondblclick=resetZoom;
        }
        svg.onkeydown=e=>{
          if(!points.length||!["ArrowLeft","ArrowRight"].includes(e.key))return;
          e.preventDefault();
          pick(Math.max(0,Math.min(points.length-1,selected+(e.key==="ArrowLeft"?-1:1))));
        };
      };
      draw();
      box.redraw=draw;
    }
    render(3);
    if(typeof ResizeObserver==="function"){
      let width;
      const observer=new ResizeObserver(([entry])=>{
        if(!panel.isConnected){observer.disconnect();return;}
        if(width===entry.contentRect.width)return;
        width=entry.contentRect.width;
        requestAnimationFrame(()=>{for(const box of grid.children)box.redraw?.();});
      });
      observer.observe(panel);
    }
  } catch {
    status.textContent="그래프 데이터를 불러오지 못했습니다.";
    panel.replaceChildren(status);
  }
}

