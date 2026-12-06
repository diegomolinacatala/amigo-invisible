"use strict";

(function () {
  const cfg = window.AI_CONFIG;
  const app = document.getElementById("app");
  const bar = document.getElementById("bar");
  const toastEl = document.getElementById("toast");

  const UNKNOWN = "__unknown__";
  const STORE_CODE = "ai.code";
  const STORE_ME = "ai.me";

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

  // Title with an italic accent: title("¿A quién te ha tocado, ", "Ibán", "?")
  function title(level, before, accent, after) {
    return h(level, null, before, accent ? h("em", null, accent) : null, after || "");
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
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 5000);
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

  const NETWORK_ERROR = "No se ha podido conectar. Revisa la conexión y prueba otra vez.";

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
    window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
  }

  // ---------- Shared pieces ----------

  function header(eyebrow, heading, lead) {
    return [
      h("p", { class: "eyebrow" }, eyebrow),
      heading,
      lead ? h("p", { class: "lead" }, lead) : null,
    ];
  }

  function progress() {
    const total = state.people.length;
    const done = total - missing().length;
    const ratio = total ? done / total : 0;
    return h("div", { class: "progress" },
      h("div", { class: "progress-track", "aria-hidden": "true" },
        h("div", { class: "progress-fill", style: `transform: scaleX(${ratio})` })),
      h("span", null, h("strong", null, `${done} de ${total}`), " han contestado"));
  }

  function missingList() {
    const names = missing();
    if (!names.length) return null;
    return [
      h("p", null, names.length === 1 ? "Solo falta:" : "Faltan:"),
      h("ul", { class: "missing" }, names.map((n) => h("li", null, n))),
    ];
  }

  // mode "who": shows who has answered; mode "pick": disables yourself.
  function tree(mode, selected, onSelect) {
    const make = (p) => {
      const isSelf = mode === "pick" && p.name === state.me;
      const classes = ["person"];
      if (p.role === "root") classes.push("is-root");
      if (p.name === selected) classes.push("is-selected");
      let badge = null;
      if (mode === "who" && p.waiting) {
        classes.push("is-waiting");
        badge = h("span", { class: "badge is-wait", "aria-hidden": "true" }, "?");
      } else if (mode === "who" && p.responded) {
        classes.push("is-done");
        badge = h("span", { class: "badge", "aria-hidden": "true" }, "✓");
      }
      const label = p.name
        + (mode === "who" && p.waiting ? " (esperando su resultado)" : "")
        + (mode === "who" && p.responded && !p.waiting ? " (ya ha contestado)" : "")
        + (isSelf ? " (eres tú)" : "");
      return h("button", {
        type: "button",
        class: classes.join(" "),
        disabled: isSelf,
        "aria-pressed": p.name === selected ? "true" : "false",
        "aria-label": label,
        onclick: () => onSelect(p.name),
      }, p.name, badge);
    };

    const root = state.people.find((p) => p.role === "root");
    const branchIds = [...new Set(state.people.filter((p) => p.role !== "root").map((p) => p.branch))].sort((a, b) => a - b);

    const branches = branchIds.map((id) => {
      const members = state.people.filter((p) => p.branch === id);
      const child = members.find((p) => p.role === "child");
      const partner = members.find((p) => p.role === "partner");
      const kids = members.filter((p) => p.role === "kid");
      return h("div", { class: "branch" },
        h("div", { class: "couple" },
          child ? make(child) : null,
          partner ? h("span", { class: "ring", "aria-hidden": "true" }, "♥") : null,
          partner ? make(partner) : null),
        kids.length ? h("div", { class: "kids-line", "aria-hidden": "true" }) : null,
        kids.length ? h("div", { class: "kids" }, kids.map(make)) : null,
        child ? h("p", { class: "branch-tag", "aria-hidden": "true" }, `Los de ${child.name}`) : null);
    });

    return h("section", { class: "tree", "aria-label": "Árbol de la familia" },
      root ? h("div", { class: "tree-root" }, make(root)) : null,
      root ? h("div", { class: "trunk", "aria-hidden": "true" }) : null,
      h("div", { class: "branches" }, branches));
  }

  function setBar(text, strong, buttonLabel, onClick, berry) {
    bar.replaceChildren(
      h("div", { class: "bar-inner" },
        h("div", { class: "bar-text" }, text, h("strong", null, strong)),
        h("button", {
          type: "button",
          class: `btn${berry ? " is-berry" : ""}`,
          disabled: state.busy,
          onclick: onClick,
        }, state.busy ? "Un momento…" : buttonLabel)));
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

  // ---------- Screens ----------

  function showInvalid() {
    hideBar();
    render(header(
      "Amigo invisible",
      title("h1", "Este link ", "no está completo", "."),
      "Ábrelo tal cual desde el mensaje del grupo de la familia."));
  }

  function showWho() {
    state.pick = null;
    state.pin = "";
    render(
      header(
        "Amigo invisible · Navidad 2026",
        title("h1", "El árbol ", "de la familia"),
        "Al sorteo se le perdió un correo por el camino. Para arreglarlo sin repetirlo: toca tu nombre y di a quién te ha tocado. Nadie lo verá, ni siquiera Diego, que ha hecho esto."),
      progress(),
      tree("who", state.me, (name) => { state.me = name; showWho(); }),
      h("div", { class: "legend" },
        h("span", null, h("span", { class: "badge", "aria-hidden": "true" }, "✓"), "ya ha contestado"),
        h("span", null, h("span", { class: "badge is-wait", "aria-hidden": "true" }, "?"), "esperando su resultado")));

    if (state.me) {
      setBar("Soy", state.me, "Seguir →", continueAsMe);
    } else {
      hideBar();
    }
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
      header(
        "Paso 2 de 2",
        title("h2", "¿A quién te ha tocado, ", state.me, "?"),
        "Mira el correo del sorteo y toca a esa persona."),
      tree("pick", state.pick, (name) => { state.pick = name; showPick(); }),
      h("div", { class: "unknown" },
        h("p", null, "¿No te llegó el correo o no te acuerdas?"),
        h("button", {
          type: "button",
          class: `person${state.pick === UNKNOWN ? " is-selected" : ""}`,
          "aria-pressed": state.pick === UNKNOWN ? "true" : "false",
          onclick: () => { state.pick = UNKNOWN; showPick(); },
        }, "No lo sé 🤷")),
      h("div", { class: "actions" },
        h("button", { type: "button", class: "link-btn", onclick: () => { state.me = null; scrollTop(); showWho(); } },
          `← No soy ${state.me}`)));

    if (state.pick === UNKNOWN) {
      setBar("", "No sé a quién me ha tocado", "Seguir →", () => { scrollTop(); showSetPin(); });
    } else if (state.pick) {
      setBar("Me ha tocado", state.pick, "Confirmar", submitKnown, true);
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
      await handleSubmitResult(res, () => { refresh().then(showDone, showDone); }, showPick);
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
        return toast(`A ${state.pick} ya la ha marcado otra persona. Revisa el correo; si estás seguro, avisa a Diego.`);
      case "already":
        await refresh().catch(() => {});
        scrollTop();
        return showAlready();
      case "self":
        onRetry();
        return toast("No te puedes regalar a ti mismo 😄");
      case "bad_pin":
        onRetry();
        return toast("El PIN tienen que ser 4 números.");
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
      type: "password",
      inputmode: "numeric",
      pattern: "[0-9]*",
      maxlength: "4",
      autocomplete: "off",
      "aria-label": "PIN de 4 números",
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
    const save = async () => {
      if (state.busy) return;
      if (!/^\d{4}$/.test(state.pin)) return toast("Pon 4 números.");
      state.busy = true;
      button.disabled = true;
      button.textContent = "Un momento…";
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
    const input = pinInput(save);
    const button = h("button", { type: "button", class: "btn is-berry is-wide", onclick: save }, "Guardar");
    render(
      header(
        "Sin problema",
        title("h2", "Lo descubrimos ", "por descarte", "."),
        "Cuando hayan contestado todos, la web sabrá a quién te toca y solo te lo enseñará a ti."),
      h("div", { class: "panel" },
        h("p", null, h("strong", null, "Elige 4 números"), " para poder verlo luego. Que no se te olviden."),
        input,
        button,
        h("div", { class: "actions" },
          h("button", { type: "button", class: "link-btn", onclick: () => { scrollTop(); showPick(); } }, "← Volver"))));
    input.focus();
  }

  function showDone() {
    hideBar();
    scrollTop();
    render(
      header("Hecho", title("h2", "¡Apuntado, ", state.me, "! 🎁"), "Ya puedes cerrar esto."),
      progress(),
      h("div", { class: "panel" },
        missingList() || h("p", null, "¡Ya ha contestado todo el mundo! 🎉"),
        missing().length ? h("p", null, "Si ves que alguien tarda, métele prisa en el grupo.") : null),
      h("div", { class: "actions" },
        h("button", { type: "button", class: "link-btn", onclick: () => { state.me = null; showWho(); } },
          "Contestar por otra persona desde este móvil")));
  }

  function showAlready() {
    hideBar();
    render(
      header("Ya está", title("h2", "Tú ya has contestado, ", state.me, "."),
        "Si te equivocaste al marcar, díselo a Diego."),
      progress(),
      h("div", { class: "panel" }, missingList() || h("p", null, "¡Ya ha contestado todo el mundo! 🎉")),
      h("div", { class: "actions" },
        h("button", { type: "button", class: "link-btn", onclick: () => { state.me = null; showWho(); } },
          `← No soy ${state.me}`)));
  }

  function showUnlock(waitingFor) {
    const go = () => unlock(false);
    const input = pinInput(go);
    const button = h("button", { type: "button", class: "btn is-berry is-wide", onclick: go }, "Descubrir");
    const notMe = h("button", {
      type: "button",
      class: "link-btn",
      onclick: () => { storage(STORE_ME, null); state.me = null; state.pin = ""; showWho(); },
    }, `← No soy ${state.me}`);

    hideBar();
    if (waitingFor) {
      render(
        header("Casi", title("h2", "Todavía ", "falta gente", "."),
          "En cuanto contesten, vuelve a este link y verás a quién te toca."),
        progress(),
        h("div", { class: "panel" }, missingList()),
        h("div", { class: "actions" },
          h("button", { type: "button", class: "btn is-ghost", onclick: () => unlock(true) }, "Probar otra vez"),
          notMe));
      return;
    }

    render(
      header("Tu resultado", title("h2", "Hola de nuevo, ", state.me, "."),
        "Pon tus 4 números para ver a quién te toca."),
      h("div", { class: "panel" }, input, button, h("div", { class: "actions" }, notMe)));
    input.focus();
  }

  async function unlock(silentPin) {
    if (state.busy) return;
    if (!/^\d{4}$/.test(state.pin)) {
      if (silentPin) return showUnlock();
      return toast("Pon tus 4 números.");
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
          return toast(res.left > 0
            ? `Esos números no son. Te quedan ${res.left} intentos.`
            : "Esos números no son. Ya no quedan intentos: avisa a Diego.");
        case "locked":
          showUnlock();
          return toast("Demasiados intentos. Avisa a Diego.");
        case "conflict":
          showUnlock();
          return toast("Algo no cuadra: parece que alguien marcó a la persona equivocada. Avisa a Diego.");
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
      header("Tu amigo invisible", title("h2", "Te ha tocado ", "regalar a…")),
      h("div", { class: "reveal" },
        h("div", { class: "reveal-card" },
          h("small", null, "Shhh 🤫"),
          h("span", { class: "reveal-name" }, target)),
        h("p", { class: "lead", style: "margin: 1.5rem auto 0" },
          "No se lo digas a nadie. Haz una captura si quieres y… ¡a comprar! 🎁")));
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
      render(header("Amigo invisible", title("h1", "No hay ", "conexión", "."), NETWORK_ERROR),
        h("div", { class: "actions" }, h("button", { type: "button", class: "btn", onclick: () => location.reload() }, "Reintentar")));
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
