const state = {
  accessToken: "",
  parsed: null,
  firebaseAuth: null
};

const elements = {
  titleInput: document.getElementById("titleInput"),
  descriptionInput: document.getElementById("descriptionInput"),
  questionsInput: document.getElementById("questionsInput"),
  parseBtn: document.getElementById("parseBtn"),
  signInBtn: document.getElementById("signInBtn"),
  signOutBtn: document.getElementById("signOutBtn"),
  createBtn: document.getElementById("createBtn"),
  preview: document.getElementById("preview"),
  status: document.getElementById("status"),
  parsedSummary: document.getElementById("parsedSummary"),
  authStatus: document.getElementById("authStatus")
};

elements.parseBtn.addEventListener("click", onParse);
elements.signInBtn.addEventListener("click", onSignIn);
elements.signOutBtn.addEventListener("click", onSignOut);
elements.createBtn.addEventListener("click", onCreateForm);
elements.questionsInput.addEventListener("input", invalidateParsed);

init().catch((error) => {
  setStatus(error.message || "Initialization failed.", true);
});

async function init() {
  setStatus("Loading configuration...");
  const config = await fetchJson("/api/config");
  const firebaseConfig = config.firebaseConfig || {};

  if (!hasFirebaseConfig(firebaseConfig)) {
    elements.signInBtn.disabled = true;
    elements.createBtn.disabled = true;
    setStatus(
      "Missing Firebase web config in backend env. Check FIREBASE_* variables.",
      true
    );
    return;
  }

  if (!window.firebase?.initializeApp || !window.firebase?.auth) {
    throw new Error("Firebase Auth SDK failed to load.");
  }

  firebase.initializeApp(firebaseConfig);
  state.firebaseAuth = firebase.auth();
  state.firebaseAuth.onAuthStateChanged((user) => {
    if (!user) {
      state.accessToken = "";
      elements.authStatus.textContent = "Auth: not signed in";
    } else {
      elements.authStatus.textContent = `Auth: signed in as ${user.email || user.uid}`;
    }
  });

  setStatus("Ready.");
}

async function onParse() {
  const rawText = elements.questionsInput.value.trim();
  if (!rawText) {
    setStatus("Paste questions first.", true);
    return;
  }

  state.parsed = null;
  setStatus("Parsing questions with Gemini...");

  try {
    const parsed = await fetchJson("/api/parse-questions", {
      method: "POST",
      body: JSON.stringify({
        rawText,
        preferredTitle: elements.titleInput.value.trim(),
        preferredDescription: elements.descriptionInput.value.trim()
      })
    });

    state.parsed = parsed;
    renderParsed(parsed);
    setStatus("Questions parsed.");
  } catch (error) {
    setStatus(error.message || "Parse failed.", true);
  }
}

async function onSignIn() {
  if (!state.firebaseAuth) {
    setStatus("Firebase auth is not configured.", true);
    return;
  }

  try {
    setStatus("Opening Google sign-in...");
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.addScope("https://www.googleapis.com/auth/forms.body");

    const result = await state.firebaseAuth.signInWithPopup(provider);
    const credential = firebase.auth.GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken || "";
    if (!accessToken) {
      throw new Error(
        "Google OAuth token was not returned. Ensure popup login is enabled and try again."
      );
    }

    state.accessToken = accessToken;
    const user = result.user;
    elements.authStatus.textContent = `Auth: signed in as ${user?.email || "user"}`;
    setStatus("Google sign-in complete.");
  } catch (error) {
    setStatus(error.message || "Google sign-in failed.", true);
  }
}

async function onSignOut() {
  if (!state.firebaseAuth) {
    return;
  }
  await state.firebaseAuth.signOut();
  state.accessToken = "";
  elements.authStatus.textContent = "Auth: not signed in";
  setStatus("Signed out.");
}

async function onCreateForm() {
  try {
    if (!state.parsed) {
      await onParse();
      if (!state.parsed) {
        return;
      }
    }

    if (!state.accessToken) {
      await onSignIn();
      if (!state.accessToken) {
        return;
      }
    }

    setStatus("Creating Google Form...");
    const result = await createGoogleForm(state.parsed);

    const lines = [
      "Google Form created successfully.",
      `Form ID: ${result.formId}`,
      `Edit URL: ${result.editUrl}`
    ];
    if (result.responderUri) {
      lines.push(`Responder URL: ${result.responderUri}`);
    }
    if (result.publishWarning) {
      lines.push(`Publish warning: ${result.publishWarning}`);
    }

    elements.status.className = "success";
    elements.status.innerHTML = lines
      .map((line) => {
        if (line.startsWith("Edit URL: ")) {
          const url = line.slice("Edit URL: ".length);
          return `Edit URL: <a href="${url}" target="_blank" rel="noreferrer">${url}</a>`;
        }
        if (line.startsWith("Responder URL: ")) {
          const url = line.slice("Responder URL: ".length);
          return `Responder URL: <a href="${url}" target="_blank" rel="noreferrer">${url}</a>`;
        }
        return escapeHtml(line);
      })
      .join("<br>");
  } catch (error) {
    setStatus(error.message || "Failed to create form.", true);
  }
}

