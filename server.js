import dotenv from "dotenv";
import express from "express";
import path from "path";
import { fileURLToPath } from "url";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const port = Number(process.env.PORT || 3000);

const allowedTypes = new Set([
  "SHORT_ANSWER",
  "PARAGRAPH",
  "MULTIPLE_CHOICE",
  "CHECKBOXES",
  "DROPDOWN"
]);
const choiceTypes = new Set(["MULTIPLE_CHOICE", "CHECKBOXES", "DROPDOWN"]);

const questionSchema = {
  type: "OBJECT",
  required: ["formTitle", "formDescription", "questions"],
  properties: {
    formTitle: { type: "STRING" },
    formDescription: { type: "STRING" },
    questions: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        required: ["title", "type", "required", "options"],
        properties: {
          title: { type: "STRING" },
          type: {
            type: "STRING",
            enum: [
              "SHORT_ANSWER",
              "PARAGRAPH",
              "MULTIPLE_CHOICE",
              "CHECKBOXES",
              "DROPDOWN"
            ]
          },
          required: { type: "BOOLEAN" },
          options: {
            type: "ARRAY",
            items: { type: "STRING" }
          }
        }
      }
    }
  }
};

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/config", (_req, res) => {
  res.json({
    firebaseConfig: {
      apiKey: process.env.FIREBASE_API_KEY || "",
      authDomain: process.env.FIREBASE_AUTH_DOMAIN || "",
      projectId: process.env.FIREBASE_PROJECT_ID || "",
      appId: process.env.FIREBASE_APP_ID || "",
      storageBucket: process.env.FIREBASE_STORAGE_BUCKET || "",
      messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || "",
      measurementId: process.env.FIREBASE_MEASUREMENT_ID || ""
    }
  });
});

app.post("/api/parse-questions", async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    res.status(500).json({
      error:
        "GEMINI_API_KEY is not set on the server. Add it in your .env file first."
    });
    return;
  }

  const rawText = String(req.body?.rawText || "").trim();
  const preferredTitle = String(req.body?.preferredTitle || "").trim();
  const preferredDescription = String(req.body?.preferredDescription || "").trim();

  if (!rawText) {
    res.status(400).json({ error: "No questions provided." });
    return;
  }

  try {
    const parsed = await parseWithGemini({
      apiKey,
      model: process.env.GEMINI_MODEL || "gemini-2.0-flash",
      rawText,
      preferredTitle,
      preferredDescription
    });
    res.json(parsed);
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Unexpected parse error."
    });
  }
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(port, () => {
  console.log(`quizMaker listening on http://localhost:${port}`);
});

async function parseWithGemini({
  apiKey,
  model,
  rawText,
  preferredTitle,
  preferredDescription
}) {
  const systemPrompt = [
    "You convert raw quiz text into a Google Forms-friendly question list.",
    "Preserve the source question order.",
    "Use MULTIPLE_CHOICE when exactly one option should be chosen.",
    "Use CHECKBOXES when multiple options are explicitly allowed.",
    "Use DROPDOWN only when a dropdown is explicitly requested.",
    "Use SHORT_ANSWER by default when the type is unclear.",
    "Use PARAGRAPH for long free-text prompts.",
    "For non-choice questions, return an empty options array.",
    "For choice questions, return at least two options and keep them concise.",
    "Return JSON that matches the required schema."
  ].join(" ");

  const userPrompt = [
    preferredTitle ? `Preferred title: ${preferredTitle}` : "",
    preferredDescription ? `Preferred description: ${preferredDescription}` : "",
    "Raw quiz text:",
    rawText
  ]
    .filter(Boolean)
    .join("\n\n");

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemPrompt }]
      },
      contents: [
        {
          role: "user",
          parts: [{ text: userPrompt }]
        }
      ],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: questionSchema
      }
    })
  });

  if (!response.ok) {
    const failure = await safeJson(response);
    const message =
      failure?.error?.message ||
      `${response.status} ${response.statusText} from Gemini`;
    throw new Error(message);
  }

  const payload = await response.json();
  const outputText = extractGeminiText(payload);
  if (!outputText) {
    throw new Error("Gemini did not return parseable output.");
  }

  let parsed;
  try {
    parsed = JSON.parse(outputText);
  } catch {
    throw new Error("Gemini returned malformed JSON.");
  }

  return sanitizeParsedForm(parsed);
}

function extractGeminiText(payload) {
  const firstCandidate = Array.isArray(payload?.candidates)
    ? payload.candidates[0]
    : null;
  const parts = Array.isArray(firstCandidate?.content?.parts)
    ? firstCandidate.content.parts
    : [];

  let text = "";
  for (const part of parts) {
    if (typeof part?.text === "string") {
      text += part.text;
    }
  }
  return text.trim();
}

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function sanitizeParsedForm(raw) {
  const warnings = [];
  const rawQuestions = Array.isArray(raw?.questions) ? raw.questions : [];
  const questions = [];

  for (const entry of rawQuestions) {
    const title = normalizeString(entry?.title, 500);
    if (!title) {
      continue;
    }

    const requestedType = String(entry?.type || "").trim();
    let type = allowedTypes.has(requestedType) ? requestedType : "SHORT_ANSWER";
    const required = Boolean(entry?.required);
    const options = uniqueStrings(entry?.options, 200);

    if (choiceTypes.has(type) && options.length < 2) {
      warnings.push(
        `Question "${title}" did not include enough choices, converted to SHORT_ANSWER.`
      );
      type = "SHORT_ANSWER";
    }

    questions.push({
      title,
      type,
      required,
      options: choiceTypes.has(type) ? options : []
    });
  }

  if (!questions.length) {
    throw new Error("AI parsing produced zero valid questions. Try clearer input.");
  }

  return {
    formTitle: normalizeString(raw?.formTitle, 200) || "Generated Quiz",
    formDescription: normalizeString(raw?.formDescription, 4000),
    questions,
    warnings
  };
}

function normalizeString(value, maxLength) {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, maxLength);
}

function uniqueStrings(value, maxLength) {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set();
  const result = [];
  for (const item of value) {
    const text = normalizeString(item, maxLength);
    if (!text || seen.has(text)) {
      continue;
    }
    seen.add(text);
    result.push(text);
  }
  return result;
}
