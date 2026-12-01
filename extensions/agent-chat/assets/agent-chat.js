/*
 * Storefront chat bubble for the shopping assistant.
 *
 * Talks to the app through the app proxy (POST /apps/agent/chat), which
 * Shopify signs before forwarding. App proxies strip cookies, so the
 * anonymous session ID and the recent conversation live in sessionStorage
 * and are sent with each message.
 *
 * All text from the server is rendered with textContent (never innerHTML).
 */
(function () {
  "use strict";

  var root = document.getElementById("agent-chat-root");
  if (!root || root.dataset.ready === "true") return;
  root.dataset.ready = "true";

  var STORAGE_KEY = "agent-chat:v1";
  var MAX_HISTORY = 10;
  var d = root.dataset;

  // --- State (sessionStorage may be unavailable; work without it) ----------

  function loadState() {
    try {
      var raw = window.sessionStorage.getItem(STORAGE_KEY);
      var parsed = raw ? JSON.parse(raw) : null;
      if (parsed && Array.isArray(parsed.messages)) return parsed;
    } catch (e) {
      /* ignore */
    }
    return { sessionId: null, messages: [], open: false };
  }

  function saveState() {
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      /* ignore */
    }
  }

  var state = loadState();

  // --- DOM helpers ----------------------------------------------------------

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function safeUrl(value) {
    try {
      var url = new URL(value, window.location.origin);
      return url.protocol === "https:" || url.protocol === "http:"
        ? url.href
        : null;
    } catch (e) {
      return null;
    }
  }

  // --- Build the widget -----------------------------------------------------

  var toggle = el("button", "agent-chat__toggle");
  toggle.type = "button";
  toggle.setAttribute("aria-label", d.openLabel || "Open chat");
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-controls", "agent-chat-panel");
  toggle.innerHTML =
    '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><path fill="currentColor" d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2z"/></svg>';

  var panel = el("section", "agent-chat__panel");
  panel.id = "agent-chat-panel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", d.title || "Shopping assistant");
  panel.hidden = true;

  var header = el("header", "agent-chat__header");
  header.appendChild(el("h2", "agent-chat__title", d.title || "Assistant"));
  var close = el("button", "agent-chat__close", "×");
  close.type = "button";
  close.setAttribute("aria-label", d.closeLabel || "Close chat");
  header.appendChild(close);

  var log = el("div", "agent-chat__log");
  log.setAttribute("aria-live", "polite");

  var status = el("p", "agent-chat__status");
  status.hidden = true;

  var form = el("form", "agent-chat__form");
  var input = el("input", "agent-chat__input");
  input.type = "text";
  input.maxLength = 4000;
  input.autocomplete = "off";
  input.placeholder = d.placeholder || "";
  input.setAttribute("aria-label", d.placeholder || "Message");
  var send = el("button", "agent-chat__send", d.sendLabel || "Send");
  send.type = "submit";
  form.appendChild(input);
  form.appendChild(send);

  panel.appendChild(header);
  panel.appendChild(log);
  panel.appendChild(status);
  panel.appendChild(form);
  root.appendChild(panel);
  root.appendChild(toggle);

  // --- Rendering ------------------------------------------------------------

  function renderProducts(products) {
    var list = el("ul", "agent-chat__products");
    products.forEach(function (product) {
      var href = safeUrl(product.url);
      var item = el("li", "agent-chat__product");
      var link = el("a", "agent-chat__product-link");
      if (href) link.href = href;
      var imageUrl = product.imageUrl && safeUrl(product.imageUrl);
      if (imageUrl) {
        var img = el("img", "agent-chat__product-image");
        img.src = imageUrl;
        img.alt = product.imageAlt || "";
        img.loading = "lazy";
        img.width = 64;
        img.height = 64;
        link.appendChild(img);
      }
      var info = el("span", "agent-chat__product-info");
      info.appendChild(el("span", "agent-chat__product-title", product.title));
      var price = product.priceMin ? product.priceMin.formatted : "";
      if (!product.available) {
        price = (price ? price + " · " : "") + (d.soldOutLabel || "Sold out");
      }
      info.appendChild(el("span", "agent-chat__product-price", price));
      link.appendChild(info);
      item.appendChild(link);
      list.appendChild(item);
    });
    return list;
  }

  function renderMessage(message) {
    var bubble = el(
      "div",
      "agent-chat__message agent-chat__message--" + message.role,
    );
    bubble.appendChild(el("p", "agent-chat__text", message.content));
    if (message.products && message.products.length) {
      bubble.appendChild(renderProducts(message.products));
    }
    log.appendChild(bubble);
    log.scrollTop = log.scrollHeight;
  }

  function renderAll() {
    log.textContent = "";
    if (d.greeting) {
      renderMessage({ role: "assistant", content: d.greeting });
    }
    state.messages.forEach(renderMessage);
  }

  function setOpen(open) {
    state.open = open;
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute(
      "aria-label",
      open ? d.closeLabel || "Close chat" : d.openLabel || "Open chat",
    );
    saveState();
    if (open) input.focus();
  }

  function setBusy(busy, text) {
    input.disabled = busy;
    send.disabled = busy;
    status.hidden = !text;
    status.textContent = text || "";
  }

  // --- Sending --------------------------------------------------------------

  function historyForRequest() {
    return state.messages.slice(-MAX_HISTORY).map(function (m) {
      return { role: m.role, content: String(m.content).slice(0, 4000) };
    });
  }

  function sendMessage(text) {
    var history = historyForRequest();
    var userMessage = { role: "user", content: text };
    state.messages.push(userMessage);
    renderMessage(userMessage);
    saveState();
    setBusy(true, d.thinkingLabel || "…");

    var body = { message: text, history: history };
    if (state.sessionId) body.sessionId = state.sessionId;

    fetch(d.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    })
      .then(function (response) {
        return response
          .json()
          .catch(function () {
            return null;
          })
          .then(function (data) {
            if (!response.ok || !data || data.status !== "ok") {
              var message =
                data && data.error && data.error.message
                  ? data.error.message
                  : d.errorLabel;
              throw new Error(message || "Error");
            }
            return data;
          });
      })
      .then(function (data) {
        state.sessionId = data.sessionId || state.sessionId;
        var reply = {
          role: "assistant",
          content: data.message,
          products: Array.isArray(data.products) ? data.products : [],
        };
        state.messages.push(reply);
        state.messages = state.messages.slice(-30);
        saveState();
        renderMessage(reply);
        setBusy(false);
      })
      .catch(function (error) {
        setBusy(false);
        renderMessage({
          role: "assistant",
          content: (error && error.message) || d.errorLabel || "Error",
        });
      })
      .then(function () {
        input.focus();
      });
  }

  // --- Events ---------------------------------------------------------------

  toggle.addEventListener("click", function () {
    setOpen(panel.hidden);
  });
  close.addEventListener("click", function () {
    setOpen(false);
    toggle.focus();
  });
  panel.addEventListener("keydown", function (event) {
    if (event.key === "Escape") {
      setOpen(false);
      toggle.focus();
    }
  });
  form.addEventListener("submit", function (event) {
    event.preventDefault();
    var text = input.value.trim();
    if (!text || input.disabled) return;
    input.value = "";
    sendMessage(text);
  });

  renderAll();
  if (state.open) setOpen(true);
})();
