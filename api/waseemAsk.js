const { initializeApp, getApps, cert } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");

const ALLOWED_ORIGINS = ["https://smartvaseem7-jpg.github.io", "https://waseem-ai-test.vercel.app"];
function isAllowedOrigin(origin) {
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && url.hostname.startsWith("waseem-ai-test-") && url.hostname.endsWith(".vercel.app");
  } catch { return false; }
}
const COLLECTIONS = [
  "machineTeam","machineTeamSupplierHistory","machineTeamSuppliers",
  "dryerBatches","dryerPeriods","dryerTeam","dryerWeight","dryerWorkerNames",
  "expenses","foodCash","loanEntries","salaryDrafts","salaryHistory",
  "storeLoads","storeReports","storeStock","supplierAccounts","workerCards",
  "workerDirectory","workerLoans","notes","settings","appSettings",
  "appSoundData","appSounds","machineOpeningsFix","machineRate",
  "machineSupplierBaselineFix","machineWorkerNames","sounds","workerAccess"
];

function getServices() {
  if (!getApps().length) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || "{}");
    if (!serviceAccount.project_id || !serviceAccount.private_key) {
      throw new Error("Firebase server credentials are not configured.");
    }
    initializeApp({ credential: cert(serviceAccount) });
  }
  return { auth: getAuth(), db: getFirestore() };
}

function safeValue(value) {
  if (value && typeof value.toDate === "function") return value.toDate().toISOString();
  if (Array.isArray(value)) return value.slice(0, 30).map(safeValue);
  if (value && typeof value === "object") {
    const clean = {};
    for (const [key, item] of Object.entries(value)) {
      if (/password|token|secret|api.?key|pin/i.test(key)) continue;
      clean[key] = safeValue(item);
    }
    return clean;
  }
  return typeof value === "string" ? value.slice(0, 1000) : value;
}

