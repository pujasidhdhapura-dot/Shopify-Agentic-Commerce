/*
 * Checkout step for the storefront chat widget (Phase 4). Loaded by
 * agent-chat.js only when the shopper presses "Checkout".
 *
 * The shopper types their email and shipping address here. The details go
 * straight to POST /apps/agent/checkout, which passes them to the store's
 * UCP checkout. They are never sent to the assistant (language model), never
 * stored in the browser and are dropped when the step closes.
 *
 * The store's totals and its purchase summary are shown for review, then
 * "Pay on secure checkout" opens the store's own checkout page, where the
 * shopper pays. No payment data is collected here.
 *
 * All text from the server is rendered with textContent (never innerHTML).
 * Readable source: run `npm run build:widget` after editing.
 */
(function () {
  "use strict";

  var FIELDS = [
    ["email", "email", "email", true],
    ["phone", "tel", "tel", false],
    ["firstName", "text", "given-name", false],
    ["lastName", "text", "family-name", true],
    ["address1", "text", "address-line1", true],
    ["address2", "text", "address-line2", false],
    ["city", "text", "address-level2", true],
    ["region", "text", "address-level1", false],
    ["postalCode", "text", "postal-code", false],
    ["country", "text", "country", true],
  ];

  /**
   * ctx: {panel, hide: Element[], labels, endpoint, cart(), postJson, el,
   *       safeUrl, onCartGone(message)}
   */
  function open(ctx) {
    var L = ctx.labels || {};
    var el = ctx.el;
    var details = null; // In memory only; dropped on close.
    // Created once, then only updated (fewer Checkout MCP calls). Contains
    // the checkout's access key: memory only, never stored.
    var checkoutId = null;
    var discountCode = "";
    var shipping = [];
    var busy = false;

    // Liquid's `t` filter HTML-escapes translations (' becomes &#39;) and
    // JSON inside <script> isn't decoded, so decode here. A <textarea>
    // only parses text (no elements or scripts), and the result is still
    // rendered with textContent.
    var decoder = document.createElement("textarea");
    function label(key, fallback) {
      if (!L[key]) return fallback;
      decoder.innerHTML = L[key];
      return decoder.value;
    }

    var box = el("section", "agent-chat__checkout-step");
    box.setAttribute("aria-label", label("title", "Checkout"));
    var head = el("div", "agent-chat__checkout-head");
    head.appendChild(
      el("h3", "agent-chat__checkout-title", label("title", "Checkout")),
    );
    var back = button(label("back", "Back to chat"), "agent-chat__link", close);
    head.appendChild(back);
    var body = el("div", "agent-chat__checkout-body");
    var status = el("p", "agent-chat__status");
    status.setAttribute("role", "status");
    status.hidden = true;
    box.appendChild(head);
    box.appendChild(body);
    box.appendChild(status);

    ctx.hide.forEach(function (node) {
      node.dataset.agentHidden = String(node.hidden);
      node.hidden = true;
    });
    ctx.panel.appendChild(box);

    function close() {
      details = null;
      checkoutId = null;
      box.remove();
      ctx.hide.forEach(function (node) {
        node.hidden = node.dataset.agentHidden === "true";
      });
    }

    function button(text, className, onClick) {
      var b = el("button", className, text);
      b.type = "button";
      b.addEventListener("click", onClick);
      return b;
    }

    function setBusy(on) {
      busy = on;
      status.hidden = !on;
      status.textContent = on ? label("preparing", "Preparing checkout…") : "";
      box.querySelectorAll("button, input").forEach(function (node) {
        if (node !== back) node.disabled = on;
      });
    }

    function notices(list, className) {
      if (!list || !list.length) return null;
      var ul = el("ul", className);
      ul.setAttribute("role", "alert");
      list.forEach(function (text) {
        ul.appendChild(el("li", null, text));
      });
      return ul;
    }

    function skipLink() {
      var cart = ctx.cart();
      var href = cart && cart.checkoutUrl && ctx.safeUrl(cart.checkoutUrl);
      if (!href) return null;
      var a = el(
        "a",
        "agent-chat__link",
        label("skip", "Skip, enter details on the checkout page"),
      );
      a.href = href;
      return a;
    }

    // --- Step 1: details form -------------------------------------------------

    function showForm(error) {
      body.textContent = "";
      var form = el("form", "agent-chat__checkout-form");
      form.noValidate = false;
      var note = el(
        "p",
        "agent-chat__checkout-note",
        label("privacy", "Your details go only to the store's checkout."),
      );
      form.appendChild(note);
      var values = details || {
        country: (window.Shopify && window.Shopify.country) || "",
      };
      FIELDS.forEach(function (f) {
        var wrap = el("label", "agent-chat__field");
        wrap.appendChild(
          el("span", null, label(f[0], f[0]) + (f[3] ? " *" : "")),
        );
        var input = el("input", "agent-chat__input");
        input.name = f[0];
        input.type = f[1];
        input.autocomplete = f[2];
        input.required = f[3];
        input.maxLength = f[0] === "email" ? 254 : 120;
        if (f[0] === "phone") {
          input.placeholder = "+91 98765 43210";
          input.pattern = "\\+[\\d\\s\\-]{7,22}";
          input.title = label("phone", "Phone");
        }
        if (f[0] === "country") {
          input.maxLength = 2;
          input.pattern = "[A-Za-z]{2}";
          input.placeholder = "IN";
        }
        input.value = values[f[0]] || "";
        wrap.appendChild(input);
        form.appendChild(wrap);
      });
      // Optional code, sent with the details: no extra store call.
      var codeWrap = el("label", "agent-chat__field");
      codeWrap.appendChild(
        el("span", null, label("discount", "Discount code")),
      );
      var codeField = el("input", "agent-chat__input");
      codeField.name = "discountCode";
      codeField.maxLength = 100;
      codeField.autocomplete = "off";
      codeField.value = discountCode;
      codeWrap.appendChild(codeField);
      form.appendChild(codeWrap);
      var errors = notices(
        error ? [error] : null,
        "agent-chat__checkout-errors",
      );
      if (errors) form.appendChild(errors);
      var next = el(
        "button",
        "agent-chat__checkout-pay",
        label("continue", "Continue"),
      );
      next.type = "submit";
      form.appendChild(next);
      var skip = skipLink();
      if (skip) form.appendChild(skip);
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        if (busy) return;
        var data = {};
        FIELDS.forEach(function (f) {
          var value = form.elements[f[0]].value.trim();
          if (value) data[f[0]] = value;
        });
        details = data;
        discountCode = codeField.value.trim();
        submit();
      });
      body.appendChild(form);
      var first = form.querySelector("input");
      if (first) first.focus();
    }

    // --- Step 2: review ---------------------------------------------------------

    function submit() {
      var cart = ctx.cart();
      if (!cart || !details) return;
      var payload = { cartId: cart.id, details: details };
      if (discountCode) payload.discountCode = discountCode;
      if (shipping.length) payload.shipping = shipping;
      if (checkoutId) payload.checkoutId = checkoutId;
      setBusy(true);
      ctx
        .postJson(ctx.endpoint, payload)
        .then(function (data) {
          setBusy(false);
          checkoutId = data.checkoutId || null;
          showReview(data.checkout);
        })
        .catch(function (error) {
          setBusy(false);
          if (error && error.code === "cart_not_found") {
            close();
            ctx.onCartGone(error.message);
            return;
          }
          showForm((error && error.message) || label("error", "Error"));
        });
    }

    function showReview(checkout) {
      body.textContent = "";
      shipping = [];

      if (checkout.status === "requires_escalation") {
        // Not a failure: something (e.g. a checkout app) can only be done on
        // the store's checkout page. Neutral note, store's reason below.
        var note = el("div", "agent-chat__checkout-note-box");
        note.setAttribute("role", "status");
        note.appendChild(
          el(
            "p",
            null,
            label(
              "escalation",
              "A few final steps need to be completed on the store's secure checkout page.",
            ),
          ),
        );
        (checkout.errors || []).forEach(function (text) {
          note.appendChild(el("p", "agent-chat__checkout-note", text));
        });
        body.appendChild(note);
      } else {
        var errors = notices(checkout.errors, "agent-chat__checkout-errors");
        if (errors) body.appendChild(errors);
      }

      (checkout.shippingGroups || []).forEach(function (group) {
        if (!group.options.length) return;
        if (group.selectedOptionId) {
          shipping.push({
            groupId: group.id,
            optionId: group.selectedOptionId,
          });
        }
        var set = el("fieldset", "agent-chat__shipping");
        set.appendChild(el("legend", null, label("shipping", "Shipping")));
        group.options.forEach(function (option) {
          var row = el("label", "agent-chat__shipping-option");
          var radio = el("input");
          radio.type = "radio";
          radio.name = "ship-" + group.id;
          radio.checked = option.id === group.selectedOptionId;
          radio.addEventListener("change", function () {
            shipping = shipping.filter(function (s) {
              return s.groupId !== group.id;
            });
            shipping.push({ groupId: group.id, optionId: option.id });
            submit();
          });
          row.appendChild(radio);
          row.appendChild(
            el(
              "span",
              null,
              option.title +
                (option.price ? " · " + option.price.formatted : "") +
                (option.description ? " · " + option.description : ""),
            ),
          );
          set.appendChild(row);
        });
        body.appendChild(set);
      });

      // Discount code
      var discount = el("form", "agent-chat__discount");
      var codeInput = el("input", "agent-chat__input");
      codeInput.name = "code";
      codeInput.maxLength = 100;
      codeInput.autocomplete = "off";
      codeInput.value = discountCode;
      codeInput.placeholder = label("discount", "Discount code");
      codeInput.setAttribute("aria-label", label("discount", "Discount code"));
      var apply = el("button", "agent-chat__send", label("apply", "Apply"));
      apply.type = "submit";
      discount.appendChild(codeInput);
      discount.appendChild(apply);
      discount.addEventListener("submit", function (event) {
        event.preventDefault();
        var code = codeInput.value.trim();
        // Each store call counts against Shopify's checkout rate limit.
        if (busy || code === discountCode) return;
        discountCode = code;
        submit();
      });
      body.appendChild(discount);
      // Codes as removable badges (like Shopify checkout); automatic
      // discounts as text. The amount is in the totals below.
      var badges = el("div", "agent-chat__discount-badges");
      (checkout.appliedDiscounts || []).forEach(function (d) {
        if (!d.code) {
          badges.appendChild(
            el(
              "p",
              "agent-chat__discount-applied",
              d.title + (d.amount ? " · −" + d.amount.formatted : ""),
            ),
          );
          return;
        }
        var badge = el("span", "agent-chat__discount-badge", d.code);
        // Update replaces the checkout: sending no code removes it.
        var x = button("×", "agent-chat__discount-remove", function () {
          if (busy) return;
          discountCode = "";
          submit();
        });
        x.setAttribute("aria-label", label("remove", "Remove") + " " + d.code);
        badge.appendChild(x);
        badges.appendChild(badge);
      });
      if (badges.firstChild) body.appendChild(badges);
      var warnings = notices(checkout.warnings, "agent-chat__cart-warning");
      if (warnings) body.appendChild(warnings);

      // Totals
      var table = el("dl", "agent-chat__totals");
      (checkout.totals || []).forEach(function (t) {
        table.appendChild(
          el("dt", t.type === "total" ? "agent-chat__total" : null, t.label),
        );
        table.appendChild(
          el(
            "dd",
            t.type === "total" ? "agent-chat__total" : null,
            (t.type.indexOf("discount") >= 0 ? "−" : "") + t.amount.formatted,
          ),
        );
      });
      body.appendChild(table);

      // The store's purchase summary must be shown to the buyer.
      if (checkout.summary) {
        body.appendChild(el("p", "agent-chat__summary", checkout.summary));
      }

      var href = checkout.checkoutUrl && ctx.safeUrl(checkout.checkoutUrl);
      if (href && href.indexOf("https:") === 0) {
        var ready = checkout.status === "ready_for_complete";
        body.appendChild(
          button(
            ready
              ? label("pay", "Pay on secure checkout")
              : label("continueCheckout", "Continue on secure checkout"),
            "agent-chat__checkout-pay",
            function () {
              details = null;
              status.hidden = false;
              status.textContent = label(
                "redirecting",
                "Taking you to checkout…",
              );
              window.location.assign(href);
            },
          ),
        );
      }
      body.appendChild(
        button(label("edit", "Edit details"), "agent-chat__link", function () {
          showForm();
        }),
      );
    }

    showForm();
  }

  window.AgentChatCheckout = { open: open };
})();
