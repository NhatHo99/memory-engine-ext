// ========= CONFIG =========
const MEMORY_API_URL = "https://memory-engine-api.azurewebsites.net";
const API_KEY = "+2irL9FV5POE2Z7Uhg4WP81IPmjOrEQUOskbKJfLjx8=";
const USER_ID = "user-123";

// ========= STATE =========
let autoSaveEnabled =
  localStorage.getItem("memory_engine_auto_save") === "1";
let autoInjectEnabled =
  localStorage.getItem("memory_engine_auto_inject") === "1";
let lastAutoSavedText = null;

// ========= DOM HELPERS =========
// Tìm ô nhập ChatGPT: thử nhiều selector khác nhau
function findChatInput() {
  const selectors = [
    'textarea[aria-label="Message ChatGPT"]',
    'textarea[placeholder]',
    'textarea',
    'div[contenteditable="true"][data-testid="textbox"]',
    'div[contenteditable="true"][data-gramm="false"]',
    'div[contenteditable="true"]'
  ];

  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el) return el;
  }
  return null;
}

function insertTextToInput(text) {
  const input = findChatInput();
  if (!input) {
    alert("Không tìm thấy ô input ChatGPT");
    console.warn("[MemoryExt] Không tìm thấy input, selector fail");
    return;
  }

  // Nếu là <textarea>
  if (input.tagName === "TEXTAREA") {
    input.focus();
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return;
  }

  // Nếu là <div contenteditable="true">
  if (input.isContentEditable) {
    input.focus();

    // Xóa nội dung cũ
    const range = document.createRange();
    range.selectNodeContents(input);
    range.deleteContents();

    // Set text mới
    input.textContent = text;

    // Bắn InputEvent cho React/Remix bắt được
    const event = new InputEvent("input", {
      bubbles: true,
      cancelable: true,
      data: text,
      inputType: "insertText"
    });
    input.dispatchEvent(event);
    return;
  }

  console.warn("[MemoryExt] Input tìm được nhưng không phải textarea/contenteditable", input);
}


// Lấy message cuối cùng của assistant
function getLastAssistantMessage() {
  const messages = Array.from(
    document.querySelectorAll("[data-message-author-role]")
  );
  const assistantMessages = messages.filter(
    (m) => m.getAttribute("data-message-author-role") === "assistant"
  );
  if (assistantMessages.length === 0) return null;
  const last = assistantMessages[assistantMessages.length - 1];
  const text = last.innerText ? last.innerText.trim() : "";
  return { element: last, text };
}

// ========= API HELPERS =========
async function memoryQuery({ scope, prefix, text, limit = 50, projectId }) {
  const payload = {
    userId: USER_ID,
    scope,
    prefix: prefix || undefined,
    text: text || undefined,
    limit,
    projectId: projectId || undefined
  };

  const res = await fetch(`${MEMORY_API_URL}/memory/query`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const t = await res.text();
    throw new Error(`Query error ${res.status}: ${t}`);
  }
  return res.json();
}

async function memoryUpsert({
  scope,
  key,
  value,
  projectId,
  conversationId,
  metadata
}) {
  const payload = {
    userId: USER_ID,
    scope,
    key,
    value,
    projectId: projectId || null,
    conversationId: conversationId || null,
    metadata: metadata || {}
  };

  const res = await fetch(`${MEMORY_API_URL}/memory/upsert`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const t = await res.text();
    throw new Error(`Upsert error ${res.status}: ${t}`);
  }
  return res.json();
}

// ========= AUTO-SAVE ANSWERS =========
async function autoSaveLastAnswer(projectId, statusDiv) {
  if (!autoSaveEnabled) return;

  const last = getLastAssistantMessage();
  if (!last || !last.text) return;

  // Đừng lưu trùng một nội dung
  if (last.text === lastAutoSavedText) return;

  lastAutoSavedText = last.text;

  const convKey = `user-${USER_ID}:conversation:${location.pathname}:latest`;

  try {
    statusDiv.textContent = "Auto-saving last answer...";
    await memoryUpsert({
      scope: "global",
      key: convKey,
      value: last.text,
      projectId,
      conversationId: location.pathname,
      metadata: {
        project: projectId,
        source: "chatgpt",
        kind: "auto-latest-answer"
      }
    });
    statusDiv.textContent = "Auto-saved latest answer ✓";
  } catch (err) {
    console.error("[MemoryExt] auto-save error", err);
    statusDiv.textContent = "Auto-save error: " + err.message;
  }
}

