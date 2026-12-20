# WASEEM AI — Test setup (Tamil)

இந்த branch-ல் AI chat page மற்றும் read-only Cloud Function சேர்க்கப்பட்டுள்ளன. இது இன்னும் deploy செய்யப்படவில்லை.

## முக்கிய பாதுகாப்பு
- Gemini API key HTML-ல் வைக்கப்படாது. GitHub Actions secret வழியாக Firebase Secret Manager-ல் சேமிக்கப்படும்.
- WASEEM AI backend-க்கு அனுமதிக்கப்பட்ட admin email மட்டும் பயன்படுத்த முடியும்.
- இந்த முதல் பதிப்பு read-only; எந்த Firestore பதிவையும் மாற்றாது.
- இது ஒவ்வொரு collection-லிருந்தும் அதிகபட்சம் 12 ஆவணங்கள் மட்டுமே படிக்கும். எனவே முழுமையான கணக்கு/மொத்தம் என்று கருதக்கூடாது. Schema மற்றும் query-களை பின்னர் சரிசெய்ய வேண்டும்.
- Daily Expenses repo-வின் functions கோப்புகளை மாற்றவோ overwrite செய்யவோ கூடாது. இந்த repo-விலிருந்து `waseemAsk` function மட்டும் deploy செய்யும் வகையில் அமைக்கப்பட்டுள்ளது.

## Deploy செய்வதற்கு முன்
Firebase Functions deploy செய்ய Firebase project-ல் billing plan (Blaze) தேவைப்படலாம். Google Cloud billing/usage charges ஏற்படலாம். Project owner இதைத் தெரிந்து கொண்டு மட்டும் தொடர வேண்டும்.

## GitHub repository secrets அமைத்தல்
GitHub → WASEEM- repo → Settings → Secrets and variables → Actions → New repository secret.

இந்த மூன்று secrets தேவை:
1. `FIREBASE_SERVICE_ACCOUNT` — Firebase project-க்கு deploy செய்ய அனுமதி உள்ள Google service-account JSON முழு உள்ளடக்கம்.
2. `GEMINI_API_KEY` — Google AI Studio-வில் உருவாக்கிய Gemini key.
3. `WASEEM_ADMIN_EMAILS` — WASEEM AI பயன்படுத்த அனுமதிக்கப்படும் admin email முகவரிகள்; ஒன்றுக்கு மேல் இருந்தால் comma வைத்து பிரிக்கவும்.

எந்த secret-ஐயும் Chat-ல் பகிர வேண்டாம். Service account-க்கு Cloud Functions deploy, Service Account User, Secret Manager மற்றும் தேவையான Firebase deploy permissions வேண்டும். மிகக் குறைந்த தேவையான permissions மட்டும் வழங்கவும்.

## Manual deploy
GitHub → Actions → Deploy WASEEM AI function → Run workflow. Workflow வெற்றிகரமாக முடிந்த பிறகே `waseemAsk` backend deploy ஆகும்.

AI page test URL:
`https://smartvaseem7-jpg.github.io/Waseem-/ai.html`

GitHub Pages-ல் `waseem-ai-test` branch-ஐ நேரடியாக publish செய்யவில்லை என்றால் இந்த URL திறக்காது. முதலில் branch-ஐ GitHub Pages preview/publishing அமைப்பில் தேர்வு செய்ய வேண்டும்; main branch-க்கு merge செய்ய வேண்டாம்.

## பின்னர் செய்ய வேண்டியவை
- Firestore schema-ஐ சரிபார்த்து முழு/தேதி அடிப்படையிலான queries அமைத்தல்.
- Admin authorization-ஐ custom claims அல்லது தனிப்பட்ட allowlist மூலம் வலுப்படுத்துதல்.
- Daily Expenses-ன் live code-ஐத் தொடாமல் test செய்வது.
