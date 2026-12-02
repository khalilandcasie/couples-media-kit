// Fills the page from three files:
//   data/profile.json  words, offers, formats (edit by hand)
//   data/posts.json    top reels and stills, with links (edit by hand)
//   data/stats.json    numbers the daily job keeps up to date

const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const get = (obj, path) => path.split(".").reduce((o, k) => (o == null ? o : o[k]), obj);

// 220707669 -> ["220.7", "M"], 465000 -> ["465", "K"]
function short(n) {
  if (n >= 1e9) return [(n / 1e9).toFixed(1).replace(/\.0$/, ""), "B"];
  if (n >= 1e6) return [(n / 1e6).toFixed(1).replace(/\.0$/, ""), "M"];
  if (n >= 1e3) return [(n / 1e3).toFixed(n >= 1e5 ? 0 : 1).replace(/\.0$/, ""), "K"];
  return [String(Math.round(n)), ""];
}
const full = (n) => Math.round(n).toLocaleString("en-US");
const shortText = (n) => short(n).join("");
const pct = (n) => (n * 100).toFixed(1).replace(/\.0$/, "") + "%";

const ICONS = {
  instagram: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r=".6"/></svg>',
  tiktok: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3v11.5a3.5 3.5 0 1 1-3.5-3.5"/><path d="M14 3c.5 2.8 2.4 4.6 5 5"/></svg>',
  facebook: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><path d="M15.5 8H14a2 2 0 0 0-2 2v11M9.5 13.5h5.5"/></svg>',
};

async function load(path) {
  const r = await fetch(path + "?v=" + Date.now());
  if (!r.ok) throw new Error(path + " " + r.status);
  return r.json();
}

function fillText(p) {
  document.querySelectorAll("[data-text]").forEach((n) => {
    const v = get(p, n.dataset.text);
    if (v != null) n.textContent = v;
  });
  // Only used for text written in profile.json (a <strong> or a link), never for outside data.
  document.querySelectorAll("[data-html]").forEach((n) => {
    let v = get(p, n.dataset.html);
    // {topPostViews} is replaced with the live "biggest post" number, e.g. "46.5 million"
    if (typeof v === "string" && v.includes("{topPostViews}")) {
      const t = get(window.__stats || {}, "platforms.instagram.topPostViews") || (p.highlights.find((h) => h.source === "instagram.topPostViews") || {}).value || 0;
      const [num, unit] = short(t);
      v = v.replace("{topPostViews}", num + ({ M: " million", K: " thousand", B: " billion" }[unit] || ""));
    }
    if (v != null) n.innerHTML = v;
  });
}

function renderHero(p) {
  $("#hero-img").src = p.photo;
  if (!p.illustration) $("#hero-art").hidden = true;
}

