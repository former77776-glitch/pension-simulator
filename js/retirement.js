    const RETIREMENT_PLAN_STORAGE_KEY = "pensionRetirementPlan";
    const RETIREMENT_PLAN_DEFAULT_VERSION_STORAGE_KEY = "pensionRetirementPlanDefaultVersion";
    const RETIREMENT_PLAN_DEFAULT_VERSION = 3;
    const RETIREMENT_PLAN_DEFAULTS = Object.freeze({ monthlyTarget: 10000000, bondWeight: 50, stockGrowth: 5, inflation: 2, distributionTax: 15.4 });
    const RETIREMENT_SHORT_TREASURY_YIELD = 0.0394;
    const RETIREMENT_SP500_YIELD = 0.011;
    const retirementInputs = {
      monthlyTarget: "retirementMonthlyTarget", bondWeight: "retirementBondWeight",
      stockGrowth: "retirementStockGrowth", inflation: "retirementInflation", distributionTax: "retirementDistributionTax"
    };
    const retirementLimits = { monthlyTarget: [1, 1000000000000], bondWeight: [0, 100], stockGrowth: [-50, 30], inflation: [0, 20], distributionTax: [0, 60] };
    let retirementPlanState = { ...RETIREMENT_PLAN_DEFAULTS };

    function normalizeRetirementPlan(value = {}) {
      return { ...normalizeLife(value), ...Object.fromEntries(Object.entries(RETIREMENT_PLAN_DEFAULTS).map(([key, fallback]) => {
        const raw = key === "bondWeight" ? (value?.bondWeight ?? value?.jepiWeight) : value?.[key];
        const number = raw == null || String(raw).trim() === "" ? NaN : Number(raw);
        const [min, max] = retirementLimits[key];
        return [key, Number.isFinite(number) && number >= min ? Math.min(max, number) : fallback];
      })) };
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

    function retirementWon(value) {
      return value == null ? "산출 불가" : compactWon(Math.round(value));
    }

    function syncRetirementInputs() {
      syncLifeInputs();
      for (const [key, id] of Object.entries(retirementInputs)) {
        const input = document.getElementById(id);
        if (input) input.value = key === "monthlyTarget" ? retirementPlanState[key].toLocaleString("ko-KR") : retirementPlanState[key];
      }
    }

    function renderRetirementPlan() {
      const panel = document.getElementById("retirementPanel");
      if (!panel) return;
      const assets = retirementAssetBreakdown();
      const result = retirementPlanState;
      document.getElementById("retirementAssetPeriod").textContent = periodLabel(latestManagedPeriod()) + " 자산 기준";
      document.getElementById("retirementPensionIncluded").textContent = "현재 " + retirementWon(assets.total) + " (연금 포함 · 집 제외)";
      document.getElementById("retirementBondLabel").textContent = "미국 단기채 " + result.bondWeight + "%";
      document.getElementById("retirementSp500Label").textContent = "S&P 500 " + (100 - result.bondWeight) + "%";
      renderLife(result, assets);
      document.querySelectorAll("[data-retirement-target]").forEach(button => {
        const active = Number(button.dataset.retirementTarget) === result.monthlyTarget;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      });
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
      bindLife();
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