module.exports = async function handler(req, res) {
  const origin = req.headers.origin || "";
  if (isAllowedOrigin(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  if (origin && !isAllowedOrigin(origin)) {
    return res.status(403).json({ error: "Origin not allowed." });
  }
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed." });

  try {
    if (!process.env.GEMINI_API_KEY || !process.env.ADMIN_EMAILS || !process.env.FIREBASE_SERVICE_ACCOUNT) {
      return res.status(500).json({ error: "Server setup is incomplete." });
    }

    const authorization = req.headers.authorization || "";
    const match = authorization.match(/^Bearer (.+)$/);
    if (!match) return res.status(401).json({ error: "Please sign in first." });

    const { auth, db } = getServices();
    const decoded = await auth.verifyIdToken(match[1]);
    const allowed = process.env.ADMIN_EMAILS.split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
    if (!decoded.email || !allowed.includes(decoded.email.toLowerCase())) {
      return res.status(403).json({ error: "This account is not approved for WASEEM AI." });
    }

    const question = String(req.body?.question || "").trim().slice(0, 1500);
    if (!question) return res.status(400).json({ error: "Please enter a question." });

    const snapshot = {};
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Colombo", year: "numeric", month: "2-digit", day: "2-digit"
    }).format(new Date());

    // Machine Team daily entries are stored in a document whose ID is YYYY-MM-DD.
    // Read the exact Sri Lanka calendar-day document instead of an arbitrary 12-doc sample.
    try {
      const todayDoc = await db.collection("machineTeam").doc(today).get();
      snapshot.machineTeam = todayDoc.exists
        ? [{ id: todayDoc.id, ...safeValue(todayDoc.data()) }]
        : [];
      snapshot.machineTeamTodayStatus = todayDoc.exists ? "loaded" : "no document for today";
    } catch {
      snapshot.machineTeam = { unavailable: true };
      snapshot.machineTeamTodayStatus = "unavailable";
    }

    // Read all Store records and calculate the live balance using the same rules as the Store page.
    // A monthly report closes older records; only the unclosed remainder carries forward.
    try {
      const [stockSnap, loadsSnap, reportsSnap] = await Promise.all([
        db.collection("storeStock").get(),
        db.collection("storeLoads").get(),
        db.collection("storeReports").get()
      ]);
      const rawIns = [], rawLoads = [], reports = [];
      stockSnap.forEach(doc => {
        const d = doc.data() || {}, kg = Math.round((Number(d.kg) || 0) * 100) / 100;
        const teams = (Array.isArray(d.teams) ? d.teams : []).map(t => ({
          name: String(t.name || ""), kg: Math.round((Number(t.kg) || 0) * 100) / 100
        })).filter(t => t.kg > 0);
        if (kg > 0) rawIns.push({ date: d.date || doc.id, kg, teams });
      });
      rawIns.sort((a,b) => a.date.localeCompare(b.date));
      loadsSnap.forEach(doc => {
        const d = doc.data() || {};
        if (d.date && Number(d.kg) > 0) rawLoads.push({
          id: doc.id, date: d.date, kg: Number(d.kg),
          alloc: Array.isArray(d.alloc) ? d.alloc : null
        });
      });
      rawLoads.sort((a,b) => a.date.localeCompare(b.date));
      reportsSnap.forEach(doc => reports.push({ id: doc.id, ...(doc.data() || {}) }));

      const boundary = reports.reduce((m,r) => r.end && r.end > m ? r.end : m, "");
      let activeIns = rawIns.slice();
      let activeLoads = rawLoads.slice();
      if (boundary) {
        const rem = {};
        rawIns.forEach(r => { rem[r.date] = r.kg; });
        const closedLoads = rawLoads.filter(l => l.date <= boundary);
        const legacy = [];
        closedLoads.forEach(l => {
          if (l.alloc && l.alloc.length) {
            l.alloc.forEach(a => { rem[a.date] = (rem[a.date] || 0) - (Number(a.kg) || 0); });
          } else legacy.push(l);
        });
        legacy.sort((a,b) => a.date.localeCompare(b.date)).forEach(l => {
          let need = l.kg;
          Object.keys(rem).sort().forEach(d => {
            if (need <= 0.0001 || d > l.date) return;
            const take = Math.min(need, Math.max(0, rem[d] || 0));
            if (take > 0) { rem[d] -= take; need -= take; }
          });
        });
        activeIns = [];
        rawIns.forEach(r => {
          if (r.date > boundary) activeIns.push(r);
          else {
            const left = Math.round((rem[r.date] || 0) * 100) / 100;
            if (left > 0.0001) activeIns.push({ ...r, kg: left, carried: true });
          }
        });
        activeLoads = rawLoads.filter(l => l.date > boundary);
      }
      const openingKg = Math.round(activeIns.filter(r => r.carried).reduce((a,r) => a + r.kg, 0) * 100) / 100;
      const newInKg = Math.round(activeIns.filter(r => !r.carried).reduce((a,r) => a + r.kg, 0) * 100) / 100;
      const outKg = Math.round(activeLoads.reduce((a,r) => a + r.kg, 0) * 100) / 100;
      const balanceKg = Math.round((openingKg + newInKg - outKg) * 100) / 100;
      snapshot.storeStockToday = rawIns.filter(r => r.date === today);
      snapshot.storeStockTodayStatus = snapshot.storeStockToday.length ? "loaded" : "no document for today";
      snapshot.storeCurrentBalance = {
        balanceKg, openingCarryKg: openingKg, newStockInKg: newInKg,
        lorryOutKg: outKg, lastClosedReportEnd: boundary || null,
        calculation: "active opening carry + unclosed stock in - unclosed lorry out",
        sourceRecordCounts: { stockDocuments: stockSnap.size, lorryDocuments: loadsSnap.size, monthlyReports: reportsSnap.size }
      };
      snapshot.storeCurrentBalanceStatus = "calculated from all Store records using Store page rules";
      snapshot.storeCurrentLorryLoads = activeLoads.map(l => ({
        date: l.date, lorry: l.lorry || "", kg: Math.round((Number(l.kg) || 0) * 100) / 100,
        note: l.note || ""
      }));
      snapshot.storeCurrentLorryOutKg = outKg;
      snapshot.storeCurrentLorryOutStatus = "calculated from active Lorry records using Store page month-close rules";
    } catch (error) {
      snapshot.storeStockToday = { unavailable: true };
      snapshot.storeStockTodayStatus = "unavailable";
      snapshot.storeCurrentBalance = { unavailable: true };
      snapshot.storeCurrentBalanceStatus = "unavailable";
    }

    // The current active-supplier balances are stored separately in one document.
    try {
      const activeDoc = await db.collection("machineTeamSuppliers").doc("current").get();
      snapshot.machineTeamSuppliersCurrent = activeDoc.exists
        ? { id: activeDoc.id, ...safeValue(activeDoc.data()) }
        : null;
    } catch {
      snapshot.machineTeamSuppliersCurrent = { unavailable: true };
    }

    // Small reference/configuration collections are read completely so the assistant
    // knows the current worker directory, rates, settings and account roster.
    // Transaction/history collections remain sampled until a question-aware
    // date/name query is implemented; never present a sample as a full history.
    const completeCollections = new Set([
      "dryerWorkerNames", "machineWorkerNames", "workerDirectory", "workerCards",
      "workerLoans", "supplierAccounts", "settings", "appSettings",
      "machineRate", "machineOpeningsFix", "machineSupplierBaselineFix"
    ]);
    for (const name of COLLECTIONS) {
      if (name === "machineTeam" || name === "machineTeamSuppliers" || name === "storeStock" || name === "storeLoads" || name === "storeReports") continue;
      try {
        const ref = db.collection(name);
        const result = completeCollections.has(name) ? await ref.get() : await ref.limit(12).get();
        snapshot[name] = result.docs.map(doc => ({ id: doc.id, ...safeValue(doc.data()) }));
        snapshot[name + "Coverage"] = completeCollections.has(name)
          ? "complete collection read"
          : "sample only: at most 12 documents; not suitable for full-history totals";
      } catch {
        snapshot[name] = { unavailable: true };
        snapshot[name + "Coverage"] = "unavailable";
      }
    }

    // For current Store balance questions, return the exact calculated values directly.
    // This avoids an LLM rephrasing or changing authoritative numeric totals.
    const asksCurrentStoreBalance = /(store|ஸ்டோர்|இருப்பு|balance|பவுடர் இருப்பு)/i.test(question)
      && /(balance|இருப்பு|எவ்வளவு|என்ன|current|இப்போதைய|இப்போது|மொத்தம்)/i.test(question);
    if (asksCurrentStoreBalance) {
      const s = snapshot.storeCurrentBalance || {};
      if (s.unavailable || snapshot.storeCurrentBalanceStatus === "unavailable") {
        return res.status(200).json({ answer: "Daily Expenses Store கணக்கை இப்போது படிக்க முடியவில்லை. சரிபார்க்காமல் இருப்புத் தொகையைச் சொல்ல மாட்டேன்." });
      }
      const fmt = n => Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const answer = [
        "Daily Expenses Store பக்கத்தின் கணக்குப்படி:",
        "இப்போதைய Store balance: " + fmt(s.balanceKg) + " kg",
        "Opening carry: " + fmt(s.openingCarryKg) + " kg",
        "புதிய Stock In: " + fmt(s.newStockInKg) + " kg",
        "Lorry Out: " + fmt(s.lorryOutKg) + " kg",
        "கணக்கு: Opening carry + Stock In - Lorry Out",
        "கடைசி closed report தேதி: " + (s.lastClosedReportEnd || "இல்லை"),
        "குறிப்பு: இது Store பக்கத்தின் active balance கணக்கை பயன்படுத்தி கணக்கிடப்பட்டது."
      ].join("\\n");
      return res.status(200).json({ answer });
    }

    // Current Lorry Out questions use the same active loads as the Store/Lorry page.
    const asksCurrentLorryOut = /(lorry|லாரி|லோரி)/i.test(question)
      && /(out|load|போச்சு|போன|சென்ற|எவ்வளவு|எத்தனை|தற்போதைய|இப்போதைய|இப்போது|மொத்தம்)/i.test(question);
    if (asksCurrentLorryOut) {
      if (snapshot.storeCurrentLorryOutStatus !== "calculated from active Lorry records using Store page month-close rules") {
        return res.status(200).json({ answer: "Daily Expenses Lorry பதிவுகளை இப்போது படிக்க முடியவில்லை. சரிபார்க்காமல் மொத்தத்தைச் சொல்ல மாட்டேன்." });
      }
      const fmt = n => Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const loads = snapshot.storeCurrentLorryLoads || [];
      const details = loads.length ? loads.map(l => l.date + " – " + (l.lorry || "Lorry") + ": " + fmt(l.kg) + " kg").join("\n") : "தற்போதைய active Lorry Out பதிவுகள் இல்லை."; 
      return res.status(200).json({ answer: [
        "Daily Expenses பக்கத்தின் தற்போதைய Lorry Out கணக்குப்படி:",
        "மொத்த Lorry Out: " + fmt(snapshot.storeCurrentLorryOutKg) + " kg",
        "கடைசி closed report-க்கு பிறகான தற்போதைய பதிவுகள்:",
        details,
        "குறிப்பு: மாத report-ல் ஏற்கனவே close செய்யப்பட்ட பழைய loads இதில் சேர்க்கப்படவில்லை."
      ].join("\n") });
    }

    const prompt = [
      "You are WASEEM AI, a careful assistant for SHAM COCO business records.",
      "Reply in the same language as the user; use simple Tamil when the user writes Tamil.",
      "Use only the supplied Firestore snapshot. Never invent totals, dates, people, stock, or transactions.",
      "CRITICAL UNIT RULE: Mattai / supplier entries in machineTeam sections A-E are COUNTS (pieces/units), NEVER kilograms. Their amount fields must be described as Mattai count, not kg. Do not convert Mattai count to kg or label it kg. Active supplier remainingQuantity and opening quantities are also Mattai counts. Only actual powder/weight records such as storeStock.kg and dryerWeight values are kilograms. Today's date is snapshot.todayDate (Asia/Colombo). For today's Mattai entries, use snapshot.machineTeam[0].sections A-E and sum each section.entries[].amount grouped by name; label every result Mattai (count), not kg. For today's Store powder stock, use snapshot.storeStockToday[0].kg and teams[].kg; these are actual powder kilograms, not Mattai. Clearly distinguish these record types. If the exact daily document is absent/unavailable, say it could not be verified. Never substitute active remaining Mattai balances for today's added entries.",
      "Store balance is authoritative only from snapshot.storeCurrentBalance.balanceKg, calculated from ALL storeStock, storeLoads and storeReports records using the same month-close and allocation logic as the Store page. When asked for current Store balance, report this exact number in kg and show its opening carry + new stock in - lorry out components. Do not use a monthly report closing balance as the current live balance. If storeCurrentBalanceStatus is unavailable, say the live balance could not be verified. Other collections are still limited to at most 12 documents each. If a requested total or date range from those collections cannot be verified, clearly say the data shown is incomplete.",
      "DAILY EXPENSES MODULE KNOWLEDGE: The website contains Daily Expenses, Machine Team, Dryer Team, Dryer Weight, Store, Loan, Salary/Salary History, Notes, Month Reports, Supplier Portal/Accounts, Worker Access/Cards/Directory, Settings, sound/notification settings and dashboard views. Treat the Daily Expenses website as the source of truth; this assistant is read-only.",
      "DAILY EXPENSES CASH RULES: Each expenses/{YYYY-MM-DD} document contains cashEntries[] (legacy cashReceived may exist) and items[]. Cash received for the day is the sum of cashEntries.amount, or legacy cashReceived when cashEntries is absent. Expense total is the sum of items[].price. Total cash available = recomputed previous-day balance + today's cash received. Day closing balance = total cash available - today's expense total. The website recomputes previous balance from the fresh-start baseline; do not trust stale opening values embedded in old documents. If no exact date records or full date chain are available, do not guess.",
      "MACHINE TEAM DETAIL: Sections A, B, C, D and E are separate Mattai locations. Each section has opening, entries[] (name, amount, time), cut/cutEntries and balance. entries[].amount and cut amounts are Mattai pieces/counts, not kg. For one day, section balance = opening + sum(entries.amount) - sum(cutEntries.amount); legacy section.cut may be used if cutEntries is absent. mtTotals adds opening, added, cut and balance across A-E. The website's continuous balance baseline is 2026-10-02; there is no weekly reset. For a selected date, opening is replayed from all earlier saved machineTeam documents from that baseline, with running balance never below zero. Active supplier balances are rebuilt from named supplier additions and cuts, then reconciled to the location balance. Never infer powder kg from Mattai count.",
      "MACHINE TEAM SALARY & FOOD: Machine Team worker salary accumulation uses machineTeam day documents' workers[] salary values that are greater than zero and not marked salaryPaid. Working days count each qualifying saved day. Food cash comes from foodCash entries assigned to team 'Machine Team'; unpaid entries are grouped by worker and morning/lunch/evening. Loan balance is separately stored in workerLoans and deductions are limited to the available loan and eligible salary. A paid salary record must not be counted again as unpaid salary.",
      "DRYER TEAM DETAIL: dryerPeriods documents contain a pay period with days. Each day can contain teams[] (kg and workers[]) or legacy top-level kg/workers. When several workers share a team, each worker's KG salary share = team kg × RATE_PER_KG ÷ number of workers. Fixed pay entries are in day.fixed[]. Worker extras may contain noKg/fixed amounts and optional actual paid amounts. Unpaid foodCash entries exclude entries whose team is 'Machine Team'; food is grouped per worker and split into morning/lunch/evening. Salary calculation = KG salary + fixed/noKg additions + food cash - loan deduction. Loan deduction is capped by the worker's outstanding workerLoans balance and eligible salary. If an actual amount is entered, show it separately from the calculated amount and difference. Only open/unpaid periods are current pending work; paid periods are historical.",
      "DRYER WEIGHT & STORE TRANSFER: Dryer Weight is a separate actual powder-weight record in kg. Only a successful 'Save + Send to Store' operation creates/updates storeStock/{date} with total kg and teams[].kg. Merely recording dryer weight does not automatically mean the same quantity is already in Store. A send for a date on or before the latest closed Store report boundary is rejected as month-closed.",
      "STORE DETAIL: storeStock/{date} records powder stock received, kg and optional teams[].kg allocation. storeLoads records lorry dispatches in kg, optionally with alloc[] stock-date allocations. stAllocOn first applies explicit allocations; legacy loads without allocations consume oldest eligible stock dates first, never stock dated after the load. The latest storeReports.end is the closed boundary. Current active stock carries forward only the unconsumed remainder from before that boundary plus stock dated after it. Current balance = carried opening + new active stock - active lorry out. Current Lorry Out includes only loads after the closed boundary. Closed-month report totals are historical and must not be mixed into current active totals.",
      "LOAN DETAIL: workerLoans/{normalized worker key} stores the current loanBalance. loanEntries records loan transactions: type 'given' increases outstanding loan, type 'repaid' reduces it; machineTeam, dryerTeam and dryerBatches worker records may also include loanTaken/loanRepaid. Distinguish the current outstanding balance from lifetime amount given and total repaid. A repayment/deduction must not exceed outstanding balance when the website clamps it.",
      "SALARY HISTORY: salaryHistory records are grouped by paidDate, team and period. totalSalary is the saved amount; loanDeducted is shown separately; calcTotal is the calculated net; actualPaid, when present, is a separate actual amount. Dryer Team Food Cash history rows are separate from ordinary salary rows. Do not add food cash twice if it is already included in the period's calculated payment.",
      "SUPPLIER & WORKER PORTALS: supplierAccounts and machineTeamSuppliers are supplier-facing account/current-balance data; supplier portal can show supplier summaries by date range and location. workerDirectory and workerCards describe worker login/card/public team details; workerAccess is access configuration. Never expose passwords, PINs, tokens, or secret fields even if present in the database.",
      "NOTES, REPORTS & DASHBOARD: notes are user-entered operational notes; appSettings/settings/machineRate and fix/baseline collections affect application configuration or calculation baselines. Month Report has live and closed/document views and uses the same module records; do not treat dashboard summaries as independent source transactions. For every answer state which module/date range the number belongs to, and separate actual kg, Mattai count, cash, salary and loan amounts.",
      "DATA COVERAGE RULE: Coverage metadata identifies whether a collection was read completely or sampled. Any collection marked 'sample only' or 'at most 12 documents' must never be used for full-history totals, all-worker lists, lifetime sums or complete date-range claims. State that the snapshot is incomplete and request a narrower date/name question only if needed. Never imply complete knowledge merely because a collection name is present.";
      "MACHINE TEAM RULES: machineTeam documents are keyed by Sri Lanka date YYYY-MM-DD. sections.A-E each contain opening, entries[], cutting fields and balance. Mattai entries[].amount are piece counts only, never kg. Per-location balance = opening + today's entries - today's cuts. Across dates, carry forward is continuous from baseline 2026-10-02; replay earlier days' entries and cuts, never assume a weekly reset. machineTeamSuppliers/current contains active supplier balances; remainingQuantity and originalOpeningQuantity are Mattai counts. A supplier delete can remove that supplier's historic additions/cuts and affect later balances.",
      "DRYER RULES: Dryer Team pay is based on actual kg × configured RATE_PER_KG (currently website code's rate constant); workers may share a team's kg equally when multiple names are listed. Worker calculation includes kg salary + noKg/fixed salary + food cash - loan deduction. If an actual/manual total exists, distinguish it from the calculated amount. Food cash is separately recorded/grouped by worker. Dryer Weight records are actual powder kilograms; only records explicitly sent to Store count as Store stock.",
      "STORE RULES: Store stock comes from storeStock records sent from Dryer Weight, with kg and optional teams[].kg. Lorry out comes from storeLoads. Store current balance follows active stock after last closed report: opening carry + new stock in - active lorry out. storeReports closes a date boundary and records monthly opening/in/out/closing plus stock/load allocations. Do not mix old closed reports with current active loads or call a monthly closing value the current balance.",
      "DAILY EXPENSES RULES: expenses documents contain cashEntries[] (or legacy cashReceived), items[] with price, opening, date and month. Day balance = previous opening balance + cash received - expense item prices. Monthly expense totals sum item prices. Salary History paid totals are based on paidDate and totalSalary. workerLoans loanBalance is the current outstanding loan balance; do not confuse it with lifetime loan issued.",
      "DATA COMPLETENESS RULE: Most other collections are currently sampled with limit(12), so their snapshots may be incomplete. Never claim a full historical/monthly/all-worker total from a sampled collection. If a question needs a complete date range, exact worker history, or all transactions, say the available snapshot is limited and do not guess. Prefer exact date documents or complete deterministic calculations where implemented.",
      "Do not expose passwords, tokens, API keys, PINs, or authentication details.",
      "This version is read-only. Do not claim to add, edit, or delete records.",
      "User question: " + question,
      "Firestore snapshot JSON:",
      JSON.stringify({ todayDate: today, ...snapshot })
    ].join("\n\n");

    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=" + encodeURIComponent(process.env.GEMINI_API_KEY),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 900 }
        })
      }
    );
    if (!response.ok) {
      console.error("Gemini request failed:", response.status);
      return res.status(502).json({ error: "AI service failed. Please try again later." });
    }
    const result = await response.json();
    const answer = result.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("\n").trim();
    if (!answer) return res.status(502).json({ error: "AI returned an empty response." });
    return res.status(200).json({ answer });
  } catch (error) {
    console.error("WASEEM AI request failed:", error.message);
    return res.status(500).json({ error: "WASEEM AI could not complete the request." });
  }
};
