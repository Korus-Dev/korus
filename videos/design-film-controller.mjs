import { films } from "./film-catalog.mjs";

const { duration } = films.find(({ id }) => id === "design-film");
const prompt = "/design Explore three ways to lay out our storefront checkout.";
const chapters = [
  [
    2.8,
    "Explore three checkout ideas",
    "Describe the screen you want to design.",
    "EXPLORE",
  ],
  [
    8.2,
    "Compare the directions",
    "Try different layouts side by side.",
    "COMPARE",
  ],
  [
    13.2,
    "Refine the details",
    "Edit the total in the Properties inspector.",
    "REFINE",
  ],
  [
    19.6,
    "Try the checkout",
    "Play the prototype to follow its linked screens.",
    "PLAY",
  ],
  [25.3, "Ask your agent to build it", "", "HAND OFF"],
];
const clicks = [
  [6.1, 7, "#send-prompt"],
  [11.9, 12.85, "#focus-order"],
  [14.1, 15.1, "#order-total"],
  [16.1, 16.9, "#font-value"],
  [19.55, 20.65, "#play-edit"],
  [22, 23.05, "#continue-payment"],
  [25, 25.7, "#play-edit"],
  [26.35, 27.2, "#build-this"],
  [28.4, 29.45, "#send-for-coding"],
];
const clamp = (value) => Math.min(1, Math.max(0, value));
const ease = (value) => 1 - (1 - clamp(value)) ** 3;
const mix = (a, b, t) => a + (b - a) * t;

function checkout({
  title,
  headline,
  detail,
  layout,
  focused = false,
  payment = false,
}) {
  const fields = payment
    ? [
        ["Payment method", "Credit or debit card"],
        ["Card number", "••••  ••••  ••••  4242"],
        ["Expiry date", "08 / 29"],
      ]
    : [
        ["Email address", "alex@example.com"],
        ["Full name", "Alex Morgan"],
        ["Delivery address", "14 Garden Lane"],
      ];
  const summary = `<div class="checkout-summary"><h4>Your order</h4>
    <div class="checkout-item"><i>▣</i><span>Everyday tote<small>Natural · Qty 1</small></span></div>
    <div>Delivery · Free</div>
    <div class="checkout-total"><b>Total</b><strong ${focused && !payment ? 'id="order-total"' : ""}>$48.00</strong></div></div>`;
  return `<article class="design-board" ${focused ? `id="${payment ? "payment-board" : "order-board"}"` : ""}>
    <h3 class="board-title">${title}${layout === "split" && !focused ? '<span id="focus-order" aria-label="Focus Order at a glance">⤢</span>' : ""}</h3>
    <div class="board-page board-page--${layout}">
      <header><b>FORM &amp; FIELD</b><span>Secure checkout</span></header>
      <h3>${headline}</h3><p class="board-sub">${detail}</p>
      <div class="checkout-columns"><div class="checkout-fields">
        ${fields.map(([label, value]) => `<div>${label}<span>${value}</span></div>`).join("")}
      </div>${layout === "guided" ? "" : summary}</div>
      <button class="checkout-action" ${focused && !payment ? 'id="continue-payment"' : ""}>${payment ? "Review order" : "Continue to payment"}</button>
    </div></article>`;
}

const order = {
  title: "Order at a glance",
  headline: "The final details.",
  detail: "Delivery details and your order, side by side.",
  layout: "split",
};

