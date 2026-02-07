# Quiz Maker (Vanilla JS + Node + Firebase)

Paste free-form questions, parse them with Gemini, and create a Google Form in your own account.

## Stack
- Vanilla HTML/CSS/JS frontend
- Node.js backend API (`express`) for local dev
- Firebase Hosting + Cloud Functions (Node) for deployment
- Firebase Auth (Google login) for user sign-in and Forms API OAuth token
- Gemini API for question parsing
- Google Forms API for form creation

## 1) Prerequisites
- Node.js 20+ (18+ can work locally, but Firebase Functions here targets Node 20)
- Firebase CLI (`npm i -g firebase-tools`) or `npx firebase`
- A Firebase project
- Google Forms API enabled in your Google Cloud/Firebase project
- Gemini API key

## 2) Firebase Console setup
1. In Firebase Console, create a Web app and copy its config values.
2. In Firebase Authentication, enable `Google` provider.
3. Add your local domain (`localhost`) if needed in Auth authorized domains.
4. Ensure your OAuth consent/project can request `https://www.googleapis.com/auth/forms.body`.
5. Enable **Google Forms API** in Google Cloud for the same project.

## 3) Local Node run (non-Firebase)
1. Copy `.env.example` to `.env`.
2. Fill in all `FIREBASE_*` values and `GEMINI_API_KEY`.
3. Install deps:
   - `npm install`
4. Start:
   - `npm run dev`
5. Open `http://localhost:3000`.

## 4) Firebase deploy
1. Install function deps:
   - `cd functions && npm install && cd ..`
2. Copy `functions/.env.example` to `functions/.env` and fill in `FIREBASE_*` values.
3. Set Gemini key as a Functions secret:
   - `firebase functions:secrets:set GEMINI_API_KEY`
4. Login and select project:
   - `firebase login`
   - `firebase use <your-project-id>`
5. Deploy:
   - `npm run firebase:deploy`

## 5) Use the app
1. Paste your raw questions.
2. Click `1) Parse with AI`.
3. Click `2) Sign In (Google)`.
4. Click `3) Create Google Form`.

The app shows:
- Edit URL (`https://docs.google.com/forms/d/<FORM_ID>/edit`)
- Responder URL (if available)

## Notes
- The frontend requests Forms scope during Google sign-in via Firebase Auth popup.
- The app uses `forms.create`, `forms.batchUpdate`, and `forms.setPublishSettings`.
- Forms created by API after March 31, 2026 are unpublished by default unless publish settings are set.
- Do not hardcode API keys in source control.
