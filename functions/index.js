const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
initializeApp();
const db = getFirestore();
const GEMINI_API_KEY = defineSecret("GEMINI_API_KEY");
const ADMIN_EMAILS = defineSecret("ADMIN_EMAILS");
const COLLECTIONS = ["machineTeam","machineTeamSupplierHistory","machineTeamSuppliers","dryerBatches","dryerPeriods","dryerTeam","dryerWeight","dryerWorkerNames","expenses","foodCash","loanEntries","salaryDrafts","salaryHistory","storeLoads","storeReports","storeStock","supplierAccounts","workerCards","workerDirectory","workerLoans","notes","settings","appSettings"];
function safeValue(v){if(v&&typeof v.toDate==="function")return v.toDate().toISOString();if(Array.isArray(v))return v.slice(0,30).map(safeValue);if(v&&typeof v==="object"){const o={};for(const [k,x] of Object.entries(v)){if(/password|token|secret|api.?key|pin/i.test(k))continue;o[k]=safeValue(x)}return o}if(typeof v==="string")return v.slice(0,1000);return v}
exports.waseemAsk=onCall({region:"asia-south1",secrets:[GEMINI_API_KEY,ADMIN_EMAILS],timeoutSeconds:60,memory:"512MiB"},async request=>{
 if(!request.auth||!request.auth.token.email)throw new HttpsError("unauthenticated","Please sign in first.");
 const allowed=ADMIN_EMAILS.value().split(",").map(x=>x.trim().toLowerCase()).filter(Boolean);
 if(!allowed.includes(request.auth.token.email.toLowerCase()))throw new HttpsError("permission-denied","This account is not approved for WASEEM AI.");
 const question=String(request.data?.question||"").trim().slice(0,1500);if(!question)throw new HttpsError("invalid-argument","Please enter a question.");
 const snapshot={};
 for(const name of COLLECTIONS){try{const result=await db.collection(name).limit(12).get();snapshot[name]=result.docs.map(doc=>({id:doc.id,...safeValue(doc.data())}))}catch(e){snapshot[name]={unavailable:true}}}
 const prompt=["You are WASEEM AI, a careful assistant for SHAM COCO business records.","Reply in the same language as the user; use simple Tamil when the user writes Tamil.","Use only the supplied Firestore snapshot. Never invent totals, dates, people, stock, or transactions.","This is a limited snapshot: at most 12 documents per listed collection. If a requested total or date range cannot be verified, clearly say the data shown is incomplete.","Do not expose passwords, tokens, API keys, PINs, or authentication details.","This version is read-only. Do not claim to add, edit, or delete records.","User question: "+question,"Firestore snapshot JSON:",JSON.stringify(snapshot)].join("\n\n");
 const response=await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key="+encodeURIComponent(GEMINI_API_KEY.value()),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({contents:[{role:"user",parts:[{text:prompt}]}],generationConfig:{temperature:0.2,maxOutputTokens:900}})});
 if(!response.ok){const body=await response.text();console.error("Gemini request failed",response.status,body.slice(0,500));throw new HttpsError("internal","AI service failed. Check the server configuration.")}
 const result=await response.json();const answer=result.candidates?.[0]?.content?.parts?.map(p=>p.text||"").join("\n").trim();if(!answer)throw new HttpsError("internal","AI returned an empty response.");return {answer};
});