"use strict";

(function () {
  const cfg = window.AI_CONFIG;
  const app = document.getElementById("app");
  const bar = document.getElementById("bar");
  const toastEl = document.getElementById("toast");

  const UNKNOWN = "__unknown__";
  const STORE_CODE = "ai.code";
  const STORE_ME = "ai.me";
  const ADVANCE_DELAY_MS = 220;

  const state = {
    code: null,
    people: [],
    me: null,       // who is using the page
    pick: null,     // who they give to, or UNKNOWN
    pin: "",
    busy: false,
  };

  // ---------- Helpers ----------

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === false || value == null) continue;
      if (key === "class") el.className = value;
      // CSSOM, not the style attribute: the page's CSP blocks inline style attributes.
      else if (key === "style") el.style.cssText = value;
      else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
      else if (value === true) el.setAttribute(key, "");
      else el.setAttribute(key, value);
    }
    for (const child of children.flat()) {
      if (child == null || child === false) continue;
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
  }

  // Heading with an italic accent: heading("¿Quién ", "eres", "?")
  function heading(before, accent, after) {
    return h("h1", null, before, accent ? h("em", null, accent) : null, after || "");
  }

  function storage(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(key);
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch (_) {
      return null;
    }
    return null;
  }

  let toastTimer;
  function toast(message) {
    toastEl.textContent = message;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 6000);
  }

  async function rpc(fn, body) {
    const res = await fetch(`${cfg.apiUrl}/${fn}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: cfg.apiKey },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  const NETWORK_ERROR = "No hay conexión. Prueba otra vez.";

  async function refresh() {
    const data = await rpc("ai_state", { p_code: state.code });
    if (!data || !data.ok) return false;
    state.people = data.people || [];
    return true;
  }

  function person(name) {
    return state.people.find((p) => p.name === name);
  }

  function missing() {
    return state.people.filter((p) => !p.responded).map((p) => p.name);
  }

  function scrollTop() {
    window.scrollTo(0, 0);
  }

  // ---------- Shared pieces ----------

  function eyebrow() {
    return h("p", { class: "eyebrow" }, "Amigo invisible 🎁");
  }

  // Two-step indicator. On step 2 the first step shows who you are and lets you change it.
  function steps(current) {
    const first = current === 1
      ? h("li", { class: "step is-active", "aria-current": "step" }, h("span", { class: "step-num" }, "1"), "Quién eres")
      : h("li", { class: "step is-done" },
        h("button", { type: "button", class: "step-change", onclick: changePerson, "aria-label": `Eres ${state.me}. Cambiar` },
          h("span", { class: "step-num" }, "✓"), `Eres ${state.me}`, h("span", { class: "step-hint" }, "cambiar")));
    const second = h("li", { class: `step${current === 2 ? " is-active" : ""}`, "aria-current": current === 2 ? "step" : null },
      h("span", { class: "step-num" }, "2"), "A quién te ha tocado");
    return h("ol", { class: "steps", "aria-label": "Pasos" }, first, second);
  }

  function progress() {
    const total = state.people.length;
    const done = total - missing().length;
    const ratio = total ? done / total : 0;
    const label = done === 0
      ? h("span", null, "Aún no ha contestado nadie")
      : h("span", null, h("strong", null, `${done} de ${total}`), done === 1 ? " ya ha contestado" : " ya han contestado");
    return h("div", { class: "progress" },
      h("div", { class: "progress-track", "aria-hidden": "true" },
        h("div", { class: "progress-fill", style: `transform: scaleX(${ratio})` })),
      label);
  }

  function missingList() {
    const names = missing();
    if (!names.length) return h("p", null, "Ya ha contestado todo el mundo. 🎉");
    return [
      h("p", { class: "panel-label" }, names.length === 1 ? "Solo falta:" : "Faltan:"),
      h("ul", { class: "missing" }, names.map((n) => h("li", null, n))),
    ];
  }

  function textButton(label, onClick) {
    return h("button", { type: "button", class: "link-btn", onclick: onClick }, label);
  }

  // mode "who": marks who has answered; mode "pick": disables yourself.
  function tree(mode, selected, onSelect) {
    const make = (p) => {
      const isSelf = mode === "pick" && p.name === state.me;
      const classes = ["person"];
      if (p.role === "root") classes.push("is-root");
      if (p.name === selected) classes.push("is-selected");
      let badge = null;
      let note = "";
      if (mode === "who" && p.waiting) {
        classes.push("is-waiting");
        badge = h("span", { class: "badge is-wait", "aria-hidden": "true" }, "?");
        note = ", esperando su resultado";
      } else if (mode === "who" && p.responded) {
        classes.push("is-done");
        badge = h("span", { class: "badge", "aria-hidden": "true" }, "✓");
        note = ", ya ha contestado";
      }
      if (isSelf) note = ", eres tú";
      return h("button", {
        type: "button",
        class: classes.join(" "),
        disabled: isSelf,
        "aria-pressed": p.name === selected ? "true" : "false",
        "aria-label": p.name + note,
        onclick: () => onSelect(p.name),
      }, p.name, badge);
    };

    const root = state.people.find((p) => p.role === "root");
    const branchIds = [...new Set(state.people.filter((p) => p.role !== "root").map((p) => p.branch))]
      .sort((a, b) => a - b);

    const branches = branchIds.map((id) => {
      const members = state.people.filter((p) => p.branch === id);
      const child = members.find((p) => p.role === "child");
      const partner = members.find((p) => p.role === "partner");
      const kids = members.filter((p) => p.role === "kid");
      return h("div", { class: "branch" },
        h("div", { class: "couple" },
          child ? make(child) : null,
          child && partner ? h("span", { class: "ring", "aria-hidden": "true" }, "♥") : null,
          partner ? make(partner) : null),
        kids.length ? h("div", { class: "kids-line", "aria-hidden": "true" }) : null,
        kids.length ? h("div", { class: "kids" }, kids.map(make)) : null);
    });

    return h("section", { class: "tree", "aria-label": "Árbol de la familia" },
      root ? h("div", { class: "tree-root" }, make(root)) : null,
      root ? h("div", { class: "trunk", "aria-hidden": "true" }) : null,
      h("div", { class: "branches" }, branches));
  }

  function setBar(label, value, buttonLabel, onClick) {
    bar.replaceChildren(
      h("div", { class: "bar-inner" },
        h("div", { class: "bar-text" }, label ? h("span", null, label) : null, h("strong", null, value)),
        h("button", {
          type: "button",
          class: "btn is-berry",
          disabled: state.busy,
          onclick: onClick,
        }, state.busy ? "Guardando…" : buttonLabel)));
    bar.hidden = false;
  }

  function hideBar() {
    bar.hidden = true;
    bar.replaceChildren();
  }

  function render(...nodes) {
    // A new screen clears old messages; error toasts are always raised after render().
    toastEl.hidden = true;
    app.replaceChildren(...nodes.flat().filter(Boolean));
  }

  function changePerson() {
    storage(STORE_ME, null);
    state.me = null;
    state.pick = null;
    state.pin = "";
    scrollTop();
    showWho();
  }

  // ---------- Screens ----------

  function showInvalid() {
    hideBar();
    render(
      eyebrow(),
      heading("Link ", "incompleto"),
      h("p", { class: "lead" }, "Ábrelo desde el mensaje del grupo de la familia."));
  }

  function showWho() {
    hideBar();
    state.pick = null;
    state.pin = "";
    const anyAnswered = state.people.some((p) => p.responded);
    render(
      eyebrow(),
      steps(1),
      heading("¿Quién ", "eres", "?"),
      h("p", { class: "lead" }, "Toca tu nombre."),
      tree("who", state.me, selectMe),
      progress(),
      anyAnswered
        ? h("div", { class: "legend" },
          h("span", null, h("span", { class: "badge", "aria-hidden": "true" }, "✓"), "ya ha contestado"),
          h("span", null, h("span", { class: "badge is-wait", "aria-hidden": "true" }, "?"), "no lo sabía"))
        : null);
  }

  let advanceTimer;
  function selectMe(name) {
    state.me = name;
    showWho();
    clearTimeout(advanceTimer);
    // Short pause so the tap is visibly acknowledged before moving on.
    advanceTimer = setTimeout(continueAsMe, ADVANCE_DELAY_MS);
  }

  function continueAsMe() {
    const me = person(state.me);
    if (!me) return showWho();
    scrollTop();
    if (me.waiting) return showUnlock();
    if (me.responded) return showAlready();
    return showPick();
  }

  function showPick() {
    render(
      eyebrow(),
      steps(2),
      heading("¿A quién te ha ", "tocado", "?"),
      h("p", { class: "lead" }, "Toca a quien te ha salido en el correo. Nadie más lo verá."),
      tree("pick", state.pick, (name) => { state.pick = name; showPick(); }),
      h("div", { class: "unknown" },
        h("p", null, "¿No te ha llegado el correo?"),
        h("button", {
          type: "button",
          class: `person${state.pick === UNKNOWN ? " is-selected" : ""}`,
          "aria-pressed": state.pick === UNKNOWN ? "true" : "false",
          onclick: () => { state.pick = UNKNOWN; showPick(); },
        }, "No lo sé")));

    if (state.pick === UNKNOWN) {
      setBar("", "No sé a quién me ha tocado", "Seguir", () => { scrollTop(); showSetPin(); });
    } else if (state.pick) {
      setBar("Te ha tocado", state.pick, "Confirmar", submitKnown);
    } else {
      hideBar();
    }
  }

  async function submitKnown() {
    if (state.busy) return;
    state.busy = true;
    showPick();
    try {
      const res = await rpc("ai_submit", { p_code: state.code, p_giver: state.me, p_receiver: state.pick, p_pin: null });
      state.busy = false;
      await handleSubmitResult(res, async () => {
        await refresh().catch(() => {});
        showDone();
      }, showPick);
    } catch (_) {
      state.busy = false;
      showPick();
      toast(NETWORK_ERROR);
    }
  }

  async function handleSubmitResult(res, onOk, onRetry) {
    switch (res && res.status) {
      case "ok":
        return onOk();
      case "taken":
        onRetry();
        return toast(`Otra persona ya ha marcado a ${state.pick}. Revisa el correo. Si lo tienes claro, avisa a Diego.`);
      case "already":
        await refresh().catch(() => {});
        scrollTop();
        return showAlready();
      case "self":
        onRetry();
        return toast("No puedes elegirte a ti.");
      case "bad_pin":
        onRetry();
        return toast("Tienen que ser 4 números.");
      case "bad_code":
        return showInvalid();
      default:
        onRetry();
        return toast("Algo ha fallado. Prueba otra vez.");
    }
  }

  function pinInput(onEnter) {
    const input = h("input", {
      class: "pin",
      type: "text",
      inputmode: "numeric",
      pattern: "[0-9]*",
      maxlength: "4",
      autocomplete: "off",
      enterkeyhint: "done",
      "aria-label": "4 números",
      placeholder: "····",
    });
    input.value = state.pin;
    input.addEventListener("input", () => {
      input.value = input.value.replace(/\D/g, "").slice(0, 4);
      state.pin = input.value;
    });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") onEnter(); });
    return input;
  }

  function showSetPin() {
    hideBar();
    const button = h("button", { type: "button", class: "btn is-berry is-wide" }, "Guardar");
    const save = async () => {
      if (state.busy) return;
      if (!/^\d{4}$/.test(state.pin)) return toast("Tienen que ser 4 números.");
      state.busy = true;
      button.disabled = true;
      button.textContent = "Guardando…";
      try {
        const res = await rpc("ai_submit", { p_code: state.code, p_giver: state.me, p_receiver: null, p_pin: state.pin });
        state.busy = false;
        await handleSubmitResult(res, () => {
          storage(STORE_ME, state.me);
          return unlock(true);
        }, showSetPin);
      } catch (_) {
        state.busy = false;
        showSetPin();
        toast(NETWORK_ERROR);
      }
    };
    button.addEventListener("click", save);
    const input = pinInput(save);
    render(
      eyebrow(),
      heading("Elige ", "4 números"),
      h("p", { class: "lead" }, "Cuando hayan contestado todos, vuelve a este link y ponlos para ver a quién te toca."),
      h("div", { class: "panel" },
        input,
        button,
        h("div", { class: "actions" }, textButton("← Volver", () => { scrollTop(); showPick(); }))));
    input.focus();
  }

  function showDone() {
    hideBar();
    scrollTop();
    render(
      eyebrow(),
      heading("¡Hecho, ", state.me, "!"),
      h("p", { class: "lead" }, "Ya puedes cerrar la página."),
      progress(),
      h("div", { class: "panel" }, missingList()),
      h("div", { class: "actions" }, textButton("Contestar por otra persona", changePerson)));
  }

  function showAlready() {
    hideBar();
    render(
      eyebrow(),
      heading("Ya has contestado, ", state.me),
      h("p", { class: "lead" }, "Si te has equivocado, avisa a Diego."),
      progress(),
      h("div", { class: "panel" }, missingList()),
      h("div", { class: "actions" }, textButton(`No soy ${state.me}`, changePerson)));
  }

  function showUnlock(isWaiting) {
    hideBar();
    if (isWaiting) {
      render(
        eyebrow(),
        heading("Aún falta ", "gente"),
        h("p", { class: "lead" }, "Vuelve a este link cuando hayan contestado todos y pon tus 4 números."),
        progress(),
        h("div", { class: "panel" }, missingList()),
        h("div", { class: "actions" },
          h("button", { type: "button", class: "btn is-ghost", onclick: () => unlock(true) }, "Volver a comprobar"),
          textButton(`No soy ${state.me}`, changePerson)));
      return;
    }

    const go = () => unlock(false);
    const input = pinInput(go);
    render(
      eyebrow(),
      heading("Hola, ", state.me),
      h("p", { class: "lead" }, "Pon tus 4 números para ver a quién te toca."),
      h("div", { class: "panel" },
        input,
        h("button", { type: "button", class: "btn is-berry is-wide", onclick: go }, "Ver a quién me toca"),
        h("div", { class: "actions" }, textButton(`No soy ${state.me}`, changePerson))));
    input.focus();
  }

  async function unlock(silentPin) {
    if (state.busy) return;
    if (!/^\d{4}$/.test(state.pin)) {
      if (silentPin) return showUnlock();
      return toast("Tienen que ser 4 números.");
    }
    state.busy = true;
    try {
      const res = await rpc("ai_reveal", { p_code: state.code, p_name: state.me, p_pin: state.pin });
      state.busy = false;
      switch (res && res.status) {
        case "ok":
          return showReveal(res.target);
        case "waiting":
          await refresh().catch(() => {});
          scrollTop();
          return showUnlock(true);
        case "bad_pin":
          state.pin = "";
          showUnlock();
          if (res.left > 1) return toast(`Esos números no son. Te quedan ${res.left} intentos.`);
          if (res.left === 1) return toast("Esos números no son. Te queda 1 intento.");
          return toast("Esos números no son. No quedan intentos: avisa a Diego.");
        case "locked":
          showUnlock();
          return toast("Demasiados intentos. Avisa a Diego.");
        case "conflict":
          showUnlock();
          return toast("Algo no cuadra: alguien ha marcado a la persona equivocada. Avisa a Diego.");
        case "not_waiting":
          storage(STORE_ME, null);
          await refresh().catch(() => {});
          return continueAsMe();
        case "bad_code":
          return showInvalid();
        default:
          showUnlock();
          return toast("Algo ha fallado. Prueba otra vez.");
      }
    } catch (_) {
      state.busy = false;
      showUnlock();
      toast(NETWORK_ERROR);
    }
  }

  function showReveal(target) {
    hideBar();
    scrollTop();
    render(
      eyebrow(),
      heading("Te ha tocado ", "regalar a…"),
      h("div", { class: "reveal" },
        h("div", { class: "reveal-card" },
          h("small", null, "Shhh 🤫"),
          h("span", { class: "reveal-name" }, target)),
        h("p", { class: "lead reveal-note" }, "No se lo digas a nadie.")));
  }

  // ---------- Start ----------

  async function start() {
    const fromUrl = new URLSearchParams(location.search).get("k");
    if (fromUrl) storage(STORE_CODE, fromUrl);
    state.code = fromUrl || storage(STORE_CODE);
    if (!state.code) return showInvalid();

    try {
      if (!(await refresh())) {
        storage(STORE_CODE, null);
        return showInvalid();
      }
    } catch (_) {
      render(
        eyebrow(),
        heading("Sin ", "conexión"),
        h("p", { class: "lead" }, NETWORK_ERROR),
        h("div", { class: "actions" },
          h("button", { type: "button", class: "btn", onclick: () => location.reload() }, "Reintentar")));
      return;
    }

    const saved = storage(STORE_ME);
    const savedPerson = saved && person(saved);
    if (savedPerson && savedPerson.waiting) {
      state.me = saved;
      return showUnlock();
    }
    if (saved) storage(STORE_ME, null);
    showWho();
  }

  start();
})();
