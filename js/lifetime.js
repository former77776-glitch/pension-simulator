const lifeAge = new Date().getFullYear() - 1992;
const lifeControls = {
  retireAge: ["몇 살에 은퇴할까요?", 55, lifeAge, 99],
  endAge: ["기대수명 (세)", 95, lifeAge + 1, 110],
  savings: ["매년 모을 돈 (만원)", 0, 0, 1000000],
  preReturn: ["은퇴 전 순수익률 (%)", 5, -50, 50],
  pensionAge: ["연금계좌 개시 (세)", 55, 50, 90],
  useNational: ["국민연금", 0, 0, 1],
  pensionSavings: ["연 투자 중 연금 (만원)", 0, 0, 1000000],
  preVol: ["축적기 변동성 (%)", 10, 0, 80],
  stockVol: ["은퇴 후 주가 변동성 (%)", 18, 0, 100]
};
const lifeEl = id => document.getElementById(id);
let lifeChart, lifeTimer;

function normalizeLife(value) {
  const plan = {};
  for (const [key, [, fallback, min, max]] of Object.entries(lifeControls)) {
    const raw = value?.[key];
    const n = raw == null || raw === "" ? fallback : Number(raw);
    plan[key] = Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
    if (key.endsWith("Age") || key === "useNational") plan[key] = Math.round(plan[key]);
  }
  plan.endAge = Math.max(plan.retireAge + 1, plan.endAge);
  plan.pensionSavings = Math.min(plan.savings, plan.pensionSavings);
  return plan;
}

function syncLifeInputs() {
  for (const key of Object.keys(lifeControls)) {
    if (lifeEl("life-" + key)) lifeEl("life-" + key).value = retirementPlanState[key];
  }
}

function bindLife() {
  lifeEl("lifeInvestment").append(lifeEl("retirementInputsTitle").parentElement);
  lifeEl("lifeAnalysis").ontoggle = renderRetirementPlan;
  for (const [key, [label, , min, max]] of Object.entries(lifeControls)) {
    const field = document.createElement("label");
    field.textContent = label;
    const input = document.createElement(key === "useNational" ? "select" : "input");
    if (key === "useNational") input.append(new Option("미반영", 0), new Option("연금 탭 연동", 1));
    else Object.assign(input, { type: "number", min, max, step: key.endsWith("Age") ? 1 : "any" });
    input.id = "life-" + key;
    field.append(input);
    const group = ["retireAge","savings"].includes(key) ? "lifeBasic" :
      ["preVol","stockVol","pensionSavings"].includes(key) ? "lifeAdvanced" : "lifeFields";
    lifeEl(group).append(field);
    input.onchange = () => {
      if (input.value && input.validity.valid) {
        retirementPlanState = normalizeRetirementPlan({...retirementPlanState, [key]: +input.value});
        renderRetirementPlan();
        storeRetirementPlan();
      }
      syncLifeInputs();
    };
  }
  lifeEl("lifeScale").onchange = renderRetirementPlan;
  document.querySelector(".life-legacy").ontoggle = event => {
    if (event.target.open) renderRetirementTargetChart();
  };
}

// All balances and flows are in today's won. Age denotes the start of each year.
function lifetimePath(p, assets, retire = p.retireAge, shock = null) {
  let locked = assets.pension, free = assets.total - locked;
  let gap = null, start, first, change;
  const rows = [];
  const inflation = 1 + p.inflation / 100;
  const weight = p.bondWeight / 100, tax = p.distributionTax / 100;
  for (let age = lifeAge; age <= p.endAge; age++) {
    if (age >= p.pensionAge) { free += locked; locked = 0; }
    const total = free + locked;
    const row = { age, total, free, locked, sales: 0, national: 0, gap: 0 };
    rows.push(row);
    if (age === p.endAge) break;
    const noise = shock ? shock() : 0;
    if (age < retire) {
      const factor = Math.max(0, 1 + (p.preReturn + noise * p.preVol) / 100) / inflation;
      locked = locked * factor + p.pensionSavings * 10000;
      free = free * factor + (p.savings - p.pensionSavings) * 10000;
      continue;
    }
    if (age === retire) start = total;
    const growth = Math.max(-1, (p.stockGrowth + noise * p.stockVol) / 100);
    const national = p.national[age];
    const target = p.monthlyTarget * 12 - national;
    const cash = retirementYear(free, Math.max(0, target), weight, growth, tax);
    locked = retirementYear(locked, 0, weight, growth, tax).ending / inflation;
    free = (cash.ending + Math.max(0, -target)) / inflation;
    row.sales = cash.stockSale + cash.bondSale;
    row.national = national;
    row.gap = cash.spendingGap;
    if (row.gap >= 1 && gap == null) gap = age;
    if (age === retire) {
      first = {...cash, national, surplus: cash.surplus + Math.max(0, -target)};
      change = free + locked - start;
    }
  }
  return { rows, start, first, change, gap, end: free + locked };
}