async function createGoogleForm(parsed) {
  const createResponse = await googleFetch(
    "https://forms.googleapis.com/v1/forms?unpublished=true",
    {
      method: "POST",
      body: {
        info: {
          title: parsed.formTitle,
          documentTitle: parsed.formTitle
        }
      }
    }
  );

  const formId = createResponse.formId;
  const requests = [];

  if (parsed.formDescription) {
    requests.push({
      updateFormInfo: {
        info: { description: parsed.formDescription },
        updateMask: "description"
      }
    });
  }

  parsed.questions.forEach((question, index) => {
    requests.push({
      createItem: {
        item: buildItem(question),
        location: { index }
      }
    });
  });

  if (requests.length > 0) {
    await googleFetch(`https://forms.googleapis.com/v1/forms/${formId}:batchUpdate`, {
      method: "POST",
      body: { requests }
    });
  }

  let publishWarning = "";
  try {
    await googleFetch(
      `https://forms.googleapis.com/v1/forms/${formId}:setPublishSettings`,
      {
        method: "POST",
        body: {
          publishSettings: {
            publishState: {
              isPublished: true,
              isAcceptingResponses: true
            }
          },
          updateMask: "publishState"
        }
      }
    );
  } catch (error) {
    publishWarning = error.message || "Could not publish form.";
  }

  const formData = await googleFetch(`https://forms.googleapis.com/v1/forms/${formId}`);
  return {
    formId,
    editUrl: `https://docs.google.com/forms/d/${formId}/edit`,
    responderUri: formData.responderUri || createResponse.responderUri || "",
    publishWarning
  };
}

function buildItem(question) {
  const baseQuestion = {
    required: Boolean(question.required)
  };

  if (question.type === "SHORT_ANSWER" || question.type === "PARAGRAPH") {
    baseQuestion.textQuestion = {
      paragraph: question.type === "PARAGRAPH"
    };
  } else {
    const typeMap = {
      MULTIPLE_CHOICE: "RADIO",
      CHECKBOXES: "CHECKBOX",
      DROPDOWN: "DROP_DOWN"
    };
    baseQuestion.choiceQuestion = {
      type: typeMap[question.type],
      options: (question.options || []).map((value) => ({ value })),
      shuffle: false
    };
  }

  return {
    title: question.title,
    questionItem: {
      question: baseQuestion
    }
  };
}

function renderParsed(parsed) {
  const warnings = Array.isArray(parsed.warnings) ? parsed.warnings : [];
  const lines = [];
  lines.push(`Title: ${parsed.formTitle}`);
  if (parsed.formDescription) {
    lines.push(`Description: ${parsed.formDescription}`);
  }
  lines.push("");

  parsed.questions.forEach((question, index) => {
    lines.push(`${index + 1}. [${question.type}] ${question.title}`);
    lines.push(`   Required: ${question.required ? "yes" : "no"}`);
    if (question.options?.length) {
      lines.push(`   Options: ${question.options.join(" | ")}`);
    }
  });

  if (warnings.length) {
    lines.push("");
    lines.push("Warnings:");
    warnings.forEach((warning) => lines.push(`- ${warning}`));
  }

  elements.parsedSummary.textContent = `${parsed.questions.length} questions parsed.`;
  elements.preview.textContent = lines.join("\n");

  if (!elements.titleInput.value.trim()) {
    elements.titleInput.value = parsed.formTitle || "";
  }
  if (!elements.descriptionInput.value.trim() && parsed.formDescription) {
    elements.descriptionInput.value = parsed.formDescription;
  }
}

function invalidateParsed() {
  state.parsed = null;
  elements.parsedSummary.textContent = "Questions changed. Parse again.";
  elements.preview.textContent = "";
}

async function googleFetch(url, options = {}) {
  const headers = {
    Authorization: `Bearer ${state.accessToken}`
  };

  if (options.body) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetch(url, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined
  });

  if (response.status === 401) {
    state.accessToken = "";
    elements.authStatus.textContent = "Auth: signed in (reauth required for Forms scope)";
    throw new Error("Google token expired. Sign in again.");
  }

  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try {
      const details = await response.json();
      if (details?.error?.message) {
        message = details.error.message;
      }
    } catch {
      // Keep default message
    }
    throw new Error(message);
  }

  if (response.status === 204) {
    return null;
  }
  return response.json();
}

async function fetchJson(url, options = {}) {
  const headers = {};
  if (options.body) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetch(url, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `${response.status} ${response.statusText}`);
  }
  return data;
}

function hasFirebaseConfig(config) {
  return Boolean(
    config &&
      config.apiKey &&
      config.authDomain &&
      config.projectId &&
      config.appId
  );
}

function setStatus(message, isError = false) {
  elements.status.className = isError ? "error" : "";
  elements.status.textContent = message;
}

function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}
