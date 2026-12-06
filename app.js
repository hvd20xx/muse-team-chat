(() => {
  const PIN_KEY = "muse_team_remote_pin";
  const URL_KEY = "muse_team_remote_url";
  const DEFAULT_REMOTE_URL = "https://raises-tips-scale-sat.trycloudflare.com";

  function resolveInitialUrl() {
    const params = new URLSearchParams(window.location.search);
    const qServer = (params.get("server") || "").trim();
    if (qServer) {
      const clean = qServer.replace(/\/+$/, "");
      localStorage.setItem(URL_KEY, clean);
      return clean;
    }
    const saved = localStorage.getItem(URL_KEY);
    if (saved !== null) return saved.replace(/\/+$/, "");
    if (window.location.hostname.endsWith("github.io")) {
      return DEFAULT_REMOTE_URL;
    }
    return "";
  }

  let apiBase = resolveInitialUrl();
  let pin = localStorage.getItem(PIN_KEY) || "";
  let chats = [];
  let handleColors = {};
  let activeChatId = null;
  let currentFilter = "all";
  let searchQuery = "";
  let dlEnabled = false;
  let lastRenderSig = "";
  let pollTimer = null;

  const pinOverlay = document.getElementById("pin-overlay");
  const pinForm = document.getElementById("pin-form");
  const serverUrlInput = document.getElementById("server-url-input");
  const pinInput = document.getElementById("pin-input");
  const pinError = document.getElementById("pin-error");
  const appEl = document.getElementById("app");
  const onlineEl = document.getElementById("online-status");
  const chatItemsEl = document.getElementById("chat-items");
  const searchInput = document.getElementById("search-input");
  const filterBar = document.getElementById("filter-bar");
  const btnSync = document.getElementById("btn-sync");
  const btnLock = document.getElementById("btn-lock");
  const btnBack = document.getElementById("btn-back");
  const roomAvatar = document.getElementById("room-avatar");
  const roomTitle = document.getElementById("room-title");
  const roomSub = document.getElementById("room-sub");
  const messagesWrap = document.getElementById("messages-wrap");
  const composer = document.getElementById("composer");
  const msgInput = document.getElementById("msg-input");
  const btnDl = document.getElementById("btn-dl");

  serverUrlInput.value = apiBase;

  function apiUrl(path) {
    return apiBase ? `${apiBase}${path}` : path;
  }

  function fmtTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  }

  async function api(path, opts = {}) {
    const headers = Object.assign({ "X-Team-Pin": pin }, opts.headers || {});
    const res = await fetch(apiUrl(path), Object.assign({}, opts, { headers }));
    if (res.status === 401) {
      lockApp("PIN tidak valid atau kedaluwarsa.");
      throw new Error("Unauthorized");
    }
    return res.json();
  }

  function lockApp(errMsg = "") {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    pin = "";
    localStorage.removeItem(PIN_KEY);
    appEl.classList.add("hidden");
    pinOverlay.classList.remove("hidden");
    serverUrlInput.value = apiBase;
    pinError.textContent = errMsg;
    pinInput.value = "";
    pinInput.focus();
  }

  function setDl(val) {
    dlEnabled = Boolean(val);
    btnDl.classList.toggle("on", dlEnabled);
  }

  function renderChatList() {
    const q = searchQuery.trim().toLowerCase();
    const filtered = chats.filter((c) => {
      if (currentFilter === "groups" && c.kind !== "group") return false;
      if (currentFilter !== "all" && currentFilter !== "groups" && c.pod !== currentFilter) return false;
      if (!q) return true;
      return c.title.toLowerCase().includes(q) || (c.subtitle || "").toLowerCase().includes(q);
    });

    chatItemsEl.innerHTML = "";
    for (const c of filtered) {
      const row = document.createElement("div");
      row.className = "chat-row" + (c.id === activeChatId ? " active" : "");

      const av = document.createElement("div");
      av.className = "avatar";
      av.style.background = c.avatar_color || "#00a884";
      av.textContent = c.avatar_text || c.title.slice(0, 2).toUpperCase();

      const main = document.createElement("div");
      main.className = "row-main";

      const top = document.createElement("div");
      top.className = "row-top";

      const title = document.createElement("div");
      title.className = "row-title";
      title.textContent = c.title;

      const tm = document.createElement("div");
      tm.className = "row-time";
      tm.textContent = fmtTime(c.last_time);

      top.appendChild(title);
      top.appendChild(tm);

      const sub = document.createElement("div");
      const hasTyping = (c.typing || []).length > 0;
      sub.className = "row-sub" + (hasTyping ? " typing-text" : "");
      if (hasTyping) {
        sub.textContent = `${c.typing.join(", ")} typing...`;
      } else if (c.kind === "group" && c.last_sender && c.last_message) {
        sub.textContent = `${c.last_sender}: ${c.last_message}`;
      } else {
        sub.textContent = c.last_message || c.subtitle || "";
      }

      main.appendChild(top);
      main.appendChild(sub);
      row.appendChild(av);
      row.appendChild(main);
      row.addEventListener("click", () => openChat(c.id));
      chatItemsEl.appendChild(row);
    }
  }

  function updateRoomHeader(chat, typing) {
    if (!chat) return;
    roomAvatar.textContent = chat.avatar_text || chat.title.slice(0, 2).toUpperCase();
    roomAvatar.style.background = chat.avatar_color || "#00a884";
    roomTitle.textContent = chat.title;
    const tList = typing && typing.length ? typing : chat.typing || [];
    if (tList.length > 0) {
      roomSub.textContent = `${tList.join(", ")} sedang mengetik...`;
      roomSub.className = "room-sub typing";
    } else {
      roomSub.textContent = chat.subtitle || "";
      roomSub.className = "room-sub";
    }
  }

  function renderMessages(chat, messages, typing) {
    updateRoomHeader(chat, typing);
    const sig = `${chat.id}|${messages.length}|${messages.map((m) => m.id).join(",")}`;
    if (sig === lastRenderSig) return;
    lastRenderSig = sig;

    const nearBottom =
      messagesWrap.scrollHeight - messagesWrap.scrollTop - messagesWrap.clientHeight < 120;

    messagesWrap.innerHTML = "";
    if (messages.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = chat.kind === "group"
        ? `Belum ada pesan di ${chat.title}. Kirim instruksi pertama di bawah.`
        : `Chat personal dengan ${chat.title} (${chat.role}).`;
      messagesWrap.appendChild(empty);
      return;
    }

    for (const m of messages) {
      const bubble = document.createElement("div");
      const isSys = m.sender === "system";
      bubble.className = "msg " + (isSys ? "sys" : (m.direction === "out" ? "out" : "in"));

      if (chat.kind === "group" && m.direction === "in" && !isSys) {
        const senderEl = document.createElement("div");
        senderEl.className = "msg-sender";
        senderEl.style.color = handleColors[m.sender] || "#25d366";
        senderEl.textContent = m.pod ? `${m.sender} · ${m.role || m.pod}` : m.sender;
        bubble.appendChild(senderEl);
      }

      const body = document.createElement("div");
      body.textContent = m.text || "";
      bubble.appendChild(body);

      for (const att of m.attachments || []) {
        const box = document.createElement("div");
        box.className = "att-box";
        const mediaUrl = apiUrl(`${att.url}?pin=${encodeURIComponent(pin)}`);
        if (att.kind === "video") {
          const vid = document.createElement("video");
          vid.controls = true;
          vid.playsInline = true;
          vid.preload = "metadata";
          vid.src = mediaUrl;
          box.appendChild(vid);
        } else if (att.kind === "image") {
          const img = document.createElement("img");
          img.src = mediaUrl;
          img.alt = att.name;
          img.loading = "lazy";
          box.appendChild(img);
        }
        const link = document.createElement("a");
        link.className = "att-link";
        link.href = mediaUrl;
        link.download = att.name;
        link.target = "_blank";
        link.textContent = `Download ${att.name}`;
        box.appendChild(link);
        bubble.appendChild(box);
      }

      const meta = document.createElement("div");
      meta.className = "msg-meta";
      meta.textContent = fmtTime(m.created_at) + (m.direction === "out" ? " ✓✓" : "");
      bubble.appendChild(meta);
      messagesWrap.appendChild(bubble);
    }

    if (nearBottom || messages.length <= 15) {
      messagesWrap.scrollTop = messagesWrap.scrollHeight;
    }
  }

  async function refreshBootstrap() {
    const data = await api("/api/bootstrap");
    chats = data.chats || [];
    handleColors = data.handle_colors || {};
    onlineEl.textContent = `${data.online_count || 0} agen aktif · Opsi B`;
    if (!activeChatId && chats.length > 0 && window.innerWidth >= 768) {
      activeChatId = chats[0].id;
    }
    renderChatList();
  }

  async function refreshActiveRoom() {
    if (!activeChatId) return;
    const chat = chats.find((c) => c.id === activeChatId);
    const res = await api(`/api/messages?chat_id=${encodeURIComponent(activeChatId)}`);
    if (chat) {
      renderMessages(chat, res.messages || [], res.typing || []);
    }
  }

  async function openChat(chatId) {
    activeChatId = chatId;
    lastRenderSig = "";
    appEl.classList.add("in-room");
    const chat = chats.find((c) => c.id === chatId);
    setDl(chat && chat.video_capable && chat.kind === "dm");
    renderChatList();
    await refreshActiveRoom();
    messagesWrap.scrollTop = messagesWrap.scrollHeight;
  }

  async function enterApp() {
    pinOverlay.classList.add("hidden");
    appEl.classList.remove("hidden");
    await refreshBootstrap();
    if (activeChatId) {
      await refreshActiveRoom();
    }
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      try {
        await refreshBootstrap();
        await refreshActiveRoom();
      } catch {}
    }, 2500);
  }

  pinForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    pinError.textContent = "";
    apiBase = serverUrlInput.value.trim().replace(/\/+$/, "");
    localStorage.setItem(URL_KEY, apiBase);
    const candidate = pinInput.value.trim();
    try {
      const res = await fetch(apiUrl("/api/auth"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: candidate }),
      });
      if (!res.ok) {
        pinError.textContent = "PIN salah. Coba lagi.";
        return;
      }
      pin = candidate;
      localStorage.setItem(PIN_KEY, pin);
      await enterApp();
    } catch {
      pinError.textContent = "Server tidak terjangkau. Cek Server URL / pastikan laptop & tunnel hidup.";
    }
  });

  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value;
    renderChatList();
  });

  filterBar.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".chip");
    if (!btn) return;
    currentFilter = btn.dataset.filter;
    for (const el of filterBar.querySelectorAll(".chip")) {
      el.classList.toggle("active", el === btn);
    }
    renderChatList();
  });

  btnBack.addEventListener("click", () => {
    appEl.classList.remove("in-room");
    activeChatId = null;
    lastRenderSig = "";
    renderChatList();
  });

  btnDl.addEventListener("click", () => setDl(!dlEnabled));
  btnLock.addEventListener("click", () => lockApp(""));

  btnSync.addEventListener("click", async () => {
    try {
      await api("/api/sync-bus", { method: "POST" });
      await refreshBootstrap();
      if (activeChatId === "group:all") {
        lastRenderSig = "";
        await refreshActiveRoom();
      }
    } catch {}
  });

  msgInput.addEventListener("input", () => {
    msgInput.style.height = "auto";
    msgInput.style.height = Math.min(msgInput.scrollHeight, 120) + "px";
  });

  msgInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && window.innerWidth >= 768) {
      ev.preventDefault();
      composer.requestSubmit();
    }
  });

  composer.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!activeChatId) return;
    const text = msgInput.value.trim();
    if (!text) return;
    msgInput.value = "";
    msgInput.style.height = "auto";
    try {
      await api("/api/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: activeChatId, text, download: dlEnabled }),
      });
      await refreshBootstrap();
      await refreshActiveRoom();
      messagesWrap.scrollTop = messagesWrap.scrollHeight;
    } catch {}
  });

  if (pin) {
    enterApp().catch(() => lockApp(""));
  } else {
    pinInput.focus();
  }
})();