// Discount spending and separately enforce the liquid balance needed before unlock.
function lifeThresholds(p, path) {
  const factor = retirementYear(1, 0, p.bondWeight / 100, p.stockGrowth / 100, p.distributionTax / 100).ending;
  let spending = 0, need = 0, bridge = 0, discount = 1;
  for (let age = p.retireAge; age < p.endAge; age++) {
    spending += (p.monthlyTarget * 12 - p.national[age]) * discount / factor;
    need = Math.max(need, spending);
    if (age < p.pensionAge) bridge = Math.max(bridge, spending);
    discount *= (1 + p.inflation / 100) / factor;
  }
  const locked = path.rows[p.retireAge - lifeAge].locked;
  const minimum = Math.max(need, bridge > 0 ? bridge + locked : 0);
  const preserve = discount < 1 ? Math.max(minimum, spending / (1 - discount))
    : spending + minimum * (discount - 1) <= 0 ? minimum : null;
  return { minimum, preserve, bridge };
}

function lifeScenario(p, assets, direction) {
  const scale = 1 + direction * .2;
  const plan = {...p, savings: p.savings * scale, pensionSavings: p.pensionSavings * scale,
    preReturn: p.preReturn + direction * 2, stockGrowth: p.stockGrowth + direction * 2};
  const path = lifetimePath(plan, assets);
  let earliest = null, preserveAge = null;
  for (let age = lifeAge; age < p.endAge; age++) {
    const trial = lifetimePath(plan, assets, age);
    if (trial.gap == null) {
      earliest ??= age;
      if (trial.end >= trial.start - 1) { preserveAge = age; break; }
    }
  }
  return {plan, path, earliest, preserveAge};
}

function simulateLife(p, assets) {
  let seed = 202612, success = 0, preserved = 0;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const normal = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
  const samples = Array.from({length:p.endAge - lifeAge + 1}, () => new Float64Array(2000));
  for (let i = 0; i < 2000; i++) {
    const path = lifetimePath(p, assets, p.retireAge, normal);
    if (path.gap == null) {
      success++;
      if (path.end >= path.start - 1) preserved++;
    }
    path.rows.forEach((row, j) => samples[j][i] = row.total);
  }
  samples.forEach(values => values.sort());
  return { success: (success / 20).toFixed(1), preserved: (preserved / 20).toFixed(1), samples };
}

