/*
 * Storefront chat bubble for the shopping assistant.
 *
 * Talks to the app through the app proxy (POST /apps/agent/chat,
 * /apps/agent/cart and /apps/agent/checkout), which Shopify signs before forwarding. App proxies
 * strip cookies, so the anonymous session ID, the recent conversation and
 * the cart live in sessionStorage and are sent with each request.
 *
 * The cart is a UCP cart on the store. "Checkout" opens the checkout step
 * (agent-checkout.js, loaded on demand), which prepares the store's checkout
 * and then opens the store's own checkout page to pay. Without it, the
 * link goes straight to the store's checkout. No payment happens here.
 *
 * All text from the server is rendered with textContent (never innerHTML).
 *
 * This is the readable source. After editing, run `npm run build:widget` to
 * write the minified extensions/agent-chat/assets/agent-chat.js that Shopify
 * serves (Theme Check limits app block JavaScript to 10 KB).
 */
(function () {
  "use strict";

  var root = document.getElementById("agent-chat-root");
  if (!root || root.dataset.ready === "true") return;
  root.dataset.ready = "true";

  var STORAGE_KEY = "agent-chat:v1";
  var MAX_QUANTITY = 10;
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
    return { sessionId: null, messages: [], open: false, cart: null };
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

  var cartBox = el("div", "agent-chat__cart");
  cartBox.hidden = true;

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
  panel.appendChild(cartBox);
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
      var buy = renderBuyControls(product);
      if (buy) item.appendChild(buy);
      list.appendChild(item);
    });
    return list;
  }

  function renderBuyControls(product) {
    var variants = (product.variants || []).filter(function (v) {
      return v && v.available && typeof v.id === "string";
    });
    if (!product.available || variants.length === 0) return null;

    var row = el("div", "agent-chat__buy");
    var select = null;
    if (variants.length > 1) {
      select = el("select", "agent-chat__variant");
      select.setAttribute(
        "aria-label",
        (d.variantLabel || "Option") + ": " + product.title,
      );
      variants.forEach(function (v) {
        var option = el(
          "option",
          null,
          v.title + (v.price ? " · " + v.price.formatted : ""),
        );
        option.value = v.id;
        select.appendChild(option);
      });
      row.appendChild(select);
    }
    var add = el("button", "agent-chat__add", d.addLabel || "Add to cart");
    add.type = "button";
    add.addEventListener("click", function () {
      cartRequest(
        {
          action: "add",
          variantId: select ? select.value : variants[0].id,
          quantity: 1,
        },
        add,
      );
    });
    row.appendChild(add);
    return row;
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
    if (!text && cartBusy) text = d.updatingCartLabel || "…";
    status.hidden = !text;
    status.textContent = text || "";
  }

  // --- Cart -----------------------------------------------------------------

  function setCart(cart) {
    state.cart = cart && cart.id ? cart : null;
    saveState();
    renderCart();
  }

  function renderCart() {
    var cart = state.cart;
    cartBox.textContent = "";
    if (!cart || !cart.lines || cart.lines.length === 0) {
      cartBox.hidden = !(cart && cart.warnings && cart.warnings.length);
      if (!cartBox.hidden) renderCartWarnings(cart);
      return;
    }
    cartBox.hidden = false;

    var details = el("details", "agent-chat__cart-details");
    if (state.cartOpen) details.open = true;
    details.addEventListener("toggle", function () {
      state.cartOpen = details.open;
      saveState();
    });
    var summary = el(
      "summary",
      "agent-chat__cart-summary",
      (d.cartLabel || "Cart") +
        " · " +
        cart.itemCount +
        " · " +
        (cart.total ? cart.total.formatted : ""),
    );
    details.appendChild(summary);

    var lines = el("ul", "agent-chat__cart-lines");
    cart.lines.forEach(function (line) {
      var item = el("li", "agent-chat__cart-line");
      item.appendChild(el("span", "agent-chat__cart-title", line.title));
      var controls = el("span", "agent-chat__cart-controls");
      var minus = el("button", "agent-chat__qty", "−");
      minus.type = "button";
      minus.setAttribute(
        "aria-label",
        (d.decreaseLabel || "Decrease") + ": " + line.title,
      );
      minus.addEventListener("click", function () {
        updateLine(line, line.quantity - 1, minus);
      });
      var qty = el("span", "agent-chat__qty-value", String(line.quantity));
      var plus = el("button", "agent-chat__qty", "+");
      plus.type = "button";
      plus.disabled = line.quantity >= MAX_QUANTITY;
      plus.setAttribute(
        "aria-label",
        (d.increaseLabel || "Increase") + ": " + line.title,
      );
      plus.addEventListener("click", function () {
        updateLine(line, line.quantity + 1, plus);
      });
      var remove = el("button", "agent-chat__remove", "×");
      remove.type = "button";
      remove.setAttribute(
        "aria-label",
        (d.removeLabel || "Remove") + ": " + line.title,
      );
      remove.addEventListener("click", function () {
        updateLine(line, 0, remove);
      });
      controls.appendChild(minus);
      controls.appendChild(qty);
      controls.appendChild(plus);
      controls.appendChild(remove);
      item.appendChild(controls);
      item.appendChild(
        el(
          "span",
          "agent-chat__cart-price",
          line.total ? line.total.formatted : "",
        ),
      );
      lines.appendChild(item);
    });
    details.appendChild(lines);
    cartBox.appendChild(details);
    renderCartWarnings(cart);

    var href = cart.checkoutUrl && safeUrl(cart.checkoutUrl);
    if (href) {
      var checkout = el(
        "a",
        "agent-chat__checkout",
        d.checkoutLabel || "Checkout",
      );
      checkout.href = href;
      // With the checkout step available, the link opens it instead; the
      // plain link still works if the step can't load.
      if (d.checkoutEndpoint && d.checkoutScript) {
        checkout.addEventListener("click", function (event) {
          event.preventDefault();
          openCheckout(href);
        });
      }
      cartBox.appendChild(checkout);
    }
  }

  // --- Checkout step (loaded on demand: agent-checkout.js) -----------------

  var checkoutScript = null;

  function openCheckout(fallbackHref) {
    if (!checkoutScript) {
      checkoutScript = new Promise(function (resolve, reject) {
        if (window.AgentChatCheckout) return resolve();
        var script = document.createElement("script");
        script.src = d.checkoutScript;
        script.async = true;
        script.onload = resolve;
        script.onerror = reject;
        document.head.appendChild(script);
      });
    }
    checkoutScript
      .then(function () {
        window.AgentChatCheckout.open({
          panel: panel,
          hide: [cartBox, log, status, form],
          labels: checkoutLabels(),
          endpoint: d.checkoutEndpoint,
          cart: function () {
            return state.cart;
          },
          postJson: postJson,
          el: el,
          safeUrl: safeUrl,
          onCartGone: function (message) {
            setCart(null);
            renderMessage({ role: "assistant", content: message });
          },
        });
      })
      .catch(function () {
        window.location.assign(fallbackHref);
      });
  }

  function checkoutLabels() {
    try {
      var node = document.getElementById("agent-checkout-labels");
      return node ? JSON.parse(node.textContent) : {};
    } catch (e) {
      return {};
    }
  }

  function renderCartWarnings(cart) {
    (cart.warnings || []).forEach(function (text) {
      cartBox.appendChild(el("p", "agent-chat__cart-warning", text));
    });
  }

  function updateLine(line, quantity, button) {
    if (!state.cart) return;
    cartRequest(
      {
        action: "update",
        cartId: state.cart.id,
        lineId: line.id,
        quantity: Math.max(0, Math.min(quantity, MAX_QUANTITY)),
      },
      button,
    );
  }

  var cartBusy = false;

  function cartRequest(body, button) {
    if (cartBusy || !d.cartEndpoint) return;
    if (body.action === "add" && state.cart) body.cartId = state.cart.id;
    cartBusy = true;
    if (button) button.disabled = true;
    setBusy(input.disabled, d.updatingCartLabel || "…");

    postJson(d.cartEndpoint, body)
      .then(function (data) {
        setCart(data.cart);
        if (body.action === "add") {
          state.cartOpen = true;
          renderCart();
        }
      })
      .catch(function (error) {
        if (error && error.code === "cart_not_found") setCart(null);
        renderMessage({
          role: "assistant",
          content: (error && error.message) || d.errorLabel || "Error",
        });
      })
      .then(function () {
        cartBusy = false;
        if (button) button.disabled = false;
        setBusy(input.disabled, input.disabled ? d.thinkingLabel || "…" : "");
      });
  }

  /** POSTs JSON; resolves with the body when status is "ok", else rejects with {message, code}. */
  function postJson(url, body) {
    return fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    }).then(function (response) {
      return response
        .json()
        .catch(function () {
          return null;
        })
        .then(function (data) {
          if (!response.ok || !data || data.status !== "ok") {
            // Shopify's app proxy doesn't pass our body through on some
            // errors (e.g. 503 when the store rate limits us), so fall back
            // to a message based on the status code.
            var busy = [429, 502, 503, 504].indexOf(response.status) >= 0;
            var error = new Error(
              data && data.error && data.error.message
                ? data.error.message
                : busy
                  ? d.busyLabel || d.errorLabel || "Error"
                  : d.errorLabel || "Error",
            );
            error.code = data && data.error ? data.error.code : undefined;
            throw error;
          }
          return data;
        });
    });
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
    if (state.cart) body.cartId = state.cart.id;

    postJson(d.endpoint, body)
      .then(function (data) {
        state.sessionId = data.sessionId || state.sessionId;
        // `cart` is only present when the assistant read or changed it.
        if (data.cart !== undefined) {
          state.cart = data.cart && data.cart.id ? data.cart : null;
          if (state.cart) state.cartOpen = true;
          renderCart();
        }
        var reply = {
          role: "assistant",
          content: data.message,
          products: Array.isArray(data.products) ? data.products : [],
        };
        state.messages.push(reply);
        state.messages = state.messages.slice(-30);
        saveState();
        renderMessage(reply);
        // The shopper asked to check out: go to the store's checkout page.
        // The server only sends the cart's verified checkout link.
        var checkoutHref = data.checkoutUrl && safeUrl(data.checkoutUrl);
        if (checkoutHref && checkoutHref.indexOf("https:") === 0) {
          setBusy(true, d.redirectingLabel || "…");
          window.setTimeout(function () {
            window.location.assign(checkoutHref);
          }, 600);
          return;
        }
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
  renderCart();
  if (state.open) setOpen(true);
  // Refresh the saved cart once per page load (it may have changed or expired).
  if (state.cart && d.cartEndpoint) {
    postJson(d.cartEndpoint, { action: "get", cartId: state.cart.id })
      .then(function (data) {
        setCart(data.cart);
      })
      .catch(function (error) {
        if (error && error.code === "cart_not_found") setCart(null);
      });
  }
})();
