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
  "workerDirectory","workerLoans","notes","settings","appSettings"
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

    // Store powder stock is stored separately by date; its kg field is actual powder weight, not Mattai count.
    try {
      const storeDoc = await db.collection("storeStock").doc(today).get();
      snapshot.storeStockToday = storeDoc.exists
        ? [{ id: storeDoc.id, ...safeValue(storeDoc.data()) }]
        : [];
      snapshot.storeStockTodayStatus = storeDoc.exists ? "loaded" : "no document for today";
    } catch {
      snapshot.storeStockToday = { unavailable: true };
      snapshot.storeStockTodayStatus = "unavailable";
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

    for (const name of COLLECTIONS) {
      if (name === "machineTeam" || name === "machineTeamSuppliers" || name === "storeStock") continue;
      try {
        const result = await db.collection(name).limit(12).get();
        snapshot[name] = result.docs.map(doc => ({ id: doc.id, ...safeValue(doc.data()) }));
      } catch {
        snapshot[name] = { unavailable: true };
      }
    }

    const prompt = [
      "You are WASEEM AI, a careful assistant for SHAM COCO business records.",
      "Reply in the same language as the user; use simple Tamil when the user writes Tamil.",
      "Use only the supplied Firestore snapshot. Never invent totals, dates, people, stock, or transactions.",
      "CRITICAL UNIT RULE: Mattai / supplier entries in machineTeam sections A-E are COUNTS (pieces/units), NEVER kilograms. Their amount fields must be described as Mattai count, not kg. Do not convert Mattai count to kg or label it kg. Active supplier remainingQuantity and opening quantities are also Mattai counts. Only actual powder/weight records such as storeStock.kg and dryerWeight values are kilograms. Today's date is snapshot.todayDate (Asia/Colombo). For today's Mattai entries, use snapshot.machineTeam[0].sections A-E and sum each section.entries[].amount grouped by name; label every result Mattai (count), not kg. For today's Store powder stock, use snapshot.storeStockToday[0].kg and teams[].kg; these are actual powder kilograms, not Mattai. Clearly distinguish these record types. If the exact daily document is absent/unavailable, say it could not be verified. Never substitute active remaining Mattai balances for today's added entries.",
      "Other collections are still limited to at most 12 documents each. If a requested total or date range from those collections cannot be verified, clearly say the data shown is incomplete.",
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