function drawLife(p, path, samples) {
  if (!window.Chart) return;
  const rows = path.rows;
  const nominal = lifeEl("lifeScale").value === "nominal";
  const scale = i => nominal ? (1 + p.inflation / 100) ** i : 1;
  const color = getComputedStyle(lifeEl("lifeGraph")).getPropertyValue("--lab-muted").trim() || "#8793a4";
  const events = new Map([[p.retireAge,"은퇴"],[p.pensionAge,"연금"]]);
  if (p.useNational) events.set(p.npsAge,"국민연금");
  if (path.gap) events.set(path.gap,"부족");
  const depleted = rows.find(r => r.age > p.retireAge && r.total < 1);
  if (depleted) events.set(depleted.age,"소진");
  const datasets = [
    {label:"금융자산", data:rows.map((r,i)=>r.total*scale(i)/1e8), borderColor:"#13b8a6", borderWidth:2.5,
      pointRadius:rows.map(r=>events.has(r.age)||r.age===lifeAge?4:0)},
    {label:"주식+채권 매도액",yAxisID:"sales",data:rows.map((r,i)=>r.age<p.retireAge||r.age===p.endAge?null:r.sales*scale(i)/1e4),borderColor:"#e89b42"},
    ...[199,1799].map((index,i)=>({label:i?"90%":"10%",data:samples.map((s,j)=>s[index]*scale(j)/1e8),
      fill:i?"-1":false,backgroundColor:"rgba(54,150,205,.16)",borderWidth:0}))
  ];
  lifeChart?.destroy();
  lifeChart = new Chart(lifeEl("lifeGraph"), {type:"line", data:{labels:rows.map(r=>r.age+"세"),datasets},
    plugins:[{id:"ageMarkers",afterDatasetsDraw(chart){
      const {ctx,chartArea,scales}=chart;
      ctx.save();
      ctx.setLineDash([3,4]);
      for(const [age,label] of events){
        if(age<lifeAge||age>p.endAge) continue;
        const x=scales.x.getPixelForValue(age-lifeAge);
        ctx.strokeStyle=["부족","소진"].includes(label)?"#ec6565":color;
        ctx.beginPath();ctx.moveTo(x,chartArea.top);ctx.lineTo(x,chartArea.bottom);ctx.stroke();
        const lane = ["은퇴","연금","국민연금","부족","소진"].indexOf(label);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.textAlign = x > chartArea.right - 50 ? "right" : "left";
        ctx.fillText(label, x + (ctx.textAlign === "right" ? -3 : 3), chartArea.top + 12 + lane * 14);
      }
      ctx.restore();
    }}],
    options:{responsive:true,maintainAspectRatio:false,animation:false,interaction:{mode:"index",intersect:false},
      elements:{point:{radius:0}},plugins:{datalabels:{display:false},
        legend:{labels:{color,boxWidth:14,filter:item=>item.datasetIndex<2}},
        tooltip:{callbacks:{label:item=>item.dataset.label+": "+retirementWon(item.parsed.y*(item.datasetIndex===1?1e4:1e8))}}},
      scales:{x:{grid:{display:false},ticks:{color,maxRotation:0,maxTicksLimit:window.innerWidth<600?4:10}},
        y:{beginAtZero:true,ticks:{color,maxTicksLimit:6,callback:v=>+v.toFixed(2)+"억"}},
        sales:{position:"right",beginAtZero:true,grid:{drawOnChartArea:false},ticks:{color,maxTicksLimit:5,callback:v=>Math.round(v)+"만"}}}
    }});
}