function setupAutoSaveObserver(getProjectId, statusDiv) {
  const observer = new MutationObserver(() => {
    if (!autoSaveEnabled) return;
    const projectId = getProjectId();
    autoSaveLastAnswer(projectId, statusDiv);
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true
  });

  console.log("[MemoryExt] auto-save observer attached");
}

// ========= AUTO-INJECT CONTEXT =========
async function autoInjectContextIfEmpty(getProjectId, statusDiv) {
  if (!autoInjectEnabled) return;

  const input = findChatInput();
  if (!input) return;

  if (input.value && input.value.trim().length > 0) return;

  const hasMessages = document.querySelector("[data-message-author-role]");
  if (hasMessages) return; // chỉ inject khi chat còn trống

  const projectId = getProjectId();
  statusDiv.textContent = "Loading context from Memory Engine...";

  try {
    const prefix = `user-${USER_ID}:snippet:`;
    const data = await memoryQuery({
      scope: "global",
      prefix,
      limit: 5,
      projectId: projectId || null
    });

    if (!data.records || data.records.length === 0) {
      statusDiv.textContent = "No context snippets for auto-inject.";
      return;
    }

    const lines = data.records.map((r, idx) => {
      const v = (r.value || "").replace(/\s+/g, " ");
      return `${idx + 1}. ${v}`;
    });

    const block =
      (projectId
        ? `Context for project ${projectId}:\n`
        : "Context from Memory Engine:\n") +
      lines.join("\n") +
      "\n\nUse this context when answering my next requests. You can refer to it but do not repeat it verbatim.";

    insertTextToInput(block);
    statusDiv.textContent = "Auto-injected context into input ✓";
  } catch (err) {
    console.error("[MemoryExt] auto-inject error", err);
    statusDiv.textContent = "Auto-inject error: " + err.message;
  }
}