export function createFilm(root, browserWindow) {
  const $ = (selector) => root.querySelector(selector);
  const film = $("#film");
  const viewport = $(".film-viewport");
  const toggle = $("#play-toggle");
  const scrubber = $("#scrubber");
  const boardDeck = $("#design-boards");
  boardDeck.innerHTML = [
    checkout({
      title: "One page",
      headline: "Good things, on their way.",
      detail: "Everything on one screen.",
      layout: "single",
    }),
    checkout({
      title: "Guided steps",
      headline: "Where should we send it?",
      detail: "01 Delivery  /  02 Payment  /  03 Review",
      layout: "guided",
    }),
    checkout(order),
  ].join("");
  $("#focused-boards").innerHTML =
    checkout({ ...order, focused: true }) +
    checkout({
      title: "Payment",
      headline: "How will you pay?",
      detail: "02 Payment  /  03 Review",
      layout: "split",
      focused: true,
      payment: true,
    });
  $("#design-request p").textContent = prompt;
  const visible = (selector, show) => {
    $(selector).hidden = !show;
  };
  let time = 0;
  let playing = false;
  let lastFrame;

  function drawPointer() {
    const active = clicks.find(
      ([start, click]) => time >= start && time < click + 0.28,
    );
    const cursor = $("#film-pointer");
    const ring = $("#pointer-ring");
    if (!active) {
      cursor.style.opacity = ring.style.opacity = "0";
      return;
    }
    const [start, click, selector] = active;
    const rect = $(selector).getBoundingClientRect();
    const outer = film.getBoundingClientRect();
    const scale = outer.width / 1600;
    const x = (rect.left + rect.width / 2 - outer.left) / scale;
    const y = (rect.top + rect.height / 2 - outer.top) / scale;
    const travel = ease((time - start) / (click - start));
    cursor.style.opacity = String(clamp((time - start) / 0.18));
    cursor.style.transform = `translate(${mix(x + 108, x - 3, travel)}px, ${mix(y + 72, y - 2, travel)}px) scale(${time >= click ? 0.86 : 1})`;
    const ripple = (time - click) / 0.28;
    ring.style.opacity = ripple < 0 ? "0" : String(1 - ripple);
    ring.style.transform = `translate(${x - 20}px, ${y - 20}px) scale(${0.4 + clamp(ripple) * 1.2})`;
  }

  function seek(seconds) {
    time = Math.max(0, Math.min(duration, Number(seconds) || 0));
    const [, title, detail, stage] =
      chapters.findLast(([start]) => time >= start) ?? chapters[0];
    const enter = ease((time - 2.15) / 0.8);
    const end = ease((time - 33.55) / 0.58);
    $(".opening").style.opacity = String(1 - enter);
    $(".walkthrough").style.opacity = String(enter * (1 - end));
    $(".ending").style.opacity = String(end);
    $(".ending").style.transform = `translateY(${22 * (1 - end)}px)`;
    $("#chapter-title").textContent = title;
    $("#chapter-detail").textContent = detail;
    visible("#chapter-detail", stage !== "HAND OFF");
    visible("#handoff-harnesses", stage === "HAND OFF");
    $("#film-footer-stage").textContent = `DESIGN / ${stage}`;
    $("#film-progress").style.width = `${clamp((time - 2.8) / 30.75) * 100}%`;

    const sent = time >= 7.13;
    const compared = time >= 8.2;
    const focused = time >= 13.14;
    const playingPrototype = time >= 20.85 && time < 25.88;
    const payment = playingPrototype && time >= 23.34;
    const inspector = time >= 15.24 && time < 20.85;
    const modal = time >= 27.38 && time < 29.74;
    const handedOff = time >= 29.74;
    const typed = prompt.slice(
      0,
      Math.floor(clamp((time - 3.05) / 2.95) * prompt.length),
    );
    $("#composer-text").textContent = sent
      ? "Ask a follow-up"
      : typed || "Ask a follow-up";
    visible("#design-request", sent);
    visible("#design-empty", !compared);
    visible(".design-empty > div", sent && !compared);
    $(".design-empty strong").textContent = sent
      ? "Storefront checkout"
      : "Explore design ideas";
    $(".design-empty span").textContent = sent
      ? "Exploring three directions…"
      : "Use /design in the chat to compare interface ideas.";
    visible("#design-reply", compared);
    visible("#design-workspace", compared);
    visible("#design-boards", !focused);
    visible("#focused-boards", focused);
    visible("#order-board", !payment);
    visible("#payment-board", payment);
    visible("#design-inspector", inspector);
    visible("#design-review", focused && !playingPrototype);
    visible("#design-modal", modal);
    visible("#design-handoff", handedOff);
    visible("#design-ack", time >= 30.28);

    $(".design-empty i").style.width = `${clamp((time - 7.13) / 1.1) * 100}%`;
    Array.from(boardDeck.children).forEach((board, index) => {
      const p = ease((time - 8.2 - index * 0.22) / 0.5);
      board.style.opacity = String(p);
      board.style.transform = `translateY(${15 * (1 - p)}px)`;
    });
    const focusIn = ease((time - 13.14) / 0.51);
    const payIn = ease((time - 23.34) / 0.44);
    const activeBoard = $(payment ? "#payment-board" : "#order-board");
    activeBoard.style.opacity = String(payment ? payIn : focusIn);
    activeBoard.style.transform = payment
      ? `translateX(${30 * (1 - payIn)}px)`
      : `scale(${mix(0.92, 1, focusIn)})`;
    $("#board-menu").textContent = payment
      ? "Payment ⌄"
      : focused
        ? "Order at a glance ⌄"
        : "Artboards ⌄";
    $("#design-zoom").textContent = focused ? "82% ⌄" : "48% ⌄";
    $("#play-edit").textContent = playingPrototype ? "↖ Edit" : "▷ Play";
    $("#play-edit").setAttribute("aria-pressed", String(playingPrototype));
    $(".design-toolbar").style.right = inspector ? "235px" : "12px";
    $("#focused-boards").style.right =
      `${56 + 195 * ease((time - 15.24) / 0.38) * (1 - ease((time - 20.85) / 0.38))}px`;
    const edited = ease((time - 17.1) / 0.55);
    $("#font-value").textContent = time >= 17.1 ? "28px" : "18px";
    $("#order-total").style.fontSize = `${mix(18, 28, edited)}px`;
    $("#order-total").classList.toggle("is-selected", inspector);
    $("#build-this").textContent = handedOff
      ? "✓ Sent for coding"
      : "‹/›  Build this";
    drawPointer();

    scrubber.value = String(time);
    $("#timecode").textContent =
      `00:${String(Math.floor(time)).padStart(2, "0")} / 00:${duration}`;
    return { stage, time };
  }

  function fit() {
    film.style.transform = `scale(${(viewport.clientWidth || 1600) / 1600})`;
  }
  function frame(now) {
    if (!playing) return;
    if (lastFrame !== undefined) seek(time + (now - lastFrame) / 1000);
    lastFrame = now;
    if (time >= duration) pause();
    else browserWindow.requestAnimationFrame(frame);
  }
  function play() {
    if (!browserWindow || playing) return;
    if (time >= duration) seek(0);
    playing = true;
    lastFrame = undefined;
    toggle.textContent = "Pause";
    toggle.setAttribute("aria-label", "Pause film");
    browserWindow.requestAnimationFrame(frame);
  }
  function pause() {
    playing = false;
    toggle.textContent = "Play";
    toggle.setAttribute("aria-label", "Play film");
  }
  toggle.addEventListener("click", () => (playing ? pause() : play()));
  $("#restart").addEventListener("click", () => {
    pause();
    seek(0);
  });
  scrubber.addEventListener("input", () => {
    pause();
    seek(scrubber.value);
  });
  browserWindow?.addEventListener("resize", fit);
  fit();
  seek(0);
  return {
    seek,
    play,
    pause,
    get time() {
      return time;
    },
    duration,
  };
}