function renderLife(result, assets) {
  clearTimeout(lifeTimer);
  const sim = readSimInputs();
  const npsAge = Math.round(sim.national_pension_start_age);
  const p = {...result,npsAge,national:[]};
  for(let age=lifeAge;age<=p.endAge;age++){
    p.national[age] = p.useNational && age>=npsAge ?
      selectedNationalPensionAnnual(sim)*(1+sim.national_pension_growth)**(age-npsAge)/(1+p.inflation/100)**(age-lifeAge) : 0;
  }
  const scenarios = [-1,0,1].map(d=>lifeScenario(p,assets,d));
  const {path,earliest,preserveAge}=scenarios[1];
  const {minimum,preserve,bridge}=lifeThresholds(p,path);
  const money=retirementWon;
  const ageText=age=>age==null?"기간 내 불가":age+"세";
  const set=(id,value)=>lifeEl("life"+id).textContent=value;
  const wonText = value => value < 1 ? "0원" : value < 10000 ? "1만원 미만" :
    value < 1e8 ? Math.round(value/10000).toLocaleString("ko-KR")+"만원" :
    (value/1e8).toLocaleString("ko-KR",{maximumFractionDigits:2})+"억원";
  const remaining = minimum - assets.total;
  set("When",p.retireAge+"세에 은퇴해 "+p.endAge+"세가 될 때까지 매달 "+wonText(p.monthlyTarget)+"을 쓰려면");
  set("Need",wonText(minimum));
  lifeEl("retirementCurrentAssets").textContent=wonText(assets.total);
  set("Remaining",remaining >= 1 ? "목표까지 "+wonText(remaining)+" 남았어요" : "지금 모은 돈이 목표에 도달했어요");
  const ready = minimum ? Math.min(100,assets.total/minimum*100) : 100;
  lifeEl("lifeProgress").value=ready;
  set("Ready",Math.floor(ready)+"% 준비");
  const forecast=p.retireAge===lifeAge?"지금 은퇴하면":(p.savings?"매년 "+wonText(p.savings*10000)+"씩 모으면":"추가 저축 없이")+" "+p.retireAge+"세 예상 자산은 "+wonText(path.start)+".";
  set("Delta",forecast+" "+(path.gap==null?"예상 수익률대로라면 생활비를 충당할 수 있어요.":
    path.gap<p.pensionAge?"연금계좌를 쓰기 전 "+path.gap+"세부터 생활비가 부족해요.":
    "예상 수익을 반영해도 은퇴할 때 "+wonText(Math.max(0,minimum-path.start))+" 더 필요해요."));
  set("Accounts",`현재 ${lifeAge}세 · 일반 ${money(assets.total-assets.pension)} / 연금 ${money(assets.pension)} · ${p.useNational?npsAge+"세부터 국민연금 연 "+money(selectedNationalPensionAnnual(sim))+" (개시 시점)":"국민연금 미반영"}`);
  lifeEl("lifeMetrics").innerHTML=[
    ["은퇴 시 예상 자산",money(path.start)],["원금 보존 필요액",money(preserve)],
    ["은퇴 가능 나이",ageText(earliest)],["원금 보존 가능",ageText(preserveAge)],["생활비 충당 확률","계산 중"]
  ].map(([label,value])=>`<div>${label}<strong>${value}</strong></div>`).join("");
  const progress=minimum?Math.min(100,path.start/minimum*100):100;
  set("Status",`예상 준비율 ${progress.toFixed(1)}% · ${path.gap==null?p.endAge+"세 도달까지 생활비 충당":path.gap+"세 첫 생활비 부족"}`+
    (bridge>0?` · 연금 개시 전 일반계좌 필요액 ${money(bridge)}`:""));
  const empty=path.rows.find(r=>r.age>p.retireAge&&r.total<1);
  set("Timeline",`${p.retireAge}세 은퇴 · ${p.pensionAge}세 연금계좌`+(p.useNational?" · "+npsAge+"세 국민연금":"")+
    (empty?" · "+empty.age+"세 잔액 소진":"") + " · 연초 잔액 / 연간 매도액");
  function table(id, headings, rows) {
    lifeEl(id).innerHTML="<table><thead><tr>"+headings.map(h=>"<th>"+h+"</th>").join("")+"</tr></thead><tbody>"+
      rows.map(row=>"<tr>"+row.map(v=>"<td>"+v+"</td>").join("")+"</tr>").join("")+"</tbody></table>";
  }
  table("lifeScenarios",["가정","연 투자","은퇴 가능","은퇴 시 자산","첫 부족","최종 잔액"],
    scenarios.map(({plan,path,earliest},i)=>[["보수","기준","낙관"][i],money(plan.savings*10000),ageText(earliest),money(path.start),path.gap?ageText(path.gap):"없음",money(path.end)]));
  table("lifeRows",["연초","총액","일반·개시 계좌","미개시 연금","국민연금","매도","부족"],
    path.rows.map(r=>[ageText(r.age),...[r.total,r.free,r.locked,r.national,r.sales,r.gap].map(money)]));
  if(lifeEl("retirementPanel").classList.contains("active") && lifeEl("lifeAnalysis").open){
    set("Odds","모의실험 계산 중");
    lifeTimer=setTimeout(()=>{
      const {success,preserved,samples}=simulateLife(p,assets);
      lifeEl("lifeMetrics").querySelector("div:last-child strong").textContent=success+"%";
      const end=samples.at(-1);
      set("Odds",`2,000회 중 생활비 충당 ${success}% · 원금까지 보존 ${preserved}% · 최종 실질 잔액 하위 10% / 중앙 / 상위 10%: ${[199,999,1799].map(i=>money(end[i])).join(" / ")}`);
      drawLife(p,path,samples);
    },180);
  }
  return path;
}