// ========= PANEL UI =========
function createPanel() {
  if (document.getElementById("memory-engine-panel")) return;

  const panel = document.createElement("div");
  panel.id = "memory-engine-panel";
  panel.style.position = "fixed";
  panel.style.bottom = "16px";
  panel.style.right = "16px";
  panel.style.zIndex = "999999";
  panel.style.background = "rgba(0,0,0,0.88)";
  panel.style.color = "white";
  panel.style.padding = "10px";
  panel.style.borderRadius = "10px";
  panel.style.fontSize = "11px";
  panel.style.fontFamily = "system-ui, sans-serif";
  panel.style.width = "260px";
  panel.style.boxShadow = "0 4px 12px rgba(0,0,0,0.4)";

  const title = document.createElement("div");
  title.textContent = "Memory Engine (Azure)";
  title.style.fontWeight = "bold";
  title.style.marginBottom = "6px";
  title.style.fontSize = "12px";

  // Project input
  const projectLabel = document.createElement("div");
  projectLabel.textContent = "Project:";
  projectLabel.style.marginBottom = "2px";

 const projectInput = document.createElement("input");
projectInput.type = "text";
projectInput.placeholder = "VD: QuoteIQ";
projectInput.style.width = "100%";
projectInput.style.marginBottom = "6px";
projectInput.style.fontSize = "11px";

// thêm:
projectInput.style.background = "#111";        // nền tối
projectInput.style.color = "#f9fafb";          // chữ sáng
projectInput.style.border = "1px solid #4b5563";
projectInput.style.borderRadius = "4px";
projectInput.style.padding = "3px 6px";
projectInput.style.outline = "none";


  const savedProject =
    localStorage.getItem("memory_engine_project") || "";
  projectInput.value = savedProject;

  projectInput.addEventListener("change", () => {
    localStorage.setItem(
      "memory_engine_project",
      projectInput.value.trim()
    );
  });

  const getProjectId = () =>
    (projectInput.value || "").trim() || null;

  const searchInput = document.createElement("input");
searchInput.type = "text";
searchInput.placeholder = "Search snippet...";
searchInput.style.width = "100%";
searchInput.style.marginBottom = "6px";
searchInput.style.fontSize = "11px";

// thêm:
searchInput.style.background = "#111";
searchInput.style.color = "#f9fafb";
searchInput.style.border = "1px solid #4b5563";
searchInput.style.borderRadius = "4px";
searchInput.style.padding = "3px 6px";
searchInput.style.outline = "none";


  // Buttons row
  const btnRow = document.createElement("div");
  btnRow.style.display = "flex";
  btnRow.style.gap = "4px";
  btnRow.style.marginBottom = "6px";

  const btnLoad = document.createElement("button");
  btnLoad.textContent = "Load all";
  btnLoad.style.flex = "1";

  const btnSearch = document.createElement("button");
  btnSearch.textContent = "Search";
  btnSearch.style.flex = "1";

  [btnLoad, btnSearch].forEach((b) => {
    b.style.fontSize = "11px";
    b.style.padding = "3px 4px";
    b.style.borderRadius = "4px";
    b.style.border = "none";
    b.style.cursor = "pointer";
    b.style.background = "#10b981";
    b.style.color = "#fff";
  });

  // Save current answer button
  const btnSave = document.createElement("button");
  btnSave.textContent = "Save last answer";
  btnSave.style.width = "100%";
  btnSave.style.fontSize = "11px";
  btnSave.style.padding = "3px 4px";
  btnSave.style.borderRadius = "4px";
  btnSave.style.border = "none";
  btnSave.style.cursor = "pointer";
  btnSave.style.background = "#3b82f6";
  btnSave.style.color = "#fff";
  btnSave.style.marginBottom = "6px";

  // Toggles: auto-save & auto-inject
  const togglesDiv = document.createElement("div");
  togglesDiv.style.display = "flex";
  togglesDiv.style.flexDirection = "column";
  togglesDiv.style.gap = "2px";
  togglesDiv.style.marginBottom = "6px";

  const autoSaveLabel = document.createElement("label");
  autoSaveLabel.style.fontSize = "10px";
  const autoSaveCheckbox = document.createElement("input");
  autoSaveCheckbox.type = "checkbox";
  autoSaveCheckbox.checked = autoSaveEnabled;
  autoSaveCheckbox.style.marginRight = "4px";
  autoSaveLabel.appendChild(autoSaveCheckbox);
  autoSaveLabel.appendChild(
    document.createTextNode("Auto-save answers")
  );

  const autoInjectLabel = document.createElement("label");
  autoInjectLabel.style.fontSize = "10px";
  const autoInjectCheckbox = document.createElement("input");
  autoInjectCheckbox.type = "checkbox";
  autoInjectCheckbox.checked = autoInjectEnabled;
  autoInjectCheckbox.style.marginRight = "4px";
  autoInjectLabel.appendChild(autoInjectCheckbox);
  autoInjectLabel.appendChild(
    document.createTextNode("Auto-inject context on new chat")
  );

  togglesDiv.appendChild(autoSaveLabel);
  togglesDiv.appendChild(autoInjectLabel);

  autoSaveCheckbox.addEventListener("change", () => {
    autoSaveEnabled = autoSaveCheckbox.checked;
    localStorage.setItem(
      "memory_engine_auto_save",
      autoSaveEnabled ? "1" : "0"
    );
  });

  autoInjectCheckbox.addEventListener("change", () => {
    autoInjectEnabled = autoInjectCheckbox.checked;
    localStorage.setItem(
      "memory_engine_auto_inject",
      autoInjectEnabled ? "1" : "0"
    );
  });

  // Result / status area
  const statusDiv = document.createElement("div");
  statusDiv.style.fontSize = "10px";
  statusDiv.style.maxHeight = "120px";
  statusDiv.style.overflowY = "auto";
  statusDiv.style.borderTop = "1px solid rgba(255,255,255,0.1)";
  statusDiv.style.paddingTop = "4px";
  statusDiv.style.marginTop = "4px";
  statusDiv.style.background = "rgba(15,23,42,0.9)";
statusDiv.style.borderRadius = "4px";
statusDiv.style.padding = "4px";

  // Wiring logic
  btnLoad.onclick = async () => {
    try {
      statusDiv.textContent = "Loading snippets...";
      const projectId = getProjectId();
      const prefix = `user-${USER_ID}:snippet:`;
      const data = await memoryQuery({
        scope: "global",
        prefix,
        limit: 50,
        projectId
      });

      if (!data.records || data.records.length === 0) {
        statusDiv.textContent = "No snippets.";
        return;
      }

      const lines = data.records.map((r, idx) => {
        const proj = r.projectId || r.metadata?.project || "global";
        const v = (r.value || "").replace(/\s+/g, " ").slice(0, 200);
        return `${idx + 1}. [${proj}] ${v}`;
      });

      const block =
        "Snippets từ Memory Engine:\n" +
        lines.join("\n") +
        "\n\n(Chọn đoạn cần và chỉnh lại trước khi gửi)";
      insertTextToInput(block);

      statusDiv.textContent = `Loaded ${data.records.length} snippets. Đã inject vào input.`;
    } catch (err) {
      console.error("[MemoryExt] load error", err);
      statusDiv.textContent = "Error: " + err.message;
    }
  };

  btnSearch.onclick = async () => {
    try {
      const q = searchInput.value.trim();
      const projectId = getProjectId();
      if (!q) {
        alert("Nhập từ khóa search trước.");
        return;
      }
      statusDiv.textContent = "Searching...";

      const prefix = `user-${USER_ID}:snippet:`;
      const data = await memoryQuery({
        scope: "global",
        prefix,
        text: q,
        limit: 20,
        projectId
      });

      if (!data.records || data.records.length === 0) {
        statusDiv.textContent = "No snippets match.";
        return;
      }

      statusDiv.innerHTML = "";
      data.records.forEach((r) => {
        const item = document.createElement("div");
        item.style.marginBottom = "4px";
        item.style.cursor = "pointer";
        const proj = r.projectId || r.metadata?.project || "global";
        const v = (r.value || "").slice(0, 200);

        item.textContent = `[${proj}] ${v}`;
        item.onclick = () => {
          insertTextToInput(r.value || "");
        };

        statusDiv.appendChild(item);
      });
    } catch (err) {
      console.error("[MemoryExt] search error", err);
      statusDiv.textContent = "Error: " + err.message;
    }
  };

  btnSave.onclick = async () => {
    try {
      const projectId = getProjectId();

      const last = getLastAssistantMessage();
      if (!last || !last.text) {
        alert("Chưa tìm thấy câu trả lời nào của ChatGPT để lưu.");
        return;
      }

      const rawText = last.text;
      const short = rawText.replace(/\s+/g, " ").slice(0, 40);
      const slugBase = short.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      const slug = `${slugBase}-${Date.now()}`;
      const key = `user-${USER_ID}:snippet:${
        projectId || "global"
      }:${slug}`;

      statusDiv.textContent = "Saving snippet...";

      await memoryUpsert({
        scope: "global",
        key,
        value: rawText,
        projectId,
        conversationId: location.pathname,
        metadata: {
          project: projectId,
          source: "chatgpt",
          kind: "snippet"
        }
      });

      statusDiv.textContent = "Saved snippet ✓";
    } catch (err) {
      console.error("[MemoryExt] save error", err);
      statusDiv.textContent = "Error: " + err.message;
    }
  };

  btnRow.appendChild(btnLoad);
  btnRow.appendChild(btnSearch);

  panel.appendChild(title);
  panel.appendChild(projectLabel);
  panel.appendChild(projectInput);
  panel.appendChild(searchInput);
  panel.appendChild(btnRow);
  panel.appendChild(btnSave);
  panel.appendChild(togglesDiv);
  panel.appendChild(statusDiv);

  document.body.appendChild(panel);
  console.log("[MemoryExt] panel created v3");

  // Auto-inject context nếu bật
  autoInjectContextIfEmpty(getProjectId, statusDiv);

  // Observer auto-save nếu bật
  setupAutoSaveObserver(getProjectId, statusDiv);
}

// ========= INIT =========
(function init() {
  console.log("[MemoryExt] init v3");
  createPanel();
})();
