(() => {
  const TOKEN_KEY = "muse_team_gh_token";
  const BUS_REPO = "hvd20xx/muse-team-bus";
  const WORKFLOW_FILE = "chat-worker.yml";
  const API_BASE = `https://api.github.com/repos/${BUS_REPO}`;

  let token = localStorage.getItem(TOKEN_KEY) || "";
  let chats = [];
  let activeChatId = null;
  let currentFilter = "all";
  let searchQuery = "";
  let dlEnabled = false;
  let lastRenderSig = "";
  let pollTimer = null;
  const pendingByRoom = {};
  const blobCache = {};

  const pinOverlay = document.getElementById("pin-overlay");
  const pinForm = document.getElementById("pin-form");
  const tokenInput = document.getElementById("token-input");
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

  function fmtTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  }

  function cleanMetaText(str) {
    return (str || "").replace(/\s*·\s*/g, ", ").replace(/\s*—\s*/g, ", ");
  }

  function safeRoomFile(chatId) {
    return "rooms/" + chatId.replace(/:/g, "__") + ".json";
  }

  function hasAnyPending() {
    return Object.values(pendingByRoom).some((arr) => arr && arr.length > 0);
  }

  function avatarVariantClass(chat) {
    if (!chat) return "avatar--dm";
    if (chat.kind === "group") return "avatar--group";
    if (chat.video_capable) return "avatar--video";
    return "avatar--dm";
  }

  async function ghJson(path, opts = {}) {
    const headers = Object.assign(
      {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
      opts.headers || {}
    );
    const res = await fetch(`${API_BASE}${path}`, Object.assign({}, opts, { headers }));
    if (res.status === 401 || res.status === 403) {
      lockApp("Token tidak valid atau scope kurang (butuh repo dan workflow).");
      throw new Error("Unauthorized");
    }
    if (!res.ok) {
      throw new Error(`GitHub API HTTP ${res.status}`);
    }
    if (res.status === 204) return null;
    return res.json();
  }

  async function ghRawJson(repoPath) {
    const url = `${API_BASE}/contents/${repoPath}?ref=main&t=${Date.now()}`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github.raw",
      },
    });
    if (res.status === 401 || res.status === 403) {
      lockApp("Token tidak valid atau kedaluwarsa.");
      throw new Error("Unauthorized");
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub raw HTTP ${res.status}`);
    return res.json();
  }

  async function ghBlobUrl(repoPath) {
    if (blobCache[repoPath]) return blobCache[repoPath];
    const url = `${API_BASE}/contents/${repoPath}?ref=main`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github.raw",
      },
    });
    if (!res.ok) throw new Error(`Media HTTP ${res.status}`);
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    blobCache[repoPath] = objUrl;
    return objUrl;
  }

  function lockApp(errMsg = "") {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    token = "";
    localStorage.removeItem(TOKEN_KEY);
    appEl.classList.add("hidden");
    pinOverlay.classList.remove("hidden");
    pinError.textContent = errMsg;
    tokenInput.value = "";
    tokenInput.focus();
  }

  function setDl(val) {
    dlEnabled = Boolean(val);
    btnDl.classList.toggle("on", dlEnabled);
    btnDl.setAttribute("aria-pressed", dlEnabled ? "true" : "false");
  }

  function isRoomPending(chatId) {
    return (pendingByRoom[chatId] || []).length > 0;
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
      const row = document.createElement("button");
      row.type = "button";
      row.className = "chat-row" + (c.id === activeChatId ? " active" : "");

      const av = document.createElement("div");
      av.className = `avatar ${avatarVariantClass(c)}`;
      av.setAttribute("aria-hidden", "true");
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

      const pending = isRoomPending(c.id);
      const sub = document.createElement("div");
      sub.className = "row-sub" + (pending ? " typing-text" : "");
      if (pending) {
        sub.textContent = "Cloud worker sedang memproses...";
      } else if (c.kind === "group" && c.last_sender && c.last_message) {
        sub.textContent = `${c.last_sender}: ${c.last_message}`;
      } else {
        sub.textContent = cleanMetaText(c.last_message || c.subtitle || "");
      }

      main.appendChild(top);
      main.appendChild(sub);
      row.appendChild(av);
      row.appendChild(main);
      row.addEventListener("click", () => openChat(c.id));
      chatItemsEl.appendChild(row);
    }
  }

  function updateRoomHeader(chat) {
    if (!chat) return;
    roomAvatar.className = `avatar ${avatarVariantClass(chat)}`;
    roomAvatar.textContent = chat.avatar_text || chat.title.slice(0, 2).toUpperCase();
    roomTitle.textContent = chat.title;
    if (isRoomPending(chat.id)) {
      roomSub.textContent = "Cloud worker memproses (~15-35s)...";
      roomSub.className = "room-sub typing";
    } else {
      roomSub.textContent = cleanMetaText(chat.subtitle || "");
      roomSub.className = "room-sub";
    }
  }

  function reconcilePending(chatId, serverMsgs) {
    const pendings = pendingByRoom[chatId] || [];
    if (pendings.length === 0) return [];
    const remaining = [];
    for (const pm of pendings) {
      const idx = serverMsgs.findIndex((sm) => sm.id === pm.id);
      if (idx === -1) {
        remaining.push(pm);
      } else {
        const hasReplyAfter = serverMsgs.slice(idx + 1).some((sm) => sm.sender !== "owner");
        if (!hasReplyAfter) {
          remaining.push(Object.assign({}, pm, { _syncedOwner: true }));
        }
      }
    }
    pendingByRoom[chatId] = remaining;
    return remaining.filter((pm) => !pm._syncedOwner);
  }

  function renderMessages(chat, serverMsgs) {
    const unsynced = reconcilePending(chat.id, serverMsgs);
    const messages = serverMsgs.concat(unsynced);
    updateRoomHeader(chat);

    const sig = `${chat.id}|${messages.length}|${messages.map((m) => m.id).join(",")}|${isRoomPending(chat.id)}`;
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
        : `Chat personal 24/7 dengan ${chat.title} (${chat.role}).`;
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
        const nameSpan = document.createElement("span");
        nameSpan.className = "msg-sender-name";
        nameSpan.textContent = m.sender;
        senderEl.appendChild(nameSpan);

        if (m.role || m.pod) {
          const roleSpan = document.createElement("span");
          roleSpan.className = "msg-sender-role";
          roleSpan.textContent = m.role || m.pod;
          senderEl.appendChild(roleSpan);
        }
        bubble.appendChild(senderEl);
      }

      const body = document.createElement("div");
      body.textContent = m.text || "";
      bubble.appendChild(body);

      for (const att of m.attachments || []) {
        const box = document.createElement("div");
        box.className = "att-box";
        const repoPath = att.repo_path || "";
        const statusLink = document.createElement("a");
        statusLink.className = "att-link";
        statusLink.textContent = `Memuat ${att.name}...`;
        box.appendChild(statusLink);
        bubble.appendChild(box);

        if (repoPath) {
          ghBlobUrl(repoPath)
            .then((blobUrl) => {
              box.innerHTML = "";
              if (att.kind === "video") {
                const vid = document.createElement("video");
                vid.controls = true;
                vid.playsInline = true;
                vid.preload = "metadata";
                vid.src = blobUrl;
                box.appendChild(vid);
              } else if (att.kind === "image") {
                const img = document.createElement("img");
                img.src = blobUrl;
                img.alt = att.name;
                box.appendChild(img);
              }
              const dl = document.createElement("a");
              dl.className = "att-link";
              dl.href = blobUrl;
              dl.download = att.name;
              dl.textContent = `Unduh ${att.name}`;
              box.appendChild(dl);
            })
            .catch(() => {
              statusLink.textContent = `Gagal memuat ${att.name}`;
            });
        }
      }

      const meta = document.createElement("div");
      meta.className = "msg-meta";
      const t = fmtTime(m.created_at);
      if (m.direction === "out") {
        meta.textContent = t ? `${t} ${m._pending ? "Mengirim" : "Terkirim"}` : (m._pending ? "Mengirim" : "Terkirim");
      } else {
        meta.textContent = t;
      }
      bubble.appendChild(meta);
      messagesWrap.appendChild(bubble);
    }

    if (nearBottom || messages.length <= 15) {
      messagesWrap.scrollTop = messagesWrap.scrollHeight;
    }
  }

  async function refreshBootstrap() {
    const data = await ghRawJson("rooms/index.json");
    if (!data) return;
    chats = data.chats || [];
    onlineEl.textContent = `${data.online_count || 0} agen aktif`;
    if (!activeChatId && chats.length > 0 && window.innerWidth >= 768) {
      activeChatId = chats[0].id;
    }
    renderChatList();
  }

  async function refreshActiveRoom() {
    if (!activeChatId) return;
    const chat = chats.find((c) => c.id === activeChatId);
    const data = await ghRawJson(safeRoomFile(activeChatId));
    const serverMsgs = (data && data.messages) || [];
    if (chat) {
      renderMessages(chat, serverMsgs);
      renderChatList();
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

  function scheduleNextPoll() {
    if (pollTimer) clearTimeout(pollTimer);
    const delay = hasAnyPending() ? 4000 : 12000;
    pollTimer = setTimeout(async () => {
      try {
        await refreshBootstrap();
        await refreshActiveRoom();
      } catch {}
      scheduleNextPoll();
    }, delay);
  }

  async function enterApp() {
    pinOverlay.classList.add("hidden");
    appEl.classList.remove("hidden");
    await refreshBootstrap();
    if (activeChatId) {
      await refreshActiveRoom();
    }
    scheduleNextPoll();
  }

  pinForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    pinError.textContent = "";
    const candidate = tokenInput.value.trim();
    if (!candidate) return;
    token = candidate;
    try {
      await ghJson("");
      localStorage.setItem(TOKEN_KEY, token);
      await enterApp();
    } catch {
      token = "";
      pinError.textContent = "Token ditolak atau belum punya akses repo hvd20xx/muse-team-bus.";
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
    lastRenderSig = "";
    try {
      await refreshBootstrap();
      await refreshActiveRoom();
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

    const targetRoom = activeChatId;
    const msgId = `owner_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
    const optimistic = {
      id: msgId,
      sender: "owner",
      direction: "out",
      pod: "owner",
      text,
      created_at: new Date().toISOString(),
      attachments: [],
      _pending: true,
    };
    pendingByRoom[targetRoom] = (pendingByRoom[targetRoom] || []).concat([optimistic]);
    lastRenderSig = "";
    await refreshActiveRoom();
    renderChatList();
    messagesWrap.scrollTop = messagesWrap.scrollHeight;

    try {
      await ghJson(`/actions/workflows/${WORKFLOW_FILE}/dispatches`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ref: "main",
          inputs: {
            chat_id: targetRoom,
            text,
            download: dlEnabled ? "true" : "false",
            msg_id: msgId,
          },
        }),
      });
      scheduleNextPoll();
    } catch (err) {
      pendingByRoom[targetRoom] = (pendingByRoom[targetRoom] || []).filter((m) => m.id !== msgId);
      const chat = chats.find((c) => c.id === targetRoom);
      if (chat) {
        renderMessages(chat, [
          {
            id: `err_${Date.now()}`,
            sender: "system",
            direction: "in",
            text: `Gagal memicu workflow cloud: ${err.message}`,
            created_at: new Date().toISOString(),
            attachments: [],
          },
        ]);
      }
    }
  });

  if (token) {
    enterApp().catch(() => lockApp(""));
  } else {
    tokenInput.focus();
  }
})();
