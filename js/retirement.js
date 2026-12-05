    const RETIREMENT_PLAN_STORAGE_KEY = "pensionRetirementPlan";
    const RETIREMENT_PLAN_DEFAULT_VERSION_STORAGE_KEY = "pensionRetirementPlanDefaultVersion";
    const RETIREMENT_PLAN_DEFAULT_VERSION = 3;
    const RETIREMENT_PLAN_DEFAULTS = Object.freeze({ monthlyTarget: 10000000, bondWeight: 50, stockGrowth: 5, inflation: 2, distributionTax: 15.4 });
    const RETIREMENT_SHORT_TREASURY_YIELD = 0.0394;
    const RETIREMENT_SP500_YIELD = 0.011;
    const RETIREMENT_YEARS = 30;
    const retirementInputs = {
      monthlyTarget: "retirementMonthlyTarget", bondWeight: "retirementBondWeight",
      stockGrowth: "retirementStockGrowth", inflation: "retirementInflation", distributionTax: "retirementDistributionTax"
    };
    const retirementLimits = { monthlyTarget: [1, 1000000000000], bondWeight: [0, 100], stockGrowth: [-50, 30], inflation: [0, 20], distributionTax: [0, 60] };
    let retirementPlanState = { ...RETIREMENT_PLAN_DEFAULTS };
    let retirementTargetChartInstance = null;

    function normalizeRetirementPlan(value = {}) {
      return Object.fromEntries(Object.entries(RETIREMENT_PLAN_DEFAULTS).map(([key, fallback]) => {
        const raw = key === "bondWeight" ? (value?.bondWeight ?? value?.jepiWeight) : value?.[key];
        const number = raw == null || String(raw).trim() === "" ? NaN : Number(raw);
        const [min, max] = retirementLimits[key];
        return [key, Number.isFinite(number) && number >= min ? Math.min(max, number) : fallback];
      }));
    }

    function resolveRetirementPlanDefaults(value, version = RETIREMENT_PLAN_DEFAULT_VERSION) {
      const clean = normalizeRetirementPlan(value);
      if (Number(version || 0) < 2 && value?.bondWeight == null && Number(value?.jepiWeight) === 60) clean.bondWeight = 50;
      return clean;
    }

    function retirementAssetBreakdown() {
      const totals = assetCategoryTotals(latestManagedPeriod());
      const amount = key => Math.max(0, Number(totals[key]) || 0);
      const pension = amount("연금");
      return { pension, total: pension + amount("현금") + amount("주식") + amount("금") };
    }

    function retirementYear(balance, target, bondWeight, stockGrowth, tax) {
      const bonds = balance * bondWeight;
      const stock = balance - bonds;
      const dividends = stock * RETIREMENT_SP500_YIELD * (1 - tax);
      const interest = bonds * RETIREMENT_SHORT_TREASURY_YIELD * (1 - tax);
      const distributions = dividends + interest;
      const stockGain = stock * stockGrowth;
      const saleNeeded = Math.max(0, target - distributions);
      const stockSale = Math.min(saleNeeded, Math.max(0, stock + stockGain));
      const bondSale = Math.min(bonds, Math.max(0, saleNeeded - stockSale));
      return { dividends, interest, stockSale, bondSale, stockGain, distributions,
        surplus: Math.max(0, distributions - target),
        spendingGap: Math.max(0, saleNeeded - stockSale - bondSale),
        ending: Math.max(0, balance + stockGain + distributions - Math.min(distributions, target) - stockSale - bondSale) };
    }

    function calculateRetirementPlan(state = retirementPlanState, currentAssets = retirementAssetBreakdown().total) {
      const clean = normalizeRetirementPlan(state);
      const bondWeight = clean.bondWeight / 100;
      const growth = clean.stockGrowth / 100;
      const inflation = clean.inflation / 100;
      const tax = clean.distributionTax / 100;
      const annualTarget = clean.monthlyTarget * 12;
      const unit = retirementYear(1, 0, bondWeight, growth, tax);
      const realRate = Math.max(0, unit.distributions + unit.stockGain - inflation);
      const requiredAssets = realRate > 0 ? annualTarget / realRate : null;
      const firstYear = retirementYear(currentAssets, annualTarget, bondWeight, growth, tax);
      const baseline = [currentAssets];
      const stockSales = [null];
      const bondSales = [null];
      let balance = currentAssets;
      let firstGap = null;
      for (let year = 1; year <= RETIREMENT_YEARS; year += 1) {
        const target = annualTarget * (1 + inflation) ** (year - 1);
        const result = retirementYear(balance, target, bondWeight, growth, tax);
        if (firstGap == null && result.spendingGap >= 1) firstGap = year;
        balance = result.ending;
        baseline.push(balance / (1 + inflation) ** year);
        stockSales.push(result.stockSale);
        bondSales.push(result.bondSale);
      }
      return { ...clean, firstYear, currentAssets, requiredAssets,
        realChange: baseline[1] - currentAssets, baseline, stockSales, bondSales, firstGap };
    }

    function retirementWon(value) {
      return value == null ? "산출 불가" : compactWon(Math.round(value));
    }

    function syncRetirementInputs() {
      for (const [key, id] of Object.entries(retirementInputs)) {
        const input = document.getElementById(id);
        if (input) input.value = key === "monthlyTarget" ? retirementPlanState[key].toLocaleString("ko-KR") : retirementPlanState[key];
      }
    }

    function renderRetirementPlan() {
      const panel = document.getElementById("retirementPanel");
      if (!panel) return;
      const assets = retirementAssetBreakdown();
      const result = calculateRetirementPlan(retirementPlanState, assets.total);
      const year = result.firstYear;
      const set = (id, value) => { document.getElementById(id).textContent = value; };
      const monthly = value => `${retirementWon(value / 12)}/월`;
      set("retirementAssetPeriod", `${periodLabel(latestManagedPeriod())} 자산 기준`);
      set("retirementCurrentAssets", retirementWon(result.currentAssets));
      set("retirementPensionIncluded", `연금 ${retirementWon(assets.pension)} 포함`);
      set("retirementRequiredAssets", retirementWon(result.requiredAssets));
      set("retirementAdditionalAssets", result.requiredAssets == null ? "실질 원금을 유지하며 인출할 수 없음" :
        result.requiredAssets > result.currentAssets ? `${retirementWon(result.requiredAssets - result.currentAssets)} 추가 필요` : "현재 자산으로 목표 충족");
      set("retirementBondLabel", `미국 단기채 ${result.bondWeight}%`);
      set("retirementSp500Label", `S&P 500 ${100 - result.bondWeight}%`);
      set("retirementDividends", monthly(year.dividends));
      set("retirementInterest", monthly(year.interest));
      set("retirementStockSale", monthly(year.stockSale));
      set("retirementBondSale", monthly(year.bondSale));
      set("retirementCashGap", monthly(year.spendingGap));
      set("retirementSurplus", monthly(year.surplus));
      document.getElementById("retirementSurplus").parentElement.hidden = year.surplus < 0.5;
      set("retirementRealChange", Math.abs(result.realChange) < 1 ? "유지" : `${retirementWon(Math.abs(result.realChange))} ${result.realChange < 0 ? "감소" : "증가"}`);
      set("retirementSaleCheck", year.spendingGap > 0.5 ? "주식과 채권을 모두 팔아도 목표 생활비 부족" :
        result.realChange < -0.5 ? "이 목표를 쓰면 실질 원금이 줄어듦" : "이 가정에서 목표를 써도 실질 원금 유지");
      set("retirementProjectionGap", result.firstGap == null ? "30년간 목표 생활비 충당" : `생활비 첫 부족: ${result.firstGap}년 차`);
      document.getElementById("retirementSaleCheck").classList.toggle("retirement-warning", year.spendingGap > 0.5 || result.realChange < -0.5);
      document.querySelectorAll("[data-retirement-target]").forEach(button => {
        const active = Number(button.dataset.retirementTarget) === result.monthlyTarget;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      });
      if (panel.classList.contains("active")) renderRetirementTargetChart(result);
    }

    function renderRetirementTargetChart(result = calculateRetirementPlan()) {
      const canvas = document.getElementById("retirementTargetChart");
      const input = document.getElementById("retirementCompareAssets");
      const hasAmount = input.value !== "" || input.validity.badInput;
      const validAmount = hasAmount && input.validity.valid && Number.isFinite(input.valueAsNumber);
      const comparison = validAmount ? calculateRetirementPlan(result, Math.round(input.valueAsNumber * 100000000)) : null;
      document.getElementById("retirementClearComparison").hidden = !hasAmount;
      document.getElementById("retirementCompareStatus").textContent = comparison
        ? `비교: 첫해 매도 주식 ${retirementWon(comparison.firstYear.stockSale)} · 채권 ${retirementWon(comparison.firstYear.bondSale)} / 30년 후 실질 잔액 ${retirementWon(comparison.baseline.at(-1))}`
        : hasAmount ? "0~10,000억원 사이의 금액을 입력해 주세요." : "비교 금액은 자산 대시보드에 저장되지 않습니다.";
      if (!canvas || !window.Chart) return;
      const labels = result.baseline.map((_, year) => year);
      const salesColor = chartColors.orange || "#d97706";
      const bondSalesColor = chartColors.blue;
      const series = (label, points, color, axis = "y", comparison = false) => ({
        label, yAxisID: axis, data: points.map(value => value == null ? null : value / (axis === "ySales" ? 10000 : 100000000)),
        borderColor: color, backgroundColor: color, pointRadius: 0, borderWidth: 2, borderDash: comparison ? [6, 4] : []
      });
      const datasets = [
        series("실질 잔액", result.baseline, chartColors.teal),
        series("연간 주식 매도액", result.stockSales, salesColor, "ySales"),
        { ...series("현재 원금", labels.map(year => year === 0 ? result.currentAssets : null), chartColors.teal),
          showLine: false, pointRadius: 6, pointHoverRadius: 7, pointBackgroundColor: chartColors.teal,
          pointBorderColor: chartColors.text || chartColors.muted, pointBorderWidth: 2, order: -1, clip: 8 }
      ];
      if (result.bondSales.some(value => value >= 1)) datasets.push(series("연간 채권 매도액", result.bondSales, bondSalesColor, "ySales"));
      if (comparison) datasets.push(
        series("비교 실질 잔액", comparison.baseline, chartColors.teal, "y", true),
        series("비교 주식 매도액", comparison.stockSales, salesColor, "ySales", true)
      );
      if (comparison?.bondSales.some(value => value >= 1)) datasets.push(series("비교 채권 매도액", comparison.bondSales, bondSalesColor, "ySales", true));
      const data = { labels, datasets };
      const options = {
        responsive: true, maintainAspectRatio: false, animation: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          datalabels: { display: false }, legend: { position: "bottom", labels: { boxWidth: 18, boxHeight: 5 } },
          tooltip: { filter: item => item.dataIndex !== 0 || item.datasetIndex !== 0, callbacks: { title: items => items[0] ? `${items[0].label}년` : "", label: item => {
            const sale = item.dataset.yAxisID === "ySales";
            return `${item.dataset.label}: ${retirementWon(item.parsed.y * (sale ? 10000 : 100000000))}${sale ? "/년" : ""}`;
          } } }
        },
        scales: { x: { ticks: { maxTicksLimit: 7, callback: index => `${labels[index]}년` } },
          y: { beginAtZero: true, ticks: { maxTicksLimit: 6, callback: value => `${value}억` } },
          ySales: { position: "right", beginAtZero: true, suggestedMax: 1, grid: { drawOnChartArea: false },
            title: { display: true, text: "매도액(만원/년)" },
            ticks: { maxTicksLimit: 6, callback: value => Number(value).toLocaleString("ko-KR") } } }
      };
      if (retirementTargetChartInstance) {
        retirementTargetChartInstance.data = data;
        retirementTargetChartInstance.options = options;
        retirementTargetChartInstance.update();
      } else retirementTargetChartInstance = new Chart(canvas, { type: "line", data, options });
    }

    function storeRetirementPlan({ scheduleServer = true } = {}) {
      appStorage.setItem(RETIREMENT_PLAN_STORAGE_KEY, JSON.stringify(retirementPlanState));
      appStorage.setItem(RETIREMENT_PLAN_DEFAULT_VERSION_STORAGE_KEY, String(RETIREMENT_PLAN_DEFAULT_VERSION));
      if (scheduleServer) scheduleServerAutoSave();
    }

    function collectRetirementPlanForServer() {
      return { ...retirementPlanState };
    }

    function applyRetirementPlanState(value, { persist = true, render = true } = {}) {
      retirementPlanState = normalizeRetirementPlan(value);
      syncRetirementInputs();
      if (persist) storeRetirementPlan({ scheduleServer: false });
      if (render) renderRetirementPlan();
    }

    function loadRetirementPlanInputs() {
      let stored = null;
      try { stored = JSON.parse(appStorage.getItem(RETIREMENT_PLAN_STORAGE_KEY) || "null"); }
      catch (_error) { /* Use defaults for invalid saved state. */ }
      const version = Number(appStorage.getItem(RETIREMENT_PLAN_DEFAULT_VERSION_STORAGE_KEY) || 0);
      applyRetirementPlanState(resolveRetirementPlanDefaults(stored || RETIREMENT_PLAN_DEFAULTS, version));
    }

    function bindRetirementPlanEvents() {
      const comparison = document.getElementById("retirementCompareAssets");
      comparison.addEventListener("input", () => renderRetirementTargetChart());
      document.getElementById("retirementClearComparison").addEventListener("click", () => {
        comparison.value = "";
        renderRetirementTargetChart();
        comparison.focus();
      });
      for (const [key, id] of Object.entries(retirementInputs)) {
        const input = document.getElementById(id);
        input?.addEventListener("input", () => {
          if (input.value.trim() === "" || !input.validity.valid) return;
          const value = key === "monthlyTarget" ? toNumber(input.value) : Number(input.value);
          if (!Number.isFinite(value) || value < retirementLimits[key][0]) return;
          retirementPlanState = normalizeRetirementPlan({ ...retirementPlanState, [key]: value });
          renderRetirementPlan();
          storeRetirementPlan();
        });
        input?.addEventListener("blur", syncRetirementInputs);
      }
      document.querySelectorAll("[data-retirement-target]").forEach(button => button.addEventListener("click", () => {
        retirementPlanState.monthlyTarget = Number(button.dataset.retirementTarget);
        syncRetirementInputs();
        renderRetirementPlan();
        storeRetirementPlan();
      }));
    }
