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
let lifeChart;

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
  for (const [key, [label, , min, max]] of Object.entries(lifeControls)) {
    if (key === "preVol" || key === "stockVol") continue;
    const field = document.createElement("label");
    field.textContent = label;
    const input = document.createElement(key === "useNational" ? "select" : "input");
    if (key === "useNational") input.append(new Option("미반영", 0), new Option("연금 탭 연동", 1));
    else Object.assign(input, { type: "number", min, max, step: key.endsWith("Age") ? 1 : "any" });
    input.id = "life-" + key;
    field.append(input);
    const group = ["retireAge","savings"].includes(key) ? "lifeBasic" : "lifeFields";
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
}

// All balances and flows are in today's won. Age denotes the start of each year.
function lifetimePath(p, assets, retire = p.retireAge) {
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
    if (age < retire) {
      const factor = Math.max(0, 1 + p.preReturn / 100) / inflation;
      locked = locked * factor + p.pensionSavings * 10000;
      free = free * factor + (p.savings - p.pensionSavings) * 10000;
      continue;
    }
    if (age === retire) start = total;
    const growth = Math.max(-1, p.stockGrowth / 100);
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

function drawLife(p, path) {
  if (!window.Chart) return;
  const canvas = lifeEl("lifeGraph");
  const color = getComputedStyle(canvas).color;
  const salesColor = document.documentElement.dataset.theme === "light" ? "#ae540b" : "#ffb565";
  const ages = path.rows.map(row => row.age);
  lifeChart?.destroy();
  lifeChart = new Chart(canvas, {
    type: "line",
    data: {
      labels: ages.map(age => age + "세"),
      datasets: [{
        label: "잔액",
        data: path.rows.map(row => row.total / 1e8),
        borderColor: "#149e94", backgroundColor: "rgba(20,158,148,.10)", fill: true,
        borderWidth: 2.5, pointRadius: ages.map(age => [lifeAge,p.retireAge,p.endAge].includes(age) ? 4 : 0)
      }, {
        label: "주식+채권 매도액/년", yAxisID: "sales",
        data: path.rows.map(row => row.age < p.retireAge || row.age === p.endAge ? null : row.sales / 10000),
        borderColor: salesColor, backgroundColor: salesColor, borderWidth: 2,
        pointRadius: p.retireAge + 1 === p.endAge ? 3 : 0, fill: false
      }]
    },
    plugins: [{id:"retireAge", afterDatasetsDraw({ctx,chartArea,scales}) {
      ctx.save();
      ctx.font = "600 11px sans-serif";
      ctx.textAlign = "left";
      const marker = (age, label, ink, offset) => {
        if (age < lifeAge || age > p.endAge) return;
        const x = scales.x.getPixelForValue(age - lifeAge);
        ctx.setLineDash([4,4]);
        ctx.strokeStyle = ctx.fillStyle = ink;
        ctx.beginPath();
        ctx.moveTo(x,chartArea.top);
        ctx.lineTo(x,chartArea.bottom);
        ctx.stroke();
        const width = ctx.measureText(label).width;
        const left = Math.max(chartArea.left, Math.min(x - width / 2, chartArea.right - width));
        ctx.fillText(label, left, chartArea.top - offset, chartArea.width);
      };
      marker(p.retireAge, p.retireAge + "세 은퇴", color, 23);
      const pensionColor = document.documentElement.dataset.theme === "light" ? "#5741ae" : "#c4b5fd";
      marker(p.npsAge, p.npsAge + "세 국민연금" + (p.useNational ? " 수령 시작" : " (미반영)"), pensionColor, 7);
      ctx.restore();
    }}],
    options: {
      responsive:true, maintainAspectRatio:false, animation:false, layout:{padding:{top:40}},
      interaction:{mode:"index",intersect:false},
      plugins:{legend:{position:"bottom",labels:{color,boxWidth:14,boxHeight:3,padding:10}},datalabels:{display:false},
        tooltip:{callbacks:{label:item=>item.dataset.yAxisID==="sales"
          ? "연간 매도액 "+retirementWon(path.rows[item.dataIndex].sales)
          : "연초 잔액 "+retirementWon(path.rows[item.dataIndex].total)}}},
      scales:{
        x:{grid:{display:false},ticks:{color,maxRotation:0,maxTicksLimit:window.innerWidth<600?4:10}},
        y:{beginAtZero:true,ticks:{color,maxTicksLimit:5,callback:v=>+v.toFixed(2)+"억"}},
        sales:{position:"right",beginAtZero:true,grid:{drawOnChartArea:false},
          ticks:{color:salesColor,maxTicksLimit:5,callback:v=>v>=10000 ? +(v/10000).toFixed(2)+"억" : +v.toFixed(1)+"만"}}
      }
    }
  });
}

function renderLife(result, assets) {
  const sim = readSimInputs();
  const npsAge = Math.round(sim.national_pension_start_age);
  const p = {...result,npsAge,national:[]};
  for(let age=lifeAge;age<=p.endAge;age++){
    p.national[age] = p.useNational && age>=npsAge ?
      selectedNationalPensionAnnual(sim)*(1+sim.national_pension_growth)**(age-npsAge)/(1+p.inflation/100)**(age-lifeAge) : 0;
  }
  const path = lifetimePath(p,assets);
  const {minimum}=lifeThresholds(p,path);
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
  const forecast=p.retireAge===lifeAge?"":(p.savings?"매년 "+wonText(p.savings*10000)+"씩 모으면":"추가 저축 없이")+" "+p.retireAge+"세 예상 자산은 "+wonText(path.start)+".";
  set("Delta",forecast+" "+(path.gap==null?"예상 수익률대로라면 생활비를 충당할 수 있어요.":
    path.gap<p.pensionAge?"연금을 받기 전까지 쓸 돈이 부족해요.":
    "예상 수익을 반영해도 은퇴할 때 "+wonText(Math.max(0,minimum-path.start))+" 더 필요해요."));
  set("Start",p.retireAge+"세 은퇴 시");
  set("End",p.endAge+"세 잔액");
  for (const [id, amount] of [["lifeStart",path.start],["lifeEnd",path.end]]) {
    const value = document.createElement("b");
    value.textContent = wonText(amount);
    lifeEl(id).append(value);
  }
  set("Timeline", (path.gap == null ? "" : path.gap+"세부터 생활비가 부족할 수 있어요. ")+"물가 상승을 반영해 오늘의 돈으로 표시했어요.");
  if (lifeEl("retirementPanel").classList.contains("active")) drawLife(p,path);
}