function renderHighlights(p, s) {
  const box = $("#highlights");
  p.highlights.forEach((h) => {
    const n = (h.source && get(s.platforms, h.source)) || h.value;
    let num, unit = h.unit || "";
    if (h.text) num = h.text;
    else if (n == null) return; // not available yet: skip rather than show a blank
    else if (h.style === "full") num = full(n);
    else [num, unit] = short(n);
    const item = el("div", "hl");
    const big = el("p", "hl-num", (h.prefix || "") + num);
    if (unit) big.append(el("span", "unit", unit));
    item.append(big, el("p", "hl-label", h.label));
    box.append(item);
  });
  if (s.updatedAt) {
    const d = new Date(s.updatedAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
    $("#asof").textContent = "Numbers as of " + d;
    $("#footer-updated").textContent = "Stats from our Instagram, TikTok and Facebook analytics, updated " + d + ". Top-post figures are lifetime totals.";
  }
}

function postCard(post, i, kind) {
  const card = el(post.url ? "a" : "article", "post" + (kind === "still" ? " still" : ""));
  if (post.url) {
    card.href = post.url;
    card.target = "_blank";
    card.rel = "noopener";
  }
  const cover = el("div", "cover");
  cover.append(el("div", "cover-fallback", post.caption ? "“" + post.caption + "”" : post.text || ""));
  if (post.image) {
    const img = el("img");
    img.loading = "lazy";
    img.draggable = false;
    img.alt = post.caption || post.text || "";
    img.onload = () => cover.classList.add("has-img");
    img.onerror = () => img.remove();
    img.src = post.image;
    cover.append(img);
  }
  if (kind === "reel") {
    cover.append(el("span", "rank", "No. " + (i + 1)));
    if (post.url) cover.append(el("span", "play"), el("span", "cover-label", "Watch on Instagram"));
  }
  card.append(cover);

  const body = el("div", "post-body");
  const views = el("p", "views", post.views != null ? shortText(post.views) : post.label || "");
  if (post.views != null) views.append(el("small", null, "views"));
  body.append(views);
  if (post.caption) body.append(el("p", "caption", "“" + post.caption + "”"));
  if (post.text) body.append(el("p", "text", post.text));
  if (post.date) body.append(el("p", "date", post.date));
  if (post.stats && post.stats.length) {
    const mini = el("div", "mini-stats");
    post.stats.forEach(([v, k]) => {
      const d = el("div");
      d.append(el("b", null, v), el("span", null, k));
      mini.append(d);
    });
    body.append(mini);
  }
  if (post.url) body.append(el("span", "watch", kind === "reel" ? "Watch on Instagram ↗" : "View on Instagram ↗"));
  card.append(body);
  return card;
}

function renderPosts(posts) {
  $("#reels-title").textContent = "Top " + posts.reels.length + " reels";
  posts.reels.forEach((r, i) => $("#reel-track").append(postCard(r, i, "reel")));
  posts.stills.forEach((s, i) => $("#still-track").append(postCard(s, i, "still")));
}

function renderPlatforms(p, s) {
  const grid = $("#platform-grid");
  p.socials.forEach((soc) => {
    // Hand-entered numbers (profile.json "manualStats") fill in where the daily job can't reach
    const manual = (p.manualStats || {})[soc.platform];
    const d = { ...((s.platforms || {})[soc.platform] || {}), ...(manual || {}) };
    const has = d.followers > 0; // a 0 means the number isn't available yet
    const card = el("a", "platform" + (has ? "" : " pending"));
    card.href = soc.url;
    card.target = "_blank";
    card.rel = "noopener";
    const head = el("div", "platform-head");
    head.innerHTML = ICONS[soc.platform] || "";
    head.append(el("span", null, soc.label));
    card.append(head);
    card.append(el("p", "platform-big", has ? (manual ? shortText(d.followers) : full(d.followers)) : "—"));
    card.append(el("p", "platform-sub", has ? "Followers" : "Stats connecting soon"));

    const days = `(${d.periodDays || 30} days)`; // Facebook Insights uses 28-day periods
    const rows = [
      [`Views ${days}`, d.views30d != null ? shortText(d.views30d) : null],
      [`Impressions ${days}`, d.impressions30d != null ? shortText(d.impressions30d) : null],
      [`Reach ${days}`, d.reach30d != null ? shortText(d.reach30d) : null],
      [`New followers ${days}`, d.newFollowers30d != null ? "+" + shortText(d.newFollowers30d) : null],
      ["Avg. views per post", d.avgViews != null ? shortText(d.avgViews) : null],
      ["Engagement rate", d.engagementRate != null ? pct(d.engagementRate) : null],
      ["Total likes", d.likes != null ? shortText(d.likes) : null], // TikTok only
      ["Videos posted", d.likes != null && d.posts != null ? full(d.posts) : null],
    ].filter(([, v]) => v);
    if (rows.length) {
      const dl = el("dl");
      rows.forEach(([k, v]) => {
        const row = el("div");
        row.append(el("dt", null, k), el("dd", null, v));
        dl.append(row);
      });
      card.append(dl);
    }
    const note = (p.platformNotes || {})[soc.platform];
    if (note) card.append(el("p", "note", note));
    grid.append(card);
  });
}

function renderLists(p) {
  p.formats.forEach((f) => {
    const li = el("li");
    li.append(el("h3", null, f.title), el("p", null, f.text));
    $("#formats-list").append(li);
  });
  p.audience.darkPoints.forEach((t) => $("#audience-points").append(el("li", null, t)));
  p.partner.offers.forEach((t) => $("#offers").append(el("li", null, t)));
  p.partner.fits.forEach((t) => $("#fits").append(el("li", null, t)));
}

function renderContact(p) {
  $("#email-btn").href = "mailto:" + p.email;
  $("#copy-email").onclick = async (e) => {
    const b = e.currentTarget;
    try {
      await navigator.clipboard.writeText(p.email);
      b.textContent = "Copied!";
    } catch {
      b.textContent = p.email;
    }
    setTimeout(() => (b.textContent = "Copy our email"), 2000);
  };
  p.socials.forEach((s) => {
    const a = el("a", "btn btn-light");
    a.href = s.url;
    a.target = "_blank";
    a.rel = "noopener";
    a.innerHTML = ICONS[s.platform] || "";
    a.append(el("span", null, s.label));
    $("#cta-socials").append(a);
  });
}

// Carousels: arrows, mouse drag, and a progress line (touch screens swipe natively)
function setupCarousel(track) {
  const bar = document.querySelector(`.progress span[data-for="${track.id}"]`);
  const arrows = document.querySelector(`.arrows[data-for="${track.id}"]`);
  const [prev, next] = arrows ? arrows.querySelectorAll(".arrow") : [];
  const step = () => (track.querySelector(".post")?.offsetWidth || 300) + 24;

  const update = () => {
    const max = track.scrollWidth - track.clientWidth;
    const frac = max > 0 ? track.scrollLeft / max : 0;
    const width = Math.min(1, Math.max(0.12, track.clientWidth / track.scrollWidth));
    if (bar) {
      bar.style.width = width * 100 + "%";
      bar.style.transform = `translateX(${((frac * (1 - width)) / width) * 100}%)`;
    }
    if (prev) prev.disabled = track.scrollLeft < 4;
    if (next) next.disabled = track.scrollLeft > max - 4;
  };
  arrows?.querySelectorAll(".arrow").forEach((b) =>
    b.addEventListener("click", () => track.scrollBy({ left: step() * Number(b.dataset.dir), behavior: "smooth" }))
  );
  track.addEventListener("scroll", update, { passive: true });
  window.addEventListener("resize", update);

  let startX = 0, startScroll = 0, moved = false, down = false;
  track.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "mouse") return;
    down = true; moved = false; startX = e.clientX; startScroll = track.scrollLeft;
  });
  window.addEventListener("pointermove", (e) => {
    if (!down) return;
    const dx = e.clientX - startX;
    if (Math.abs(dx) > 5) { moved = true; track.classList.add("dragging"); }
    if (moved) track.scrollLeft = startScroll - dx;
  });
  window.addEventListener("pointerup", () => {
    if (!down) return;
    down = false;
    track.classList.remove("dragging");
  });
  // A drag shouldn't also open the post
  track.addEventListener("click", (e) => { if (moved) { e.preventDefault(); moved = false; } }, true);
  update();
}

(async () => {
  try {
    const [profile, stats, posts] = await Promise.all([
      load("data/profile.json"), load("data/stats.json"), load("data/posts.json"),
    ]);
    window.__stats = stats;
    fillText(profile);
    renderHero(profile);
    renderHighlights(profile, stats);
    renderPosts(posts);
    renderPlatforms(profile, stats);
    renderLists(profile);
    renderContact(profile);
    document.querySelectorAll(".track").forEach(setupCarousel);
  } catch (err) {
    console.error(err);
  }
})();
