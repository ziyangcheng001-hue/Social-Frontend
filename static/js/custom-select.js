(() => {
  const initialized = new WeakSet();
  let active = null;

  function close(ui) {
    if (!ui) return;
    ui.root.classList.remove("is-open");
    ui.menu.classList.remove("is-open");
    ui.trigger.setAttribute("aria-expanded", "false");
    if (active === ui) active = null;
  }

  function positionMenu(ui) {
    const rect = ui.trigger.getBoundingClientRect();
    const gap = 7;
    const viewportGap = 10;
    const maxHeight = Math.min(260, window.innerHeight - viewportGap * 2);
    const below = window.innerHeight - rect.bottom - gap;
    const openAbove = below < Math.min(180, maxHeight) && rect.top > below;
    const width = Math.max(rect.width, 180);
    const left = Math.min(Math.max(viewportGap, rect.left), Math.max(viewportGap, window.innerWidth - width - viewportGap));
    Object.assign(ui.menu.style, {
      position: "fixed",
      left: `${left}px`,
      top: openAbove ? "auto" : `${rect.bottom + gap}px`,
      bottom: openAbove ? `${window.innerHeight - rect.top + gap}px` : "auto",
      width: `${width}px`,
      maxHeight: `${maxHeight}px`,
      transformOrigin: openAbove ? "bottom" : "top",
    });
  }

  function sync(ui) {
    const options = Array.from(ui.select.options);
    const selected = options.find((option) => option.selected) || options[0];
    ui.label.textContent = selected ? selected.textContent.trim() : "请选择";
    ui.trigger.disabled = ui.select.disabled;
    ui.menu.replaceChildren();
    options.forEach((option, index) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "yuni-select-option";
      item.textContent = option.textContent.trim();
      item.disabled = option.disabled;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(option.selected));
      item.addEventListener("click", () => {
        if (option.disabled) return;
        ui.select.selectedIndex = index;
        ui.select.dispatchEvent(new Event("input", { bubbles: true }));
        ui.select.dispatchEvent(new Event("change", { bubbles: true }));
        sync(ui);
        close(ui);
        ui.trigger.focus();
      });
      ui.menu.appendChild(item);
    });
  }

  function enhance(select) {
    if (initialized.has(select) || select.multiple || select.size > 1) return;
    initialized.add(select);
    const root = document.createElement("div");
    root.className = "yuni-custom-select";
    if (select.classList.contains("privacy-select")) root.classList.add("privacy-select-ui");
    select.parentNode.insertBefore(root, select);
    root.appendChild(select);
    select.classList.add("yuni-select-native");
    select.setAttribute("aria-hidden", "true");
    select.tabIndex = -1;

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "yuni-select-trigger";
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    trigger.setAttribute("aria-label", select.getAttribute("aria-label") || "选择选项");
    const label = document.createElement("span");
    const arrow = document.createElement("i");
    arrow.setAttribute("aria-hidden", "true");
    trigger.append(label, arrow);
    const menu = document.createElement("div");
    menu.className = "yuni-select-menu";
    menu.setAttribute("role", "listbox");
    root.append(trigger);
    document.body.appendChild(menu);
    menu.classList.add("yuni-select-portal");

    const ui = { root, select, trigger, label, menu };
    trigger.addEventListener("click", () => {
      if (active && active !== ui) close(active);
      const opening = !root.classList.contains("is-open");
      root.classList.toggle("is-open", opening);
      menu.classList.toggle("is-open", opening);
      trigger.setAttribute("aria-expanded", String(opening));
      active = opening ? ui : null;
      if (opening) positionMenu(ui);
    });
    trigger.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        close(ui);
        return;
      }
      if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        if (!root.classList.contains("is-open")) trigger.click();
        const current = menu.querySelector('[aria-selected="true"]');
        (current || menu.querySelector("button:not(:disabled)"))?.focus();
      }
    });
    select.addEventListener("change", () => sync(ui));
    select.form?.addEventListener("reset", () => window.setTimeout(() => sync(ui), 0));
    new MutationObserver(() => sync(ui)).observe(select, { attributes: true, childList: true, subtree: true });
    sync(ui);
  }

  function scan(root) {
    if (root instanceof HTMLSelectElement) enhance(root);
    root.querySelectorAll?.("select").forEach(enhance);
  }
  document.addEventListener("click", (event) => {
    if (active && !active.root.contains(event.target) && !active.menu.contains(event.target)) close(active);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close(active);
  });
  window.addEventListener("resize", () => { if (active) positionMenu(active); });
  document.addEventListener("scroll", () => { if (active) positionMenu(active); }, true);
  scan(document);
  new MutationObserver((changes) => {
    changes.forEach((change) => change.addedNodes.forEach((node) => {
      if (node.nodeType === Node.ELEMENT_NODE) scan(node);
    }));
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
