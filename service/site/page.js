// The page works without this file: it plays the combos, and moves the layers with the pointer or the phone.
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

for (const box of document.querySelectorAll(".combo")) {
  const { start, frames } = JSON.parse(box.dataset.combo);
  const cards = [...box.querySelectorAll(".card")];
  const lines = [...box.querySelectorAll("li:not(.cards li)")];
  const big = box.querySelector("figure img");
  const links = new Map([...box.querySelectorAll("[data-card]")].map((a) => [a.dataset.card, a]));
  const codes = cards.map((card) => /\d{9}/.exec(card.querySelector("img")?.src ?? "")?.[0]);
  const play = box.querySelector("[data-do=play]");
  let step = 0, move = 0, timer, playing = false;

  const show = (code) => {
    const link = links.get(code);
    if (!link || big.src === link.href) return;
    big.src = link.href;
    big.alt = link.firstElementChild.alt;
  };
  // Draws the board after the first `move` moves of `step`.
  const draw = () => {
    const places = [...start];
    let acts;
    frames.slice(0, step + 1).forEach((moves, s) =>
      moves.slice(0, s < step ? undefined : move).forEach(([code, changes]) => {
        for (const i in changes) places[i] = changes[i];
        acts = code;
      }),
    );
    places.forEach(([x, y, back, z, gone], i) => {
      const { style, classList } = cards[i];
      style.setProperty("--x", x);
      style.setProperty("--y", y);
      style.setProperty("--f", back ? "180deg" : "0deg");
      style.zIndex = z + 20;
      style.opacity = gone ? 0 : 1;
      classList.toggle("acts", codes[i] === acts && !back && x > 0 && x < 6);
    });
    lines.forEach((line, i) => {
      line.classList.toggle("now", i === step);
      if (i === step) {
        line.setAttribute("aria-current", "step");
        const list = line.parentElement;
        list.scrollTo({ top: line.offsetTop - (list.clientHeight - line.offsetHeight) / 2, behavior: still ? "auto" : "smooth" });
      }
      else line.removeAttribute("aria-current");
    });
    if (acts) show(acts);
  };
  const state = (on) => {
    playing = on;
    clearTimeout(timer);
    play.textContent = on ? "Pause" : step === frames.length - 1 && move === frames[step].length ? "Replay" : "Play";
    if (on) timer = setTimeout(tick, 700);
  };
  const tick = () => {
    if (move < frames[step].length) move++;
    else if (step < frames.length - 1) (step++, (move = 0));
    else return state(false);
    draw();
    const read = move === frames[step].length ? Math.max(1400, lines[step].textContent.length * 48 - frames[step].length * 850) : move ? 850 : 500;
    timer = setTimeout(tick, read);
  };
  const go = (to) => {
    step = Math.max(0, Math.min(frames.length - 1, to));
    move = frames[step].length;
    state(false);
    draw();
  };

  box.classList.add("live");
  box.querySelector(".controls").hidden = false;
  box.addEventListener("toggle", (event) => {
    if (event.newState !== "open") return state(false);
    box.scrollTop = 0;
    step = move = 0;
    box.classList.add("at-once");
    draw();
    show(frames[0][0][0]);
    requestAnimationFrame(() => requestAnimationFrame(() => box.classList.remove("at-once")));
    state(!still);
  });
  box.addEventListener("click", (event) => {
    const action = event.target.closest("[data-do]")?.dataset.do;
    const card = event.target.closest("[data-card]");
    const line = lines.indexOf(event.target.closest("li"));
    if (action === "back") go(step - 1);
    else if (action === "next") go(step + 1);
    else if (action === "play") {
      if (!playing && step === frames.length - 1 && move === frames[step].length) (step = move = 0), draw();
      state(!playing);
    } else if (card) {
      event.preventDefault();
      state(false);
      show(card.dataset.card);
      big.scrollIntoView({ block: "nearest", behavior: still ? "auto" : "smooth" });
    } else if (line >= 0) go(line);
  });
}

if (!still) {
  const root = document.documentElement.style;
  let x = 0, y = 0, toX = 0, toY = 0, frame = 0;
  const ease = () => {
    x += (toX - x) * 0.12;
    y += (toY - y) * 0.12;
    root.setProperty("--mx", x.toFixed(3));
    root.setProperty("--my", y.toFixed(3));
    frame = Math.abs(toX - x) + Math.abs(toY - y) > 0.004 ? requestAnimationFrame(ease) : 0;
  };
  const aim = (a, b) => {
    toX = Math.max(-1, Math.min(1, a));
    toY = Math.max(-1, Math.min(1, b));
    frame ||= requestAnimationFrame(ease);
  };
  if (matchMedia("(hover: hover)").matches) addEventListener("pointermove", (p) => aim((p.clientX / innerWidth) * 2 - 1, (p.clientY / innerHeight) * 2 - 1), { passive: true });
  else {
    // Tilting the phone. The way it is held first is the middle, which follows slowly.
    let a, b;
    addEventListener("deviceorientation", ({ gamma, beta }) => {
      if (gamma === null || beta === null) return;
      a = a === undefined ? gamma : a + (gamma - a) * 0.01;
      b = b === undefined ? beta : b + (beta - b) * 0.01;
      aim((gamma - a) / 18, (beta - b) / 18);
    });
  }

  // Browsers without scroll timelines
  if (!CSS.supports("animation-timeline: view()")) {
    const layers = [...document.querySelectorAll(".far, .fly, section .art, .hero .art")];
    let waiting = false;
    const scroll = () => {
      waiting = false;
      for (const layer of layers) {
        const { top, height } = layer.parentElement.getBoundingClientRect();
        if (top > innerHeight || top + height < 0) continue;
        const part = (innerHeight - top) / (innerHeight + height);
        const css = getComputedStyle(layer);
        layer.style.translate = `0 calc(${css.getPropertyValue("--from")} * ${1 - part} + ${css.getPropertyValue("--to")} * ${part})`;
      }
    };
    addEventListener("scroll", () => (waiting ||= !!requestAnimationFrame(scroll)), { passive: true });
    scroll();
  }
}
